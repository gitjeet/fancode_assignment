
async function getJson(fetchFn, url, timeoutMs) {
  const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function pollOnce({
  store, baseUrl, providerMatchId, provider = 'provider-b', fetchFn = fetch, timeoutMs = 3000,
}) {
  const out = { provider, providerMatchId, score: null, commentary: null };
  const root = `${baseUrl}/provider/matches/${encodeURIComponent(providerMatchId)}`;

  try {
    const body = await getJson(fetchFn, `${root}/score`, timeoutMs);
    const { applied } = store.ingestPolledSnapshot(provider, providerMatchId, body.snapshot);
    out.score = { result: applied ? 'applied' : 'ignored' };
  } catch (err) {
    out.score = { result: 'error', error: err.message };
  }

  try {
    const body = await getJson(fetchFn, `${root}/commentary`, timeoutMs);
    const { applied, received } = store.ingestPolledCommentary(provider, providerMatchId, body.items);
    out.commentary = { result: 'ok', received, applied };
  } catch (err) {
    out.commentary = { result: 'error', error: err.message };
  }
  return out;
}

export function startPollLoop({ intervalMs, run, onError = () => {} }) {
  let running = false;
  const timer = setInterval(async () => {
    if (running) return; // never overlap cycles
    running = true;
    try { await run(); } catch (e) { onError(e); } finally { running = false; }
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
