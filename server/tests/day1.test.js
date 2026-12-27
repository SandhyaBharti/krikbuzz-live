
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({
  User: {
    exists: vi.fn(),
    findById: vi.fn()
  }
}));

vi.mock('../src/models/Match.js', () => ({
  Match: { find: vi.fn(), findOne: vi.fn() }
}));

vi.mock('../src/models/Ball.js', () => ({
  Ball: { find: vi.fn() }
}));

import { User } from '../src/models/User.js';
import { Match } from '../src/models/Match.js';
import { Ball } from '../src/models/Ball.js';
import { requireRole } from '../src/middleware/auth.js';
import { createApp } from '../src/app.js';

const secret = 'test-secret-that-is-long-enough-for-jwt';
const fanId = '507f1f77bcf86cd799439011';
const app = createApp();

function tokenFor(id = fanId) {
  return jwt.sign({}, secret, {
    subject: String(id),
    issuer: 'krikbuzz-live',
    audience: 'krikbuzz-client'
  });
}

function authorized(req, id = fanId) {
  return req.set('Authorization', `Bearer ${tokenFor(id)}`);
}

function response() {
  return {
    statusCode: 200,
    status(n) {
      this.statusCode = n;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = secret;

  User.findById.mockResolvedValue({
    _id: fanId,
    name: 'Test Fan',
    email: 'fan@example.com',
    role: 'fan'
  });
});

describe('Day 1 API', () => {
  it('sets Helmet security headers on API responses', async () => {
    const r = await request(app).get('/api/health');

    expect(r.status).toBe(200);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(r.headers['referrer-policy']).toBe('no-referrer');
    expect(r.headers['x-powered-by']).toBeUndefined();
  });

  it('does not send a Content Security Policy header', async () => {
    const r = await request(app).get('/api/health');
    expect(r.headers['content-security-policy']).toBeUndefined();
  });

  it('returns exact health contract', async () => {
    const r = await request(app).get('/api/health');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ status: 'ok' });
  });

  it('rejects invalid signup before database access', async () => {
    const r = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'bad', password: 'x', name: 'A', role: 'admin' });

    expect(r.status).toBe(400);
    expect(User.exists).not.toHaveBeenCalled();
  });

  it('rejects duplicate signup email', async () => {
    User.exists.mockResolvedValue(true);

    const r = await request(app)
      .post('/api/auth/signup')
      .send({
        email: 'fan@example.com',
        password: 'safe-password-123',
        name: 'Fan User',
        role: 'admin'
      });

    expect(r.status).toBe(409);
  });

  it('requires a bearer token on protected routes', async () => {
    const r = await request(app).get('/api/auth/me');
    expect(r.status).toBe(401);
  });

  it('denies fan on admin routes and allows admin', () => {
    const next = vi.fn();
    const res = response();

    requireRole('admin')({ user: { role: 'fan' } }, res, next);

    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();

    const allowed = vi.fn();
    requireRole('admin')({ user: { role: 'admin' } }, response(), allowed);

    expect(allowed).toHaveBeenCalledOnce();
  });

  it('lists matches with a calculated score', async () => {
    Match.find.mockReturnValue({
      sort: () => ({
        lean: async () => [{
          matchId: 'demo',
          teamA: 'Mumbai',
          teamB: 'Chennai',
          status: 'live',
          format: 'T20'
        }]
      })
    });

    Match.findOne.mockReturnValue({
      lean: async () => ({ innings: 1 })
    });

    Ball.find.mockReturnValue({
      sort: () => ({ lean: async () => [] })
    });

    const r = await authorized(request(app).get('/api/matches'));

    expect(r.status).toBe(200);
    expect(r.body.matches[0]).toEqual({
      id: 'demo',
      teamA: 'Mumbai',
      teamB: 'Chennai',
      status: 'live',
      format: 'T20',
      score: {
        innings: 1,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        overs: '0.0',
        runRate: '0.00'
      }
    });
  });
});
