import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAuthRateLimiters } from '../src/middleware/authRateLimit.js';

function makeApp() {
  const app = express();
  const { loginLimiter, signupLimiter } = createAuthRateLimiters();

  app.post('/login', loginLimiter, (req, res) => res.json({ ok: true }));
  app.post('/signup', signupLimiter, (req, res) => res.json({ ok: true }));

  return app;
}

describe('Authentication rate limits', () => {
  it('allows 10 login requests and rejects the 11th', async () => {
    const app = makeApp();

    for (let i = 0; i < 10; i++) {
      const response = await request(app).post('/login');
      expect(response.status).toBe(200);
      expect(response.headers['ratelimit-limit']).toBe('10');
    }

    const blocked = await request(app).post('/login');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many login attempts/i);
    expect(blocked.headers['ratelimit-limit']).toBe('10');
  });

  it('allows 5 signup requests and rejects the 6th', async () => {
    const app = makeApp();

    for (let i = 0; i < 5; i++) {
      const response = await request(app).post('/signup');
      expect(response.status).toBe(200);
      expect(response.headers['ratelimit-limit']).toBe('5');
    }

    const blocked = await request(app).post('/signup');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatch(/too many signup attempts/i);
    expect(blocked.headers['ratelimit-limit']).toBe('5');
  });

  it('keeps login and signup limits independent', async () => {
    const app = makeApp();

    for (let i = 0; i < 10; i++) {
      await request(app).post('/login');
    }

    expect((await request(app).post('/login')).status).toBe(429);
    expect((await request(app).post('/signup')).status).toBe(200);
  });

  it('does not send legacy X-RateLimit headers', async () => {
    const response = await request(makeApp()).post('/login');

    expect(response.headers['ratelimit-limit']).toBe('10');
    expect(response.headers['x-ratelimit-limit']).toBeUndefined();
  });
});
