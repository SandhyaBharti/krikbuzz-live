import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { readFile } from 'node:fs/promises';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn(), exists: vi.fn(), findOne: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';

const secret = 'runtime-errors-test-secret-long-enough';
const subject = '507f1f77bcf86cd799439011';
const app = createApp();
const token = options => jwt.sign({}, secret, { subject, issuer: 'krikbuzz-live', audience: 'krikbuzz-client', ...options });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.JWT_SECRET = secret;
});

describe('authentication runtime error handling', () => {
  it('returns 401 for a missing JWT without querying the user model', async () => {
    const response = await request(app).get('/api/auth/me');
    expect(response.status).toBe(401);
    expect(User.findById).not.toHaveBeenCalled();
  });

  it('returns 401 for an invalid JWT without querying the user model', async () => {
    const response = await request(app).get('/api/auth/me').set('Authorization', 'Bearer invalid-token');
    expect(response.status).toBe(401);
    expect(User.findById).not.toHaveBeenCalled();
  });

  it('returns 401 for an expired JWT without querying the user model', async () => {
    const expiredToken = token({ expiresIn: -1 });
    const response = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${expiredToken}`);
    expect(response.status).toBe(401);
    expect(User.findById).not.toHaveBeenCalled();
  });

  it('returns 401 when a valid token references a user that no longer exists', async () => {
    User.findById.mockResolvedValue(null);
    const response = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token()}`);
    expect(response.status).toBe(401);
    expect(response.body).toEqual({ error: 'User account not found.' });
    expect(User.findById).toHaveBeenCalledWith(subject);
  });

  it('returns a safe 500 when user lookup fails instead of misclassifying it as 401', async () => {
    User.findById.mockRejectedValue(new Error('private database connection details'));
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${token()}`);
      expect(response.status).toBe(500);
      expect(response.body).toEqual({ error: 'Internal server error.' });
      expect(JSON.stringify(response.body)).not.toContain('private database connection details');
    } finally {
      errorLog.mockRestore();
    }
  });
});

describe('Express JSON error handling', () => {
  it('returns 400 for malformed JSON', async () => {
    const response = await request(app)
      .post('/api/matches/demo/ask')
      .set('Content-Type', 'application/json')
      .send('{"question":');
    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: 'Invalid JSON request body.' });
  });

  it('returns 413 for a JSON body above the configured 20 KB limit', async () => {
    const body = JSON.stringify({ payload: 'x'.repeat(21 * 1024) });
    const response = await request(app)
      .post('/api/matches/demo/ask')
      .set('Content-Type', 'application/json')
      .send(body);
    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: 'Request body is too large.' });
  });

  it('preserves prediction and chat model injection shared by engine and routes', async () => {
    const source = await readFile(new URL('../src/index.js', import.meta.url), 'utf8');
    expect(source).toMatch(/import\s*\{\s*Prediction\s*\}\s*from\s*['"]\.\/models\/Prediction\.js['"]/);
    expect(source).toMatch(/import\s*\{\s*ChatMessage\s*\}\s*from\s*['"]\.\/models\/ChatMessage\.js['"]/);
    expect(source).toMatch(/const\s+models\s*=\s*\{[^}]*\bMatch\b[^}]*\bBall\b[^}]*\bMatchCounter\b[^}]*\bPrediction\b[^}]*\bUser\b[^}]*\bChatMessage\b/);
    expect(source).toMatch(/createMatchEngine\(\{\s*models\s*,/);
    expect(source).toMatch(/makeMatchRoutes\(\{\s*models\s*,\s*engine\s*,\s*publishChat\s*:/);
  });
});
