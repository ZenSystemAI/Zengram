// Verifies where a consolidation run stores the facts the model returns: always
// under the client of the batch the memories came from, and only with a key of
// the shape POST /memory accepts. The services consolidation.js calls are
// replaced for that module only (fixtures/consolidation-hooks.mjs), so every
// write can be read back without a database or a model.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

register('./fixtures/consolidation-hooks.mjs', import.meta.url);
const { runConsolidation } = await import('../src/services/consolidation.js');
const { state, reset } = await import('./fixtures/consolidation-stub.mjs');

const BATCH_CLIENT = 'client-a';

const points = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6'].map((id, i) => ({
  id,
  payload: {
    text: `memory ${id}`,
    type: 'fact',
    source_agent: 'test-agent',
    client_id: BATCH_CLIENT,
    created_at: `2026-01-0${i + 1}T00:00:00.000Z`,
  },
}));

const clientsWritten = () => [
  ...state.upserted.map(u => u.payload.client_id),
  ...state.facts.map(f => f.client_id),
  ...state.indexed.map(x => x.metadata.client_id),
];

const supersededIds = () => state.updates
  .filter(u => u.update.active === false)
  .flatMap(u => [].concat(u.ids));

describe('consolidation fact scoping', () => {
  it('stores facts under the batch client when the reply names another client_id', async () => {
    reset(points, {
      merged_facts: [{
        content: 'Deploys run on Fridays',
        source_memories: ['m1', 'm2'],
        key: 'deploy-day',
        client_id: 'client-b',
        importance: 'high',
      }],
      compressed_summaries: [{
        content: 'Three notes about the release schedule',
        source_memories: ['m3', 'm4', 'm5'],
        key: 'release-schedule',
        client_id: 'client-b',
        importance: 'medium',
      }],
    });

    const result = await runConsolidation();

    assert.equal(result.merged_facts, 1);
    assert.equal(result.compressed_summaries, 1);
    assert.equal(state.upserted.length, 2);
    assert.equal(state.facts.length, 2);
    assert.deepEqual(new Set(clientsWritten()), new Set([BATCH_CLIENT]));
    assert.deepEqual(state.facts.map(f => f.key), ['deploy-day', 'release-schedule']);
  });

  it('drops an item whose key is not a valid fact key', async () => {
    reset(points, {
      merged_facts: [
        { content: 'Key over the length limit', source_memories: ['m1', 'm2'], key: 'k'.repeat(129) },
        { content: 'Key that is not a string', source_memories: ['m3', 'm4'], key: { name: 'x' } },
        { content: 'Key with control markup', source_memories: ['m5', 'm6'], key: '<tool_call>x</tool_call>' },
        { content: 'Key of the accepted shape', source_memories: ['m1', 'm3'], key: 'k'.repeat(128) },
      ],
    });

    const result = await runConsolidation();

    assert.equal(result.merged_facts, 1);
    assert.deepEqual(state.upserted.map(u => u.payload.text), ['Key of the accepted shape']);
    assert.deepEqual(state.facts.map(f => f.key), ['k'.repeat(128)]);
    assert.deepEqual(supersededIds().sort(), ['m1', 'm3']);
  });

  it('stores a reply without client_id as before', async () => {
    reset(points, {
      merged_facts: [
        { content: 'Staging lives on the second node', source_memories: ['m1', 'm2'], key: 'staging-node' },
        { content: 'Backups run nightly', source_memories: ['m3', 'm4'] },
      ],
    });

    const result = await runConsolidation();

    assert.equal(result.merged_facts, 2);
    assert.deepEqual(new Set(clientsWritten()), new Set([BATCH_CLIENT]));
    const [withKey, withoutKey] = state.facts;
    assert.equal(withKey.key, 'staging-node');
    assert.equal(withoutKey.key, withoutKey.content_hash);
    assert.equal(state.upserted[1].payload.key, state.upserted[1].payload.content_hash);
    assert.deepEqual(supersededIds().sort(), ['m1', 'm2', 'm3', 'm4']);
  });
});
