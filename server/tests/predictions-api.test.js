import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';
import { makeMatchRoutes } from '../src/routes/matchRoutes.js';

const secret = 'prediction-api-test-secret-long-enough';
const fanId = new mongoose.Types.ObjectId();
const otherId = new mongoose.Types.ObjectId();
const fanToken = jwt.sign({}, secret, { subject: String(fanId) });

function createHarness({ match = { matchId: 'demo', status: 'live', format: 'T20', innings: 1 }, balls = [], predictions = [] } = {}) {
  const data = [...predictions];
  const Match = {
    findOne: vi.fn(() => ({ lean: async () => match })),
    exists: vi.fn(async ({ matchId }) => match?.matchId === matchId)
  };
  const Ball = {
    find: vi.fn(query => ({
      sort: vi.fn(() => ({
        lean: async () => balls.filter(ball => ball.matchId === query.matchId && ball.innings === query.innings)
          .sort((a, b) => a.seq - b.seq)
      }))
    })),
    exists: vi.fn(async query => balls.some(ball => ball.matchId === query.matchId && ball.innings === query.innings && ball.over === query.over))
  };
  const Prediction = {
    create: vi.fn(async fields => {
      const duplicate = data.some(row => String(row.userId) === String(fields.userId) && row.matchId === fields.matchId && row.innings === fields.innings && row.over === fields.over);
      if (duplicate) throw Object.assign(new Error('duplicate key'), { code: 11000 });
      const row = { _id: new mongoose.Types.ObjectId(), ...fields, actualRuns: null, points: 0, status: 'pending', createdAt: new Date(), updatedAt: new Date() };
      data.push(row);
      return row;
    }),
    findById: vi.fn(async id => {
      const row = data.find(item => String(item._id) === String(id));
      return row ? { ...row, async save() { Object.assign(data.find(item => String(item._id) === String(id)), this); } } : null;
    }),
    find: vi.fn(query => ({
      sort: vi.fn(() => ({
        lean: async () => data.filter(row => row.matchId === query.matchId && String(row.userId) === String(query.userId))
          .sort((a, b) => a.innings - b.innings || a.over - b.over)
      }))
    }))
  };
  const app = createApp({ matchRoutes: makeMatchRoutes({ models: { Match, Ball, Prediction, MatchCounter: {} } }) });
  return { app, Match, Ball, Prediction, data };
}

function authorized(req) {
  return req.set('Authorization', `Bearer ${fanToken}`);
}

beforeEach(() => {
  process.env.JWT_SECRET = secret;
  User.findById.mockImplementation(async id => String(id) === String(fanId) ? { _id: fanId, role: 'fan' } : null);
});

