import { describe, expect, it, vi } from 'vitest';
import {
  actualRunsForOver,
  predictionBucketForRuns,
  pointsForPrediction,
  predictionRangeForRuns,
  pointsForLegacyPrediction,
  scoreCompletedOver
} from '../src/services/predictionService.js';

function createModels({ balls = [], predictions = [] } = {}) {
  const state = { balls: [...balls], predictions: predictions.map(row => ({ ...row })) };
  const Ball = {
    find: vi.fn(query => ({
      sort: () => ({
        lean: async () => state.balls.filter(ball =>
          ball.matchId === query.matchId && ball.innings === query.innings && ball.over === query.over
        ).sort((a, b) => a.seq - b.seq)
      })
    }))
  };
  const Prediction = {
    find: vi.fn(query => ({
      lean: async () => state.predictions.filter(row =>
        row.matchId === query.matchId && row.innings === query.innings && row.over === query.over && row.status === query.status
      ).map(row => ({ ...row }))
    })),
    updateOne: vi.fn(async (query, update) => {
      const row = state.predictions.find(item => String(item._id) === String(query._id) && item.status === query.status);
      if (!row) return { modifiedCount: 0 };
      Object.assign(row, update.$set);
      return { modifiedCount: 1 };
    })
  };
  return { models: { Ball, Prediction }, state, Ball, Prediction };
}

const ball = (seq, overrides = {}) => ({
  matchId: 'demo', innings: 1, over: 0, seq, totalRuns: 1, legal: true, extraType: null, ...overrides
});
const prediction = (id, bucket, overrides = {}) => ({
  _id: id, userId: `user-${id}`, matchId: 'demo', innings: 1, over: 0,
  bucket, points: 0, actualRuns: null, status: 'pending', ...overrides
});
const legacyPrediction = (id, predictedRange, overrides = {}) => ({
  _id: id, userId: `user-${id}`, matchId: 'demo', innings: 1, over: 0,
  predictedRange, points: 0, actualRuns: null, status: 'pending', ...overrides
});
const overId = { matchId: 'demo', innings: 1, over: 0 };
const sixLegal = () => Array.from({ length: 6 }, (_, index) => ball(index + 1));

