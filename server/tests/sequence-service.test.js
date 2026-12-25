import { describe, expect, it, vi } from 'vitest';
import { allocateNextSequence } from '../src/services/sequenceService.js';
import { MatchCounter } from '../src/models/MatchCounter.js';

function createAtomicCounter() {
  const values = new Map();
  const Counter = {
    findOneAndUpdate: vi.fn(async ({ matchId }, update) => {
      const seq = (values.get(matchId) || 0) + update.$inc.seq;
      values.set(matchId, seq);
      return { matchId, seq };
    })
  };
  return { Counter, values };
}

describe('persistent match sequence allocation', () => {
  it('declares a unique counter document per match', () => {
    const index = MatchCounter.schema.indexes().find(([keys]) => keys.matchId === 1);
    expect(index?.[1].unique).toBe(true);
  });

  it('starts at one and increments independently per match', async () => {
    const { Counter } = createAtomicCounter();
    await expect(allocateNextSequence('demo', { Counter })).resolves.toBe(1);
    await expect(allocateNextSequence('demo', { Counter })).resolves.toBe(2);
    await expect(allocateNextSequence('other-match', { Counter })).resolves.toBe(1);
  });

  it('allocates unique increasing values under concurrent calls', async () => {
    const { Counter } = createAtomicCounter();
    const allocated = await Promise.all(
      Array.from({ length: 100 }, () => allocateNextSequence('demo', { Counter }))
    );
    expect(new Set(allocated).size).toBe(100);
    expect([...allocated].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1)
    );
  });

  it('retries a duplicate-key race during initial counter creation', async () => {
    const { Counter } = createAtomicCounter();
    const duplicate = Object.assign(new Error('duplicate upsert race'), { code: 11000 });
    Counter.findOneAndUpdate.mockRejectedValueOnce(duplicate);
    await expect(allocateNextSequence('demo', { Counter })).resolves.toBe(1);
    expect(Counter.findOneAndUpdate).toHaveBeenCalledTimes(2);
  });

  it('continues from persisted counter state on later allocation', async () => {
    const { Counter, values } = createAtomicCounter();
    await expect(allocateNextSequence('demo', { Counter })).resolves.toBe(1);
    expect(values.get('demo')).toBe(1);
    await expect(allocateNextSequence('demo', { Counter })).resolves.toBe(2);
  });

  it('rejects an empty match id without touching the counter', async () => {
    const { Counter } = createAtomicCounter();
    await expect(allocateNextSequence('  ', { Counter })).rejects.toThrow('matchId must be a non-empty string');
    expect(Counter.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

