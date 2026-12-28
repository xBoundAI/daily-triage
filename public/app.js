import { clickGuard } from './clicks.js';
import { creditFor, dayAfter, dayLabel, dayText, gaps, minutesLabel, nextMonday, SHOW, unreadSources, notRead } from './day.js';
import { LANES, STILL, WAIT } from './lanes.js';
import { createSample } from './sample.js';

const live = document.querySelector('meta[name="daily-triage-mode"]').content === 'live';
const GMAIL_GUIDE = 'https://github.com/xBoundAI/daily-triage/blob/main/docs/add-a-source.md#gmail';
const $ = (id) => document.getElementById(id);

// Task text comes from other people, so it only ever goes in as text, never HTML.
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter(Boolean));
  return node;
}

const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const longDay = (ms) => new Date(ms).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });

let board = null; // what is on screen
const open = new Set(); // cards you have opened, so a redraw does not close them
const unfolded = new Set(); // lanes showing every card

// --- Talking to Daily Triage ---------------------------------------------------

async function call(method, path, body) {
  let res;
  try {
    res = await fetch(path, { method, headers: { 'X-Daily-Triage': '1', 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  } catch {
    throw new Error('Daily Triage did not answer. Check that it is still running in your terminal.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'Daily Triage did not answer properly.');
  return data;
}

const source = live
  ? { read: () => call('GET', 'api/board'), act: (r) => call('POST', 'api/act', r), draft: (r) => call('POST', 'api/draft', r) }
  : createSample();

let busy = false;
async function run(job, after) {
  if (busy) return;
  busy = true;
  document.body.classList.add('busy');
  try {
    draw(await job());
    guard.cardsMoved();
    after?.();
  } catch (e) {
    toast(e.message, null, true);
  } finally {
    busy = false;
    document.body.classList.remove('busy');
  }
}

// Covers every control except the message at the bottom, where a quick Undo
// should work.
const guard = clickGuard();
document.addEventListener(
  'click',
  (e) => {
    if (!e.target.closest('button, a, summary') || e.target.closest('#toast')) return;
    if (guard.ignores(e.detail)) {
      e.preventDefault();
      e.stopPropagation();
    }
  },
  true,
);

const undo = (id) => run(() => source.act({ id, action: 'undo' }), () => toast('Put back.'));

const whereNow = (card) => (card?.closed ? 'Closed in ClickUp.' : card?.source === 'Slack' ? 'Slack is unchanged.' : 'Still open in ClickUp.');

function done(card) {
  run(
    () => source.act({ id: card.id, action: 'done' }),
    () => toast(`Banked ${creditFor(card)} min. ${live ? whereNow(board.cleared.find((c) => c.id === card.id)) : card.source === 'Slack' ? 'Slack is unchanged.' : 'On your own board, this also closes the task in ClickUp.'}`, card.id),
  );
}

function later(card, until) {
  run(
    () => source.act({ id: card.id, action: 'later', until }),
    () => toast(`Back on ${dayLabel(until)}.`, card.id),
  );
}

let toastTimer;
function toast(text, undoId = null, bad = false) {
  const button = undoId && el('button', { type: 'button', textContent: 'Undo', onclick: () => undo(undoId) });
  $('toast').className = bad ? 'toast bad' : 'toast';
  $('toast').replaceChildren(el('span', { textContent: text }), ...(button ? [button] : []));
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').hidden = true), 8000);
}

async function copy(button, text, label) {
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    button.textContent = 'Could not copy';
  }
  setTimeout(() => (button.textContent = label), 1800);
}

// --- Drawing ---------------------------------------------------------------

function flags(card) {
  const late = /overdue|today/i.test(card.dueLabel);
  return [
    card.dueLabel && el('span', { className: late ? 'late' : '', textContent: card.dueLabel }),
    card.priority === 'urgent' && el('span', { className: 'late', textContent: 'Urgent' }),
    card.commentsRead === false && el('span', { className: 'late', textContent: 'Comments not read' }),
  ];
}
const meta = (card) => el('p', { className: 'meta' }, ...flags(card), card.place && el('span', { textContent: card.place }));

const link = (card, text) => (card.url ? el('a', { href: card.url, target: '_blank', rel: 'noopener noreferrer', textContent: text }) : null);

function draftBox(card) {
  if (card.draft) {
    const button = el('button', { type: 'button', textContent: 'Copy draft' });
    button.onclick = () => copy(button, card.draft, 'Copy draft');
    return el('div', { className: 'draft' }, el('p', { textContent: card.draft }), button, el('p', { className: 'by', textContent: 'Written by AI. Check the names and facts before you send it.' }));
  }
  if (!card.canDraft) return null;
  const button = el('button', { type: 'button', textContent: 'Draft a reply' });
  button.onclick = () => {
    button.textContent = 'Writing';
    run(() => source.draft({ id: card.id })).finally(() => (button.textContent = 'Draft a reply'));
  };
  return el('div', {}, button, el('p', { className: 'by', textContent: `Sends only this task to ${board.aiPlace}.` }));
}

function laterMenu(card) {
  const now = Date.now();
  const tomorrow = dayAfter(now, 1);
  const monday = nextMonday(now); // the same day as tomorrow on a Sunday
  const pick = el('input', { type: 'date', min: tomorrow, ariaLabel: 'Pick a date' });
  pick.onchange = () => pick.value > dayAfter(now, 0) && later(card, pick.value);
  const choice = (text, day) => el('button', { type: 'button', textContent: text, onclick: () => later(card, day) });
  return el('div', { className: 'menu', hidden: true }, choice('Tomorrow', tomorrow), monday !== tomorrow && choice(`Next week, ${dayLabel(monday)}`, monday), pick);
}

// The Done and Not today buttons, and the menu of days under them.
function controls(card) {
  const menu = laterMenu(card);
  const more = el('button', { type: 'button', className: 'quiet', textContent: 'Not today', ariaExpanded: 'false' });
  more.onclick = () => {
    menu.hidden = !menu.hidden;
    more.ariaExpanded = String(!menu.hidden);
  };
  return [el('div', { className: 'acts' }, el('button', { type: 'button', textContent: `Done, bank ${creditFor(card)} min`, onclick: () => done(card) }), more), menu];
}

function cardView(card) {
  const last = card.comments[0];
  const body = el(
    'details',
    { open: open.has(card.id) },
    el(
      'summary',
      {},
      el('span', { className: 'order', textContent: String(card.order) }),
      el('span', { className: 'body' }, el('span', { className: 'name', textContent: card.name }), el('span', { className: 'why', textContent: card.why }), meta(card)),
    ),
    el(
      'div',
      { className: 'more' },
      last && el('blockquote', {}, el('p', { textContent: last.text }), el('cite', { textContent: last.from })),
      card.description && el('p', { className: 'desc', textContent: card.description }),
      draftBox(card),
      link(card, `Open in ${card.source}`),
      card.by === 'rules' && el('p', { className: 'by', textContent: 'Sorted by plain rules' }),
    ),
  );
  body.ontoggle = () => (body.open ? open.add(card.id) : open.delete(card.id));
  return el(
    'article',
    { className: 'card' },
    body,
    ...controls(card),
  );
}

function stillRow(card) {
  const name = link(card, card.name) ?? el('span', { textContent: card.name });
  name.className = 'name';
  return el('li', {}, el('div', {}, name, meta(card)), el('div', {}, ...controls(card)));
}

// The first few cards of a lane, and a button for the rest.
function laneCards(lane, cards) {
  const all = unfolded.has(lane.id);
  const views = (all ? cards : cards.slice(0, SHOW)).map(cardView);
  if (cards.length <= SHOW) return views;
  const button = el('button', { type: 'button', className: 'quiet fold', textContent: all ? `Show only ${SHOW}` : `Show ${cards.length - SHOW} more`, ariaExpanded: String(all) });
  button.onclick = () => {
    if (all) unfolded.delete(lane.id);
    else unfolded.add(lane.id);
    draw(board);
    document.querySelector(`.${lane.id} .fold`)?.focus();
  };
  return [...views, button];
}

const unseen = (cards) => (notRead(cards) ? `Comments were not read on ${notRead(cards)}, so someone could be waiting there.` : '');

function asideRow(card) {
  const name = link(card, card.name) ?? el('span', { textContent: card.name });
  name.className = 'name';
  if (!card.until) {
    const button = el('button', { type: 'button', className: 'quiet', textContent: 'Done', title: `Banks ${creditFor(card)} min`, ariaLabel: `Done: ${card.name}`, onclick: () => done(card) });
    return el('li', { className: 'with-done' }, name, el('span', { className: 'why', textContent: card.why }), button);
  }
  return el(
    'li',
    {},
    name,
    el('span', { className: 'why pushed' }, el('span', { textContent: `Back on ${dayLabel(card.until)}` }), ...flags(card), el('button', { type: 'button', className: 'quiet', textContent: 'Undo', onclick: () => undo(card.id) })),
  );
}

function bankedView(banked) {
  if (!banked) return [el('p', { className: 'late', textContent: 'Banked time could not be read.' })];
  const money = (n) => (banked.rate ? ` ($${((n / 60) * banked.rate).toFixed(2)})` : '');
  const figure = (label, n) => el('p', {}, el('strong', { textContent: minutesLabel(n) + money(n) }), ` ${label}`);
  return [
    el('div', { className: 'figures' }, figure('banked today', banked.today), figure('banked in total', banked.total)),
    el('p', { className: 'by', textContent: 'A fixed credit per card for the finding and deciding, not a measurement.' }),
  ];
}

function draw(next) {
  board = next;
  const { needsYou, setAside, stillReal, cleared } = board;
  const { all: unread, some: gap } = unreadSources(board);
  const pushed = setAside.filter((c) => c.until).length;

  $('when').textContent = `${longDay(Date.now())}, read at ${clock(board.at)}`;
  $('alerts').replaceChildren(
    ...(live ? [] : [el('p', { className: 'alert info' }, el('strong', { textContent: 'Sample board. ' }), 'Every name and task here is made up. Try the buttons.')]),
    ...gaps(board, clock).map((g) => el('p', { className: g.bad ? 'alert bad' : 'alert warn' }, g.lead && el('strong', { textContent: g.lead }), g.text)),
  );
  const toStill = el('a', { href: '#still', textContent: `${stillReal.length} to check in "${STILL.title}"`, onclick: () => ($('still').open = true) });
  const counts = unread
    ? ['Nothing could be read.']
    : [`${plural(needsYou.length + setAside.length + stillReal.length + cleared.length, 'card', 'cards')}. ${plural(needsYou.length, 'needs', 'need')} you, ${setAside.length} set aside${stillReal.length ? ', ' : ''}`, stillReal.length && toStill, `${cleared.length ? `, ${cleared.length} cleared` : ''}.${needsYou.length ? ' Click a card to open it.' : ''}`];
  $('count').replaceChildren(...counts.filter(Boolean));
  $('banked').replaceChildren(...bankedView(board.banked));

  const first = needsYou[0];
  $('first').replaceChildren(
    ...(first
      ? [el('div', { className: 'first' }, el('span', { className: 'tag', textContent: 'Start here' }), el('p', { className: 'name', textContent: first.name }), el('p', { className: 'why', textContent: first.why }), meta(first))]
      : unread
        ? []
        : [el('p', { className: 'first clear', textContent: gap ? 'Nothing needs you in what was read.' : 'Nothing needs you right now.' })]),
  );

  $('aside-title').textContent = unread ? WAIT.title : `${WAIT.title}: ${setAside.length}`;
  $('aside-sub').textContent = unread
    ? 'Nothing was read, so nothing was set aside.'
    : !setAside.length
      ? 'Nothing was set aside. ' + (unreadSources(board).some ? 'Everything that was read is below.' : 'Everything open is below.')
      : notRead(setAside)
        ? `Still open.${pushed ? ` You pushed ${pushed} to a later day.` : ''} ${unseen(setAside)}`
        : (pushed ? `Still open. You pushed ${pushed} to a later day.` : WAIT.sub);
  $('aside-list').replaceChildren(...setAside.map(asideRow));
  // The list is no taller than the column beside it, so the lanes stay in reach.
  if ($('aside-list').scrollHeight > $('aside-list').clientHeight + 1) $('aside-sub').append(' Scroll for all of them.');

  $('still').hidden = !stillReal.length;
  $('still-title').textContent = `${STILL.title} ${stillReal.length}`;
  $('still-sub').textContent = `${STILL.sub} ${unseen(stillReal)}`.trim();
  $('still-list').replaceChildren(...stillReal.map(stillRow));

  $('lanes').replaceChildren(
    ...LANES.map((lane) => {
      const cards = needsYou.filter((c) => c.lane === lane.id);
      return el(
        'section',
        { className: `lane ${lane.id}` },
        el('h2', {}, lane.title, el('span', { className: 'n', textContent: unread ? '' : String(cards.length) })),
        el('p', { className: 'sub', textContent: lane.sub }),
        ...(cards.length ? laneCards(lane, cards) : [el('p', { className: 'empty', textContent: unread ? 'Not read' : 'Nothing here' })]),
      );
    }),
  );

  $('cleared').hidden = !cleared.length;
  $('cleared').replaceChildren(
    el('h2', { textContent: `Cleared here: ${cleared.length}` }),
    el('p', { className: 'sub', textContent: live ? 'A card comes back if its task changes or a new message arrives.' : 'On your own board, Done also closes the task in ClickUp, and Undo reopens it.' }),
    el(
      'ul',
      {},
      ...cleared.map((c) =>
        el('li', {}, el('span', { className: 'name', textContent: c.name }), el('span', { className: 'why pushed' }, el('span', { textContent: `${c.minutes} min banked.${live ? ` ${whereNow(c)}` : ''}` }), link(c, `Open in ${c.source}`), el('button', { type: 'button', className: 'quiet', textContent: 'Undo', onclick: () => undo(c.id) }))),
      ),
    ),
  );

  const guide = el('a', { href: GMAIL_GUIDE, target: '_blank', rel: 'noopener noreferrer', textContent: 'How to add it' });
  $('sources').replaceChildren(
    ...(live
      ? board.sources.map((s) => el('span', { className: s.ok ? 'ok' : s.ok === false ? 'bad' : 'off' }, [`${s.name}: ${s.text}`, s.where].filter(Boolean).join(' ')))
      : [el('span', { className: 'off', textContent: 'No sources connected. This page has read nothing of yours, and forgets what you click when you reload.' })]),
    el('span', { className: 'off' }, 'Gmail: Not connected yet. ', guide),
  );
}

$('copy-day').onclick = () => {
  if (!board) return;
  const title = `${live ? 'My day' : 'Sample board'}, ${longDay(Date.now())}`;
  copy($('copy-day'), dayText(board, clock, title), 'Copy my day');
};

async function refresh() {
  const button = $('refresh');
  button.disabled = true;
  button.textContent = 'Reading';
  if (!board) $('count').textContent = 'Reading. The first time can take a minute.';
  try {
    draw(await source.read());
  } catch (e) {
    const old = board ? ' The board below is from before.' : '';
    $('alerts').replaceChildren(el('p', { className: 'alert bad', textContent: e.message + old }));
    if (!board) $('count').textContent = 'Nothing could be read.';
  }
  button.disabled = false;
  button.textContent = 'Refresh';
}

if (live) {
  $('refresh').hidden = false;
  $('refresh').onclick = refresh;
  refresh();
} else {
  draw(source.read());
}
