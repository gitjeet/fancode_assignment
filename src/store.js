import { providerOrder } from './config.js';
import {
  NotFoundError, ValidationError, isStr, validateCommentary, validateSnapshot,
} from './validate.js';


const UPSERT_SNAPSHOT = `
INSERT INTO snapshots
  (client_id, provider, sequence, revision, status, innings, runs, wickets, overs, occurred_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (client_id, provider) DO UPDATE SET
  sequence = excluded.sequence, revision = excluded.revision, status = excluded.status,
  innings = excluded.innings, runs = excluded.runs, wickets = excluded.wickets,
  overs = excluded.overs, occurred_at = excluded.occurred_at, updated_at = excluded.updated_at
WHERE excluded.sequence > snapshots.sequence
   OR (excluded.sequence = snapshots.sequence AND excluded.revision > snapshots.revision)`;

const UPSERT_COMMENTARY = `
INSERT INTO commentary
  (client_id, provider, ball_id, sequence, revision, innings, over, ball, text, occurred_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT (client_id, provider, ball_id) DO UPDATE SET
  sequence = excluded.sequence, revision = excluded.revision, innings = excluded.innings,
  over = excluded.over, ball = excluded.ball, text = excluded.text,
  occurred_at = excluded.occurred_at, updated_at = excluded.updated_at
WHERE excluded.revision > commentary.revision`;

export class Store {
  constructor(db, config) {
    this.db = db;
    this.config = config;
    this.q = {
      lookup: db.prepare('SELECT client_id FROM match_providers WHERE provider = ? AND provider_match_id = ?'),
      delivery: db.prepare('INSERT OR IGNORE INTO deliveries (provider, delivery_id, received_at) VALUES (?, ?, ?)'),
      snapshot: db.prepare(UPSERT_SNAPSHOT),
      commentary: db.prepare(UPSERT_COMMENTARY),
      snapshotRow: db.prepare('SELECT * FROM snapshots WHERE client_id = ? AND provider = ?'),
      commentaryRows: db.prepare('SELECT * FROM commentary WHERE client_id = ? AND provider = ? ORDER BY sequence ASC, ball_id ASC'),
      matchExists: db.prepare('SELECT 1 AS ok FROM matches WHERE client_id = ?'),
      matchIds: db.prepare('SELECT client_id FROM matches ORDER BY client_id'),
      mappings: db.prepare('SELECT provider, provider_match_id FROM match_providers WHERE client_id = ?'),
    };
  }

  seedMatches() {
    const addMatch = this.db.prepare('INSERT OR IGNORE INTO matches (client_id) VALUES (?)');
    const addMap = this.db.prepare(
      'INSERT OR REPLACE INTO match_providers (provider, provider_match_id, client_id) VALUES (?, ?, ?)');
    for (const m of this.config.matches) {
      addMatch.run(m.id);
      for (const [provider, pid] of Object.entries(m.providerMatchIds)) addMap.run(provider, pid, m.id);
    }
  }

  resolveMatch(provider, providerMatchId) {
    return this.q.lookup.get(provider, providerMatchId)?.client_id ?? null;
  }

  matchExists(clientId) { return !!this.q.matchExists.get(clientId); }
  matchIds() { return this.q.matchIds.all().map((r) => r.client_id); }
  providerMatchId(clientId, provider) {
    return this.q.mappings.all(clientId).find((m) => m.provider === provider)?.provider_match_id ?? null;
  }

  
  tx(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  #applySnapshot(clientId, provider, snap, occurredAt) {
    const r = this.q.snapshot.run(
      clientId, provider, snap.sequence, snap.revision, snap.status, snap.innings,
      snap.runs, snap.wickets, snap.overs, occurredAt ?? null, new Date().toISOString());
    return r.changes > 0;
  }

