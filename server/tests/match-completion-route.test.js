import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';
import { makeMatchRoutes } from '../src/routes/matchRoutes.js';
import { createMatchEngine } from '../src/services/matchEngine.js';

const secret = 'match-completion-test-secret-long-enough';
const adminId = new mongoose.Types.ObjectId();

beforeEach(() => {
  process.env.JWT_SECRET = secret;
  User.findById.mockResolvedValue({ _id: adminId, role: 'admin' });
});

describe('manual simulation after completion', () => {
  it.each([
    { innings: 2, status: 'completed' },
    { innings: 79, status: 'live' }
  ])('returns conflict for innings $innings', async initial => {
    const match = { matchId: 'demo', ...initial, save: vi.fn(async () => {}) };
    const models = {
      Match: { findOne: async () => match },
      Ball: { create: vi.fn(), find: vi.fn() },
      MatchCounter: { findOneAndUpdate: vi.fn() }
    };
    const publish = vi.fn();
    const engine = createMatchEngine({ models, publish });
    const app = createApp({ matchRoutes: makeMatchRoutes({ models, engine }) });
    const token = jwt.sign({}, secret, { subject: String(adminId), issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });
    const response = await request(app).post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${token}`);
    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: 'Match is completed.' });
    expect(match).toMatchObject({ status: 'completed', innings: initial.innings });
    expect(match.save).toHaveBeenCalledTimes(initial.status === 'live' ? 1 : 0);
    expect(models.Ball.create).not.toHaveBeenCalled();
    expect(models.MatchCounter.findOneAndUpdate).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledTimes(initial.status === 'live' ? 1 : 0);
    if (initial.status === 'live') {
      expect(publish).toHaveBeenCalledWith('demo', { type: 'match-status', matchId: 'demo', status: 'completed' });
    }
  });
});
