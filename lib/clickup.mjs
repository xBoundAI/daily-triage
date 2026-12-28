// Reads your open ClickUp tasks. The only change it can make is one task's
// status, in setStatus below.

import { daysUntil } from '../public/lanes.js';
import { pool, SourceError } from './util.mjs';

const API = 'https://api.clickup.com/api/v2';
const MAX_PAGES = 5; // 100 tasks a page
const DAY = 86_400_000;
const MAX_COMMENT_READS = 40; // ClickUp allows 100 requests a minute on most plans

const get = (path, ctx) => call('GET', path, ctx);

async function call(method, path, { token, fetchImpl }, body) {
  let res;
  try {
    res = await fetchImpl(`${API}${path}`, {
      method,
      headers: { Authorization: token, ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new SourceError(e?.name === 'TimeoutError' ? 'ClickUp took too long to answer.' : 'Could not reach ClickUp. Check your connection.');
  }
  if (res.status === 401) {
    throw Object.assign(new SourceError('ClickUp refused the token. Check CLICKUP_TOKEN in your .env file.'), { refused: true });
  }
  if (res.status === 429) throw new SourceError('ClickUp says too many requests. Wait a minute, then refresh.');
  if (!res.ok) throw new SourceError(`ClickUp answered with an error (${res.status}).`);
  try {
    return await res.json();
  } catch {
    throw new SourceError('ClickUp sent an answer that could not be read.');
  }
}

const ms = (v) => {
  const n = Number(v);
  return v == null || v === '' || !Number.isFinite(n) ? null : n;
};

const safeUrl = (u) => (typeof u === 'string' && u.startsWith('https://app.clickup.com/') ? u : '');

const isDone = (status) => ['done', 'closed'].includes(status?.type);

const toTask = (t) => ({
  id: String(t.id),
  name: String(t.name ?? 'Untitled task'),
  description: String(t.text_content ?? t.description ?? '').slice(0, 1500),
  status: String(t.status?.status ?? ''),
  priority: t.priority?.priority ?? null,
  due: ms(t.due_date),
  updated: ms(t.date_updated),
  from: String(t.creator?.username ?? ''),
  place: String(t.list?.name ?? ''),
  url: safeUrl(t.url),
  comments: [],
  commentsRead: false, // true only once ClickUp has answered
});

// Returns { tasks, notes, noClaude }. Notes are gaps the board must show.
// noClaude is the reason these tasks must not go to Claude, if there is one.
export async function readClickUp({ token, workspaceId = '', now = Date.now(), fetchImpl = fetch }) {
  const ctx = { token, fetchImpl };
  const notes = [];
  const [{ user }, { teams }] = await Promise.all([get('/user', ctx), get('/team', ctx)]);
  if (!user?.id || !Array.isArray(teams)) throw new SourceError('ClickUp sent an answer that could not be read.');

  const wanted = workspaceId ? teams.filter((t) => String(t.id) === String(workspaceId)) : teams;
  if (!wanted.length) {
    throw new SourceError(workspaceId ? `This token cannot see workspace ${workspaceId}.` : 'This token cannot see any workspace.');
  }

  const tasks = new Map();
  // Adds one set of pages. Returns false if it stopped before the end.
  const readPages = async (team, filter) => {
    for (let page = 0; page < MAX_PAGES; page++) {
      const q = new URLSearchParams({ page: String(page), include_closed: 'false', subtasks: 'true', order_by: 'updated', ...filter });
      q.append('assignees[]', String(user.id));
      const body = await get(`/team/${encodeURIComponent(team.id)}/task?${q}`, ctx);
      if (!Array.isArray(body.tasks)) throw new SourceError('ClickUp sent an answer that could not be read.');
      for (const t of body.tasks) if (!isDone(t.status)) tasks.set(t.id, toTask(t));
      if (body.last_page === true || body.tasks.length < 100) return true;
    }
    return false;
  };
  for (const team of wanted) {
    if (await readPages(team, {})) continue;
    // Too many to read. The newest are in, so also get everything due around
    // now, or a quiet task due today could be missed.
    const due = await readPages(team, { due_date_gt: String(now - 8 * DAY), due_date_lt: String(now + 8 * DAY) });
    const most = MAX_PAGES * 100;
    notes.push(`${team.name} has more than ${most} open tasks. This board has the ${most} updated last, and ${due ? 'every task' : `${most} of those`} due within 8 days of today. The rest are not on it.`);
  }

  // Comments are how the board knows someone is waiting on you.
  const all = [...tasks.values()];
  const byUpdate = [...all].sort((a, b) => (b.updated ?? 0) - (a.updated ?? 0));
  // Half the reads go first to what is due today or just late.
  const days = (t) => (t.due == null ? null : daysUntil(t.due, now));
  const dueNow = byUpdate.filter((t) => days(t) != null && days(t) <= 0 && days(t) >= -7).sort((a, b) => days(b) - days(a));
  const readFirst = [...new Set([...dueNow.slice(0, MAX_COMMENT_READS / 2), ...byUpdate])].slice(0, MAX_COMMENT_READS);
  let failed = 0;
  await pool(readFirst, 5, async (task) => {
    try {
      const { comments } = await get(`/task/${encodeURIComponent(task.id)}/comment`, ctx);
      if (!Array.isArray(comments)) throw new SourceError('ClickUp sent an answer that could not be read.');
      task.comments = comments
        .map((c) => ({
          from: String(c.user?.username ?? 'Someone'),
          mine: String(c.user?.id) === String(user.id),
          at: ms(c.date) ?? 0,
          text: String(c.comment_text ?? '').slice(0, 600),
        }))
        .sort((a, b) => b.at - a.at)
        .slice(0, 3);
      task.commentsRead = true;
    } catch (e) {
      if (e.refused) throw e;
      failed++;
    }
  });
  if (failed) notes.push(`Comments did not load on ${failed} ${failed === 1 ? 'task' : 'tasks'}, so a waiting reply could be missed there. They are marked "Comments not read".`);
  if (all.length > MAX_COMMENT_READS) {
    notes.push(`Comments were read on ${MAX_COMMENT_READS} of ${all.length} tasks: some due now, then the ones updated last. The others are marked "Comments not read".`);
  }
  // Claude may only be sent one workspace, and you must be the one to pick it.
  const list = wanted.map((t) => `${t.name} is ${t.id}`).join(', ');
  const noClaude = wanted.length > 1 ? `Your ClickUp tasks were not sent, because your token can see ${wanted.length} workspaces. Put one in CLICKUP_WORKSPACE_ID (${list}).` : '';
  return { tasks: all, notes, noClaude };
}

// --- Closing a task, and putting it back -----------------------------------

const same = (a, b) => String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();

function taskPath(id) {
  if (!/^[a-z0-9]{1,32}$/i.test(id)) throw new SourceError('That is not a ClickUp task id.');
  return `/task/${id}`;
}

// Sends a status and nothing else, then checks that ClickUp really set it.
async function setStatus(id, status, ctx) {
  let task;
  try {
    task = await call('PUT', taskPath(id), ctx, { status });
  } catch (e) {
    throw Object.assign(new SourceError(`${e.message} ClickUp did not confirm the change. Refresh to see where the task is.`), { refused: e.refused });
  }
  if (!same(task.status?.status, status)) throw new SourceError('ClickUp did not confirm the change. Refresh to see where the task is.');
  return { updated: ms(task.date_updated) ?? 0 };
}

// Every list names its statuses differently, so this goes by ClickUp's own type.
export async function closeTask(id, ctx) {
  const task = await get(taskPath(id), ctx);
  const was = task.status?.status;
  if (!was || !task.list?.id) throw new SourceError('ClickUp sent an answer that could not be read. Nothing was changed.');
  if (isDone(task.status)) throw new SourceError('This task is already closed in ClickUp. Refresh to update the board.');
  const { statuses } = await get(`/list/${encodeURIComponent(task.list.id)}`, ctx);
  const pick = (type) => (Array.isArray(statuses) ? statuses : []).find((s) => s.type === type && s.status);
  const to = pick('done') ?? pick('closed');
  if (!to) throw new SourceError('This list has no done or closed status, so nothing was changed. Close the task in ClickUp.');
  const { updated } = await setStatus(id, to.status, ctx);
  return { was, to: to.status, updated };
}

// Puts back the status it had, unless someone has moved the task since.
export async function reopenTask(id, { was, to }, ctx) {
  const task = await get(taskPath(id), ctx);
  if (!same(task.status?.status, to)) throw new SourceError('Someone changed this task in ClickUp since you cleared it, so Undo left it alone. Refresh to see it.');
  return setStatus(id, was, ctx);
}
