# Live Sports Match Data Aggregator (Node.js)

Ingests one live cricket match from two providers and serves a single set of read APIs:

- **Provider A (push):** webhook events POSTed to the aggregator.
- **Provider B (poll):** the aggregator polls `GET /provider/matches/:id/score|commentary`.

Zero npm dependencies: Node's built-in `node:sqlite` (durable storage), `node:http`, `fetch` and `node:test`.

**Requires Node.js >= 22.13.** No `npm install` needed.

## Run

```bash
npm start      
npm test       
```

| Env var | Default | Meaning |
|---|---|---|
| `PORT` / `HOST` | `8080` / `127.0.0.1` | listen address |
| `DB_PATH` | `./data/fancode.db` | SQLite file (delete it to reset) |
| `PRIMARY_PROVIDER` | `provider-a` | precedence rule (see DESIGN.md) |
| `POLL_INTERVAL_MS` | `5000` | background poll of Provider B; `0` disables it |
| `PROVIDER_B_BASE_URL` | this process | where the poller calls |
| `WEBHOOK_URL` | this process | where `/mock/provider-a/play` posts |

Client match id `match-1001` maps (seed data in `src/config.js`) to `a-match-1001` and `b-match-1001`.

## Docker

```bash
docker compose up --build      
docker compose down
```

The image is `node:22-alpine` with no extra dependencies. The container listens on `0.0.0.0` so the port mapping works.

## Components

| Component | Where |
|---|---|
| Aggregator, read API, webhook | `src/server.js`, `src/store.js` |
| Provider A generator (deterministic) | `src/mocks/providerA.js`, `scripts/provider-a.js`, `POST /mock/provider-a/play` |
| Provider B mock (scenarios) | `src/mocks/providerB.js`, `GET /provider/matches/...`, `POST /mock/provider-b/scenario/:name` |
| Poller | `src/poller.js`, `POST /mock/provider-b/poll` |

Standalone generator against any aggregator:
`npm run provider-a -- --url http://127.0.0.1:8080/api/webhooks/provider-a --match a-match-1001`

## Try it (curl)

```bash

curl -X POST "localhost:8080/mock/provider-a/play?matchId=a-match-1001"

curl localhost:8080/matches
curl localhost:8080/matches/match-1001
curl localhost:8080/matches/match-1001/score
curl localhost:8080/matches/match-1001/commentary   


curl -X POST localhost:8080/api/webhooks/provider-a -H 'content-type: application/json' -d '{
  "provider":"provider-a","deliveryId":"d-custom-99","occurredAt":"2026-10-22T14:05:00.000Z",
  "providerMatchId":"a-match-1001",
  "snapshot":{"sequence":5,"revision":1,"status":"live","innings":1,"runs":16,"wickets":1,"overs":"1.2"},
  "commentary":{"ballId":"b5","sequence":5,"revision":1,"innings":1,"over":1,"ball":2,"text":"Driven past cover for six!"}}'
```

Provider B scenarios: `initial`, `unchanged`, `newer_score`, `new_ball`, `stale`, `error_503`.
Provider A is primary, so B shows through the client API only when A has no data (fresh DB) or with `PRIMARY_PROVIDER=provider-b`:

```bash
rm -rf data && POLL_INTERVAL_MS=0 npm start                                
curl -X POST "localhost:8080/mock/provider-b/poll?matchId=b-match-1001"    
curl -X POST localhost:8080/mock/provider-b/scenario/newer_score
curl -X POST "localhost:8080/mock/provider-b/poll?matchId=b-match-1001"    
curl -X POST localhost:8080/mock/provider-b/scenario/stale
curl -X POST "localhost:8080/mock/provider-b/poll?matchId=b-match-1001"    
curl -X POST localhost:8080/mock/provider-b/scenario/error_503
curl -X POST "localhost:8080/mock/provider-b/poll?matchId=b-match-1001"    
curl localhost:8080/matches/match-1001/score
```

## API

| Route | Notes |
|---|---|
| `GET /matches` | `[{id, status, summaryScore}]` |
| `GET /matches/:id` | `{id, status, score}` |
| `GET /matches/:id/score` | `{status, innings, runs, wickets, overs, scoreFormatted, provider}`; before any snapshot: `status: "scheduled"`, null fields |
| `GET /matches/:id/commentary` | one entry per `ballId`, newest revision, ordered by `sequence`; `[]` if none |
| `POST /api/webhooks/provider-a` | push endpoint |
| unknown match id | `404 {"error": ...}` |

## Webhook response contract

| Response | Meaning | Provider should |
|---|---|---|
| `200 accepted` | Committed (fsync'd) *before* this response. | Stop retrying. |
| `200 duplicate_ignored` | `(provider, deliveryId)` already processed; state untouched. | Stop retrying. |
| `400` | Malformed; nothing stored. | Fix payload, don't resend unchanged. |
| `404` | Unknown `providerMatchId`; nothing stored. | Not retryable until the mapping exists. |
| `5xx` / timeout / reset | Outcome unknown. | Retry with the **same** `deliveryId`, with backoff. |

**Crash around the ack.** Delivery marker, snapshot and commentary commit in one transaction. Crash before commit:
nothing stored, the retry is processed normally. Crash after commit but before the response: the retry hits the
marker and returns `duplicate_ignored`. Same end state either way, which is why we ack only after commit.
