import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { Prediction } from '../src/models/Prediction.js';

const makePrediction = (overrides = {}) => new Prediction({
  userId: new mongoose.Types.ObjectId(),
  matchId: 'demo',
  innings: 1,
  over: 0,
  predictedRange: '6-10',
  ...overrides
});

async function validationError(document) {
  return document.validate().then(() => null, error => error);
}

describe('Prediction model', () => {
  it('accepts a valid prediction with a User reference and demo match id', async () => {
    const prediction = makePrediction();
    await expect(prediction.validate()).resolves.toBeUndefined();
    expect(prediction.userId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(prediction.matchId).toBe('demo');
    expect(Prediction.schema.options.timestamps).toBe(true);
  });

  it.each(['0-5', '6-10', '11-15', '16+'])(
    'accepts prediction range %s', async predictedRange => {
      await expect(makePrediction({ predictedRange }).validate()).resolves.toBeUndefined();
    }
  );

  it('rejects an unsupported prediction range', async () => {
    const error = await validationError(makePrediction({ predictedRange: '11+' }));
    expect(error.errors.predictedRange).toBeDefined();
  });

  it('requires userId, matchId, innings, over, and predictedRange', async () => {
    const prediction = new Prediction({});
    const error = await validationError(prediction);
    for (const field of ['userId', 'matchId', 'innings', 'over', 'predictedRange']) {
      expect(error.errors[field]).toBeDefined();
    }
  });

  it.each([
    ['innings', 0], ['innings', -1], ['innings', 1.5],
    ['over', -1], ['over', 0.5]
  ])('rejects invalid %s value %s', async (field, value) => {
    const error = await validationError(makePrediction({ [field]: value }));
    expect(error.errors[field]).toBeDefined();
  });

  it('rejects negative points and actual runs', async () => {
    const error = await validationError(makePrediction({ points: -1, actualRuns: -2 }));
    expect(error.errors.points).toBeDefined();
    expect(error.errors.actualRuns).toBeDefined();
  });

  it('defaults pending predictions to zero points and null actual runs', async () => {
    const prediction = makePrediction();
    await prediction.validate();
    expect(prediction.status).toBe('pending');
    expect(prediction.points).toBe(0);
    expect(prediction.actualRuns).toBeNull();
  });

  it('requires scoring data before a prediction can be marked scored', async () => {
    const error = await validationError(makePrediction({ status: 'scored' }));
    expect(error.errors.actualRuns).toBeDefined();
    await expect(makePrediction({ status: 'scored', actualRuns: 8, points: 10 }).validate())
      .resolves.toBeUndefined();
    await expect(makePrediction({ status: 'scored', actualRuns: 8, points: 0 }).validate())
      .resolves.toBeUndefined();
  });

  it('rejects a scored prediction with 3 points', async () => {
    const error = await validationError(makePrediction({ status: 'scored', actualRuns: 8, points: 3 }));
    expect(error.errors.points).toBeDefined();
  });
  it('rejects scoring data or points on a pending prediction', async () => {
    const withRuns = await validationError(makePrediction({ actualRuns: 8 }));
    const withPoints = await validationError(makePrediction({ points: 3 }));
    expect(withRuns.errors.actualRuns).toBeDefined();
    expect(withPoints.errors.points).toBeDefined();
  });

  it('declares the one-prediction-per-user/match/innings/over unique index', () => {
    const index = Prediction.schema.indexes().find(([keys]) =>
      keys.userId === 1 && keys.matchId === 1 && keys.innings === 1 && keys.over === 1
    );
    expect(index).toBeDefined();
    expect(index[1].unique).toBe(true);
  });

  it('declares match/innings/over and user lookup indexes', () => {
    const indexes = Prediction.schema.indexes().map(([keys]) => keys);
    expect(indexes).toContainEqual({ matchId: 1, innings: 1, over: 1 });
    expect(indexes).toContainEqual({ userId: 1, createdAt: -1 });
  });
});


