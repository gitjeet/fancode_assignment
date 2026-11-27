
const BASE_SCORE = {
  sequence: 15, revision: 1, status: 'live', innings: 1, runs: 98, wickets: 2, overs: '12.4',
  asOf: '2026-10-22T14:03:11.000Z',
};
const NEWER_SCORE = {
  sequence: 16, revision: 1, status: 'live', innings: 1, runs: 104, wickets: 2, overs: '13.0',
  asOf: '2026-10-22T14:04:00.000Z',
};

const STALE_SCORE = {
  sequence: 10, revision: 1, status: 'live', innings: 1, runs: 80, wickets: 1, overs: '10.0',
  asOf: '2026-10-22T14:09:00.000Z',
};
const BASE_ITEMS = [{
  ballId: 'inn1-12.4', sequence: 76, revision: 1, innings: 1, over: 12, ball: 4,
  text: 'Full and straight, driven to long-on for four.', occurredAt: '2026-10-22T14:03:11.000Z',
}];
const NEW_ITEM = {
  ballId: 'inn1-13.0', sequence: 77, revision: 1, innings: 1, over: 13, ball: 0,
  text: 'Pushed into the gap for a single.', occurredAt: '2026-10-22T14:04:00.000Z',
};

export const SCENARIOS = ['initial', 'unchanged', 'newer_score', 'new_ball', 'stale', 'error_503'];

export function createMockB(providerMatchId = 'b-match-1001') {
  let score = { ...BASE_SCORE };
  let items = [...BASE_ITEMS];
  let mode = 'normal'; // normal | stale | error
  let scenario = 'initial';

  return {
    get scenario() { return scenario; },
    setScenario(name) {
      if (!SCENARIOS.includes(name)) return false;
      scenario = name;
      switch (name) {
        case 'initial': score = { ...BASE_SCORE }; items = [...BASE_ITEMS]; mode = 'normal'; break;
        case 'unchanged': mode = 'normal'; break;
        case 'newer_score': score = { ...NEWER_SCORE }; mode = 'normal'; break;
        case 'new_ball': if (!items.some((i) => i.ballId === NEW_ITEM.ballId)) items = [...items, NEW_ITEM]; mode = 'normal'; break;
        case 'stale': mode = 'stale'; break;
        case 'error_503': mode = 'error'; break;
      }
      return true;
    },
    score(id) {
      if (id !== providerMatchId) return { status: 404, body: { error: 'unknown match' } };
      if (mode === 'error') return { status: 503, body: { error: 'temporarily unavailable' } };
      const snapshot = mode === 'stale' ? STALE_SCORE : score;
      return { status: 200, body: { provider: 'provider-b', providerMatchId, snapshot } };
    },
    commentary(id) {
      if (id !== providerMatchId) return { status: 404, body: { error: 'unknown match' } };
      if (mode === 'error') return { status: 503, body: { error: 'temporarily unavailable' } };
      return { status: 200, body: { provider: 'provider-b', providerMatchId, items } };
    },
  };
}
