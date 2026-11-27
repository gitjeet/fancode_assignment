import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.js';

export function tempDbPath() {
  const dir = mkdtempSync(join(tmpdir(), 'fancode-'));
  return { path: join(dir, 'test.db'), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}


export async function startApp(dbPath, extra = {}) {
  const app = createApp({ dbPath, port: 0, pollIntervalMs: 0, ...extra });
  await app.listen();
  return app;
}

export async function call(app, method, path, body) {
  const res = await fetch(app.baseUrl() + path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

export const snap = (sequence, revision, runs, wickets, overs, status = 'live') =>
  ({ sequence, revision, status, innings: 1, runs, wickets, overs });
export const ball = (ballId, sequence, text, revision = 1) =>
  ({ ballId, sequence, revision, innings: 1, over: 0, ball: sequence, text });
export const evt = (deliveryId, snapshot, commentary, provider = 'provider-a', providerMatchId = 'a-match-1001') =>
  ({ provider, deliveryId, occurredAt: '2026-10-22T14:00:00.000Z', providerMatchId, snapshot, commentary });
