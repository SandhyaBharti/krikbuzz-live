import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn(), find: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';
import { makeMatchRoutes } from '../src/routes/matchRoutes.js';
import { makeLeaderboardRoutes } from '../src/routes/leaderboardRoutes.js';

const secret = 'leaderboard-test-secret-long-enough';
const authUserId = new mongoose.Types.ObjectId();
const token = jwt.sign({}, secret, { subject: String(authUserId), issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });

function row(userId, matchId, points, status = 'scored') {
  return { userId, matchId, points, status };
}

function createHarness({ predictions = [], users = [], matchIds = ['demo', 'other'] } = {}) {
  const Match = { exists: vi.fn(async ({ matchId }) => matchIds.includes(matchId)) };
  const Prediction = {
    aggregate: vi.fn(async pipeline => {
      const match = pipeline[0].$match;
      const grouped = new Map();
      for (const prediction of predictions) {
        if (prediction.status !== match.status || (match.matchId && prediction.matchId !== match.matchId)) continue;
        const key = String(prediction.userId);
        const current = grouped.get(key) ?? { _id: prediction.userId, totalPoints: 0, predictionsScored: 0, correctPredictions: 0 };
        current.totalPoints += prediction.points;
        current.predictionsScored += 1;
        current.correctPredictions += prediction.points === 10 ? 1 : 0;
        grouped.set(key, current);
      }
      return [...grouped.values()].sort((a, b) =>
        b.totalPoints - a.totalPoints || b.correctPredictions - a.correctPredictions ||
        b.predictionsScored - a.predictionsScored || String(a._id).localeCompare(String(b._id))
      );
    })
  };
  User.find.mockImplementation(query => ({
    select: vi.fn(fields => {
      expect(fields).toBe('_id name');
      return {
        lean: async () => users.filter(user => query._id.$in.some(id => String(id) === String(user._id)))
          .map(user => ({ _id: user._id, name: user.name }))
      };
    })
  }));
  const models = { Match, Prediction, User, Ball: {}, MatchCounter: {} };
  const app = createApp({
    matchRoutes: makeMatchRoutes({ models }),
    leaderboardRoutes: makeLeaderboardRoutes({ models })
  });
  return { app, Match, Prediction };
}

function authorized(req) {
  return req.set('Authorization', `Bearer ${token}`);
}

beforeEach(() => {
  process.env.JWT_SECRET = secret;
  User.findById.mockResolvedValue({ _id: authUserId, role: 'fan' });
  User.find.mockReset();
});

