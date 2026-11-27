import http from 'node:http';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { Store } from './store.js';
import { NotFoundError, ValidationError } from './validate.js';
import { createMockB, SCENARIOS } from './mocks/providerB.js';
import { playScenario } from './mocks/providerA.js';
import { pollOnce, startPollLoop } from './poller.js';

const MAX_BODY = 1024 * 1024;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new ValidationError('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null')); }
      catch { reject(new ValidationError('body is not valid JSON')); }
    });
    req.on('error', reject);
  });
}

export function createApp(overrides = {}) {
  const config = { ...loadConfig(), ...overrides };
  const db = openDb(config.dbPath);
  const store = new Store(db, config);
  store.seedMatches();
  const mockB = createMockB();
  let port = null;
  let stopLoop = null;

  const baseUrl = () => `http://127.0.0.1:${port}`;
  const send = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  async function pollProviderB(providerMatchId) {
    return pollOnce({ store, baseUrl: config.providerBBaseUrl ?? baseUrl(), providerMatchId });
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const m = req.method;
    let g;

    if (m === 'GET' && path === '/health') return send(res, 200, { status: 'ok' });

    
    if (m === 'POST' && path === '/api/webhooks/provider-a') {
      const result = store.ingestPush(await readJson(req), 'provider-a');
      return send(res, 200, result);
    }

    if (m === 'GET' && path === '/matches') return send(res, 200, store.listMatches());
    if (m === 'GET' && (g = path.match(/^\/matches\/([^/]+)(\/score|\/commentary)?$/))) {
      const id = decodeURIComponent(g[1]);
      if (!store.matchExists(id)) throw new NotFoundError(`unknown match "${id}"`);
      if (g[2] === '/commentary') return send(res, 200, store.getCommentary(id));
      const { status, score } = store.getMatch(id);
      if (g[2] === '/score') {
        return send(res, 200, score ?? {
          status, innings: null, runs: null, wickets: null, overs: null, scoreFormatted: null, provider: null,
        });
      }
      return send(res, 200, { id, status, score });
    }

    if (m === 'GET' && (g = path.match(/^\/provider\/matches\/([^/]+)\/(score|commentary)$/))) {
      const r = mockB[g[2]](decodeURIComponent(g[1]));
      return send(res, r.status, r.body);
    }

    if (m === 'POST' && path === '/mock/provider-a/play') {
      const pid = url.searchParams.get('matchId') ?? 'a-match-1001';
      const target = config.webhookUrl ?? `${baseUrl()}/api/webhooks/provider-a`;
      return send(res, 200, await playScenario(target, pid));
    }
    if (m === 'POST' && (g = path.match(/^\/mock\/provider-b\/scenario\/([^/]+)$/))) {
      if (!mockB.setScenario(g[1])) {
        return send(res, 404, { error: `unknown scenario; use one of ${SCENARIOS.join(', ')}` });
      }
      return send(res, 200, { scenario: mockB.scenario });
    }
    if (m === 'POST' && path === '/mock/provider-b/poll') {
      return send(res, 200, await pollProviderB(url.searchParams.get('matchId') ?? 'b-match-1001'));
    }

    return send(res, 404, { error: 'not found' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (err) {
      if (err instanceof ValidationError) return send(res, 400, { error: err.message, status: 400 });
      if (err instanceof NotFoundError) return send(res, 404, { error: err.message, status: 404 });
      console.error(err);
      send(res, 500, { error: 'internal error', status: 500 });
    }
  });

  return {
    server, store, db, config, baseUrl, pollProviderB,
    async listen() {
      await new Promise((resolve) => server.listen(config.port, config.host, resolve));
      port = server.address().port;
      if (config.pollIntervalMs > 0) {
        const ids = config.matches.map((x) => x.providerMatchIds['provider-b']).filter(Boolean);
        stopLoop = startPollLoop({
          intervalMs: config.pollIntervalMs,
          run: () => Promise.all(ids.map(pollProviderB)),
          onError: (e) => console.error('poll cycle failed:', e.message),
        });
      }
      return port;
    },
    async close() {
      stopLoop?.();
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
      db.close();
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const app = createApp();
  const port = await app.listen();
  console.log(`aggregator listening on http://${app.config.host}:${port} (db: ${app.config.dbPath})`);
  const stop = async () => { await app.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
