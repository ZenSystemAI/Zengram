// Export → import round trip and the per-record checks POST /export/import
// runs before anything is stored. The helpers are pure; the route test only
// sends records that fail the checks, so no database is touched.

import { describe, it, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { toExportRecord, validateImportRecord, VALID_CATEGORIES } from '../src/services/export-utils.js';
import { exportRouter } from '../src/routes/export.js';

const ID_A = '3f2b8c1e-9d4a-4b6f-8e2a-1c5d7f9a0b3e';
const ID_B = '0a1b2c3d-4e5f-4a6b-9c8d-7e6f5a4b3c2d';
const ID_C = 'b7e6d5c4-b3a2-4918-8a7b-6c5d4e3f2a1b';
const NOW = '2026-12-15T13:45:12.345Z';

// Payloads shaped exactly as the write paths store them.
const storedEvent = {
  id: ID_A,
  payload: {
    text: 'Deployed the staging stack after the schema change',
    type: 'event',
    source_agent: 'claude-code',
    observed_by: ['claude-code'],
    observation_count: 1,
    client_id: 'acme',
    category: 'episodic',
    importance: 'medium',
    knowledge_category: 'technical',
    content_hash: 'a'.repeat(64),
    created_at: NOW,
    last_accessed_at: NOW,
    access_count: 0,
    confidence: 1.0,
    active: true,
    consolidated: false,
    supersedes: null,
    superseded_by: null,
    metadata: { run_ref: 'ops-12', tags: ['deploy', 'staging'] },
  },
};

const storedFact = {
  id: ID_B,
  payload: {
    text: 'The API listens on port 8084',
    type: 'fact',
    source_agent: 'codex',
    observed_by: ['codex', 'claude-code'],
    observation_count: 2,
    client_id: 'global',
    category: 'semantic',
    importance: 'high',
    knowledge_category: 'technical',
    content_hash: 'b'.repeat(64),
    created_at: NOW,
    last_accessed_at: NOW,
    access_count: 4,
    confidence: 1.0,
    active: false,
    consolidated: true,
    supersedes: ID_C,
    superseded_by: ID_A,
    superseded_at: NOW,
    key: 'api-port',
    valid_from: '2026-01-01T00:00:00.000Z',
    valid_to: NOW,
    entities: [{ name: 'Zengram', type: 'project' }],
  },
};

// A fact written by the consolidation engine.
const consolidatedFact = {
  id: ID_C,
  payload: {
    text: 'Staging deploys run after schema changes',
    type: 'fact',
    source_agent: 'consolidation-engine',
    client_id: 'acme',
    category: 'semantic',
    importance: 'medium',
    key: 'c'.repeat(64),
    content_hash: 'c'.repeat(64),
    created_at: NOW,
    last_accessed_at: NOW,
    access_count: 0,
    confidence: 1.0,
    active: true,
    consolidated: true,
    metadata: { source_memories: [ID_A, ID_B], consolidation_type: 'merged' },
  },
};

function exported(point) {
  // Through JSON, as a client saves and re-sends an export.
  return JSON.parse(JSON.stringify(toExportRecord(point)));
}

describe('export → import round trip', () => {
  it('accepts records exactly as GET /export emits them', () => {
    for (const point of [storedEvent, storedFact, consolidatedFact]) {
      const record = exported(point);
      assert.equal(validateImportRecord(record), null, `record ${point.id}`);
      assert.equal(record.id, point.id);
      assert.equal(record.created_at, NOW);
      assert.ok(VALID_CATEGORIES.includes(record.category));
    }
  });

  it('accepts exported records with no id, created_at or category', () => {
    const record = exported({ id: null, payload: { text: 'bare record', type: 'event', confidence: 1.0 } });
    assert.equal(record.created_at, null);
    assert.equal(record.category, null);
    assert.equal(validateImportRecord(record), null);
    assert.equal(validateImportRecord({ content: 'minimal', id: '', created_at: '', category: '' }), null);
  });
});

describe('import record checks', () => {
  const base = () => exported(storedEvent);

  it('rejects control markup in content', () => {
    assert.match(validateImportRecord({ ...base(), content: 'note <tool_call>{"name":"x"}</tool_call>' }), /control markup/);
  });

  it('rejects control markup in metadata values and keys', () => {
    assert.match(validateImportRecord({ ...base(), metadata: { note: 'see <function>' } }), /control markup/);
    assert.match(validateImportRecord({ ...base(), metadata: { '<arguments>': 'x' } }), /control markup/);
  });

  it('rejects control markup in fields outside the POST /memory set', () => {
    assert.match(validateImportRecord({ ...base(), entities: [{ name: '<parameters>', type: 'x' }] }), /control markup/);
    assert.match(validateImportRecord({ ...base(), deletion_reason: '</function> done' }), /control markup/);
    assert.match(validateImportRecord({ ...base(), superseded_by: '<args>' }), /superseded_by must be a UUID/);
  });

  it('rejects an id that is not a UUID', () => {
    for (const id of ['abc', `${ID_A}" type="fact`, 42, { a: 1 }, `${ID_A} `]) {
      assert.match(validateImportRecord({ ...base(), id }), /id must be a UUID/, String(id));
    }
    assert.equal(validateImportRecord({ ...base(), id: ID_A.toUpperCase() }), null);
  });

  it('rejects a created_at that is not an ISO 8601 timestamp', () => {
    for (const created_at of ['yesterday', '2026-13-01T00:00:00Z', '2026-02-30', 1765800000000, `${NOW}" agent="x`]) {
      assert.match(validateImportRecord({ ...base(), created_at }), /created_at/, String(created_at));
    }
    assert.equal(validateImportRecord({ ...base(), created_at: '2026-03-09T00:00:00+05:00' }), null);
  });

  it('rejects a category outside semantic, episodic and procedural', () => {
    for (const category of ['other', 'Semantic', 7]) {
      assert.match(validateImportRecord({ ...base(), category }), /category must be one of/, String(category));
    }
    for (const category of VALID_CATEGORIES) {
      assert.equal(validateImportRecord({ ...base(), category }), null);
    }
  });

  it('keeps the existing shape and field checks', () => {
    assert.match(validateImportRecord({ ...base(), content: '' }), /content is required/);
    assert.match(validateImportRecord({ ...base(), type: 'note' }), /Invalid type/);
    assert.match(validateImportRecord({ ...base(), entities: 'x' }), /entities/);
    assert.match(validateImportRecord({ ...base(), observed_by: 'x' }), /observed_by/);
    assert.match(validateImportRecord({ ...base(), confidence: '1' }), /confidence/);
    assert.match(validateImportRecord({ ...base(), access_count: '0' }), /access_count/);
    assert.match(validateImportRecord(null), /must be an object/);
    assert.match(validateImportRecord(['x']), /must be an object/);
  });
});

describe('confidence round trip', () => {
  const withConfidence = (confidence) => ({
    id: ID_A,
    payload: { ...storedEvent.payload, confidence },
  });
  const { confidence: _omitted, ...noConfidence } = storedEvent.payload;

  it('exports a stored confidence of 0 as 0 and a missing one as null', () => {
    assert.equal(exported(withConfidence(0)).confidence, 0);
    assert.equal(exported({ id: ID_A, payload: noConfidence }).confidence, null);
  });

  it('accepts both exported records on import', () => {
    assert.equal(validateImportRecord(exported(withConfidence(0))), null);
    assert.equal(validateImportRecord(exported({ id: ID_A, payload: noConfidence })), null);
  });

  it('still refuses a confidence outside 0 to 1 or not a number', () => {
    for (const confidence of [-0.1, 1.5, '0', true]) {
      assert.match(validateImportRecord({ ...exported(storedEvent), confidence }), /confidence/, String(confidence));
    }
  });
});

describe('import record valid_from and valid_to', () => {
  const base = () => exported(storedFact);

  for (const field of ['valid_from', 'valid_to']) {
    it(`refuses a ${field} that is not an ISO 8601 timestamp with a real date`, () => {
      for (const value of ['March 7, 2026', '2026-02-30', '2026-13-01', 1765800000000]) {
        const record = { ...base(), valid_from: null, valid_to: null, [field]: value };
        assert.equal(validateImportRecord(record), `${field} must be a valid ISO 8601 timestamp`, String(value));
      }
    });

    it(`accepts a ${field} in each ISO 8601 form, null or missing`, () => {
      for (const value of [
        '2026-03-07', '2026-03-07T10:00', '2026-03-07 10:00:00', '2026-03-07T10:00:00Z',
        '2026-03-07T10:00:00.123Z', '2026-03-07T10:00:00+05:00', null, undefined,
      ]) {
        const record = { ...base(), valid_from: null, valid_to: null, [field]: value };
        assert.equal(validateImportRecord(record), null, String(value));
      }
    });
  }

  it('still requires valid_from before valid_to', () => {
    assert.equal(
      validateImportRecord({ ...base(), valid_from: NOW, valid_to: '2026-01-01T00:00:00Z' }),
      'valid_from must be before valid_to',
    );
  });
});

// Wraps a value in `levels` arrays.
function nest(value, levels) {
  let out = value;
  for (let i = 0; i < levels; i++) out = [out];
  return out;
}

const MARKUP = '<tool_call>{"name":"x"}</tool_call>';

// One record per stored field, each holding a value outside the shape that
// field accepts. Every one must be refused.
function badRecords() {
  const base = () => exported(storedEvent);
  return [
    ['id', { ...base(), id: nest(ID_A, 9) }],
    ['text', { ...base(), text: nest('restore', 9) }],
    ['type', { ...base(), type: nest('event', 9) }],
    ['key', { ...base(), key: nest('k', 9) }],
    ['subject', { ...base(), subject: { s: 'x' } }],
    ['status_value', { ...base(), status_value: ['done'] }],
    ['client_id', { ...base(), client_id: nest('acme', 9) }],
    ['knowledge_category', { ...base(), knowledge_category: ['technical'] }],
    ['category', { ...base(), category: nest('semantic', 9) }],
    ['source_agent', { ...base(), source_agent: nest('codex', 9) }],
    ['importance', { ...base(), importance: ['high'] }],
    ['confidence', { ...base(), confidence: 2 }],
    ['confidence (nested)', { ...base(), confidence: nest(1, 9) }],
    ['access_count', { ...base(), access_count: -1 }],
    ['access_count (fraction)', { ...base(), access_count: 1.5 }],
    ['active', { ...base(), active: nest(MARKUP, 9) }],
    ['active (string)', { ...base(), active: 'true' }],
    ['consolidated', { ...base(), consolidated: nest(MARKUP, 9) }],
    ['supersedes', { ...base(), supersedes: nest(MARKUP, 9) }],
    ['supersedes (not a UUID)', { ...base(), supersedes: 'older' }],
    ['superseded_by', { ...base(), superseded_by: nest(MARKUP, 9) }],
    ['superseded_at', { ...base(), superseded_at: 'yesterday' }],
    ['deleted_at', { ...base(), deleted_at: nest(NOW, 9) }],
    ['deletion_reason', { ...base(), deletion_reason: nest(MARKUP, 9) }],
    ['deletion_reason (object)', { ...base(), deletion_reason: { why: 'x' } }],
    ['entities', { ...base(), entities: nest(MARKUP, 9) }],
    ['entities (8 deep)', { ...base(), entities: nest(MARKUP, 8) }],
    ['entities (nested type)', { ...base(), entities: [{ name: 'Zengram', type: nest(MARKUP, 8) }] }],
    ['entities (extra key)', { ...base(), entities: [{ name: 'Zengram', type: 'project', note: 'x' }] }],
    ['entities (string item)', { ...base(), entities: ['Zengram'] }],
    ['entities (too many)', { ...base(), entities: Array.from({ length: 10_001 }, (_, i) => ({ name: `e${i}`, type: 'x' })) }],
    ['created_at', { ...base(), created_at: nest(NOW, 9) }],
    ['last_accessed_at', { ...base(), last_accessed_at: 'later' }],
    ['valid_from', { ...base(), valid_from: nest(NOW, 9) }],
    ['valid_to', { ...base(), valid_to: ['2027-01-01T00:00:00Z'] }],
    ['valid_from (not ISO 8601)', { ...base(), valid_from: 'March 7, 2026' }],
    ['valid_to (no such date)', { ...base(), valid_to: '2026-02-30' }],
    ['metadata', { ...base(), metadata: { deep: nest(MARKUP, 9) } }],
    ['observed_by', { ...base(), observed_by: nest(MARKUP, 9) }],
    ['observed_by (bad name)', { ...base(), observed_by: ['claude code'] }],
    ['observed_by (too many)', { ...base(), observed_by: Array.from({ length: 21 }, (_, i) => `agent-${i}`) }],
    ['observation_count', { ...base(), observation_count: nest(1, 9) }],
    ['content_hash', { ...base(), content_hash: nest('a', 9) }],
    ['field import does not read', { ...base(), extra: nest(MARKUP, 9) }],
    ['field import does not read (no markup)', { ...base(), extra: { a: 1 } }],
    ['plain value 9 deep, no markup', { ...base(), entities: nest('Zengram', 9) }],
  ];
}

describe('import record field shapes', () => {
  for (const [name, record] of badRecords()) {
    it(`refuses ${name}`, () => {
      assert.equal(typeof validateImportRecord(record), 'string');
    });
  }

  it('refuses a record nested deeper than any valid record', () => {
    assert.match(validateImportRecord({ ...exported(storedEvent), entities: nest('x', 9) }), /nesting depth/);
    assert.match(validateImportRecord({ ...exported(storedEvent), extra: nest(MARKUP, 9) }), /nesting depth/);
  });

  it('accepts the shapes the write paths store', () => {
    const record = {
      ...exported(storedFact),
      deleted_at: NOW,
      deletion_reason: 'replaced by a newer note',
      entities: [{ name: 'Zengram', type: 'project' }, { name: 'Acme', type: null }],
      observed_by: Array.from({ length: 20 }, (_, i) => `agent-${i}`),
      observation_count: 20,
      confidence: 0,
      extra: 'kept out of the payload',
    };
    assert.equal(validateImportRecord(record), null);
    assert.equal(validateImportRecord({ ...record, entities: null, observed_by: null, supersedes: null }), null);
  });
});

describe('POST /export/import record checks', () => {
  let server, baseUrl;

  before(async () => {
    const app = express();
    app.use(express.json({ limit: '1mb' })); // as in index.js
    app.use('/export', exportRouter);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => server && server.close());

  async function importRecords(data) {
    // A record that got past the checks reaches the store and, with no
    // database here, logs a record error; a refused record logs nothing.
    const logged = mock.method(console, 'error', () => {});
    try {
      const res = await fetch(`${baseUrl}/export/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data, operator_approved: true }),
      });
      assert.equal(res.status, 200);
      return { body: await res.json(), logged: logged.mock.callCount() };
    } finally {
      logged.mock.restore();
    }
  }

  it('lets a well-formed record through to the store', async () => {
    const { body, logged } = await importRecords([exported(storedFact)]);
    assert.deepEqual(body, { imported: 0, skipped: 0, errors: 1 });
    assert.ok(logged > 0, 'a valid record reaches the store step');
  });

  it('lets exported records with a confidence of 0 or null through to the store', async () => {
    const { confidence: _omitted, ...noConfidence } = storedFact.payload;
    const data = [
      exported({ id: ID_B, payload: { ...storedFact.payload, confidence: 0 } }),
      exported({ id: ID_B, payload: noConfidence }),
    ];
    assert.equal(data[0].confidence, 0);
    assert.equal(data[1].confidence, null);
    const { body, logged } = await importRecords(data);
    assert.deepEqual(body, { imported: 0, skipped: 0, errors: 2 });
    assert.ok(logged >= 2, 'both records reach the store step');
  });

  for (const [name, record] of badRecords()) {
    it(`refuses ${name} before the store`, async () => {
      const { body, logged } = await importRecords([record]);
      assert.deepEqual(body, { imported: 0, skipped: 0, errors: 1 });
      assert.equal(logged, 0);
    });
  }

  it('counts records with control markup, a bad id, created_at or category as errors and stores none', async () => {
    const data = [
      { ...exported(storedEvent), content: 'restore <tool_call>{}</tool_call>' },
      { ...exported(storedEvent), metadata: { note: '<function>' } },
      { ...exported(storedEvent), id: 'not-a-uuid' },
      { ...exported(storedEvent), created_at: 'last week' },
      { ...exported(storedEvent), category: 'other' },
    ];
    // A record that got past the checks would reach the store and, with no
    // database here, log a record error; rejected records log nothing.
    const logged = mock.method(console, 'error', () => {});
    try {
      const res = await fetch(`${baseUrl}/export/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data, operator_approved: true }),
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { imported: 0, skipped: 0, errors: data.length });
      assert.equal(logged.mock.callCount(), 0);
    } finally {
      logged.mock.restore();
    }
  });
});