  #applyCommentary(clientId, provider, c, occurredAt) {
    const r = this.q.commentary.run(
      clientId, provider, c.ballId, c.sequence, c.revision, c.innings, c.over, c.ball,
      c.text, occurredAt ?? null, new Date().toISOString());
    return r.changes > 0;
  }

  
  ingestPush(event, expectedProvider) {
    if (!event || typeof event !== 'object') throw new ValidationError('body must be a JSON object');
    if (!isStr(event.provider)) throw new ValidationError('provider is required');
    if (event.provider !== expectedProvider) {
      throw new ValidationError(`provider must be "${expectedProvider}" for this endpoint`);
    }
    if (!isStr(event.deliveryId)) throw new ValidationError('deliveryId is required');
    if (!isStr(event.providerMatchId)) throw new ValidationError('providerMatchId is required');
    if (event.snapshot == null && event.commentary == null) {
      throw new ValidationError('event must contain a snapshot, a commentary item, or both');
    }
    const snap = event.snapshot != null ? validateSnapshot(event.snapshot) : null;
    const comm = event.commentary != null ? validateCommentary(event.commentary) : null;
    const clientId = this.resolveMatch(event.provider, event.providerMatchId);
    if (!clientId) throw new NotFoundError(`unknown providerMatchId "${event.providerMatchId}"`);

    return this.tx(() => {
      const first = this.q.delivery.run(event.provider, event.deliveryId, new Date().toISOString());
      if (first.changes === 0) {
        return { status: 'duplicate_ignored', deliveryId: event.deliveryId };
      }
      const snapshotApplied = snap ? this.#applySnapshot(clientId, event.provider, snap, event.occurredAt) : null;
      const commentaryApplied = comm ? this.#applyCommentary(clientId, event.provider, comm, event.occurredAt) : null;
      return { status: 'accepted', deliveryId: event.deliveryId, snapshotApplied, commentaryApplied };
    });
  }

  // ---- POLL path (provider-b) ------------------------------------------------------------
  // No delivery ids: repeated identical polls are deduplicated purely by the tuple rules.
  ingestPolledSnapshot(provider, providerMatchId, rawSnapshot) {
    const snap = validateSnapshot(rawSnapshot);
    const clientId = this.resolveMatch(provider, providerMatchId);
    if (!clientId) throw new NotFoundError(`unknown providerMatchId "${providerMatchId}"`);
    // asOf is stored for display only; it never decides which tuple wins.
    const applied = this.tx(() => this.#applySnapshot(clientId, provider, snap, rawSnapshot.asOf));
    return { applied };
  }

  ingestPolledCommentary(provider, providerMatchId, rawItems) {
    if (!Array.isArray(rawItems)) throw new ValidationError('items must be an array');
    const items = rawItems.map((i) => ({ ...validateCommentary(i), occurredAt: i.occurredAt }));
    const clientId = this.resolveMatch(provider, providerMatchId);
    if (!clientId) throw new NotFoundError(`unknown providerMatchId "${providerMatchId}"`);
    // One transaction per poll response: all items land, or none do.
    const applied = this.tx(() => items.filter((i) => this.#applyCommentary(clientId, provider, i, i.occurredAt)).length);
    return { applied, received: items.length };
  }

  // ---- READ side: one view from many providers -------------------------------------------
  // Score: first provider in precedence order that has a snapshot.
  getScore(clientId) {
    for (const provider of providerOrder(this.config)) {
      const row = this.q.snapshotRow.get(clientId, provider);
      if (row) {
        return {
          status: row.status, innings: row.innings, runs: row.runs, wickets: row.wickets,
          overs: row.overs, scoreFormatted: `${row.runs}/${row.wickets}`, provider: row.provider,
          occurredAt: row.occurred_at,
        };
      }
    }
    return null;
  }

  // Commentary: the first provider in precedence order that has any ball. Streams from
  // different providers are never interleaved (their sequences are not comparable).
  getCommentary(clientId) {
    for (const provider of providerOrder(this.config)) {
      const rows = this.q.commentaryRows.all(clientId, provider);
      if (rows.length) {
        return rows.map((r) => ({
          ballId: r.ball_id, sequence: r.sequence, revision: r.revision, innings: r.innings,
          over: r.over, ball: r.ball, text: r.text, occurredAt: r.occurred_at, provider: r.provider,
        }));
      }
    }
    return [];
  }

  getMatch(clientId) {
    const score = this.getScore(clientId);
    return { id: clientId, status: score?.status ?? 'scheduled', score };
  }

  listMatches() {
    return this.matchIds().map((id) => {
      const { status, score } = this.getMatch(id);
      return { id, status, summaryScore: score ? `${score.runs}/${score.wickets} (${score.overs})` : null };
    });
  }
}
