import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, call, tempDbPath, snap, ball, evt } from './helpers.js';
import { pollOnce } from '../src/poller.js';
import { workedScenario } from '../src/mocks/providerA.js';

let app, tmp;
beforeEach(async () => { tmp = tempDbPath(); app = await startApp(tmp.path); });
afterEach(async () => { await app.close().catch(() => {}); tmp.cleanup(); });

const push = (e) => call(app, 'POST', '/api/webhooks/provider-a', e);
const score = () => call(app, 'GET', '/matches/match-1001/score').then((r) => r.body);
const comm = () => call(app, 'GET', '/matches/match-1001/commentary').then((r) => r.body);
const ids = async () => (await comm()).map((b) => b.ballId);
const poll = () => pollOnce({ store: app.store, baseUrl: app.baseUrl(), providerMatchId: 'b-match-1001' });
const scenarioB = (name) => call(app, 'POST', `/mock/provider-b/scenario/${name}`);

test('ordered ingestion', async () => {
  await push(evt('d1', snap(1, 1, 4, 0, '0.4'), ball('b1', 1, 'four')));
  await push(evt('d2', snap(2, 1, 4, 1, '0.5'), ball('b2', 2, 'out')));
  const s = await score();
  assert.deepEqual([s.runs, s.wickets, s.overs, s.provider], [4, 1, '0.5', 'provider-a']);
  assert.deepEqual(await ids(), ['b1', 'b2']);
});

test('duplicate push delivery leaves state unchanged', async () => {
  await push(evt('d1', snap(1, 1, 4, 0, '0.4'), ball('b1', 1, 'four')));
  const e2 = evt('d2', snap(2, 1, 4, 1, '0.5'), ball('b2', 2, 'out'));
  assert.equal((await push(e2)).body.status, 'accepted');
  const before = { score: await score(), commentary: await comm() };
  const again = await push(e2);
  assert.equal(again.status, 200);
  assert.equal(again.body.status, 'duplicate_ignored');
  assert.deepEqual({ score: await score(), commentary: await comm() }, before);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM commentary').get().n, 2);
});

test('older snapshot after a newer one loses, late ball still returned in sequence order', async () => {
  await push(evt('d1', snap(1, 1, 4, 0, '0.4'), ball('b1', 1, 'four')));
  await push(evt('d2', snap(2, 1, 4, 1, '0.5'), ball('b2', 2, 'out')));
  await push(evt('d4', snap(4, 1, 10, 1, '1.1'), ball('b4', 4, 'six')));
  const late = await push(evt('d3', snap(3, 1, 8, 1, '1.0'), ball('b3', 3, 'two runs')));
  assert.equal(late.body.snapshotApplied, false);
  assert.equal(late.body.commentaryApplied, true);
  assert.equal((await score()).runs, 10);
  assert.deepEqual(await ids(), ['b1', 'b2', 'b3', 'b4']);
});

test('commentary correction: higher revision replaces, equal/lower is ignored', async () => {
  await push(evt('d1', snap(1, 1, 4, 0, '0.4'), ball('b1', 1, 'original')));
  await push(evt('d2', undefined, ball('b1', 1, 'corrected', 2)));
  assert.equal((await comm())[0].text, 'corrected');
  await push(evt('d3', undefined, ball('b1', 1, 'equal revision', 2)));
  await push(evt('d4', undefined, ball('b1', 1, 'lower revision', 1)));
  const c = await comm();
  assert.equal(c.length, 1);
  assert.equal(c[0].text, 'corrected');
  assert.equal(c[0].revision, 2);
});

test('snapshot tuple rules: equal (4,1) ignored, correction (4,2) applied, (4,9) beaten by (5,1)', async () => {
  await push(evt('a', snap(4, 1, 10, 1, '1.1')));
  await push(evt('b', snap(4, 1, 99, 9, '9.9')));
  assert.equal((await score()).runs, 10);
  await push(evt('c', snap(4, 2, 11, 1, '1.1')));
  assert.equal((await score()).runs, 11);
  await push(evt('d', snap(3, 9, 1, 0, '0.1')));
  assert.equal((await score()).runs, 11);
  await push(evt('e', snap(5, 1, 12, 1, '1.2')));
  assert.equal((await score()).runs, 12);
});

test('worked example from the assignment, end to end through the generator', async () => {
  const results = [];
  for (const e of workedScenario('a-match-1001')) results.push((await push(e)).body.status);
  assert.deepEqual(results, ['accepted', 'accepted', 'duplicate_ignored', 'accepted', 'accepted', 'accepted']);
  const s = await score();
  assert.equal(`${s.runs}/${s.wickets} ${s.overs}`, '10/1 1.1');
  const c = await comm();
  assert.deepEqual(c.map((b) => b.ballId), ['b1', 'b2', 'b3', 'b4']);
  assert.equal(c[1].text, 'out, review stays out');
});

test('repeated identical polls create no duplicates', async () => {
  const first = await poll();
  assert.equal(first.score.result, 'applied');
  assert.equal(first.commentary.applied, 1);
  await scenarioB('unchanged');
  for (let i = 0; i < 3; i++) {
    const r = await poll();
    assert.equal(r.score.result, 'ignored');
    assert.equal(r.commentary.applied, 0);
  }
  assert.equal((await comm()).length, 1);
  assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM commentary').get().n, 1);
});

