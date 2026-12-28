// Finds Slack messages that are waiting on you. It can only call the methods
// listed here, and every one of them only reads.

import { pool, SourceError } from './util.mjs';

const READS = ['auth.test', 'users.conversations', 'conversations.history', 'users.info', 'assistant.search.context'];
const MAX_CHATS = 40; // Slack allows about 50 of these reads a minute
const DAYS = 14;
const DAY = 86_400_000;
const REFUSED = ['invalid_auth', 'not_authed', 'token_revoked', 'token_expired', 'account_inactive'];

async function call(method, args, { token, fetchImpl }) {
  if (!READS.includes(method)) throw new Error(`Daily Triage does not call ${method}.`);
  let res;
  let body;
  try {
    res = await fetchImpl(`https://slack.com/api/${method}`, {
      method: 'POST', // Slack takes its arguments this way, for reads too
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(args).toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    body = res.status === 429 ? { error: 'ratelimited' } : await res.json();
  } catch (e) {
    throw new SourceError(e?.name === 'TimeoutError' ? 'Slack took too long to answer.' : 'Could not get an answer from Slack. Check your connection.');
  }
  if (body?.ok) return body;
  const error = String(body?.error ?? '');
  if (REFUSED.includes(error)) throw Object.assign(new SourceError('Slack refused the token. Check SLACK_TOKEN in your .env file.'), { refused: true });
  if (error === 'ratelimited') throw new SourceError('Slack says too many requests. Wait a minute, then refresh.');
  if (error === 'missing_scope' || error === 'invalid_types') throw new SourceError('Your Slack app is missing a permission. Create it again from the link in the README.');
  throw new SourceError(`Slack answered with an error${/^[a-z_]{1,40}$/.test(error) ? ` (${error})` : ''}.`);
}

const at = (ts) => Math.round(Number(ts) * 1000) || 0;

// People only: no bots, and none of the "joined the chat" lines.
const fromPerson = (m) => m.user && m.user !== 'USLACKBOT' && !m.bot_id && (!m.subtype || ['file_share', 'thread_broadcast', 'me_message'].includes(m.subtype));

// Slack writes people and links in angle brackets.
function readable(text, me) {
  return String(text ?? '')
    .replace(/<@([A-Z0-9]+)(?:\|[^>]*)?>/g, (_, id) => (id === me ? '@you' : '@someone'))
    .replace(/<#[A-Z0-9]+\|([^>]*)>/g, '#$1')
    .replace(/<!(\w+)[^>]*>/g, '@$1')
    .replace(/<([^>|]+)\|([^>]+)>/g, '$2')
    .replace(/<([^>]+)>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Returns { tasks, notes }. Notes are gaps the board must show.
export async function readSlack({ token, mentions = false, now = Date.now(), fetchImpl = fetch }) {
  if (!token.startsWith('xoxp-')) throw new SourceError('SLACK_TOKEN should be the User OAuth Token, which starts with xoxp-.');
  const ctx = { token, fetchImpl };
  const { user_id: me, url } = await call('auth.test', {}, ctx);
  const home = /^https:\/\/[a-z0-9.-]+\.slack\.com\/$/i.test(url ?? '') ? url : '';
  const linkTo = (channel, ts) => (home && /^[A-Z0-9]+$/.test(channel) ? `${home}archives/${channel}/p${String(ts).replace(/\D/g, '')}` : '');
  const since = Math.floor((now - DAYS * DAY) / 1000);
  const notes = [];
  const tasks = [];

  const names = new Map();
  const nameOf = async (id) => {
    if (!names.has(id)) {
      const { user } = await call('users.info', { user: id }, ctx).catch(() => ({}));
      names.set(id, user?.profile?.display_name || user?.real_name || user?.name || 'Someone');
    }
    return names.get(id);
  };
  const message = (id, fields) => ({ id, description: '', status: '', priority: null, due: null, commentsRead: true, waiting: true, ...fields });

  // Direct messages: waiting on you when the last word is theirs.
  const chats = [];
  let cursor = '';
  for (let page = 0; page < 5; page++) {
    const body = await call('users.conversations', { types: 'im,mpim', limit: '200', exclude_archived: 'true', ...(cursor && { cursor }) }, ctx);
    if (!Array.isArray(body.channels)) throw new SourceError('Slack sent an answer that could not be read.');
    chats.push(...body.channels.filter((c) => !c.is_user_deleted && c.user !== 'USLACKBOT' && c.user !== me));
    cursor = body.response_metadata?.next_cursor ?? '';
    if (!cursor) break;
  }
  chats.sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

  const picked = chats.slice(0, MAX_CHATS);
  let failed = 0;
  let problem = null;
  await pool(picked, 5, async (chat) => {
    try {
      const { messages } = await call('conversations.history', { channel: chat.id, oldest: String(since), limit: '15' }, ctx);
      if (!Array.isArray(messages)) throw new SourceError('Slack sent an answer that could not be read.');
      const said = messages.filter(fromPerson).sort((a, b) => Number(b.ts) - Number(a.ts));
      const last = said[0];
      // Nothing recent, you spoke last, or you answered in its thread.
      if (!last || last.user === me || last.reply_users?.includes(me)) return;
      const comments = [];
      for (const [i, m] of said.slice(0, 3).entries()) {
        const text = readable(m.text, me).slice(0, i ? 600 : 1500) || (m.files ? 'Sent a file.' : '');
        comments.push({ from: m.user === me ? 'You' : await nameOf(m.user), mine: m.user === me, at: at(m.ts), text });
      }
      tasks.push(
        message(`slack-${chat.id}`, {
          name: `${chat.is_mpim ? 'Group message' : 'Message'} from ${comments[0].from}`,
          from: comments[0].from,
          place: chat.is_mpim ? 'Slack group message' : 'Slack direct message',
          updated: at(last.ts),
          url: linkTo(chat.id, last.ts),
          comments,
        }),
      );
    } catch (e) {
      if (e.refused) throw e;
      failed++;
      problem ??= e;
    }
  });
  if (failed && failed === picked.length) throw problem;
  if (failed) notes.push(`${failed} Slack ${failed === 1 ? 'conversation' : 'conversations'} did not load, so a waiting message could be missed.`);
  if (chats.length > MAX_CHATS || cursor) notes.push(`${MAX_CHATS} of your ${chats.length}${cursor ? ' or more' : ''} Slack conversations were read. A message waiting in another one is not on this board.`);

  if (mentions) {
    try {
      tasks.push(...(await readMentions()));
    } catch (e) {
      if (e.refused) throw e;
      notes.push(`Slack mentions did not load. ${e instanceof SourceError ? e.message : ''}`.trim());
    }
  }
  return { tasks, notes };

  // Mentions of you in public channels, unless you have written there since.
  async function readMentions() {
    // The whole id, so a longer one that starts the same is someone else.
    const mentionsMe = (text) => [`<@${me}>`, `<@${me}|`].some((tag) => String(text).includes(tag));
    const search = async (query) => {
      const { results } = await call('assistant.search.context', { query, sort: 'timestamp', after: String(since), limit: '20', content_types: 'messages', channel_types: 'public_channel' }, ctx);
      if (!Array.isArray(results?.messages)) throw new SourceError('Slack sent an answer that could not be read.');
      return results.messages.map((m) => {
        const thread = /[?&]thread_ts=([\d.]+)/.exec(m.permalink ?? '')?.[1];
        return { ...m, thread: thread ?? m.message_ts, top: !thread || thread === m.message_ts };
      });
    };
    const [found, mine] = await Promise.all([search(`<@${me}>`), search(`from:<@${me}>`)]);
    if (found.length === 20) notes.push('Slack returned its limit of 20 mentions. Older ones are not on this board.');
    const answered = (m) =>
      mine.some((r) => r.author_user_id === me && r.channel_id === m.channel_id && Number(r.message_ts) > Number(m.message_ts) && (r.thread === m.thread || (r.top && m.top)));
    return found
      .filter((m) => !m.is_author_bot && m.author_user_id !== me && mentionsMe(m.content) && !answered(m))
      .map((m) => {
        const from = String(m.author_name || 'Someone');
        return message(`slack-${m.channel_id}-${m.message_ts}`, {
          name: `${from} mentioned you`,
          from,
          place: m.channel_name ? `Slack #${m.channel_name}` : 'Slack channel',
          updated: at(m.message_ts),
          url: linkTo(m.channel_id, m.message_ts),
          comments: [{ from, mine: false, at: at(m.message_ts), text: readable(m.content, me).slice(0, 1500) }],
        });
      });
  }
}
