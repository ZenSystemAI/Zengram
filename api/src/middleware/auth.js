import crypto from 'crypto';

// Single admin key. Callers are not identified per-agent; all writes are
// attributed to "claude-code" inside the memory route handler.
const ADMIN_KEY = process.env.BRAIN_API_KEY;

// Rate limiting: track failed auth attempts per IP
const failedAttempts = new Map();
const MAX_FAILURES = 10;
const WINDOW_MS = 60_000;
// Upper bound on tracked addresses, so many distinct addresses inside one
// cleanup interval cannot grow the map without limit.
export const MAX_TRACKED_IPS = 10_000;

// Entries stay in window-start order (a reset window is re-inserted at the
// end), so expired ones are always at the front.
function pruneExpired(now) {
  for (const [ip, record] of failedAttempts) {
    if (now - record.windowStart <= WINDOW_MS) break;
    failedAttempts.delete(ip);
  }
}

function isRateLimited(ip) {
  const now = Date.now();
  const record = failedAttempts.get(ip);
  if (!record) return false;
  if (now - record.windowStart > WINDOW_MS) {
    failedAttempts.delete(ip);
    return false;
  }
  return record.count >= MAX_FAILURES;
}

function recordFailure(ip) {
  const now = Date.now();
  const record = failedAttempts.get(ip);
  if (!record || now - record.windowStart > WINDOW_MS) {
    if (!record && failedAttempts.size >= MAX_TRACKED_IPS) {
      pruneExpired(now);
      // Still full: drop the oldest entry (Map keeps insertion order).
      if (failedAttempts.size >= MAX_TRACKED_IPS) {
        failedAttempts.delete(failedAttempts.keys().next().value);
      }
    }
    if (record) failedAttempts.delete(ip); // re-insert so insertion order tracks the window start
    failedAttempts.set(ip, { count: 1, windowStart: now });
  } else {
    record.count++;
  }
}

// Test hook: number of addresses currently tracked.
export function _trackedFailureCount() {
  return failedAttempts.size;
}

function safeEqual(a, b) {
  if (!a || !b || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function authMiddleware(req, res, next) {
  const ip = req.ip || req.socket.remoteAddress;

  if (isRateLimited(ip)) {
    return res.status(429).json({ error: 'Too many failed attempts. Try again later.' });
  }

  const key = req.headers['x-api-key'];
  if (!key) {
    recordFailure(ip);
    return res.status(401).json({ error: 'Missing API key' });
  }

  if (safeEqual(key, ADMIN_KEY)) {
    return next();
  }

  recordFailure(ip);
  return res.status(401).json({ error: 'Invalid API key' });
}

// Periodic cleanup of expired failedAttempts entries (every 5 minutes)
setInterval(() => pruneExpired(Date.now()), 300_000).unref();