test('newer poll score and new ball are applied', async () => {
  await poll();
  await scenarioB('newer_score');
  assert.equal((await poll()).score.result, 'applied');
  await scenarioB('new_ball');
  assert.equal((await poll()).commentary.applied, 1);
  const row = app.store.q.snapshotRow.get('match-1001', 'provider-b');
  assert.equal(row.runs, 104);
  assert.equal(app.store.q.commentaryRows.all('match-1001', 'provider-b').length, 2);
});

test('stale poll (old tuple, fresh asOf) loses to the stored tuple', async () => {
  await poll();
  await scenarioB('newer_score');
  await poll();
  await scenarioB('stale');
  const r = await poll();
  assert.equal(r.score.result, 'ignored');
  const row = app.store.q.snapshotRow.get('match-1001', 'provider-b');
  assert.deepEqual([row.sequence, row.runs, row.overs], [16, 104, '13.0']);
});

test('provider error (503) leaves the last good state in place', async () => {
  const b = await startApp(tempDbPath().path, { primaryProvider: 'provider-b' });
  try {
    const p = () => pollOnce({ store: b.store, baseUrl: b.baseUrl(), providerMatchId: 'b-match-1001' });
    await p();
    const before = (await call(b, 'GET', '/matches/match-1001/score')).body;
    assert.equal(before.runs, 98);
    await call(b, 'POST', '/mock/provider-b/scenario/error_503');
    const r = await p();
    assert.equal(r.score.result, 'error');
    assert.equal(r.commentary.result, 'error');
    assert.deepEqual((await call(b, 'GET', '/matches/match-1001/score')).body, before);
    assert.equal((await call(b, 'GET', '/matches/match-1001/commentary')).body.length, 1);
  } finally { await b.close(); }
});

test('precedence: primary wins; sequences are never compared across providers', async () => {
  await poll();                                         // provider-b: sequence 15, 98/2
  await push(evt('d1', snap(3, 1, 8, 1, '1.0'), ball('b3', 3, 'a-ball'))); // provider-a: sequence 3 < 15
  const s = await score();
  assert.equal(s.provider, 'provider-a');
  assert.equal(s.runs, 8);
  assert.deepEqual(await ids(), ['b3']); // A's stream only, never interleaved with B's
});

test('fallback: with no primary data, the secondary provider is served', async () => {
  await poll();
  const s = await score();
  assert.equal(s.provider, 'provider-b');
  assert.equal(s.runs, 98);
});

test('restart against the same database keeps score, status and commentary', async () => {
  for (const e of workedScenario('a-match-1001')) await push(e);
  const before = { score: await score(), commentary: await comm() };
  await app.close();
  app = await startApp(tmp.path); // same file, fresh process state
  assert.deepEqual({ score: await score(), commentary: await comm() }, before);
  // idempotency also survives the restart
  const dup = await push(workedScenario('a-match-1001')[1]);
  assert.equal(dup.body.status, 'duplicate_ignored');
});

test('every permutation of arrival order converges to the same state', async () => {
  const events = [
    evt('d1', snap(1, 1, 4, 0, '0.4'), ball('b1', 1, 'one')),
    evt('d2', snap(2, 1, 4, 1, '0.5'), ball('b2', 2, 'two')),
    evt('d3', snap(3, 1, 8, 1, '1.0'), ball('b3', 3, 'three')),
    evt('d4', snap(3, 2, 9, 1, '1.0'), ball('b2', 2, 'two (corrected)', 2)),
  ];
  const orders = [[0, 1, 2, 3], [3, 2, 1, 0], [2, 0, 3, 1], [1, 3, 0, 2]];
  const finals = [];
  for (const order of orders) {
    const t = tempDbPath();
    const a = await startApp(t.path);
    await Promise.all(order.map((i) => call(a, 'POST', '/api/webhooks/provider-a', events[i])));
    finals.push(JSON.stringify([
      (await call(a, 'GET', '/matches/match-1001/score')).body,
      (await call(a, 'GET', '/matches/match-1001/commentary')).body.map((b) => [b.ballId, b.revision, b.text]),
    ].map((x) => JSON.parse(JSON.stringify(x, (k, v) => (k === 'occurredAt' ? undefined : v))))));
    await a.close(); t.cleanup();
  }
  assert.equal(new Set(finals).size, 1);
});

test('HTTP contract: validation, unknown ids, empty commentary', async () => {
  assert.equal((await push({ provider: 'provider-a', providerMatchId: 'a-match-1001', snapshot: snap(1, 1, 1, 0, '0.1') })).status, 400); // no deliveryId
  assert.equal((await push(evt('x', snap(1, 1, 1, 0, '0.1'), undefined, 'provider-a', 'nope'))).status, 404);
  assert.equal((await push(evt('x', { ...snap(1, 1, 1, 0, '0.1'), status: 'bogus' }))).status, 400);
  assert.equal((await push(evt('x'))).status, 400); // neither snapshot nor commentary
  // rejected messages are not marked processed, so a corrected resend with the same id works
  assert.equal((await push(evt('x', snap(1, 1, 1, 0, '0.1')))).body.status, 'accepted');
  assert.equal((await call(app, 'GET', '/matches/unknown')).status, 404);
  assert.equal((await call(app, 'GET', '/matches/unknown/commentary')).status, 404);
  const fresh = await startApp(tempDbPath().path);
  try {
    assert.deepEqual((await call(fresh, 'GET', '/matches/match-1001/commentary')).body, []);
    assert.equal((await call(fresh, 'GET', '/matches/match-1001/score')).body.status, 'scheduled');
    assert.equal((await call(fresh, 'GET', '/matches')).body[0].summaryScore, null);
  } finally { await fresh.close(); }
});
