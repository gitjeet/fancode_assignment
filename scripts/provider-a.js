import { playScenario } from '../src/mocks/providerA.js';

const args = process.argv.slice(2);
const opt = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };

const url = opt('url', process.env.WEBHOOK_URL ?? 'http://127.0.0.1:8080/api/webhooks/provider-a');
const match = opt('match', 'a-match-1001');
const results = await playScenario(url, match);
for (const r of results) console.log(JSON.stringify(r));
