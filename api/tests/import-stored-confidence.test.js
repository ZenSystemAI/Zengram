// Verifies the confidence value POST /export/import stores: an exported 0 is
// kept as 0, and an exported null or a missing value is stored as 1.
// The vector store and the embedder are replaced for routes/export.js only
// (fixtures/import-store-hooks.mjs), so the stored payload can be read back
// without a database.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import express from 'express';

register('./fixtures/import-store-hooks.mjs', import.meta.url);
const { exportRouter } = await import('../src/routes/export.js');
const { upserted } = await import('./fixtures/import-store-stub.mjs');

const cases = [
  ['0', 0, 0],
  ['null', null, 1],
  ['missing', undefined, 1],
  ['0.5', 0.5, 0.5],
];

describe('POST /export/import stored confidence', () => {
  let server, url;

  before(async () => {
    const app = express();
    app.use(express.json());
    app.use('/export', exportRouter);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    url = `http://127.0.0.1:${server.address().port}/export/import`;
  });

  after(() => server && server.close());

  for (const [label, sent, stored] of cases) {
    it(`stores ${stored} for a confidence of ${label}`, async () => {
      upserted.length = 0;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operator_approved: true,
          data: [{ content: `note with confidence ${label}`, type: 'event', confidence: sent }],
        }),
      });
      assert.deepEqual(await res.json(), { imported: 1, skipped: 0, errors: 0 });
      assert.equal(upserted.length, 1);
      assert.equal(upserted[0].payload.confidence, stored);
    });
  }
});
