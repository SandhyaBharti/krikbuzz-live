import { describe, expect, it } from 'vitest';
import { Ball } from '../src/models/Ball.js';

const validBall = (overrides = {}) => new Ball({
  matchId: 'demo',
  innings: 1,
  seq: 12,
  over: 1,
  ball: 3,
  batter: 'S. Iyer',
  bowler: 'D. Chahar',
  batterRuns: 4,
  extras: 0,
  extraType: null,
  totalRuns: 4,
  wicket: false,
  legal: true,
  ...overrides
});

describe('Ball model', () => {
  it('accepts the delivery fields and assigns a timestamp', async () => {
    const ball = validBall();
    await expect(ball.validate()).resolves.toBeUndefined();
    expect(ball.createdAt).toBeInstanceOf(Date);
    expect(ball.toObject()).toMatchObject({
      matchId: 'demo', innings: 1, seq: 12, over: 1, ball: 3,
      batter: 'S. Iyer', bowler: 'D. Chahar', batterRuns: 4,
      extras: 0, totalRuns: 4, wicket: false, legal: true
    });
  });

  it('stores extras and illegal deliveries', async () => {
    const ball = validBall({
      ball: 2, batterRuns: 0, extras: 1, extraType: 'wide',
      totalRuns: 1, legal: false
    });
    await expect(ball.validate()).resolves.toBeUndefined();
    expect(ball).toMatchObject({ extras: 1, extraType: 'wide', totalRuns: 1, legal: false });
  });

  it('supports structured wicket details while retaining the wicket flag', async () => {
    const ball = validBall({
      wicket: true,
      batterRuns: 0,
      totalRuns: 0,
      wicketInfo: { kind: 'caught', playerOut: 'S. Iyer', fielder: 'R. Sharma', creditedToBowler: true }
    });
    await expect(ball.validate()).resolves.toBeUndefined();
    expect(ball.wicket).toBe(true);
    expect(ball.wicketInfo.toObject()).toEqual({
      kind: 'caught', playerOut: 'S. Iyer', fielder: 'R. Sharma', creditedToBowler: true
    });
  });

  it('rejects fractional sequence and score values', async () => {
    const ball = validBall({ seq: 2.5, batterRuns: 1.5 });
    const error = await ball.validate().catch(value => value);
    expect(error.errors.seq).toBeDefined();
    expect(error.errors.batterRuns).toBeDefined();
  });

  it('declares a unique (matchId, seq) index', () => {
    const index = Ball.schema.indexes().find(([keys]) => keys.matchId === 1 && keys.seq === 1);
    expect(index).toBeDefined();
    expect(index[1].unique).toBe(true);
  });
});
