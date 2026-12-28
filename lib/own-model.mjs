// Any model that takes OpenAI-format requests, at the web address you set. The
// key and your cards go to that address and nowhere else from here.

import { looksLikeKey } from './util.mjs';

const HERE = ['localhost', '127.0.0.1', '[::1]'];
const SLOWEST = 120_000;

// What goes wrong, in words that are safe to show. Nothing the service wrote
// is ever repeated, because it could hold the key. stop means the next request
// would fail the same way.
class ModelError extends Error {
  constructor(message, stop = false) {
    super(message);
    this.stop = stop;
  }
}

export function ownModel({ url, key, model, fetchImpl = fetch }) {
  if (!url) return { problem: 'AI_URL is blank in your .env file. Put the web address of your model there.' };
  if (!model) return { problem: 'AI_MODEL is blank in your .env file. Put the name of your model there.' };
  let base;
  try {
    base = new URL(url);
  } catch {
    return { problem: 'AI_URL in your .env file is not a web address. It should look like https://api.openai.com/v1.' };
  }
  if (base.username || base.password || base.search || base.hash) return { problem: 'AI_URL in your .env file has more than an address in it. Put the key in AI_KEY, and leave out anything after a ? or #.' };
  const here = HERE.includes(base.hostname);
  if (base.protocol !== 'https:' && !(here && base.protocol === 'http:')) return { problem: 'AI_URL in your .env file must start with https. Only a model on this computer can use http, because http can be read on the way.' };
  if (looksLikeKey(model)) return { problem: 'AI_MODEL in your .env file looks like a key, not a model name. Put the key in AI_KEY.' };
  if (!here && (!base.hostname.includes('.') || looksLikeKey(base.hostname))) return { problem: 'AI_URL in your .env file does not have a full address in it. It should look like https://api.openai.com/v1. A key goes in AI_KEY.' };
  if (!key && !here) return { problem: 'AI_KEY is blank in your .env file. Only a model on this computer works without a key.' };
  if (/[^\x21-\x7e]/.test(key)) return { problem: 'AI_KEY in your .env file has a space or an unusual character in it. Copy the key again.' };
  if (key.length >= 20 && (model.includes(key) || base.href.includes(key))) return { problem: 'Your AI key is also in AI_URL or AI_MODEL in your .env file. Put it in AI_KEY only.' };

  const address = `${base.origin}${base.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}/chat/completions`;
  const who = base.host;

  // Services differ in how they are asked for JSON. Start with the strictest
  // way, and step down when one is refused.
  const ways = [
    (schema) => ({ type: 'json_schema', json_schema: { name: 'sorted_tasks', strict: true, schema } }),
    () => ({ type: 'json_object' }),
    () => undefined,
  ];
  let way = 0;

  async function post(body, signal) {
    let res;
    try {
      res = await fetchImpl(address, {
        method: 'POST',
        redirect: 'error', // the key and your cards never follow a redirect
        headers: { 'Content-Type': 'application/json', ...(key && { Authorization: `Bearer ${key}` }) },
        body: JSON.stringify(body),
        signal,
      });
      if (res.ok) return { data: await res.json() };
    } catch (e) {
      if (signal.aborted) throw new ModelError(`${who} was too slow. What it finished is kept, and Refresh carries on from there.`, true);
      if (res) throw new ModelError(`${who} sent an answer that could not be read.`);
      throw new ModelError(here ? `No answer from ${who}. Check that your model is running.` : `No answer from ${who}. Check AI_URL in your .env file, and your connection.`, true);
    }
    res.body?.cancel().catch(() => {});
    return { status: res.status };
  }

  function refused(status) {
    if (status === 401 || status === 403) return new ModelError(`${who} refused the key. Check AI_KEY in your .env file.`, true);
    if (status === 402) return new ModelError(`${who} says your account is out of credit.`, true);
    if (status === 404) return new ModelError(`${who} does not know that address or model. Check AI_URL and AI_MODEL in your .env file.`, true);
    if (status === 429) return new ModelError(`${who} says too many requests, or that you are out of credit. Wait a minute, then refresh.`, true);
    return new ModelError(`${who} answered with an error (${status}).`, status < 500);
  }

  async function ask({ system, user, schema, signal }) {
    const limit = signal ?? AbortSignal.timeout(SLOWEST);
    const messages = [
      { role: 'system', content: schema ? `${system}\n${SHAPE}` : system },
      { role: 'user', content: user },
    ];
    for (let i = schema ? way : ways.length - 1; ; i++) {
      const format = schema && ways[i](schema);
      const { data, status } = await post({ model, messages, stream: false, ...(format && { response_format: format }) }, limit);
      if ((status === 400 || status === 422) && i < ways.length - 1) continue;
      if (status) throw refused(status);
      ai.answered = true;
      if (schema) way = Math.max(way, i);
      const text = answer(data);
      return schema ? onlyJson(text) : text;
    }
  }

  function answer(data) {
    const choice = data?.choices?.[0];
    const said = choice?.message;
    if (said?.refusal || choice?.finish_reason === 'content_filter') throw new ModelError('Your AI model declined to answer.');
    if (!['stop', 'end_turn'].includes(choice?.finish_reason)) throw new ModelError("Your AI model's answer was cut off, so it was not used.");
    const text = Array.isArray(said?.content) ? said.content.filter((p) => p?.type === 'text').map((p) => p.text).join('') : said?.content;
    // Some models write out their thinking first.
    const plain = typeof text === 'string' ? text.replace(/^\s*<think>[\s\S]*?<\/think>/, '').trim() : '';
    if (!plain) throw new ModelError('Your AI model sent an empty answer.');
    return plain;
  }

  const ai = {
    name: 'Your AI model',
    model,
    answered: false,
    place: here ? `${who}, on this computer` : who,
    // A model at home often holds little text, and quietly drops the rest.
    batch: here ? 5 : 25,
    maxBytes: here ? 8_000 : 60_000,
    parallel: here ? 1 : 5,
    ask,
    explain: (e) => (e instanceof ModelError ? e.message : 'Your AI model sent an answer that could not be used.'),
  };
  return { ai };
}

const SHAPE = 'Return only JSON, with every task once, in this shape: {"tasks":[{"id":"the id","lane":"do","importance":2,"why":"One plain sentence."}]}';

// The JSON in an answer, without a code fence or a sentence around it.
function onlyJson(text) {
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  try {
    if (Array.isArray(JSON.parse(json).tasks)) return json;
  } catch {
    // Said below.
  }
  throw new ModelError('Your AI model did not answer in the form the board needs.');
}
