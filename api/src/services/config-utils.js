// Startup configuration validation. Kept pure (takes an env object, returns a
// list of human-readable issues) so index.js owns the process.exit and this
// stays unit-testable. A weak or placeholder BRAIN_API_KEY is a silent security
// hole — reject it at boot with an actionable message rather than serving.

import net from 'net';
import express from 'express';

const PLACEHOLDER_API_KEYS = new Set([
  'your-admin-api-key-here',
  'your-api-key',
  'your-key',
  'replace-with-a-generated-secret',
  'change-me',
  'changeme',
  'secret',
  'password',
]);

const TRUST_PROXY_PRESETS = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isProxyAddress(entry) {
  if (TRUST_PROXY_PRESETS.has(entry)) return true;
  const [address, prefix, extra] = entry.split('/');
  if (extra !== undefined) return false;
  const family = net.isIP(address);
  if (!family) return false;
  if (prefix === undefined) return true;
  if (family === 4 && net.isIPv4(prefix)) return true; // netmask form, e.g. 10.0.0.0/255.0.0.0
  if (!/^\d+$/.test(prefix)) return false;
  return Number(prefix) <= (family === 4 ? 32 : 128);
}

// Compile the entry the way app.set('trust proxy', ...) will at startup, so a
// value Express refuses (a /0 prefix, a non-contiguous netmask) is reported
// here as a TRUST_PROXY issue.
/** @type {any} */
const trustProxyProbe = express();
function compilesAsProxy(entry) {
  try {
    trustProxyProbe.set('trust proxy', [entry]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Turn TRUST_PROXY into the value for Express's 'trust proxy' setting, or
 * undefined to leave Express's default (no proxy trusted).
 *
 * `true` means one hop (the proxy directly in front of the API). Also
 * accepted: `false`, a hop count, or a comma-separated list of proxy
 * addresses, CIDR ranges or the presets loopback, linklocal and uniquelocal.
 * Throws on anything else.
 * @param {string|undefined} value
 * @returns {number|false|string[]|undefined}
 */
export function parseTrustProxy(value) {
  if (value === undefined || value === null) return undefined;
  const tp = String(value).trim();
  if (tp === '') return undefined;
  const lower = tp.toLowerCase();
  if (lower === 'true') return 1;
  if (lower === 'false') return false;
  if (/^\d+$/.test(tp)) return Number.parseInt(tp, 10);
  const entries = tp.split(',').map(e => e.trim()).filter(Boolean);
  const invalid = entries.filter(e => !isProxyAddress(e) || !compilesAsProxy(e));
  if (entries.length === 0 || invalid.length > 0) {
    throw new Error(
      `TRUST_PROXY must be true (one hop), false, a hop count, or a comma-separated list of proxy addresses/CIDRs `
      + `(or loopback, linklocal, uniquelocal); got: ${invalid.join(', ') || tp}`
    );
  }
  return entries;
}

export function startupConfigIssues(env = process.env) {
  const issues = [];
  const apiKey = env.BRAIN_API_KEY;

  if (typeof apiKey !== 'string' || apiKey.trim() === '') {
    issues.push('BRAIN_API_KEY is required. Set it in .env or environment.');
  } else {
    const trimmed = apiKey.trim();
    if (trimmed !== apiKey) {
      issues.push('BRAIN_API_KEY must not have leading or trailing whitespace.');
    }
    if (PLACEHOLDER_API_KEYS.has(trimmed.toLowerCase())) {
      issues.push('BRAIN_API_KEY still has a placeholder value. Generate a unique secret before starting the API.');
    }
    if (trimmed.length < 16) {
      issues.push('BRAIN_API_KEY must be at least 16 characters.');
    }
  }

  try {
    parseTrustProxy(env.TRUST_PROXY);
  } catch (e) {
    issues.push(e.message);
  }

  return issues;
}
