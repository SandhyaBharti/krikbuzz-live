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
const fanToken = jwt.sign({}, secret, { subject: String(fanId), issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });
const officialBody = (bucket = '0-5', overrides = {}) => ({ innings: 1, over: 0, bucket, ...overrides });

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
    exists: vi.fn(async query => balls.some(ball =>
      ball.matchId === query.matchId && ball.innings === query.innings && ball.over === query.over))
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

describe('official prediction submission and compatible history APIs', () => {
  it('requires authentication for submission, editing, and personal history', async () => {
    const { app } = createHarness();
    expect((await request(app).post('/api/matches/demo/predictions').send(officialBody())).status).toBe(401);
    expect((await request(app).patch(`/api/matches/demo/predictions/${new mongoose.Types.ObjectId()}`).send({ bucket: '6-10' })).status).toBe(401);
    expect((await request(app).get('/api/matches/demo/predictions/me')).status).toBe(401);
  });

  it('accepts the official target and bucket payload while ignoring protected client fields', async () => {
    const balls = [{ matchId: 'demo', innings: 1, seq: 8, over: 1, legal: false, extraType: 'wide' }];
    const { app, Prediction } = createHarness({ balls });
    const response = await authorized(request(app).post('/api/matches/demo/predictions')).send({
      innings: 1, over: 2, bucket: '11+', userId: String(otherId), points: 10,
      actualRuns: 42, status: 'scored', predictedRange: '16+'
    });
    expect(response.status).toBe(201);
    expect(response.body.prediction).toMatchObject({
      matchId: 'demo', innings: 1, over: 2, bucket: '11+', predictedRange: '11+',
      points: 0, actualRuns: null, status: 'pending'
    });
    expect(response.body.prediction).not.toHaveProperty('userId');
    expect(Prediction.create).toHaveBeenCalledWith({ userId: fanId, matchId: 'demo', innings: 1, over: 2, bucket: '11+' });
  });

  it.each(['0-5', '6-10', '11+'])('accepts official bucket %s', async bucket => {
    const { app } = createHarness();
    const response = await authorized(request(app).post('/api/matches/demo/predictions')).send(officialBody(bucket));
    expect(response.status).toBe(201);
    expect(response.body.prediction.bucket).toBe(bucket);
  });

  it('rejects an unsupported bucket', async () => {
    const { app, Prediction } = createHarness();
    const response = await authorized(request(app).post('/api/matches/demo/predictions')).send(officialBody('11-15'));
    expect(response.status).toBe(400);
    expect(Prediction.create).not.toHaveBeenCalled();
  });

  it('rejects missing, invalid, and negative innings/over values', async () => {
    const cases = [
      [{ innings: undefined }, 'innings'],
      [{ over: undefined }, 'over'],
      [{ innings: 0 }, 'innings'],
      [{ innings: 1.5 }, 'innings'],
      [{ innings: '1' }, 'innings'],
      [{ over: -1 }, 'over'],
      [{ over: 0.5 }, 'over'],
      [{ over: '0' }, 'over']
    ];
    const { app, Prediction } = createHarness();
    for (const [override, field] of cases) {
      const body = { ...officialBody(), ...override };
      if (Object.hasOwn(override, field) && override[field] === undefined) delete body[field];
      const response = await authorized(request(app).post('/api/matches/demo/predictions')).send(body);
      expect(response.status, `invalid ${field} ${JSON.stringify(override)}`).toBe(400);
    }
    expect(Prediction.create).not.toHaveBeenCalled();
  });

  it('rejects a client target that differs from the server-allowed upcoming over', async () => {
    const { app, Prediction } = createHarness();
    const response = await authorized(request(app).post('/api/matches/demo/predictions'))
      .send(officialBody('0-5', { over: 4 }));
    expect(response.status).toBe(409);
    expect(response.body.error).toMatch(/target does not match/);
    expect(Prediction.create).not.toHaveBeenCalled();
  });

  it('rejects when the target delivery is persisted between target lookup and the explicit started-over check', async () => {
    // At target lookup, over 0 is the latest delivery and over 1 is upcoming.
    // Simulate the simulator persisting over 1 before Ball.exists runs.
    const balls = [{ matchId: 'demo', innings: 1, seq: 1, over: 0, legal: true }];
    const { app, Prediction, Ball } = createHarness({ balls });
    Ball.exists.mockImplementation(async query =>
      query.matchId === 'demo' && query.innings === 1 && query.over === 1
    );
    const response = await authorized(request(app).post('/api/matches/demo/predictions'))
      .send(officialBody('0-5', { over: 1 }));
    expect(response.status).toBe(409);
    expect(Prediction.create).not.toHaveBeenCalled();
    expect(Ball.exists).toHaveBeenCalledWith({ matchId: 'demo', innings: 1, over: 1 });
  });

  it('returns 404 for missing matches and 409 for inactive matches', async () => {
    const missing = createHarness({ match: null });
    expect((await authorized(request(missing.app).post('/api/matches/demo/predictions')).send(officialBody())).status).toBe(404);
    const inactive = createHarness({ match: { matchId: 'demo', status: 'completed', format: 'T20', innings: 1 } });
    expect((await authorized(request(inactive.app).post('/api/matches/demo/predictions')).send(officialBody())).status).toBe(409);
  });

  it('enforces one prediction per user, match, innings, and over', async () => {
    const { app } = createHarness();
    const submit = () => authorized(request(app).post('/api/matches/demo/predictions')).send(officialBody('6-10'));
    const responses = await Promise.all([submit(), submit()]);
    expect(responses.map(response => response.status).sort()).toEqual([201, 409]);
  });

  it('derives the new innings target from persisted match and ball state', async () => {
    const { app } = createHarness({
      match: { matchId: 'demo', status: 'live', format: 'T20', innings: 2 },
      balls: [{ matchId: 'demo', innings: 1, seq: 1, over: 0, legal: true }]
    });
    const response = await authorized(request(app).post('/api/matches/demo/predictions'))
      .send(officialBody('0-5', { innings: 2 }));
    expect(response.status).toBe(201);
    expect(response.body.prediction).toMatchObject({ innings: 2, over: 0, bucket: '0-5' });
  });

  it('allows an owner to edit a pending prediction before its over starts', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 0, predictedRange: '0-5', actualRuns: null, points: 0, status: 'pending' };
    const { app } = createHarness({ predictions: [row] });
    const response = await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ bucket: '11+' });
    expect(response.status).toBe(200);
    expect(response.body.prediction).toMatchObject({ bucket: '11+', predictedRange: '11+', innings: 1, over: 0, points: 0, status: 'pending' });
  });

  it('retains legacy edit request compatibility without changing historical meaning', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 0, predictedRange: '16+', actualRuns: null, points: 0, status: 'pending' };
    const { app } = createHarness({ predictions: [row] });
    const response = await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ predictedRange: '11-15' });
    expect(response.status).toBe(200);
    expect(response.body.prediction).toMatchObject({ bucket: null, predictedRange: '11-15', status: 'pending' });
  });

  it('rejects an edit after the first delivery of its target over', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 0, bucket: '0-5', status: 'pending' };
    const balls = [{ matchId: 'demo', innings: 1, seq: 1, over: 0, legal: false, extraType: 'no-ball' }];
    const { app } = createHarness({ predictions: [row], balls });
    expect((await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ bucket: '6-10' })).status).toBe(409);
  });

  it('hides another user prediction and rejects malformed prediction ids', async () => {
    const row = { _id: new mongoose.Types.ObjectId(), userId: otherId, matchId: 'demo', innings: 1, over: 0, bucket: '0-5', status: 'pending' };
    const { app } = createHarness({ predictions: [row] });
    expect((await authorized(request(app).patch(`/api/matches/demo/predictions/${row._id}`)).send({ bucket: '6-10' })).status).toBe(404);
    expect((await authorized(request(app).patch('/api/matches/demo/predictions/not-an-id')).send({ bucket: '6-10' })).status).toBe(400);
  });

  it('returns the caller history with canonical buckets and preserves ambiguous legacy ranges', async () => {
    const ownLate = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 2, over: 1, predictedRange: '16+', actualRuns: null, points: 0, status: 'pending', passwordHash: 'secret' };
    const ownEarly = { _id: new mongoose.Types.ObjectId(), userId: fanId, matchId: 'demo', innings: 1, over: 4, bucket: '11+', actualRuns: 16, points: 10, status: 'scored' };
    const other = { _id: new mongoose.Types.ObjectId(), userId: otherId, matchId: 'demo', innings: 1, over: 0, bucket: '0-5', status: 'pending' };
    const { app } = createHarness({ predictions: [ownLate, other, ownEarly] });
    const response = await authorized(request(app).get('/api/matches/demo/predictions/me'));
    expect(response.status).toBe(200);
    expect(response.body.predictions.map(item => [item.innings, item.over])).toEqual([[1, 4], [2, 1]]);
    expect(response.body.predictions[0]).toMatchObject({ bucket: '11+', predictedRange: '11+' });
    expect(response.body.predictions[1]).toMatchObject({ bucket: null, predictedRange: '16+' });
    expect(response.body.predictions[0]).not.toHaveProperty('userId');
    expect(response.body.predictions[1]).not.toHaveProperty('passwordHash');
  });

  it('returns an empty personal history when the user has no predictions', async () => {
    const { app } = createHarness();
    expect((await authorized(request(app).get('/api/matches/demo/predictions/me'))).body).toEqual({ predictions: [] });
  });
});
