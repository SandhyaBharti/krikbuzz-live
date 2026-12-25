import { MatchCounter } from '../models/MatchCounter.js';

const isDuplicateKey = error => error?.code === 11000;

/**
 * Atomically increments and returns the persistent per-match sequence.
 * MongoDB serializes $inc for a counter document; the unique matchId index
 * also protects concurrent first-time upserts. A duplicate-key upsert race
 * retries against the counter document created by the winning request.
 */
export async function allocateNextSequence(matchId, { Counter = MatchCounter, maxAttempts = 5 } = {}) {
  if (typeof matchId !== 'string' || matchId.trim().length === 0) {
    throw new TypeError('matchId must be a non-empty string.');
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new TypeError('maxAttempts must be a positive integer.');
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const counter = await Counter.findOneAndUpdate(
        { matchId: matchId.trim() },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: 'after' }
      );
      const seq = counter?.seq ?? counter?.value?.seq;
      if (!Number.isSafeInteger(seq) || seq < 1) {
        throw new Error(`Counter returned an invalid sequence for match ${matchId}.`);
      }
      return seq;
    } catch (error) {
      if (!isDuplicateKey(error) || attempt === maxAttempts) throw error;
    }
  }

  throw new Error(`Could not allocate a sequence for match ${matchId}.`);
}

