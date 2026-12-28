// Sorts cards and writes drafts with the AI you chose: Claude, or any model
// that takes OpenAI-format requests. An AI here only returns text. It has no
// tools and cannot reach your apps.

import { readFileSync } from 'node:fs';
import { LANE_IDS } from '../public/lanes.js';
import { claude } from './claude.mjs';
import { ownModel } from './own-model.mjs';
import { looksLikeKey, pool } from './util.mjs';

const prompt = (name) => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8');
const SORT = prompt('sort');
const DRAFT = prompt('draft');

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tasks'],
  properties: {
    tasks: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'lane', 'importance', 'why'],
        properties: {
          id: { type: 'string' },
          lane: { type: 'string', enum: LANE_IDS },
          importance: { type: 'integer', enum: [1, 2, 3] },
          why: { type: 'string' },
        },
      },
    },
  },
};

// Picks the AI from your settings. Returns { ai, problem }: neither if nothing
// is set, and a problem if the settings do not add up, so nothing is sent.
export function chooseAi({ claudeKey = '', claudeModel, url = '', key = '', model = '', client, fetchImpl }) {
  if (!url && !key && !model) {
    if (!claudeKey) return {};
    if (looksLikeKey(claudeModel)) return { problem: 'DAILY_TRIAGE_MODEL in your .env file looks like a key, not a model name. Put the key in ANTHROPIC_API_KEY.' };
    return { ai: claude({ key: claudeKey, model: claudeModel, client }) };
  }
  if (claudeKey) return { problem: 'Your .env file has a Claude key and another AI model. Clear ANTHROPIC_API_KEY, or clear AI_URL, AI_KEY and AI_MODEL.' };
  return ownModel({ url, key, model, fetchImpl });
}

const iso = (v) => (v == null ? null : new Date(v).toISOString().slice(0, 10));

function forAi(t) {
  return {
    id: t.id,
    app: t.source,
    name: t.name,
    description: t.description,
    status: t.status,
    priority: t.priority,
    due: iso(t.due),
    made_by: t.from,
    comments: t.commentsRead ? t.comments.map((c) => ({ from: c.from, mine: c.mine, on: iso(c.at), text: c.text })) : null,
  };
}

const sizeOf = (card) => Buffer.byteLength(JSON.stringify(card));

// Splits cards into requests, by how many and how much text the AI can take.
function split(cards, most, maxBytes) {
  const batches = [];
  let room = 0;
  for (const card of cards) {
    const size = sizeOf(card);
    if (!batches.length || batches.at(-1).length >= most || size > room) {
      batches.push([]);
      room = maxBytes;
    }
    batches.at(-1).push(card);
    room -= size;
  }
  return batches;
}

// Returns { verdicts: Map(id -> verdict), error: string, tooLong: number }.
// tooLong counts cards the AI could not read whole, so they were not sent.
// Cards with no verdict are simply absent, and the caller sorts those by plain rules. With together
// false, each card is a request of its own, so none can influence another.
export async function sortWithAi(tasks, { ai, now, together = true, signal }) {
  const verdicts = new Map();
  let error = '';
  let stop = false; // the next request would fail the same way
  const cards = tasks.map(forAi);
  const fits = cards.filter((c) => sizeOf(c) <= ai.maxBytes);
  await pool(split(fits, together ? ai.batch : 1, ai.maxBytes), ai.parallel, async (batch) => {
    if (stop) return;
    try {
      const text = await ai.ask({ system: SORT, user: JSON.stringify({ today: iso(now), tasks: batch }), schema: SCHEMA, signal });
      const known = new Set(batch.map((t) => t.id));
      for (const v of JSON.parse(text).tasks) {
        if (!known.has(v?.id) || !LANE_IDS.includes(v.lane)) continue;
        verdicts.set(v.id, {
          lane: v.lane,
          importance: [1, 2, 3].includes(v.importance) ? v.importance : 2,
          why: String(v.why ?? '').slice(0, 240),
          by: 'ai',
        });
      }
    } catch (e) {
      stop ||= Boolean(e?.stop);
      error ||= ai.explain(e);
    }
  });
  return { verdicts, error, tooLong: cards.length - fits.length };
}

export class TooLong extends Error {}

// One draft, from one task. The request holds that task and nothing else, so
// no other task can end up in the message or change it.
export async function draftWithAi(task, lane, { ai, now }) {
  const card = forAi(task);
  if (sizeOf(card) > ai.maxBytes) throw new TooLong();
  const text = (await ai.ask({ system: DRAFT, user: JSON.stringify({ today: iso(now), lane, task: card }) })).trim();
  if (!text) throw new Error('empty');
  return text.slice(0, 3000);
}
