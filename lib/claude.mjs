// Claude, with your own key.

const SLOWEST = 120_000;

class TooSlow extends Error {
  stop = true; // the refresh is out of time, so do not start another request
}

async function makeClient(apiKey) {
  let Anthropic;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    throw new Error('The Claude package is not installed. Run "npm install", then start again.');
  }
  // Set the address and sign-in here, so nothing else on this computer can change them.
  return new Anthropic({ apiKey, authToken: null, baseURL: 'https://api.anthropic.com', timeout: SLOWEST, maxRetries: 1 });
}

function explain(e) {
  if (e instanceof TooSlow) return 'Claude was too slow. What it finished is kept, and Refresh carries on from there.';
  if (e?.status === 401) return 'Claude refused the key. Check ANTHROPIC_API_KEY in your .env file.';
  if (e?.status === 404) return 'Claude does not know that model. Check DAILY_TRIAGE_MODEL in your .env file.';
  if (e?.status === 429) return 'Claude says too many requests. Wait a minute, then refresh.';
  if (e?.status === 400 && /credit balance/i.test(e?.message ?? '')) return 'Your Claude account is out of credit.';
  if (e?.status) return `Claude answered with an error (${e.status}).`;
  if (/not installed/.test(e?.message ?? '')) return e.message;
  return 'Could not get an answer from Claude.';
}

export function claude({ key, model, client = null }) {
  const ai = {
    name: 'Claude',
    model,
    answered: false,
    place: 'Anthropic',
    batch: 25,
    maxBytes: Infinity,
    parallel: 5,
    explain,
    async ask({ system, user, schema, signal = AbortSignal.timeout(SLOWEST) }) {
      client ??= await makeClient(key);
      const request = {
        model,
        max_tokens: 16_000,
        system,
        output_config: { effort: 'low', ...(schema && { format: { type: 'json_schema', schema } }) },
        messages: [{ role: 'user', content: user }],
      };
      let res;
      try {
        res = await client.messages.create(request, { signal });
      } catch (e) {
        throw signal.aborted ? new TooSlow() : e;
      }
      ai.answered = true;
      if (res.stop_reason !== 'end_turn') throw new Error('unfinished');
      return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    },
  };
  return ai;
}
