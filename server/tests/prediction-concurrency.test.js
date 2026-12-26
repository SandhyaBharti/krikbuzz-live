import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';
import { makeMatchRoutes } from '../src/routes/matchRoutes.js';
import { createMatchEngine } from '../src/services/matchEngine.js';
import { createMatchOperationQueue } from '../src/services/matchOperationQueue.js';

const secret = 'prediction-concurrency-test-secret-long-enough';
const fanId = new mongoose.Types.ObjectId();
const token = jwt.sign({}, secret, { subject: String(fanId), issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

async function waitUntil(predicate) {
  while (!predicate()) await new Promise(resolve => setImmediate(resolve));
}

function createHarness({ balls = [], predictions = [], beforeMatchLean, beforeBallCreate } = {}) {
  const state = {
    match: {
      matchId: 'demo', teamA: 'Mumbai', teamB: 'Chennai', status: 'live', format: 'T20', innings: 1,
      async save() {}
    },
    balls: [...balls], predictions: predictions.map(row => ({ ...row })), seq: balls.reduce((max, ball) => Math.max(max, ball.seq), 0),
    events: []
  };
  const Match = {
    findOne: vi.fn(() => ({
      lean: async () => {
        await beforeMatchLean?.();
        return state.match;
      },
      then: (resolve, reject) => Promise.resolve(state.match).then(resolve, reject)
    }))
  };
  const Ball = {
    find: vi.fn(query => ({
      sort: () => ({
        lean: async () => state.balls.filter(ball =>
          ball.matchId === query.matchId && ball.innings === query.innings
        ).sort((a, b) => a.seq - b.seq)
      })
    })),
    exists: vi.fn(async query => state.balls.some(ball =>
      ball.matchId === query.matchId && ball.innings === query.innings && ball.over === query.over
    )),
    create: vi.fn(async ball => {
      await beforeBallCreate?.(ball);
      state.balls.push({ ...ball });
      state.events.push('delivery');
      return { ...ball, toObject() { return { ...ball }; } };
    })
  };
  const Prediction = {
    create: vi.fn(async prediction => {
      if (state.predictions.some(row =>
        String(row.userId) === String(prediction.userId) && row.matchId === prediction.matchId &&
        row.innings === prediction.innings && row.over === prediction.over
      )) throw Object.assign(new Error('duplicate key'), { code: 11000 });
      state.events.push('prediction');
      const saved = { _id: new mongoose.Types.ObjectId(), ...prediction, actualRuns: null, points: 0, status: 'pending' };
      state.predictions.push(saved);
      return saved;
    }),
    findById: vi.fn(async id => {
      const row = state.predictions.find(item => String(item._id) === String(id));
      if (!row) return null;
      return {
        ...row,
        async save() {
          Object.assign(row, this);
          state.events.push('prediction-edit');
        }
      };
    })
  };
  const MatchCounter = {
    findOneAndUpdate: async (_query, update) => {
      state.seq += update.$inc.seq;
      return { seq: state.seq };
    }
  };
  const models = { Match, Ball, Prediction, MatchCounter };
  const operationQueue = createMatchOperationQueue();
  const engine = createMatchEngine({ models, operationQueue, random: () => 0 });
  const app = createApp({ matchRoutes: makeMatchRoutes({ models, operationQueue }) });
  return { app, engine, models, operationQueue, state, Ball, Prediction };
}

function authorized(req) {
  return req.set('Authorization', `Bearer ${token}`);
}

beforeEach(() => {
  process.env.JWT_SECRET = secret;
  User.findById.mockResolvedValue({ _id: fanId, role: 'fan' });
});

describe('per-match prediction and delivery serialization', () => {
  it('keeps delivery persistence queued while a prediction holds the match queue', async () => {
    const targetLookupStarted = deferred();
    const releaseTargetLookup = deferred();
    let firstLookup = true;
    const harness = createHarness({
      beforeMatchLean: async () => {
        if (!firstLookup) return;
        firstLookup = false;
        targetLookupStarted.resolve();
        await releaseTargetLookup.promise;
      }
    });

    const predictionPromise = authorized(request(harness.app).post('/api/matches/demo/predictions'))
      .send({ innings: 1, over: 0, bucket: '6-10' }).then(response => response);
    await targetLookupStarted.promise;
    const deliveryPromise = harness.engine.deliver();
    await waitUntil(() => harness.operationQueue.pendingFor('demo') === 2);

    expect(harness.Ball.create).not.toHaveBeenCalled();
    releaseTargetLookup.resolve();
    const [response] = await Promise.all([predictionPromise, deliveryPromise]);

    expect(response.status).toBe(201);
    expect(harness.state.events).toEqual(['prediction', 'delivery']);
  });

  it('queues a prediction behind an in-flight delivery and rejects that started over after persistence', async () => {
    const deliveryStarted = deferred();
    const finishDelivery = deferred();
    const initialBalls = Array.from({ length: 6 }, (_, index) => ({
      matchId: 'demo', innings: 1, seq: index + 1, over: 0, totalRuns: 0, legal: true, wicket: false
    }));
    const harness = createHarness({
      balls: initialBalls,
      beforeBallCreate: async ball => {
        if (ball.over !== 1) return;
        deliveryStarted.resolve();
        await finishDelivery.promise;
      }
    });

    const deliveryPromise = harness.engine.deliver();
    await deliveryStarted.promise;
    const predictionPromise = authorized(request(harness.app).post('/api/matches/demo/predictions'))
      .send({ innings: 1, over: 1, bucket: '0-5' }).then(response => response);
    await waitUntil(() => harness.operationQueue.pendingFor('demo') === 2);

    expect(harness.Ball.exists).not.toHaveBeenCalled();
    finishDelivery.resolve();
    await deliveryPromise;
    const response = await predictionPromise;

    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/target does not match/);
    expect(harness.state.balls.some(ball => ball.innings === 1 && ball.over === 1)).toBe(true);
    expect(harness.Prediction.create).not.toHaveBeenCalled();
  });

  it('queues an edit behind delivery persistence and rejects the edit after the over starts', async () => {
    const deliveryStarted = deferred();
    const finishDelivery = deferred();
    const initialBalls = Array.from({ length: 6 }, (_, index) => ({
      matchId: 'demo', innings: 1, seq: index + 1, over: 0, totalRuns: 0, legal: true, wicket: false
    }));
    const prediction = {
      _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 1,
      bucket: '0-5', actualRuns: null, points: 0, status: 'pending'
    };
    const harness = createHarness({
      balls: initialBalls,
      predictions: [prediction],
      beforeBallCreate: async ball => {
        if (ball.over !== 1) return;
        deliveryStarted.resolve();
        await finishDelivery.promise;
      }
    });

    const deliveryPromise = harness.engine.deliver();
    await deliveryStarted.promise;
    const editPromise = authorized(request(harness.app).patch(`/api/matches/demo/predictions/${prediction._id}`))
      .send({ bucket: '6-10' }).then(response => response);
    await waitUntil(() => harness.operationQueue.pendingFor('demo') === 2);

    expect(harness.Prediction.findById).not.toHaveBeenCalled();
    finishDelivery.resolve();
    await deliveryPromise;
    const response = await editPromise;

    expect(response.status).toBe(409);
    expect(harness.Prediction.findById).toHaveBeenCalledWith(String(prediction._id));
    expect(harness.state.predictions[0].bucket).toBe('0-5');
    expect(harness.state.events).toEqual(['delivery']);
  });

  it('accepts a prediction for a genuinely upcoming over after previous deliveries', async () => {
    const { app, Prediction } = createHarness({
      balls: [{ matchId: 'demo', innings: 1, seq: 1, over: 0, totalRuns: 1, legal: true }]
    });
    const response = await authorized(request(app).post('/api/matches/demo/predictions'))
      .send({ innings: 1, over: 1, bucket: '11+' });
    expect(response.status).toBe(201);
    expect(Prediction.create).toHaveBeenCalledWith({
      userId: fanId, matchId: 'demo', innings: 1, over: 1, bucket: '11+'
    });
  });

  it('allows different matches to proceed independently', async () => {
    const queue = createMatchOperationQueue();
    const holdMatchA = deferred();
    const matchAStarted = deferred();
    const a = queue.run('match-a', async () => {
      matchAStarted.resolve();
      await holdMatchA.promise;
      return 'a';
    });
    await matchAStarted.promise;
    await expect(queue.run('match-b', async () => 'b')).resolves.toBe('b');
    expect(queue.pendingFor('match-a')).toBe(1);
    expect(queue.pendingFor('match-b')).toBe(0);
    holdMatchA.resolve();
    await expect(a).resolves.toBe('a');
    expect(queue.size).toBe(0);
  });

  it('releases the queue after a synchronous throw and lets the next operation complete', async () => {
    const queue = createMatchOperationQueue();
    await expect(queue.run('demo', () => { throw new Error('expected sync failure'); }))
      .rejects.toThrow('expected sync failure');
    await expect(queue.run('demo', async () => 'recovered')).resolves.toBe('recovered');
    expect(queue.size).toBe(0);
  });

  it('runs an already-waiting operation after the current operation rejects', async () => {
    const queue = createMatchOperationQueue();
    const started = deferred();
    const failFirst = deferred();
    const first = queue.run('demo', async () => {
      started.resolve();
      await failFirst.promise;
    });
    await started.promise;
    const second = queue.run('demo', async () => 'second completed');
    expect(queue.pendingFor('demo')).toBe(2);

    const firstResult = expect(first).rejects.toThrow('expected queued failure');
    failFirst.reject(new Error('expected queued failure'));
    await firstResult;
    await expect(second).resolves.toBe('second completed');
    expect(queue.size).toBe(0);
  });

  it('also releases the queue after a rejected promise', async () => {
    const queue = createMatchOperationQueue();
    await expect(queue.run('demo', () => Promise.reject(new Error('expected promise failure'))))
      .rejects.toThrow('expected promise failure');
    await expect(queue.run('demo', async () => 'recovered')).resolves.toBe('recovered');
    expect(queue.size).toBe(0);
  });
});
