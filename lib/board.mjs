// Puts a live board together: read each source, sort, and say what did not
// report. docs/add-a-source.md explains how to add another one.

import { act, arrange, clearedBy, dayOf, emptyDay } from '../public/day.js';
import { buildBoard } from '../public/lanes.js';
import { chooseAi, draftWithAi, sortWithAi, TooLong } from './ai.mjs';
import { closeTask, readClickUp, reopenTask } from './clickup.mjs';
import { readSlack } from './slack.mjs';
import { memoryStore } from './store.mjs';
import { SourceError } from './util.mjs';

const DRAFTS = ['reply', 'book', 'chase'];

// The longest one refresh waits for the AI.
const PATIENCE = 120_000;

// A message that is safe to show on the page.
export class PlainError extends Error {}

const count = (n, [one, many]) => `${n} ${n === 1 ? one : many}`;

export function createLiveBoard({
  clickupToken = '', workspaceId = '', slackToken = '', slackMentions = false, slackChannels = [], slackBotChannels = [],
  claudeKey = '', model, ownAi = {}, maxAiTasks = 100, maxAiMessages = 20,
  rate = 0, doneCloses = true, store = memoryStore(), fetchImpl = fetch, client = null, clock = Date.now, patience = PATIENCE,
}) {
  const { ai, problem } = chooseAi({ claudeKey, claudeModel: model, client: client ?? undefined, ...ownAi, fetchImpl });
  // together: false means each card goes to the AI in a request of its own.
  const feeds = [
    clickupToken && {
      name: 'ClickUp', nouns: ['open task read', 'open tasks read'], together: true,
      read: () => readClickUp({ token: clickupToken, workspaceId, now: clock(), fetchImpl }),
      close: doneCloses && ((id) => closeTask(id, { token: clickupToken, fetchImpl })),
      reopen: (id, entry) => reopenTask(id, entry, { token: clickupToken, fetchImpl }),
    },
    slackToken && {
      name: 'Slack', nouns: ['message waiting', 'messages waiting'], together: false,
      read: () => readSlack({ token: slackToken, mentions: slackMentions, channels: slackChannels, botChannels: slackBotChannels, now: clock(), fetchImpl }),
    },
  ].filter(Boolean);
  // Each feed also holds good, the last read that worked and how it was sorted
  // (in memory only), and stale, true when the newest read failed.

  const sorted = new Map(); // task id -> { print, verdict }, so unchanged tasks are not paid for twice
  const drafts = new Map(); // task id -> { print, text }
  let sources = [];
  let running = null;
  let queue = Promise.resolve(); // one button at a time
  const closed = new Map(); // task id -> { task, verdict, day }, so Undo still works after a refresh
  let reopened = []; // put back while a read was under way, so that read may have missed them

  const print = (t, now) => JSON.stringify([new Date(now).toDateString(), t]);
  const feedOf = (task) => feeds.find((f) => f.name === task.source);
  const byId = (id) => {
    for (const f of feeds) {
      const hit = f.good?.tasks.find((t) => t.id === id);
      if (hit) return hit;
    }
    return closed.get(id)?.task;
  };
  const mayUseAi = (task) => {
    const f = feedOf(task);
    return Boolean(ai && f?.good && !f.stale && !f.good.noAi);
  };

  // The board as the page sees it, with what you have cleared and pushed.
  function view(now = clock()) {
    const shown = [...sources];
    let state = emptyDay();
    let bankedOk = true;
    try {
      state = store.load();
    } catch {
      bankedOk = false;
      shown.push({ name: 'Banked time', ok: false, text: 'Its file could not be read, so cleared and pushed cards are showing again. Fix or remove .data/daily-triage.json.', notes: [] });
    }
    const board = arrange(base(now), state, now);
    for (const card of board.needsYou) {
      const hit = drafts.get(card.id);
      card.draft = hit?.print === print(byId(card.id), now) ? hit.text : '';
      card.canDraft = mayUseAi(card) && DRAFTS.includes(card.lane);
    }
    const reads = feeds.filter((f) => f.good).map((f) => f.good.at);
    return { ...board, banked: bankedOk ? { ...board.banked, rate } : null, sources: shown, aiPlace: ai?.place ?? '', at: reads.length ? Math.max(...reads) : now };
  }

  // Everything in the last reads, and what you closed from here today.
  function base(now) {
    const tasks = [];
    const verdicts = new Map();
    for (const { good } of feeds) {
      if (!good) continue;
      tasks.push(...good.tasks);
      for (const [id, v] of good.verdicts) verdicts.set(id, v);
    }
    const here = new Set(tasks.map((t) => t.id));
    for (const [id, c] of closed) {
      if (c.day !== dayOf(now) || here.has(id)) continue;
      tasks.push(c.task);
      if (c.verdict) verdicts.set(id, c.verdict);
    }
    return buildBoard(tasks, verdicts, now);
  }

  // Reads one feed. Returns how it went, and what it read if that worked.
  async function readFeed(feed, now) {
    try {
      const { tasks, notes, noAi = '' } = await feed.read();
      for (const t of tasks) t.source = feed.name;
      return { next: { tasks, noAi, at: now, verdicts: new Map() }, source: { name: feed.name, feed: true, ok: true, text: count(tasks.length, feed.nouns), notes } };
    } catch (e) {
      if (e.refused) {
        // No access now means no old copy either.
        feed.good = null;
        for (const map of [sorted, drafts, closed]) {
          for (const [id, v] of map) if ((v.source ?? v.task?.source) === feed.name) map.delete(id);
        }
      }
      // An old copy keeps the order it had. Nothing in it is sent to the AI again.
      feed.stale = true;
      return { source: { name: feed.name, feed: true, ok: false, text: e instanceof SourceError ? e.message : `${feed.name} could not be read.`, notes: [], staleSince: feed.good?.at ?? null } };
    }
  }

  async function build() {
    const now = clock();
    reopened = [];
    const results = await Promise.all(feeds.map((f) => readFeed(f, now)));
    const sorter = await sortAll(feeds.map((feed, i) => ({ feed, next: results[i].next })).filter((r) => r.next), now);
    feeds.forEach((feed, i) => {
      const { next } = results[i];
      if (!next) return;
      for (const { task, verdict } of reopened) {
        if (task.source !== feed.name || next.tasks.some((t) => t.id === task.id)) continue;
        next.tasks.push(task);
        if (verdict) next.verdicts.set(task.id, verdict);
      }
      feed.good = next;
      feed.stale = false;
    });
    sources = [...results.map((r) => r.source), sorter];
    for (const name of ['ClickUp', 'Slack']) {
      if (!feeds.some((f) => f.name === name)) sources.push({ name, ok: null, text: 'Not connected.', notes: [] });
    }
    return view(now);
  }

  // Fills in the verdicts of each fresh read and returns how the AI did.
  async function sortAll(reads, now) {
    if (problem) return { name: 'AI', ok: false, text: `${problem} Nothing was sent to any AI. Sorted by plain rules instead.`, notes: [] };
    if (!ai) return { name: 'AI', ok: null, text: 'Not connected. Sorted by plain rules, with no drafts.', notes: [] };
    // A model's name shows only once the service has answered to it. A key put
    // there by mistake is not a model, so it is refused and never shows.
    const about = () => ({ name: ai.name, where: `${ai.answered ? `Model: ${ai.model}. ` : ''}Cards go to ${ai.place}.` });
    const signal = AbortSignal.timeout(patience);
    const problems = [];
    const notes = [];
    let done = 0;
    let missed = 0;
    let asked = false;
    let held = 0; // cards kept from the AI by a limit
    for (const { feed, next } of reads) {
      if (next.noAi) {
        problems.push(`${next.noAi} Sorted by plain rules instead.`);
        continue;
      }
      const fresh = new Map();
      for (const t of next.tasks) {
        const hit = sorted.get(t.id);
        if (hit?.print === print(t, now)) next.verdicts.set(t.id, hit.verdict);
        else fresh.set(t.id, t);
      }
      // If there are too many, the ones with dates and priorities go first.
      const ranked = buildBoard([...fresh.values()], new Map(), now);
      const max = Math.max(0, feed.together ? maxAiTasks : maxAiMessages);
      const batch = [...ranked.needsYou, ...ranked.setAside, ...ranked.stillReal].slice(0, max).map((c) => fresh.get(c.id));
      const over = fresh.size - batch.length;
      held += over;
      if (over && !feed.together) notes.push(`${count(over, ['message was', 'messages were'])} over the limit of ${max} per refresh for AI, so plain rules sorted ${over === 1 ? 'it' : 'them'}.`);
      if (batch.length) {
        asked = true;
        try {
          const out = await sortWithAi(batch, { ai, now, together: feed.together, signal });
          if (out.error) problems.push(out.error);
          if (out.tooLong) notes.push(`${count(out.tooLong, ['card was', 'cards were'])} too long for your AI model to read whole, so plain rules sorted ${out.tooLong === 1 ? 'it' : 'them'}.`);
          for (const [id, verdict] of out.verdicts) {
            next.verdicts.set(id, verdict);
            sorted.set(id, { print: print(fresh.get(id), now), verdict, source: feed.name });
          }
        } catch (e) {
          problems.push(ai.explain(e));
        }
      }
      done += next.verdicts.size;
      missed += next.tasks.length - next.verdicts.size - (feed.together ? 0 : over);
    }
    if (missed && done) notes.push(`${missed} of ${missed + done} cards were sorted by plain rules instead.`);
    if (problems.length) {
      const text = [...new Set(problems)].join(' ');
      return { ...about(), ok: false, text: done || /plain rules/.test(text) ? text : `${text} Sorted by plain rules instead.`, notes };
    }
    if (held && !done && !asked) return { ...about(), ok: true, text: 'Your limit for AI is 0, so plain rules were used.', notes };
    if (missed && !done) return { ...about(), ok: false, text: 'It sorted nothing, so plain rules were used.', notes };
    return { ...about(), ok: true, text: `${count(done, ['card sorted', 'cards sorted'])}.`, notes };
  }

  async function doAct({ id, action, until }) {
    const now = clock();
    const task = byId(id);
    if (!task) throw new PlainError('That task is not on the board any more. Refresh to see what changed.');
    let state;
    try {
      state = store.load();
    } catch {
      throw new PlainError('The banked time file could not be read, so nothing was changed.');
    }
    const board = base(now);
    let next;
    let changed = null; // what ClickUp confirmed
    const feed = feedOf(task);
    const verdict = feed.good?.verdicts.get(id) ?? closed.get(id)?.verdict;
    try {
      next = act(board, state, { id, action, until }, now); // also checks the request makes sense
      if (next !== state) {
        const entry = clearedBy(state, task);
        if (action === 'done' && feed.close) {
          changed = await feed.close(id);
          next = act(board, state, { id, action }, now, changed);
          closed.set(id, { task, verdict, day: dayOf(now) });
        } else if (action === 'undo' && entry?.was) {
          changed = await feed.reopen(id, entry);
          task.updated = Math.max(task.updated ?? 0, changed.updated);
          closed.delete(id);
          if (feed.good && !feed.good.tasks.includes(task)) feed.good.tasks.push(task);
          if (feed.good && verdict) feed.good.verdicts.set(id, verdict);
          reopened.push({ task, verdict });
        }
      }
    } catch (e) {
      throw new PlainError(e.message);
    }
    if (next !== state) {
      try {
        store.save(next);
      } catch {
        throw new PlainError(changed ? 'ClickUp was changed, but the banked time file could not be saved.' : 'The banked time file could not be saved, so nothing was changed.');
      }
    }
    return view(now);
  }

  return {
    // Two refreshes at once share one read.
    read: () => (running ??= build().finally(() => (running = null))),

    // Done, not today, or undo. One at a time, so two quick requests cannot
    // both act on the same task.
    act(request) {
      const result = queue.then(() => doAct(request));
      queue = result.catch(() => {});
      return result;
    },

    async draft({ id }) {
      const now = clock();
      const card = view(now).needsYou.find((c) => c.id === id);
      if (!card?.canDraft) throw new PlainError('A draft is not available for this card right now.');
      const task = byId(id);
      if (!card.draft) {
        try {
          const text = await draftWithAi(task, card.lane, { ai, now });
          drafts.set(id, { print: print(task, now), text, source: task.source });
        } catch (e) {
          throw new PlainError(e instanceof TooLong ? 'This card is too long for your AI model to read whole, so nothing was sent.' : ai.explain(e));
        }
      }
      return view();
    },
  };
}
