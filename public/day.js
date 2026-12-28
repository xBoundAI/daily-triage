// What you do on the board: clear a card, push it to a later day, undo.
// It is a small record of ids, minutes and dates:
//
//   { banked: [{ id, lane, minutes, date, seen }], pushed: [{ id, until }] }
//
// "seen" is when ClickUp last changed the task, so a cleared card can come
// back if something new happens on it. If Done closed the task in ClickUp, the
// entry also has "was" and "to", the two status names Undo needs. No task text
// is ever in here.

import { LANES, STILL, WAIT } from './lanes.js';

// Fixed credits, in minutes, for the finding and deciding a card spares you.
// They are not a measurement of how long anything took.
export const CREDIT = { book: 8, reply: 5, chase: 3, do: 2 };

// A set-aside card you clear counts like any other small job.
const creditLane = (card) => (card.lane === WAIT.id ? 'do' : card.lane);
export const creditFor = (card) => CREDIT[creditLane(card)];

export const notRead = (cards) => cards.filter((c) => c.commentsRead === false).length;

export const emptyDay = () => ({ banked: [], pushed: [] });

const pad = (n) => String(n).padStart(2, '0');

// Local calendar day as YYYY-MM-DD, which also sorts correctly as text.
export function dayOf(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayAfter(now, days) {
  const d = new Date(now);
  return dayOf(new Date(d.getFullYear(), d.getMonth(), d.getDate() + days).getTime());
}

export const nextMonday = (now) => dayAfter(now, ((8 - new Date(now).getDay()) % 7) || 7);

export function dayLabel(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

const isDay = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && dayOf(new Date(`${v}T12:00`).getTime()) === v;

const lastChange = (card) => Math.max(card.updated ?? 0, ...card.comments.map((c) => c.at));

// The entry that is keeping this card cleared, if nothing has happened since.
export const clearedBy = (state, card) => state.banked.findLast((b) => b.id === card.id && b.seen >= lastChange(card));
const pushedBy = (state, card, now) => state.pushed.find((p) => p.id === card.id && p.until > dayOf(now));

// Splits a built board by what you have done with it. Every card lands in
// exactly one of needsYou, setAside, stillReal or cleared.
export function arrange(board, state, now) {
  const out = { needsYou: [], setAside: [], stillReal: [], cleared: [] };
  const pushedCards = [];
  for (const card of [...board.needsYou, ...board.setAside, ...board.stillReal]) {
    const { order, ...rest } = card;
    const banked = clearedBy(state, card);
    const push = pushedBy(state, card, now);
    if (banked) out.cleared.push({ ...rest, minutes: banked.minutes, closed: Boolean(banked.was) });
    else if (push) pushedCards.push({ ...rest, until: push.until });
    else if (card.old) out.stillReal.push(rest);
    else if (card.lane === WAIT.id) out.setAside.push(rest);
    else out.needsYou.push({ ...rest, order: out.needsYou.length + 1 });
  }
  pushedCards.sort((a, b) => a.until.localeCompare(b.until));
  out.setAside.unshift(...pushedCards);
  // A credit counts only while its card is off your list. If the card is back,
  // the credit waits until you clear it again.
  const back = new Set([...out.needsYou, ...out.setAside, ...out.stillReal].map((c) => c.id));
  const counted = state.banked.filter((b) => !back.has(b.id));
  const sum = (list) => list.reduce((n, b) => n + b.minutes, 0);
  out.banked = { today: sum(counted.filter((b) => b.date === dayOf(now))), total: sum(counted) };
  return out;
}

// Returns the new record. Doing the same thing twice changes nothing, so a
// double click cannot bank twice. closed is what ClickUp said, if Done closed
// the task there: { was, to, updated }.
export function act(board, state, { id, action, until }, now, closed = null) {
  const view = arrange(board, state, now);
  const onBoard = [...view.needsYou, ...view.stillReal].find((c) => c.id === id);
  const pushed = state.pushed.filter((p) => p.id !== id && p.until > dayOf(now));

  if (action === 'done') {
    // A card you pushed to a later day has Undo instead.
    const card = onBoard ?? view.setAside.find((c) => c.id === id && !c.until);
    if (!card) return state;
    const entry = { id, lane: creditLane(card), minutes: creditFor(card), date: dayOf(now), seen: Math.max(lastChange(card), closed?.updated ?? 0) };
    if (closed) Object.assign(entry, { was: closed.was, to: closed.to });
    // One task holds one credit, however often it comes back.
    return { banked: [...state.banked.filter((b) => b.id !== id), entry], pushed };
  }
  if (action === 'later') {
    if (!isDay(until) || until <= dayOf(now)) throw new Error('Pick a day after today.');
    if (!onBoard) return state;
    return { ...state, pushed: [...pushed, { id, until }] };
  }
  if (action === 'undo') {
    const card = [...view.cleared, ...view.setAside].find((c) => c.id === id);
    if (!card) return state;
    const entry = clearedBy(state, card);
    return entry ? { ...state, banked: state.banked.filter((b) => b !== entry) } : { ...state, pushed };
  }
  throw new Error('Daily Triage does not know that action.');
}

// Throws if the record is damaged, so a bad file is reported and never
// quietly replaced with an empty one.
export function checkDay(v) {
  const num = (n) => Number.isFinite(n) && n >= 0;
  const ok =
    Array.isArray(v?.banked) &&
    Array.isArray(v?.pushed) &&
    v.banked.every((b) => typeof b?.id === 'string' && num(b.minutes) && num(b.seen) && isDay(b.date) && [b.was, b.to].every((s) => s === undefined || typeof s === 'string')) &&
    v.pushed.every((p) => typeof p?.id === 'string' && isDay(p.until));
  if (!ok) throw new Error('damaged');
  return v;
}

export function minutesLabel(n) {
  const h = Math.floor(n / 60);
  return h ? `${h} h${n % 60 ? ` ${n % 60} min` : ''}` : `${n} min`;
}

// Which sources have nothing to show at all: not even an older copy.
export function unreadSources(board) {
  const feeds = board.sources.filter((s) => s.feed);
  const missing = feeds.filter((s) => !s.ok && !s.staleSince);
  return { some: missing.length > 0, all: feeds.length > 0 && missing.length === feeds.length };
}

// What the board has to admit to, in words. The page and the copied text share it.
export function gaps(board, clock) {
  const out = [];
  const { all } = unreadSources(board);
  for (const s of board.sources) {
    if (s.ok === false) {
      const extra =
        !s.feed ? '' : s.staleSince ? ` Showing what it said at ${clock(s.staleSince)}.` : all ? ' Nothing below means nothing was read, not that you are clear.' : ` Nothing from ${s.name} is on this board.`;
      out.push({ bad: true, lead: `${s.name} did not report. `, text: s.text + extra });
    }
    for (const note of s.notes) out.push({ bad: false, lead: '', text: note });
  }
  return out;
}

// How many cards a lane shows before the rest are folded away.
export const SHOW = 5;

// The board as plain text, for pasting into Slack or an email.
export function dayText(board, clock, title) {
  const flat = (s) => String(s).replace(/\s+/g, ' ').trim();
  const unread = unreadSources(board).some;
  const line = (c) => {
    const flags = [c.dueLabel, c.priority === 'urgent' && 'Urgent', c.commentsRead === false && 'Comments not read'].filter(Boolean).join(', ');
    return `${flat(c.name)}: ${flat(c.why)}${flags ? ` (${flags})` : ''}`;
  };
  const parts = [title];
  const missing = gaps(board, clock).map((g) => `! ${g.lead}${flat(g.text)}`);
  if (missing.length) parts.push(missing.join('\n'));
  const [first, ...rest] = board.needsYou;
  if (first) parts.push(`Start here\n- ${line(first)}`);
  else if (!unread) parts.push('Nothing needs me right now.');
  for (const lane of LANES) {
    const cards = rest.filter((c) => c.lane === lane.id);
    if (cards.length) parts.push(`${lane.title}\n${cards.slice(0, SHOW).map((c) => `- ${line(c)}`).join('\n')}${cards.length > SHOW ? `\n- and ${cards.length - SHOW} more` : ''}`);
  }
  if (board.stillReal.length) parts.push(`${STILL.title} ${board.stillReal.length} more than a week overdue`);
  if (board.setAside.length) parts.push(`Set aside: ${board.setAside.length}${notRead(board.setAside) ? `, comments not read on ${notRead(board.setAside)}` : ''}`);
  if (board.cleared.length) parts.push(`Cleared: ${board.cleared.length}`);
  return parts.join('\n\n');
}
