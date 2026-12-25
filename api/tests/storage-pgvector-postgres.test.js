// Runs the storage SQL against a real PostgreSQL with pgvector. Set
// POSTGRES_TEST_URL to a throw-away database to run it; skipped without one.
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import pg from 'pg';

const TEST_URL = process.env.POSTGRES_TEST_URL;

describe('pgvector storage on PostgreSQL', { skip: !TEST_URL && 'POSTGRES_TEST_URL is not set' }, () => {
  let store;
  let db;

  before(async () => {
    process.env.POSTGRES_URL = TEST_URL;
    process.env.EMBEDDING_PROVIDER = 'ollama';
    globalThis.fetch = async () => Response.json({ embeddings: [[1, 0, 0]] });
    // Let the process exit while the pool still holds idle connections.
    const Pool = pg.Pool;
    pg.Pool = class extends Pool {
      constructor(options) {
        super({ ...options, allowExitOnIdle: true });
        db = this;
      }
    };
    const { initEmbeddings } = await import('../src/services/embedders/interface.js');
    await initEmbeddings();
    store = await import('../src/services/pgvector.js');
    await store.initPgvector();
  });

  it('bumpAccessCounts updates the columns and the payload', async () => {
    const collection = `test-${crypto.randomUUID()}`;
    const ids = [crypto.randomUUID(), crypto.randomUUID()];
    const other = crypto.randomUUID();
    for (const id of [...ids, other]) {
      await store.upsertPoint(id, [1, 0, 0], { type: 'event', text: 'x' }, collection);
    }

    const now = '2026-01-02T03:04:05.678Z';
    await store.bumpAccessCounts(ids, now, collection);
    await store.bumpAccessCounts(ids[0], now, collection);

    const { rows } = await db.query(
      'SELECT id, access_count, last_accessed_at, payload FROM memories WHERE collection = $1',
      [collection]
    );
    const byId = Object.fromEntries(rows.map(r => [r.id, r]));
    for (const [id, count] of [[ids[0], 2], [ids[1], 1]]) {
      assert.equal(byId[id].access_count, count);
      assert.equal(byId[id].last_accessed_at.toISOString(), now);
      assert.equal(byId[id].payload.access_count, count);
      assert.equal(byId[id].payload.last_accessed_at, now);
    }
    assert.equal(byId[other].access_count, 0);
    assert.equal(byId[other].last_accessed_at, null);
  });
});
