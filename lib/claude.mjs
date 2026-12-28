// Sorts tasks and writes drafts with your own Claude key. Claude can only
// return text. It has no tools and cannot reach your apps.

import { readFileSync } from 'node:fs';
import { LANE_IDS } from '../public/lanes.js';
import { pool } from './util.mjs';

const prompt = (name) => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8');
const SORT = prompt('sort');
const DRAFT = prompt('draft');
const BATCH = 25;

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

const iso = (v) => (v == null ? null : new Date(v).toISOString().slice(0, 10));

function forClaude(t) {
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

export async function makeClient(apiKey) {
  let Anthropic;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    throw new Error('The Claude package is not installed. Run "npm install", then start again.');
  }
  // Set the address and sign-in here, so nothing else on this computer can change them.
  return new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com', timeout: 120_000, maxRetries: 1 });
}

export function plainError(e) {
  if (e?.status === 401) return 'Claude refused the key. Check ANTHROPIC_API_KEY in your .env file.';
  if (e?.status === 404) return 'Claude does not know that model. Check DAILY_TRIAGE_MODEL in your .env file.';
  if (e?.status === 429) return 'Claude says too many requests. Wait a minute, then refresh.';
  if (e?.status === 400 && /credit balance/i.test(e?.message ?? '')) return 'Your Claude account is out of credit.';
  if (e?.status) return `Claude answered with an error (${e.status}).`;
  if (/not installed/.test(e?.message ?? '')) return e.message;
  return 'Could not get an answer from Claude.';
}

// Returns { verdicts: Map(id -> verdict), error: string }. Tasks Claude missed
// are simply absent, and the caller sorts those by plain rules. together is how
// many share a request. With 1, no task can influence another.
export async function sortWithClaude(tasks, { client, model, now, together = BATCH }) {
  const verdicts = new Map();
  let error = '';
  const batches = [];
  for (let i = 0; i < tasks.length; i += together) batches.push(tasks.slice(i, i + together));

  await pool(batches, 5, async (batch) => {
    try {
      const res = await client.messages.create({
        model,
        max_tokens: 16_000,
        system: SORT,
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        messages: [{ role: 'user', content: JSON.stringify({ today: iso(now), tasks: batch.map(forClaude) }) }],
      });
      if (res.stop_reason !== 'end_turn') throw new Error('unfinished');
      const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
      const known = new Set(batch.map((t) => t.id));
      for (const v of JSON.parse(text).tasks) {
        if (!known.has(v.id) || !LANE_IDS.includes(v.lane)) continue;
        verdicts.set(v.id, {
          lane: v.lane,
          importance: [1, 2, 3].includes(v.importance) ? v.importance : 2,
          why: String(v.why ?? '').slice(0, 240),
          by: 'claude',
        });
      }
    } catch (e) {
      error ||= plainError(e);
    }
  });
  return { verdicts, error };
}

// One draft, from one task. The request holds that task and nothing else, so
// no other task can end up in the message or change it.
export async function draftWithClaude(task, lane, { client, model, now }) {
  const res = await client.messages.create({
    model,
    max_tokens: 16_000,
    system: DRAFT,
    output_config: { effort: 'low' },
    messages: [{ role: 'user', content: JSON.stringify({ today: iso(now), lane, task: forClaude(task) }) }],
  });
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  if (res.stop_reason !== 'end_turn' || !text) throw new Error('unfinished');
  return text.slice(0, 3000);
}
