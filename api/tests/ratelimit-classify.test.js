// Rate-limit buckets follow Express routing: paths match case-insensitively
// and with or without a trailing slash, so every spelling that reaches
// /consolidate or /research lands in the consolidation bucket.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { classifyRequest, rateLimitMiddleware } from '../src/middleware/ratelimit.js';

describe('classifyRequest', () => {
  it('puts POST /consolidate and /research in the consolidation bucket in any case', () => {
    for (const path of ['/consolidate', '/Consolidate', '/CONSOLIDATE', '/research', '/RESEARCH', '/Research']) {
      assert.equal(classifyRequest('POST', path), 'consolidation', path);
    }
  });

  it('ignores a trailing slash', () => {
    for (const path of ['/consolidate/', '/Consolidate/', '/research/', '/RESEARCH//']) {
      assert.equal(classifyRequest('POST', path), 'consolidation', path);
    }
  });

  it('keeps other routes in the write and read buckets', () => {
    assert.equal(classifyRequest('POST', '/memory'), 'write');
    assert.equal(classifyRequest('PATCH', '/Memory/abc'), 'write');
    assert.equal(classifyRequest('GET', '/Consolidate/status'), 'read');
    assert.equal(classifyRequest('GET', '/'), 'read');
    assert.equal(classifyRequest('GET', ''), 'read');
  });
});

describe('rateLimitMiddleware with mixed-case paths', () => {
  let server, baseUrl;
  const LIMIT = parseInt(process.env.RATE_LIMIT_CONSOLIDATION) || 10;

  before(async () => {
    const app = express();
    app.use(rateLimitMiddleware);
    const router = express.Router();
    router.post('/', (req, res) => res.json({ ok: true }));
    app.use('/consolidate', router);
    await new Promise(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => server && server.close());

  it('counts /Consolidate and /consolidate/ against the same consolidation budget', async () => {
    const headers = { 'x-api-key': 'ratelimit-case-test' };
    const spellings = ['/consolidate', '/Consolidate', '/CONSOLIDATE/', '/consolidate/'];
    for (let i = 0; i < LIMIT; i++) {
      const res = await fetch(baseUrl + spellings[i % spellings.length], { method: 'POST', headers });
      assert.equal(res.status, 200, `request ${i + 1}`);
    }
    const res = await fetch(`${baseUrl}/Consolidate`, { method: 'POST', headers });
    assert.equal(res.status, 429);
    assert.match((await res.json()).error, /consolidation/);
  });
});
