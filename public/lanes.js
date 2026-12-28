// The lanes, and the plain rules that work without any AI.
// Shared by the server and the page, so it uses nothing but plain JavaScript.

export const LANES = [
  { id: 'reply', title: 'Reply owed', sub: 'Someone is waiting to hear from you.' },
  { id: 'book', title: 'Bookings', sub: 'A time needs agreeing.' },
  { id: 'chase', title: 'Follow-up due', sub: 'You are waiting on them, and it went quiet.' },
  { id: 'do', title: 'Do it', sub: 'Nobody is waiting. This one is yours to make.' },
];
export const WAIT = { id: 'wait', title: 'Set aside', sub: 'Still open. Nothing goes wrong if you leave these today.' };
// More than a week overdue, not urgent, and nobody waiting. Kept in a row of its
// own, so old dates do not bury today.
export const STILL = { title: 'Still real?', sub: 'More than a week overdue, with no sign of anyone waiting. Finished or no longer matters? Click Done. Still matters? Click Not today and pick a day.' };
const WEEK = 7;
export const LANE_IDS = [...LANES.map((l) => l.id), WAIT.id];

const DAY = 86_400_000;

const startOfDay = (ms) => new Date(ms).setHours(0, 0, 0, 0);

// Whole calendar days from today to the due date. Negative means overdue.
export function daysUntil(due, now) {
  return due == null ? null : Math.round((startOfDay(due) - startOfDay(now)) / DAY);
}

export function dueLabel(due, now) {
  const d = daysUntil(due, now);
  if (d == null) return '';
  if (d < -1) return `${-d} days overdue`;
  if (d === -1) return '1 day overdue';
  if (d === 0) return 'Due today';
  if (d === 1) return 'Due tomorrow';
  return `Due in ${d} days`;
}

function dueOrUrgent(task, now) {
  const d = daysUntil(task.due, now);
  return task.priority === 'urgent' || (d != null && d <= 0);
}

// Nothing about it says this week: no date, or a later one, and not marked
// high or urgent.
function canWait(task, now) {
  const d = daysUntil(task.due, now);
  return (d == null || d > WEEK) && !['urgent', 'high'].includes(task.priority);
}

// What may be set aside, whoever sorted it. A message someone sent you can be,
// because a thank you needs no answer.
const mayWait = (task, now) => (task.waiting ? !dueOrUrgent(task, now) : canWait(task, now));

// Only what was read can say that nobody is waiting.
const waitWhy = (task) => `${task.due == null ? 'No due date' : 'Not due in the next seven days'}${task.commentsRead === false ? '. Comments not read.' : ', and nobody is waiting.'}`;

const UNREAD = 'Its comments were not read, so someone may be waiting on you.';

export function sortByRules(task, now) {
  const last = task.comments?.[0];
  const quietDays = last ? Math.floor((now - last.at) / DAY) : 0;
  const d = daysUntil(task.due, now);
  const name = task.name ?? '';
  const unread = task.commentsRead === false;
  let lane = 'do';
  let why = unread ? UNREAD : 'No open question in the comments, so this is work to do.';
  const quiet = canWait(task, now);

  if (task.waiting) {
    lane = 'reply';
    const words = last?.text.replace(/\s+/g, ' ').trim() ?? '';
    why = words ? `"${words.length > 110 ? `${words.slice(0, 110).trimEnd()}...` : words}" You have not replied.` : `${task.from} wrote last and you have not replied.`;
  } else if (last && !last.mine && last.text.includes('?')) {
    lane = 'reply';
    why = `${last.from} asked something in the latest comment.`;
  } else if (last?.mine && quietDays >= 3 && last.text.includes('?')) {
    lane = 'chase';
    why = `You asked something ${quietDays} days ago and nobody has answered.`;
  } else if (quiet && d != null) {
    lane = 'wait';
    why = waitWhy(task);
  } else if (/\b(book|schedule|reschedule|meeting|appointment|set up a call)\b/i.test(name)) {
    lane = 'book';
    why = 'The name says a time needs agreeing.';
  } else if (/\b(follow up|follow-up|chase|nudge|waiting on|waiting for)\b/i.test(name)) {
    lane = 'chase';
    why = 'The name says you are waiting on someone.';
  } else if (quiet) {
    lane = 'wait';
    why = waitWhy(task);
  }
  return { lane, importance: 2, why, by: 'rules' };
}

// Due today, then people waiting on you, then urgent or overdue, then the rest.
// Dates and priority come from the task itself, so the AI can nudge the order
// but cannot bury something that is due.
const isWaiting = (card) => Boolean(card.waiting) || card.lane === 'reply';

function rank(card, now) {
  const d = daysUntil(card.due, now);
  if (d === 0) return 0;
  if (isWaiting(card)) return 1;
  return card.priority === 'urgent' || (d != null && d < 0) ? 2 : 3;
}

export function score(card, now) {
  const d = daysUntil(card.due, now);
  const due = d == null || d < -WEEK ? 0 : d < 0 ? 30 : d <= 2 ? 30 : d <= WEEK ? 12 : 0;
  const priority = { urgent: 40, high: 20, normal: 5 }[card.priority] ?? 0;
  const lane = { reply: 8, book: 5, chase: 3 }[card.lane] ?? 0;
  const said = isWaiting(card) ? card.comments?.[0]?.at : null;
  const fresh = said == null ? 0 : now - said < 2 * DAY ? 40 : now - said < 14 * DAY ? 15 : 0;
  return due + priority + lane + fresh + (card.importance ?? 2) * 10;
}

// Turns sorted tasks into what the page shows. Every task that comes in goes
// out exactly once: in a lane, in the set-aside list with its reason, or in
// the still-real row.
export function buildBoard(tasks, verdicts, now) {
  const cards = tasks.map((task) => {
    let v = verdicts.get(task.id) ?? sortByRules(task, now);
    // The AI cannot set aside something due soon or marked high. Plain rules
    // sort it instead, and give the reason.
    if (v.lane === WAIT.id && !mayWait(task, now)) v = sortByRules(task, now);
    const card = { ...task, ...v, dueLabel: dueLabel(task.due, now) };
    const d = daysUntil(task.due, now);
    if (d != null && d < -WEEK && task.priority !== 'urgent' && !isWaiting(card)) {
      return { ...card, old: true };
    }
    if (card.lane === WAIT.id && task.commentsRead === false) card.why = waitWhy(task);
    return card;
  });
  cards.sort((a, b) => rank(a, now) - rank(b, now) || score(b, now) - score(a, now) || (a.due ?? Infinity) - (b.due ?? Infinity) || a.name.localeCompare(b.name));
  const needsYou = cards.filter((c) => !c.old && c.lane !== WAIT.id);
  needsYou.forEach((c, i) => (c.order = i + 1));
  return { needsYou, setAside: cards.filter((c) => c.lane === WAIT.id), stillReal: cards.filter((c) => c.old) };
}
