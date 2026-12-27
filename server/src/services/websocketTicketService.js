
import { createHash, randomBytes } from 'node:crypto';

const DEFAULT_TTL_MS = 30_000;

export function createWebSocketTicketService({
  now = Date.now,
  ttlMs = DEFAULT_TTL_MS
} = {}) {
  const tickets = new Map();

  function issue({ userId, matchId }) {
    if (!userId || typeof matchId !== 'string' || !matchId) {
      throw new TypeError('A user and match are required.');
    }

    const token = randomBytes(32).toString('base64url');
    const key = createHash('sha256').update(token).digest('hex');

    tickets.set(key, {
      userId: String(userId),
      matchId,
      expiresAt: now() + ttlMs
    });

    return { ticket: token, expiresIn: Math.ceil(ttlMs / 1000) };
  }

  function consume(token, matchId) {
    if (typeof token !== 'string' || token.length < 32 || token.length > 128) {
      return null;
    }

    const key = createHash('sha256').update(token).digest('hex');
    const entry = tickets.get(key);

    // Delete before returning so the ticket cannot be reused.
    tickets.delete(key);

    if (!entry || entry.expiresAt <= now() || entry.matchId !== matchId) {
      return null;
    }

    return { userId: entry.userId, matchId: entry.matchId };
  }

  function cleanup() {
    const currentTime = now();

    for (const [key, entry] of tickets) {
      if (entry.expiresAt <= currentTime) tickets.delete(key);
    }
  }

  return { issue, consume, cleanup };
}

export const websocketTicketService = createWebSocketTicketService();
