# DESIGN

## Shape
One Node process: HTTP server (webhook, read API, both mocks) plus an optional poll loop, over one SQLite file.
Zero dependencies (`node:sqlite`). Both ingestion paths go through `Store` and share the same rules.

## Database: SQLite (WAL, `synchronous=FULL`)
The brief targets one local process with one DB. SQLite gives transactions, composite keys,
`INSERT ... ON CONFLICT ... WHERE`, and file durability with no daemon to install. `synchronous=FULL` puts a commit
on disk before we acknowledge it. Postgres is the production choice .

## Data model
Per-provider facts are stored separately; the client view is computed at read time.

| Table | Key | Purpose |
|---|---|---|
| `matches`, `match_providers` | `(provider, provider_match_id)` -> `client_id` | id mapping, seeded from config |
| `deliveries` | `(provider, delivery_id)` | push idempotency markers |
| `snapshots` | `(client_id, provider)` | latest accepted snapshot per provider |
| `commentary` | `(client_id, provider, ball_id)`, index `(client_id, provider, sequence)` | one row per logical ball, newest revision |

Only the latest snapshot is kept (current state, not history); overwritten revisions are not retained.

## Core rules, enforced inside the write
- **Snapshot:** `INSERT ... ON CONFLICT DO UPDATE ... WHERE excluded.sequence > cur.sequence OR (= AND excluded.revision > cur.revision)`.
  The "strictly newer?" check and the write are one atomic statement, so delayed, retried and re-polled messages lose without a read-then-write race.
  `changes === 0` means ignored.
- **Commentary:** same pattern, `WHERE excluded.revision > cur.revision`.
- `occurredAt` / `asOf` are stored for display and never used for ordering (a test sends a stale poll with the freshest `asOf`).
- Score and commentary are judged independently, so one message can change one and not the other (worked example steps 5 and 6).
- Commentary is read with `ORDER BY sequence, ball_id`: late balls slot into place, arrival time is irrelevant.

## Concurrency
`node:sqlite` is synchronous and Node is single-threaded, so ingests cannot interleave in-process. Each ingest also runs in
`BEGIN IMMEDIATE ... COMMIT`, making marker + snapshot + commentary atomic; another connection would queue on the write lock.
Since the newer-than check lives in the SQL, the result does not depend on arrival order; a test applies the same events in
several orders concurrently and asserts identical final state.
**Assumption: a single running instance.** The DB guards would still hold with more, but the poll loop and mock state are not coordinated across processes.

## Idempotency: push vs poll
- **Push:** `(provider, deliveryId)` is inserted in the same transaction as the effects, so a retry returns `duplicate_ignored` and changes nothing.
  Validation and match lookup run before the transaction, so a rejected message is never marked processed and can be corrected and resent under the same id.
- **Poll:** no delivery ids; each response is full state. Identical bodies dedupe through the tuple rules (equal tuple is a no-op, `ballId` upsert never makes a second copy).
  All items in one poll response commit together. Score and commentary are fetched independently, so one failing does not block the other.

## Provider precedence and conflicts
Configured primary (`provider-a` by default), then the rest in order. **Score:** first provider that has a snapshot.
**Commentary:** first provider that has at least one ball. A stream is served whole and never interleaved with another provider's, because sequences are not comparable across providers.
Trade-off: if A has one ball, B's richer stream is hidden. Simple, deterministic, explainable. Responses carry `provider`.

## Failure recovery
- **Crash:** commits happen before the ack (README contract). Restart reopens the same file; score, status, commentary and idempotency markers survive (tested).
- **Provider B error/timeout/bad body:** the poller reports it and writes nothing, so the last good state is still served. Cycles never overlap.
  Fallback to B when A has no data exists; automatic failover on A staleness is not implemented (would need a per-provider last-received timestamp).

## Caching
None; reads are indexed single-row or range queries on local SQLite. Next step: `Cache-Control: max-age=1` and an `ETag` from `(sequence, revision)` on `/score`
and a max-sequence tag on `/commentary`, so a CDN absorbs reads. A 1 s staleness is acceptable for scores, so TTL expiry can replace explicit invalidation.

## First bottleneck
The single SQLite writer plus the per-commit fsync. Next: the commentary read returns the whole list and grows through an innings (add `?afterSequence=` pagination).

## Hundreds of live matches, heavy reads
- Postgres: the same `ON CONFLICT ... WHERE` statements work; row locks replace the file lock; many app instances become possible.
- Webhook: ack after a durable enqueue (e.g. Kafka keyed by match id), apply per match in order, scaling ingestion horizontally.
- Poll workers sharded by match with a lease table, replacing the in-process loop.
- Reads: CDN/HTTP cache, Redis for hot `/score` and `/commentary`, read replicas; push fan-out (SSE/WebSocket) from a change stream.
- Metrics: ingest lag (`occurredAt` vs received), applied-vs-ignored per provider, poll error rate.

## Assumptions
- `overs`, `over`, `ball` are opaque; nothing is validated against them or derived from commentary.
- Status must be one of `scheduled|live|innings_break|completed|abandoned`; others get 400.
- Delivery ids are unique per provider across matches.
- `/score` for a known match with no snapshot returns 200, `status: "scheduled"`, null fields; unknown ids return 404.
- A ball correction may change `sequence`; the newest revision replaces the row wholesale.
