import { describe, expect, it, vi } from 'vitest';
import { getScore } from '../src/services/scoreService.js';

function modelsFor(currentInnings, storedBalls) {
  const findMatch = vi.fn().mockReturnValue({ lean: async () => ({ matchId: 'demo', innings: currentInnings }) });
  const findBalls = vi.fn(query => ({
    sort: () => ({
      lean: async () => storedBalls
        .filter(ball => ball.matchId === query.matchId && ball.innings === query.innings)
        .sort((a, b) => a.seq - b.seq)
    })
  }));
  return { models: { Match: { findOne: findMatch }, Ball: { find: findBalls } }, findBalls };
}

const delivery = (seq, overrides = {}) => ({
  matchId: 'demo', innings: 1, seq, totalRuns: 0, batterRuns: 0, extras: 0,
  extraType: null, legal: true, wicket: false, ...overrides
});

describe('score service', () => {
  it('returns a zero score for an innings with no stored deliveries', async () => {
    const { models } = modelsFor(1, []);
    await expect(getScore(models, 'demo')).resolves.toEqual({
      innings: 1, runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: '0.00'
    });
  });

  it('includes batter runs and extras while wides and no-balls stay illegal', async () => {
    const balls = [
      delivery(1, { batterRuns: 4, totalRuns: 4 }),
      delivery(2, { batterRuns: 0, extras: 1, totalRuns: 1, extraType: 'wide', legal: false }),
      delivery(3, { batterRuns: 1, extras: 1, totalRuns: 2, extraType: 'no-ball', legal: false }),
      delivery(4, { batterRuns: 0, extras: 2, totalRuns: 2, extraType: 'bye', legal: true })
    ];
    const { models } = modelsFor(1, balls);
    await expect(getScore(models, 'demo')).resolves.toEqual({
      innings: 1, runs: 9, wickets: 0, legalBalls: 2, overs: '0.2', runRate: '27.00'
    });
  });

  it('does not count wide or no-ball as legal even if stored legal is accidentally true', async () => {
    const balls = [
      delivery(1, { extras: 1, totalRuns: 1, extraType: 'wide', legal: true }),
      delivery(2, { batterRuns: 1, extras: 1, totalRuns: 2, extraType: 'no-ball', legal: true })
    ];
    const { models } = modelsFor(1, balls);
    const score = await getScore(models, 'demo');
    expect(score.legalBalls).toBe(0);
    expect(score.overs).toBe('0.0');
    expect(score.runRate).toBe('0.00');
    expect(score.runs).toBe(3);
  });

  it('formats overs after a completed over and counts wickets', async () => {
    const balls = Array.from({ length: 7 }, (_, index) => delivery(index + 1, {
      batterRuns: index === 6 ? 4 : 1,
      totalRuns: index === 6 ? 4 : 1,
      wicket: index === 5
    }));
    const { models } = modelsFor(1, balls);
    await expect(getScore(models, 'demo')).resolves.toEqual({
      innings: 1, runs: 10, wickets: 1, legalBalls: 7, overs: '1.1', runRate: '8.57'
    });
  });

  it('queries only the current innings and excludes earlier innings deliveries', async () => {
    const balls = [
      delivery(1, { innings: 1, totalRuns: 100, legal: true }),
      delivery(2, { innings: 2, totalRuns: 7, legal: true, wicket: true })
    ];
    const { models, findBalls } = modelsFor(2, balls);
    await expect(getScore(models, 'demo')).resolves.toEqual({
      innings: 2, runs: 7, wickets: 1, legalBalls: 1, overs: '0.1', runRate: '42.00'
    });
    expect(findBalls).toHaveBeenCalledWith({ matchId: 'demo', innings: 2 });
  });

  it('returns null when the match does not exist', async () => {
    const models = { Match: { findOne: () => ({ lean: async () => null }) }, Ball: { find: vi.fn() } };
    await expect(getScore(models, 'missing')).resolves.toBeNull();
    expect(models.Ball.find).not.toHaveBeenCalled();
  });
});