describe('leaderboard APIs', () => {
  it('returns a match leaderboard grouped from scored predictions only', async () => {
    const first = new mongoose.Types.ObjectId('000000000000000000000001');
    const second = new mongoose.Types.ObjectId('000000000000000000000002');
    const { app, Prediction } = createHarness({
      predictions: [
        row(first, 'demo', 10), row(first, 'demo', 0), row(first, 'demo', 10, 'pending'),
        row(second, 'demo', 10), row(second, 'other', 10)
      ],
      users: [{ _id: first, name: 'Asha' }, { _id: second, name: 'Mira' }]
    });
    const response = await authorized(request(app).get('/api/matches/demo/leaderboard'));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, matchId: 'demo', leaderboard: [
      { rank: 1, userId: String(first), displayName: 'Asha', totalPoints: 10, predictionsScored: 2, correctPredictions: 1, accuracy: 50 },
      { rank: 1, userId: String(second), displayName: 'Mira', totalPoints: 10, predictionsScored: 1, correctPredictions: 1, accuracy: 100 }
    ] });
    expect(Prediction.aggregate.mock.calls[0][0][0]).toEqual({ $match: { matchId: 'demo', status: 'scored' } });
  });

  it('aggregates the global leaderboard across matches and rounds accuracy to two decimals', async () => {
    const userId = new mongoose.Types.ObjectId();
    const { app, Prediction } = createHarness({
      predictions: [row(userId, 'demo', 10), row(userId, 'other', 0), row(userId, 'third', 0), row(userId, 'other', 10, 'pending')],
      users: [{ _id: userId, name: 'Ravi' }]
    });
    const response = await authorized(request(app).get('/api/leaderboard/global'));
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, leaderboard: [
      { rank: 1, userId: String(userId), displayName: 'Ravi', totalPoints: 10, predictionsScored: 3, correctPredictions: 1, accuracy: 33.33 }
    ] });
    expect(response.body).not.toHaveProperty('matchId');
    expect(Prediction.aggregate.mock.calls[0][0][0]).toEqual({ $match: { status: 'scored' } });
  });

  it('includes adjacent-bucket points from scored records without counting them as exact predictions', async () => {
    const userId = new mongoose.Types.ObjectId();
    const { app } = createHarness({
      predictions: [row(userId, 'demo', 3), row(userId, 'demo', 10), row(userId, 'demo', 0)],
      users: [{ _id: userId, name: 'Ravi' }]
    });
    const response = await authorized(request(app).get('/api/matches/demo/leaderboard'));
    expect(response.body.leaderboard[0]).toMatchObject({
      totalPoints: 13, predictionsScored: 3, correctPredictions: 1, accuracy: 33.33
    });
  });

  it('uses competition ranks based on points and sorts ties deterministically', async () => {
    const a = new mongoose.Types.ObjectId('000000000000000000000003');
    const b = new mongoose.Types.ObjectId('000000000000000000000002');
    const c = new mongoose.Types.ObjectId('000000000000000000000001');
    const { app } = createHarness({
      predictions: [
        row(a, 'demo', 10), row(a, 'demo', 10),
        row(b, 'demo', 10), row(b, 'demo', 10), row(b, 'demo', 0),
        row(c, 'demo', 10)
      ],
      users: [{ _id: a, name: 'A' }, { _id: b, name: 'B' }, { _id: c, name: 'C' }]
    });
    const response = await authorized(request(app).get('/api/matches/demo/leaderboard'));
    const board = response.body.leaderboard;
    expect(board.map(item => [item.userId, item.rank, item.totalPoints, item.predictionsScored])).toEqual([
      [String(b), 1, 20, 3], [String(a), 1, 20, 2], [String(c), 3, 10, 1]
    ]);
  });

  it('returns an empty leaderboard when no scored predictions exist', async () => {
    const { app } = createHarness({ predictions: [row(new mongoose.Types.ObjectId(), 'demo', 10, 'pending')] });
    const response = await authorized(request(app).get('/api/matches/demo/leaderboard'));
    expect(response.body).toEqual({ success: true, matchId: 'demo', leaderboard: [] });
    expect(User.find).not.toHaveBeenCalled();
  });

  it('uses a safe fallback display name when the User record is missing', async () => {
    const userId = new mongoose.Types.ObjectId('0000000000000000000000ab');
    const { app } = createHarness({ predictions: [row(userId, 'demo', 10)] });
    const response = await authorized(request(app).get('/api/matches/demo/leaderboard'));
    expect(response.body.leaderboard[0].displayName).toBe('Fan 0000ab');
  });

  it('does not expose sensitive User fields', async () => {
    const userId = new mongoose.Types.ObjectId();
    const { app } = createHarness({
      predictions: [row(userId, 'demo', 10)],
      users: [{ _id: userId, name: 'Safe Name', email: 'private@example.test', passwordHash: 'secret', role: 'admin' }]
    });
    const response = await authorized(request(app).get('/api/matches/demo/leaderboard'));
    expect(User.find).toHaveBeenCalledTimes(1);
    expect(response.body.leaderboard[0]).toEqual(expect.objectContaining({ displayName: 'Safe Name' }));
    expect(JSON.stringify(response.body)).not.toMatch(/private@example|passwordHash|secret|admin/);
  });

  it('requires authentication on both leaderboard endpoints', async () => {
    const { app } = createHarness();
    expect((await request(app).get('/api/matches/demo/leaderboard')).status).toBe(401);
    expect((await request(app).get('/api/leaderboard/global')).status).toBe(401);
  });

  it('rejects malformed match ids and returns 404 for missing matches', async () => {
    const { app, Match } = createHarness();
    expect((await authorized(request(app).get('/api/matches/bad.id/leaderboard'))).status).toBe(400);
    expect(Match.exists).not.toHaveBeenCalled();
    expect((await authorized(request(app).get('/api/matches/absent/leaderboard'))).status).toBe(404);
  });
});
