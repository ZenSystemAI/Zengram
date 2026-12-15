// TRUST_PROXY handling: req.ip is the address the trusted proxy appended to
// X-Forwarded-For, and the failed-auth throttle keys on it. Also covers the
// cap on tracked addresses.

import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseTrustProxy, startupConfigIssues } from '../src/services/config-utils.js';

const TEST_KEY = 'trust-proxy-test-admin-key-value';
process.env.BRAIN_API_KEY = TEST_KEY;
const { authMiddleware, MAX_TRACKED_IPS, _trackedFailureCount } = await import('../src/middleware/auth.js');

async function withApp(trustProxy, fn) {
  const app = express();
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);
  app.get('/ip', (req, res) => res.json({ ip: req.ip }));
  app.use(authMiddleware);
  app.get('/private', (req, res) => res.json({ ok: true }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}

async function ipSeen(baseUrl, xff) {
  const res = await fetch(`${baseUrl}/ip`, { headers: { 'X-Forwarded-For': xff } });
  return (await res.json()).ip;
}

describe('parseTrustProxy', () => {
  it('leaves Express at its default when unset', () => {
    assert.equal(parseTrustProxy(undefined), undefined);
    assert.equal(parseTrustProxy(''), undefined);
    assert.equal(parseTrustProxy('   '), undefined);
  });

  it('reads true as one hop', () => {
    assert.equal(parseTrustProxy('true'), 1);
    assert.equal(parseTrustProxy(' TRUE '), 1);
  });

  it('accepts false and hop counts', () => {
    assert.equal(parseTrustProxy('false'), false);
    assert.equal(parseTrustProxy('2'), 2);
    assert.equal(parseTrustProxy('0'), 0);
  });

  it('accepts addresses, CIDR ranges and presets as a list', () => {
    assert.deepEqual(parseTrustProxy('127.0.0.1'), ['127.0.0.1']);
    assert.deepEqual(parseTrustProxy('10.0.0.0/8, loopback'), ['10.0.0.0/8', 'loopback']);
    assert.deepEqual(parseTrustProxy('10.0.0.0/255.0.0.0,fd00::/8,::1'), ['10.0.0.0/255.0.0.0', 'fd00::/8', '::1']);
    assert.deepEqual(parseTrustProxy('linklocal,uniquelocal'), ['linklocal', 'uniquelocal']);
  });

  it('refuses values that are not a hop count or proxy addresses', () => {
    for (const value of [
      'yes', '10.0.0.0/33', '999.1.1.1', 'proxy.internal', '1.2.3.4/8/1', ',', '-1', '1.5',
      '0.0.0.0/0', '::/0', '10.0.0.0/255.0.255.0',
    ]) {
      assert.throws(() => parseTrustProxy(value), /TRUST_PROXY/, value);
    }
  });

  it('reports a bad TRUST_PROXY as a startup issue', () => {
    const env = { BRAIN_API_KEY: 'a-sufficiently-long-secret-value' };
    assert.deepEqual(startupConfigIssues({ ...env, TRUST_PROXY: 'true' }), []);
    assert.ok(startupConfigIssues({ ...env, TRUST_PROXY: 'everything' }).some(i => /TRUST_PROXY/.test(i)));
    assert.ok(startupConfigIssues({ ...env, TRUST_PROXY: '10.0.0.0/8,0.0.0.0/0' }).some(i => /TRUST_PROXY.*0\.0\.0\.0\/0/.test(i)));
  });
});

describe('req.ip behind a proxy', () => {
  // The test client is the proxy: it connects from 127.0.0.1 and the last
  // X-Forwarded-For entry is the address it appended.
  const XFF = '203.0.113.7, 192.0.2.10';

  it('takes the proxy-appended address with TRUST_PROXY=true', async () => {
    await withApp(parseTrustProxy('true'), async (baseUrl) => {
      assert.equal(await ipSeen(baseUrl, XFF), '192.0.2.10');
    });
  });

  it('takes the proxy-appended address with an explicit proxy address list', async () => {
    await withApp(parseTrustProxy('127.0.0.1'), async (baseUrl) => {
      assert.equal(await ipSeen(baseUrl, XFF), '192.0.2.10');
    });
  });

  it('ignores X-Forwarded-For from a peer that is not a listed proxy', async () => {
    await withApp(parseTrustProxy('10.9.9.9'), async (baseUrl) => {
      assert.equal(await ipSeen(baseUrl, XFF), '127.0.0.1');
    });
    await withApp(undefined, async (baseUrl) => {
      assert.equal(await ipSeen(baseUrl, XFF), '127.0.0.1');
    });
  });
});

describe('failed-auth throttle behind a proxy', () => {
  it('limits one client after 10 failures, keyed on the proxy-appended address', async () => {
    await withApp(parseTrustProxy('true'), async (baseUrl) => {
      const send = (front, client) => fetch(`${baseUrl}/private`, {
        headers: { 'x-api-key': 'wrong-key', 'X-Forwarded-For': `${front}, ${client}` },
      });
      for (let i = 0; i < 10; i++) {
        const res = await send(`198.51.100.${i + 1}`, '192.0.2.44');
        assert.equal(res.status, 401, `attempt ${i + 1}`);
      }
      assert.equal((await send('198.51.100.200', '192.0.2.44')).status, 429);
      // A different client behind the same proxy is not affected.
      assert.equal((await send('198.51.100.200', '192.0.2.45')).status, 401);
      // The right key still passes for that other client.
      const ok = await fetch(`${baseUrl}/private`, {
        headers: { 'x-api-key': TEST_KEY, 'X-Forwarded-For': '192.0.2.45' },
      });
      assert.equal(ok.status, 200);
    });
  });
});

describe('failed-auth address tracking', () => {
  function fail(ip) {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json() { return this; },
    };
    authMiddleware({ ip, socket: { remoteAddress: ip }, headers: { 'x-api-key': 'wrong-key' } }, res, () => {});
    return res.statusCode;
  }

  it('never tracks more than MAX_TRACKED_IPS addresses', () => {
    for (let i = 0; i < MAX_TRACKED_IPS + 500; i++) {
      fail(`2001:db8::${i.toString(16)}`);
    }
    assert.ok(_trackedFailureCount() <= MAX_TRACKED_IPS, `tracked ${_trackedFailureCount()}`);
  });

  it('still limits the newest address once the map is full', () => {
    const ip = '2001:db8::ffff:1';
    for (let i = 0; i < 10; i++) assert.equal(fail(ip), 401);
    assert.equal(fail(ip), 429);
    assert.ok(_trackedFailureCount() <= MAX_TRACKED_IPS);
  });
});
