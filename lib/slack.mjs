// Finds Slack messages that are waiting on you. It can only call the methods
// listed here, and every one of them only reads.

import { pool, SourceError } from './util.mjs';

const READS = ['auth.test', 'users.conversations', 'conversations.history', 'conversations.replies', 'users.info', 'assistant.search.context'];
const MAX_CHATS = 40; // Slack allows about 50 of these reads a minute, named channels included
const MAX_THREADS = 10; // threads read in named channels, inside the same 40
const MAX_THREAD_PAGES = 4; // pages of 50 replies per thread, each one of the 40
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
  if (error === 'missing_scope' || error === 'invalid_types') {
    const needed = /^[a-z:._,]{1,80}$/.test(String(body?.needed ?? '')) ? ` (${body.needed})` : '';
    throw new SourceError(`Your Slack app is missing a permission${needed}. In your app's OAuth & Permissions page, add it under User Token Scopes, then reinstall the app.`);
  }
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

// SLACK_CHANNELS: names or ids, split by commas or spaces, a leading # allowed.
export function channelList(text) {
  return [...new Set(String(text ?? '').split(/[\s,]+/).map((s) => s.replace(/^#/, '').trim()).filter(Boolean).map((s) => (/^[CG][A-Z0-9]{6,}$/.test(s) ? s : s.toLowerCase())))];
}

// Many bots post blocks or attachments with little or no text. Read those
// too, so a bot card is never blank.
// Every word of a post, text, attachments and blocks, so a mention a bot puts
// in a block is still found.
function allText(m) {
  const parts = [m.text];
  for (const a of m.attachments ?? []) parts.push(a.pretext, a.title, a.text, a.fallback);
  for (const b of m.blocks ?? []) {
    parts.push(b.text?.text);
    for (const f of b.fields ?? []) parts.push(f.text);
    for (const e of b.elements ?? []) {
      parts.push(e.text?.text ?? (typeof e.text === 'string' ? e.text : ''));
      for (const r of e.elements ?? []) parts.push(r.type === 'user' && r.user_id ? `<@${r.user_id}>` : r.text);
    }
  }
  return parts.filter((x) => typeof x === 'string' && x).join(' ');
}

function postText(m) {
  if (String(m.text ?? '').trim()) return m.text;
  const parts = [];
  for (const a of m.attachments ?? []) parts.push(a.pretext, a.title, a.text || a.fallback);
  for (const b of m.blocks ?? []) {
    parts.push(b.text?.text);
    for (const f of b.fields ?? []) parts.push(f.text);
    for (const e of b.elements ?? []) parts.push(e.text?.text ?? (typeof e.text === 'string' ? e.text : ''));
  }
  return parts.filter((p) => typeof p === 'string' && p.trim()).join(' ');
}

// Returns { tasks, notes }. Notes are gaps the board must show.
export async function readSlack({ token, mentions = false, channels = [], botChannels = [], now = Date.now(), fetchImpl = fetch }) {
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
  // The whole id, so a longer one that starts the same is someone else.
  const mentionsMe = (text) => [`<@${me}>`, `<@${me}|`].some((tag) => String(text).includes(tag));
  const mentionsMeIn = (m) => mentionsMe(allText(m));
  // Something you said. A topic change, a pin or a join is not a reply.
  const byMe = (m) => m.user === me && fromPerson(m);

  // Channels you named, private ones included. They are read first, so the 40
  // reads go to what you asked for before anything else.
  let reads = 0;
  const seen = new Set(); // channel:ts of every post read in a named channel
  if (channels.length) {
    try {
      reads = await readChannels();
    } catch (e) {
      if (e.refused) throw e;
      notes.push(`Your named Slack channels did not load. ${e instanceof SourceError ? e.message : ''}`.trim());
    }
  }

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

  const budget = Math.max(0, MAX_CHATS - reads);
  const picked = chats.slice(0, budget);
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
  if (chats.length > budget || cursor) notes.push(`${budget} of your ${chats.length}${cursor ? ' or more' : ''} Slack conversations were read${reads ? `, after ${reads} reads for your named channels` : ''}. A message waiting in another one is not on this board.`);

  if (mentions) {
    try {
      tasks.push(...(await readMentions()));
    } catch (e) {
      if (e.refused) throw e;
      notes.push(`Slack mentions did not load. ${e instanceof SourceError ? e.message : ''}`.trim());
    }
  }
  return { tasks, notes };

  // One card per named channel when someone else posted after your last post
  // there. Bots stay out unless the channel is in botChannels. Returns how many
  // of the 40 reads it used.
  async function readChannels() {
    const all = [];
    let more = '';
    for (let page = 0; page < 5; page++) {
      const body = await call('users.conversations', { types: 'public_channel,private_channel', limit: '200', exclude_archived: 'true', ...(more && { cursor: more }) }, ctx);
      if (!Array.isArray(body.channels)) throw new SourceError('Slack sent an answer that could not be read.');
      all.push(...body.channels);
      more = body.response_metadata?.next_cursor ?? '';
      if (!more) break;
    }
    const find = (want) => all.find((c) => c.id === want || String(c.name ?? '').toLowerCase() === want);
    const wanted = [];
    for (const want of channels) {
      const c = find(want);
      // Named twice, by name and by id: one read, one card.
      if (c && wanted.includes(c)) continue;
      if (c) wanted.push(c);
      else notes.push(`Slack channel ${/^[CG][A-Z0-9]+$/.test(want) ? want : `#${want}`} was not found among the channels you are in${more ? ' that were listed' : ''}, so it is not on this board.`);
    }
    const bots = new Set(botChannels);
    // ONE CAP for every read here, channels, threads and thread pages: the 40.
    // Every named channel gets its one read before any thread gets a second.
    let used = 0;
    let started = 0;
    const slots = Math.min(wanted.length, MAX_CHATS);
    const takeChannel = () => (started < slots ? (started++, used++, true) : false);
    const take = () => (used + (slots - started) < MAX_CHATS ? (used++, true) : false);
    let threadsLeft = MAX_THREADS;
    let threadsSkipped = 0;
    let unread = 0;
    const asYou = new Map(); // label: app posts under your name, left out where bots are off
    await pool(wanted, 5, async (c) => {
      if (!takeChannel()) { unread++; return; }
      const label = `#${c.name ?? c.id}`;
      const botsIn = bots.has(c.id) || bots.has(String(c.name ?? '').toLowerCase());
      const counts = (m) => fromPerson(m) || (botsIn && !!m.bot_id && (!m.subtype || m.subtype === 'bot_message'));
      // Someone else's post. In a bot channel an app post counts even when it
      // carries your name: only a post you typed (byMe) is yours.
      const notMine = (m) => !byMe(m) && (m.user !== me || (botsIn && !!m.bot_id));
      try {
        const page = await call('conversations.history', { channel: c.id, oldest: String(since), limit: '50' }, ctx);
        const { messages } = page;
        if (!Array.isArray(messages)) throw new SourceError('Slack sent an answer that could not be read.');
        for (const m of messages) seen.add(`${c.id}:${m.ts}`);
        // A bot post that mentions you counts, even where bots are off.
        const heard = (m) => counts(m) || (!!m.bot_id && mentionsMeIn(m));
        const top = messages.filter((m) => heard(m) || byMe(m)).sort((a, b) => Number(b.ts) - Number(a.ts));
        const myLast = Math.max(0, ...top.filter(byMe).map((m) => Number(m.ts)));
        // A post you answered in its thread is not waiting. A newer reply
        // than yours there is found by the thread read below.
        // In a bot channel an app replying under your name also puts you in
        // reply_users, so there the thread read below decides instead.
        const waiting = top.filter((m) => notMine(m) && Number(m.ts) > myLast && (botsIn || !m.reply_users?.includes(me)));
        if (!botsIn) {
          const left = messages.filter((m) => m.user === me && !!m.bot_id && Number(m.ts) > myLast).length;
          if (left) asYou.set(label, left);
        }
        if (page.has_more && !myLast) notes.push(`${label} has more than 50 posts in the last ${DAYS} days and only the newest 50 were read, so a post or mention further back is not on this board.`);

        // Threads you are part of, or that mention you, with replies newer than yours.
        const threads = messages.filter((m) => Number(m.reply_count) > 0 && Number(m.latest_reply) > since && (m.user === me || mentionsMeIn(m) || m.reply_users?.includes(me)));
        for (const t of threads) {
          if (threadsLeft <= 0 || !take()) { threadsSkipped++; continue; }
          threadsLeft--;
          // Slack sends a thread oldest first, so the newest replies are on
          // the LAST page. Read on while the cap allows, and say so if not.
          const replies = [];
          let next = '';
          let pages = 0;
          let short = false;
          try {
            for (;;) {
              const body = await call('conversations.replies', { channel: c.id, ts: t.ts, oldest: String(since), limit: '50', ...(next && { cursor: next }) }, ctx);
              if (!Array.isArray(body.messages)) throw new SourceError('Slack sent an answer that could not be read.');
              replies.push(...body.messages);
              pages++;
              next = body.has_more ? body.response_metadata?.next_cursor ?? '' : '';
              if (!body.has_more) break;
              if (!next || pages >= MAX_THREAD_PAGES || !take()) { short = true; break; }
            }
          } catch (e) {
            if (e.refused) throw e;
            notes.push(`A thread in ${label} could not be read${e instanceof SourceError ? `: ${e.message}` : '.'} A reply waiting there is not on this board.`);
            continue;
          }
          if (short) notes.push(`A thread in ${label} has more replies than were read, so the newest ones are not on this board. Open it in Slack.`);
          for (const m of replies) seen.add(`${c.id}:${m.ts}`);
          const said = replies.filter((m) => m.ts !== t.ts && (heard(m) || byMe(m))).sort((a, b) => Number(b.ts) - Number(a.ts));
          const mine = Math.max(0, ...said.filter(byMe).map((m) => Number(m.ts)), byMe(t) ? Number(t.ts) : 0);
          waiting.push(...said.filter((m) => notMine(m) && Number(m.ts) > mine));
          // You answered in the thread after the post itself.
          const at0 = waiting.indexOf(t);
          if (botsIn && at0 >= 0 && mine > Number(t.ts)) waiting.splice(at0, 1);
        }
        if (!waiting.length) return;
        // A mention of you leads, then the newest.
        waiting.sort((a, b) => Number(mentionsMeIn(b)) - Number(mentionsMeIn(a)) || Number(b.ts) - Number(a.ts));
        const lead = waiting[0];
        const comments = [];
        for (const [i, m] of waiting.slice(0, 3).entries()) {
          const text = readable(postText(m), me).slice(0, i ? 600 : 1500) || (m.files ? 'Sent a file.' : 'Posted with no text we can read. Open it in Slack.');
          const from = m.bot_id && (!m.user || m.user === me) ? m.bot_profile?.name || m.username || (m.user ? 'An app, as you' : 'A bot') : await nameOf(m.user);
          comments.push({ from, mine: false, at: at(m.ts), text });
        }
        const newest = Math.max(...waiting.map((m) => Number(m.ts)));
        tasks.push(
          message(`slack-${c.id}`, {
            name: mentionsMeIn(lead) ? `${comments[0].from} mentioned you in ${label}` : `New in ${label}, from ${comments[0].from}`,
            from: comments[0].from,
            place: `Slack ${label}`,
            updated: at(newest),
            url: linkTo(c.id, lead.thread_ts ?? lead.ts),
            comments,
          }),
        );
      } catch (e) {
        if (e.refused) throw e;
        notes.push(`Slack channel ${label} could not be read${e instanceof SourceError ? `: ${e.message}` : '.'} A message waiting there is not on this board.`);
      }
    });
    if (asYou.size) {
      const n = [...asYou.values()].reduce((a, b) => a + b, 0);
      const where = [...asYou.keys()].sort().join(', ');
      notes.push(`${n} ${n === 1 ? 'post' : 'posts'} in ${where} came from an app posting under your name, so ${n === 1 ? 'it is' : 'they are'} not on this board. To count them, add ${asYou.size === 1 ? 'that channel' : 'those channels'} to SLACK_BOT_CHANNELS.`);
    }
    if (unread) notes.push(`${wanted.length - unread} of your ${wanted.length} named Slack channels were read, inside the limit of ${MAX_CHATS} reads. The rest are not on this board.`);
    if (threadsSkipped) notes.push(`${threadsSkipped} Slack ${threadsSkipped === 1 ? 'thread' : 'threads'} in your named channels were not read, past the limit of ${MAX_THREADS} threads or ${MAX_CHATS} reads. A reply waiting there is not on this board.`);
    return used;
  }

  // Mentions of you in public channels, unless you have written there since.
  async function readMentions() {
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
      .filter((m) => !m.is_author_bot && m.author_user_id !== me && mentionsMe(m.content) && !answered(m) && !seen.has(`${m.channel_id}:${m.message_ts}`))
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
