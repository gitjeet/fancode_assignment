
const snap = (sequence, status, innings, runs, wickets, overs, revision = 1) =>
  ({ sequence, revision, status, innings, runs, wickets, overs });
const ball = (ballId, sequence, over, b, text, revision = 1) =>
  ({ ballId, sequence, revision, innings: 1, over, ball: b, text });

export function workedScenario(providerMatchId = 'a-match-1001') {
  const e = (deliveryId, t, snapshot, commentary) => ({
    provider: 'provider-a', deliveryId, occurredAt: `2026-10-22T14:0${t}:00.000Z`,
    providerMatchId, snapshot, commentary,
  });
  const d2 = e('d2', 2, snap(2, 'live', 1, 4, 1, '0.5'), ball('b2', 2, 0, 5, 'out'));
  return [
    e('d1', 1, snap(1, 'live', 1, 4, 0, '0.4'), ball('b1', 1, 0, 4, 'four')),                       // 1 ordered
    d2,                                                                                             // 2 ordered
    d2,                                                                                             // 3 retry: same deliveryId
    e('d4', 4, snap(4, 'live', 1, 10, 1, '1.1'), ball('b4', 4, 1, 1, 'six')),                       // 4 b4 before b3
    e('d3', 3, snap(3, 'live', 1, 8, 1, '1.0'), ball('b3', 3, 1, 0, 'two runs')),                   // 5 delayed older snapshot
    e('d5', 5, snap(4, 'live', 1, 10, 1, '1.1'), ball('b2', 2, 0, 5, 'out, review stays out', 2)),  // 6 correction
  ];
}

export async function playScenario(webhookUrl, providerMatchId, fetchFn = fetch) {
  const results = [];
  for (const event of workedScenario(providerMatchId)) {
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(event),
    });
    results.push({ httpStatus: res.status, ...(await res.json()) });
  }
  return results;
}