describe('prediction scoring service', () => {
  it.each([
    [0, '0-5'], [5, '0-5'], [6, '6-10'], [10, '6-10'],
    [11, '11+'], [15, '11+'], [16, '11+'], [40, '11+']
  ])('maps %i actual runs to official bucket %s', (runs, bucket) => {
    expect(predictionBucketForRuns(runs)).toBe(bucket);
  });

  it('awards 10 exact, 3 adjacent, and 0 non-adjacent points', () => {
    expect(pointsForPrediction('6-10', 8)).toBe(10);
    expect(pointsForPrediction('0-5', 8)).toBe(3);
    expect(pointsForPrediction('11+', 8)).toBe(3);
    expect(pointsForPrediction('0-5', 16)).toBe(0);
    expect(pointsForPrediction('11+', 5)).toBe(0);
  });

  it.each([
    ['0-5', 0], ['0-5', 5], ['6-10', 6], ['6-10', 10], ['11+', 11], ['11+', 100]
  ])('awards 10 at official bucket boundary %s / %i runs', (bucket, runs) => {
    expect(pointsForPrediction(bucket, runs)).toBe(10);
  });

  it('keeps legacy scoring boundaries and does not reinterpret old upper ranges', () => {
    expect(predictionRangeForRuns(15)).toBe('11-15');
    expect(pointsForLegacyPrediction('11-15', 13)).toBe(10);
    expect(pointsForLegacyPrediction('16+', 13)).toBe(0);
  });

  it('includes wide and no-ball runs but does not count them as legal deliveries', async () => {
    const balls = [
      ball(1, { totalRuns: 1, extraType: 'wide', legal: false }),
      ball(2, { totalRuns: 2, extraType: 'no-ball', legal: false }),
      ball(3, { totalRuns: 1 }), ball(4, { totalRuns: 1 }),
      ball(5, { totalRuns: 1 }), ball(6, { totalRuns: 1 })
    ];
    const { models, state } = createModels({ balls, predictions: [prediction('p1', '6-10')] });
    const result = await scoreCompletedOver(models, overId);
    expect(result).toEqual({ completed: false, actualRuns: null, scoredCount: 0 });
    expect(state.predictions[0].status).toBe('pending');
  });

  it('scores after six legal deliveries even when wides and no-balls add delivery documents', async () => {
    const balls = [
      ball(1, { totalRuns: 1 }), ball(2, { totalRuns: 1 }),
      ball(3, { totalRuns: 2, extraType: 'wide', legal: false }),
      ball(4, { totalRuns: 1 }), ball(5, { totalRuns: 2, extraType: 'no-ball', legal: false }),
      ball(6, { totalRuns: 1 }), ball(7, { totalRuns: 1 }), ball(8, { totalRuns: 1 })
    ];
    const { models, state, Prediction } = createModels({ balls, predictions: [prediction('p1', '6-10')] });
    expect(await scoreCompletedOver(models, overId)).toEqual({ completed: true, actualRuns: 10, scoredCount: 1 });
    expect(state.predictions[0]).toMatchObject({ actualRuns: 10, points: 10, status: 'scored' });
    expect(Prediction.updateOne).toHaveBeenCalledWith(
      { _id: 'p1', status: 'pending' },
      { $set: { actualRuns: 10, points: 10, status: 'scored' } },
      { runValidators: true }
    );
  });

  it('awards correct or zero points independently for multiple users and all ranges', async () => {
    const predictions = [
      prediction('p0', '0-5'), prediction('p1', '6-10'), prediction('p2', '11+')
    ];
    const { models, state } = createModels({
      balls: sixLegal().map(item => ({ ...item, totalRuns: item.seq === 1 ? 16 : 0 })),
      predictions
    });
    const result = await scoreCompletedOver(models, overId);
    expect(result).toEqual({ completed: true, actualRuns: 16, scoredCount: 3 });
    expect(state.predictions.map(row => [row.actualRuns, row.points, row.status])).toEqual([
      [16, 0, 'scored'], [16, 3, 'scored'], [16, 10, 'scored']
    ]);
  });

  it('scores pending legacy records under their old meaning and leaves already-scored points untouched', async () => {
    const predictions = [
      legacyPrediction('old-a', '11-15'),
      legacyPrediction('old-b', '16+'),
      legacyPrediction('old-scored', '11-15', { status: 'scored', actualRuns: 12, points: 10 })
    ];
    const { models, state } = createModels({
      balls: sixLegal().map((item, index) => ({ ...item, totalRuns: index === 0 ? 13 : 0 })),
      predictions
    });
    await scoreCompletedOver(models, overId);
    expect(state.predictions.map(row => [row.predictedRange, row.actualRuns, row.points, row.status])).toEqual([
      ['11-15', 13, 10, 'scored'], ['16+', 13, 0, 'scored'], ['11-15', 12, 10, 'scored']
    ]);
  });

  it('is isolated to the requested match, innings, and over', async () => {
    const balls = [
      ...sixLegal(),
      ...sixLegal().map(item => ({ ...item, matchId: 'other' })),
      ...sixLegal().map(item => ({ ...item, innings: 2 })),
      ...sixLegal().map(item => ({ ...item, over: 1 }))
    ];
    const { models, state } = createModels({ balls, predictions: [prediction('p1', '6-10')] });
    await scoreCompletedOver(models, overId);
    expect(state.predictions[0].status).toBe('scored');
    expect(models.Ball.find).toHaveBeenCalledWith(overId);
    expect(models.Prediction.find).toHaveBeenCalledWith({ ...overId, status: 'pending' });
  });

  it('safely handles no pending predictions', async () => {
    const { models, Prediction } = createModels({ balls: sixLegal() });
    await expect(scoreCompletedOver(models, overId)).resolves.toEqual({ completed: true, actualRuns: 6, scoredCount: 0 });
    expect(Prediction.updateOne).not.toHaveBeenCalled();
  });

  it('does not award points again on retries or concurrent scoring attempts', async () => {
    const { models, state, Prediction } = createModels({ balls: sixLegal(), predictions: [prediction('p1', '6-10')] });
    const results = await Promise.all([
      scoreCompletedOver(models, overId),
      scoreCompletedOver(models, overId)
    ]);
    expect(state.predictions[0]).toMatchObject({ status: 'scored', points: 10 });
    expect(results.reduce((total, result) => total + result.scoredCount, 0)).toBe(1);
    expect(Prediction.updateOne).toHaveBeenCalledTimes(2);
  });

  it('adds only Ball.totalRuns for the over', () => {
    expect(actualRunsForOver([
      ball(1, { totalRuns: 4, batterRuns: 4, extras: 0 }),
      ball(2, { totalRuns: 2, batterRuns: 1, extras: 1 })
    ])).toBe(6);
  });
});
