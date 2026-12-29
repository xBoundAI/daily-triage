// Daily Triage. Serves the board to this computer only.
//
//   npm start      your ClickUp if .env has a token, otherwise the sample
//   npm run demo   always the sample
//
// Add --no-open to stop it opening your browser.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import { createLiveBoard, PlainError } from './lib/board.mjs';
import { channelList } from './lib/slack.mjs';
import { fileStore } from './lib/store.mjs';
import { limit } from './lib/util.mjs';

const HOST = '127.0.0.1';
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/clicks.js': ['clicks.js', 'text/javascript; charset=utf-8'],
  '/day.js': ['day.js', 'text/javascript; charset=utf-8'],
  '/lanes.js': ['lanes.js', 'text/javascript; charset=utf-8'],
  '/logo.svg': ['logo.svg', 'image/svg+xml'],
  '/icon.svg': ['icon.svg', 'image/svg+xml'],
  '/fonts/archivo.woff2': ['fonts/archivo.woff2', 'font/woff2'],
  '/fonts/inter.woff2': ['fonts/inter.woff2', 'font/woff2'],
  '/sample.js': ['sample.js', 'text/javascript; charset=utf-8'],
};

const HEADERS = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cache-Control': 'no-store',
};

async function readJson(req) {
  let body = '';
  for await (const part of req) {
    body += part;
    if (body.length > 2000) throw new PlainError('That request was too long.');
  }
  try {
    const { id, action, until } = JSON.parse(body);
    return { id: String(id), action, until };
  } catch {
    throw new PlainError('That request could not be read.');
  }
}

// board is null when showing the sample. The page then needs nothing from here.
export function createApp({ board = null } = {}) {
  const api = {
    'GET /api/board': () => board.read(),
    'POST /api/act': async (req) => board.act(await readJson(req)), // Done and Undo can change one task's status
    'POST /api/draft': async (req) => board.draft(await readJson(req)), // sends one task to your AI
  };
  return createServer(async (req, res) => {
    const send = (code, type, body) => res.writeHead(code, { ...HEADERS, 'Content-Type': type }).end(req.method === 'HEAD' ? undefined : body);
    const json = (code, value) => send(code, 'application/json; charset=utf-8', JSON.stringify(value));

    // Only answer this computer's own pages. Without these two checks, another
    // website open in your browser could try to read your tasks or spend your key.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(host)) return json(403, { error: 'This board only answers on localhost.' });

    const path = req.url.split('?')[0];
    if (path.startsWith('/api/')) {
      // The page sends this header. A browser will not let another site add it.
      // Browsers also say where a request came from, so check that too.
      const { origin, 'sec-fetch-site': site } = req.headers;
      if (origin && origin !== `http://${req.headers.host}`) return json(403, { error: 'Use the board itself.' });
      if (site && site !== 'same-origin') return json(403, { error: 'Use the board itself.' });
      if (req.headers['x-daily-triage'] !== '1') return json(403, { error: 'Use the board itself.' });
      const run = api[`${req.method} ${path}`];
      if (!run) return json(405, { error: 'Daily Triage does not do that.' });
      if (!board) return json(404, { error: 'Showing the sample board.' });
      try {
        return json(200, await run(req));
      } catch (e) {
        if (e instanceof PlainError) return json(400, { error: e.message });
        return json(500, { error: 'Something went wrong inside Daily Triage.' });
      }
    }
    if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: 'Read only.' });
    const file = FILES[path];
    if (!file) return send(404, 'text/plain; charset=utf-8', 'Not found');
    let body = readFileSync(new URL(`./public/${file[0]}`, import.meta.url));
    if (path === '/' && board) body = body.toString().replace('name="daily-triage-mode" content="sample"', 'name="daily-triage-mode" content="live"');
    send(200, file[1], body);
  });
}

function openBrowser(url) {
  const [cmd, args] =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

function main() {
  // Everything but PORT comes only from the .env file. A key set elsewhere on
  // this computer is never picked up, so nothing goes to an AI unless you set one in .env.
  const file = new URL('./.env', import.meta.url);
  const hasFile = existsSync(file);
  const settings = hasFile ? parseEnv(readFileSync(file, 'utf8')) : {};
  const env = (name) => (settings[name] ?? '').trim();
  const sample = process.argv.includes('--sample');
  const clickup = sample ? '' : env('CLICKUP_TOKEN');
  const slack = sample ? '' : env('SLACK_TOKEN');
  const board = clickup || slack
    ? createLiveBoard({
        clickupToken: clickup,
        slackToken: slack,
        slackMentions: /^(yes|true|1)$/i.test(env('DAILY_TRIAGE_SLACK_MENTIONS')),
        slackChannels: channelList(env('SLACK_CHANNELS')),
        slackBotChannels: channelList(env('SLACK_BOT_CHANNELS')),
        workspaceId: env('CLICKUP_WORKSPACE_ID'),
        claudeKey: env('ANTHROPIC_API_KEY'),
        model: env('DAILY_TRIAGE_MODEL') || 'claude-opus-5-6',
        ownAi: { url: env('AI_URL'), key: env('AI_KEY'), model: env('AI_MODEL') },
        maxAiTasks: limit(env('DAILY_TRIAGE_MAX_AI_TASKS'), 100),
        maxAiMessages: limit(env('DAILY_TRIAGE_MAX_AI_MESSAGES'), 20),
        doneCloses: env('DAILY_TRIAGE_DONE').toLowerCase() !== 'board',
        rate: Math.max(0, Number(env('DAILY_TRIAGE_HOURLY_RATE').replace('$', '')) || 0),
        store: fileStore(fileURLToPath(new URL('./.data/daily-triage.json', import.meta.url))),
      })
    : null;

  let port = Number(process.env.PORT || env('PORT')) || 4545;
  const lastPort = port + 10;
  const server = createApp({ board });
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE' && port < lastPort) return server.listen(++port, HOST);
    console.error(`Daily Triage could not start: ${e.message}`);
    process.exit(1);
  });
  server.on('listening', () => {
    const url = `http://localhost:${port}`;
    console.log(`\n  Daily Triage is running at ${url}`);
    if (slack) console.log('  Showing your Slack messages. It only reads them.');
    if (clickup && env('DAILY_TRIAGE_DONE').toLowerCase() === 'board') console.log('  Showing your ClickUp. Done clears a card here only.');
    else if (clickup) console.log('  Showing your ClickUp. Done closes the task there.');
    else if (slack) {
      // Nothing more to say.
    } else if (sample) console.log('  Showing the sample board.');
    else if (hasFile) console.log('  Showing the sample board. Found .env, but CLICKUP_TOKEN and SLACK_TOKEN are empty.');
    else console.log('  Showing the sample board. To see your own work, follow "See your own work" in README.md.');
    console.log('  Press Ctrl+C to stop.\n');
    if (!process.argv.includes('--no-open')) openBrowser(url);
  });
  server.listen(port, HOST);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