describe('prediction submission, editing and personal history APIs', () => {
  it('requires authentication for all prediction endpoints', async () => {
    const { app } = createHarness();
    expect((await request(app).post('/api/matches/demo/predictions').send({ predictedRange: '0-5' })).status).toBe(401);
    expect((await request(app).patch(`/api/matches/demo/predictions/${new mongoose.Types.ObjectId()}`).send({ predictedRange: '0-5' })).status).toBe(401);
    expect((await request(app).get('/api/matches/demo/predictions/me')).status).toBe(401);
  });

  it('submits for the server-derived upcoming over and ignores protected client fields', async () => {
    const { app, Prediction } = createHarness({ balls: [{ matchId: 'demo', innings: 1, seq: 8, over: 1, legal: false, extraType: 'wide' }] });
    const response = await authorized(request(app).post('/api/matches/demo/predictions')).send({
      predictedRange: '11-15', userId: String(otherId), points: 10, actualRuns: 42, status: 'scored', innings: 9, over: 99
    });
    expect(response.status).toBe(201);
    expect(response.body.prediction).toMatchObject({ matchId: 'demo', innings: 1, over: 2, predictedRange: '11-15', points: 0, actualRuns: null, status: 'pending' });
    expect(response.body.prediction).not.toHaveProperty('userId');
    expect(Prediction.create).toHaveBeenCalledWith({ userId: fanId, matchId: 'demo', innings: 1, over: 2, predictedRange: '11-15' });
  });

  it.each(['0-5', '6-10', '11-15', '16+'])('accepts supported prediction range %s', async predictedRange => {
    const { app } = createHarness();
    expect((await authorized(request(app).post('/api/matches/demo/predictions')).send({ predictedRange })).status).toBe(201);
  });

  it('rejects an invalid range and does not create a prediction', async () => {
    const { app, Prediction } = createHarness();
    expect((await authorized(request(app).post('/api/matches/demo/predictions')).send({ predictedRange: '5-10' })).status).toBe(400);
    expect(Prediction.create).not.toHaveBeenCalled();
  });

  it('returns 404 for missing matches and 409 for inactive matches', async () => {
    const missing = createHarness({ match: null });
    expect((await authorized(request(missing.app).post('/api/matches/demo/predictions')).send({ predictedRange: '0-5' })).status).toBe(404);
    const inactive = createHarness({ match: { matchId: 'demo', status: 'completed', format: 'T20', innings: 1 } });
    expect((await authorized(request(inactive.app).post('/api/matches/demo/predictions')).send({ predictedRange: '0-5' })).status).toBe(409);
  });

  it('returns 409 for duplicates, including concurrent submissions', async () => {
    const { app } = createHarness();
    const submit = () => authorized(request(app).post('/api/matches/demo/predictions')).send({ predictedRange: '6-10' });
    const responses = await Promise.all([submit(), submit()]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  });

  it('uses the active match innings and treats persisted deliveries as over starts', async () => {
    const { app } = createHarness({
      match: { matchId: 'demo', status: 'live', format: 'T20', innings: 2 },
      balls: [{ matchId: 'demo', innings: 1, seq: 1, over: 0, legal: true }]
    });
    const response = await authorized(request(app).post('/api/matches/demo/predictions')).send({ predictedRange: '0-5' });
    expect(response.body.prediction).toMatchObject({ innings: 2, over: 0 });
  });

  it('edits an owned prediction while its target over has not started', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 0, predictedRange: '0-5', actualRuns: null, points: 0, status: 'pending' };
    const { app } = createHarness({ predictions: [row] });
    const response = await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ predictedRange: '16+' , points: 10, over: 4 });
    expect(response.status).toBe(200);
    expect(response.body.prediction).toMatchObject({ predictedRange: '16+', innings: 1, over: 0, points: 0, status: 'pending' });
  });

  it('rejects an edit after the first delivery of the target over', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 0, predictedRange: '0-5', status: 'pending' };
    const { app } = createHarness({ predictions: [row], balls: [{ matchId: 'demo', innings: 1, seq: 1, over: 0, legal: false, extraType: 'no-ball' }] });
    expect((await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ predictedRange: '6-10' })).status).toBe(409);
  });

  it('hides another user prediction and rejects malformed prediction ids', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: otherId, matchId: 'demo', innings: 1, over: 0, predictedRange: '0-5', status: 'pending' };
    const { app } = createHarness({ predictions: [row] });
    expect((await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ predictedRange: '6-10' })).status).toBe(404);
    expect((await authorized(request(app).patch('/api/matches/demo/predictions/not-an-id')).send({ predictedRange: '6-10' })).status).toBe(400);
  });

  it('returns only the caller history, sorted by innings and over without protected fields', async () => {
    const ownLate = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 2, over: 1, predictedRange: '16+', actualRuns: null, points: 0, status: 'pending', passwordHash: 'secret' };
    const ownEarly = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 4, predictedRange: '6-10', actualRuns: 8, points: 10, status: 'scored' };
    const other = { _id: new mongoose.Types.ObjectId(), userId: otherId, matchId: 'demo', innings: 1, over: 0, predictedRange: '0-5', status: 'pending' };
    const { app } = createHarness({ predictions: [ownLate, other, ownEarly] });
    const response = await authorized(request(app).get('/api/matches/demo/predictions/me'));
    expect(response.status).toBe(200);
    expect(response.body.predictions.map(item => [item.innings, item.over])).toEqual([[1, 4], [2, 1]]);
    expect(response.body.predictions[0]).not.toHaveProperty('userId');
    expect(response.body.predictions[0]).not.toHaveProperty('passwordHash');
  });

  it('returns an empty personal history when the user has no predictions', async () => {
    const { app } = createHarness();
    expect((await authorized(request(app).get('/api/matches/demo/predictions/me'))).body).toEqual({ predictions: [] });
  });
});
