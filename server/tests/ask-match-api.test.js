import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';
import { makeMatchRoutes, createAskRateLimiter } from '../src/routes/matchRoutes.js';
import { GeminiServiceError } from '../src/services/geminiService.js';

const secret = 'ask-match-api-test-secret-long-enough';
const deterministicResult = {
  supported: true,
  answer: 'Current score: 42/1 in 5 overs, innings 1, at a run rate of 8.40.',
  source: 'match_data'
};

function tokenFor(userId) {
  return jwt.sign({}, secret, { subject: String(userId), issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });
}

function authorized(req, userId) {
  return req.set('Authorization', `Bearer ${tokenFor(userId)}`);
}

function createHarness({
  askMatch = vi.fn(async () => deterministicResult),
  generateAnswer = vi.fn(async () => 'The run rate is 8.40.'),
  checkAskRateLimit = createAskRateLimiter()
} = {}) {
  const fanId = new mongoose.Types.ObjectId();
  const otherId = new mongoose.Types.ObjectId();
  const routes = makeMatchRoutes({
    models: { Match: {}, Ball: {}, MatchCounter: {}, Prediction: {}, User },
    askMatch,
    generateAnswer,
    checkAskRateLimit
  });
  const app = createApp({ matchRoutes: routes });
  return { app, fanId, otherId, askMatch, generateAnswer, checkAskRateLimit };
}

beforeEach(() => {
  process.env.JWT_SECRET = secret;
  User.findById.mockImplementation(async id => ({ _id: new mongoose.Types.ObjectId(String(id)), role: 'fan' }));
});

describe('POST /api/matches/:id/ask', () => {
  it('requires authentication and does not call either service', async () => {
    const { app, askMatch, generateAnswer } = createHarness();
    const response = await request(app).post('/api/matches/demo/ask').send({ question: 'current score' });
    expect(response.status).toBe(401);
    expect(askMatch).not.toHaveBeenCalled();
    expect(generateAnswer).not.toHaveBeenCalled();
  });

  it('rejects an invalid match id before calling services or consuming rate limit', async () => {
    const checkAskRateLimit = vi.fn(createAskRateLimiter());
    const harness = createHarness({ checkAskRateLimit });
    const response = await authorized(request(harness.app).post('/api/matches/bad.id/ask'), harness.fanId)
      .send({ question: 'current score' });
    expect(response.status).toBe(400);
    expect(harness.askMatch).not.toHaveBeenCalled();
    expect(harness.generateAnswer).not.toHaveBeenCalled();
    expect(harness.checkAskRateLimit).not.toHaveBeenCalled();
  });

  it.each(['', '   '])('rejects an empty question (%j)', async question => {
    const harness = createHarness();
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question });
    expect(response.status).toBe(400);
    expect(harness.askMatch).not.toHaveBeenCalled();
    expect(harness.generateAnswer).not.toHaveBeenCalled();
  });

  it('rejects a non-string question', async () => {
    const harness = createHarness();
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 42 });
    expect(response.status).toBe(400);
    expect(harness.askMatch).not.toHaveBeenCalled();
    expect(harness.generateAnswer).not.toHaveBeenCalled();
  });

  it('rejects a question longer than 500 characters', async () => {
    const harness = createHarness();
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'q'.repeat(501) });
    expect(response.status).toBe(400);
    expect(harness.askMatch).not.toHaveBeenCalled();
    expect(harness.generateAnswer).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing match without calling Gemini', async () => {
    const askMatch = vi.fn(async () => ({ supported: false, answer: 'Match missing.', reason: 'match_not_found' }));
    const harness = createHarness({ askMatch });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'current score' });
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ supported: false, answer: 'Match missing.', error: 'MATCH_NOT_FOUND' });
    expect(askMatch).toHaveBeenCalledOnce();
    expect(harness.generateAnswer).not.toHaveBeenCalled();
  });

  it('returns unsupported deterministic answers without calling Gemini', async () => {
    const askMatch = vi.fn(async () => ({ supported: false, answer: 'I cannot answer that from match data.', reason: 'unsupported_question' }));
    const harness = createHarness({ askMatch });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'What will happen next?' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ supported: false, answer: 'I cannot answer that from match data.' });
    expect(harness.generateAnswer).not.toHaveBeenCalled();
  });

  it('passes the exact deterministic result to Gemini and returns its answer', async () => {
    const askMatch = vi.fn(async () => deterministicResult);
    const generateAnswer = vi.fn(async () => 'The current run rate is 8.40.');
    const harness = createHarness({ askMatch, generateAnswer });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'Explain the current score' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ supported: true, answer: 'The current run rate is 8.40.' });
    expect(askMatch).toHaveBeenCalledWith(expect.anything(), { matchId: 'demo', question: 'Explain the current score' });
    expect(generateAnswer).toHaveBeenCalledWith({ question: 'Explain the current score', matchContext: deterministicResult });
  });

  it('runs the deterministic service before Gemini', async () => {
    const calls = [];
    const harness = createHarness({
      askMatch: vi.fn(async () => { calls.push('deterministic'); return deterministicResult; }),
      generateAnswer: vi.fn(async () => { calls.push('gemini'); return 'Explanation.'; })
    });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'Explain the score' });
    expect(response.status).toBe(200);
    expect(calls).toEqual(['deterministic', 'gemini']);
  });

  it('returns the persisted match-data answer when Gemini is not configured', async () => {
    const harness = createHarness({
      generateAnswer: vi.fn(async () => { throw new GeminiServiceError('API_KEY_MISSING'); })
    });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'Who is the top scorer?' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ supported: true, answer: deterministicResult.answer });
    expect(harness.askMatch).toHaveBeenCalledWith(expect.anything(), {
      matchId: 'demo', question: 'Who is the top scorer?'
    });
  });

  it('maps Gemini timeout to a safe 504 response', async () => {
    const harness = createHarness({ generateAnswer: vi.fn(async () => { throw new GeminiServiceError('TIMEOUT'); }) });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'Explain the score' });
    expect(response.status).toBe(504);
    expect(response.body).toEqual({
      supported: false,
      answer: 'Ask Match timed out. Please try again.',
      error: 'TIMEOUT'
    });
  });

  it.each(['NETWORK_ERROR', 'PROVIDER_ERROR'])('maps Gemini %s to a safe 502 response', async code => {
    const harness = createHarness({ generateAnswer: vi.fn(async () => { throw new GeminiServiceError(code); }) });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'Explain the score' });
    expect(response.status).toBe(502);
    expect(response.body.error).toBe(code);
    expect(response.body.answer).toBe('Ask Match is temporarily unavailable.');
  });

  it('never exposes sensitive provider details in a Gemini error response', async () => {
    const harness = createHarness({ generateAnswer: vi.fn(async () => {
      const error = new GeminiServiceError('PROVIDER_ERROR');
      error.message = 'raw provider response containing test-api-key and internal stack';
      throw error;
    }) });
    const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'Explain the score' });
    expect(JSON.stringify(response.body)).not.toContain('GEMINI_API_KEY');
    expect(JSON.stringify(response.body)).not.toContain('raw provider response');
    expect(JSON.stringify(response.body)).not.toContain('test-api-key');
    expect(JSON.stringify(response.body)).not.toContain('stack');
  });

  it('allows ten valid requests per user and rejects the next with Retry-After', async () => {
    const harness = createHarness();
    for (let index = 0; index < 10; index += 1) {
      const response = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
        .send({ question: 'current score' });
      expect(response.status).toBe(200);
    }
    const limited = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'current score' });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.body.error).toBe('ASK_RATE_LIMITED');
    expect(harness.askMatch).toHaveBeenCalledTimes(10);
  });

  it('keeps rate limits independent for different users', async () => {
    const harness = createHarness();
    for (let index = 0; index < 10; index += 1) {
      await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
        .send({ question: 'current score' });
    }
    const otherUserResponse = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.otherId)
      .send({ question: 'current score' });
    expect(otherUserResponse.status).toBe(200);
  });

  it('shares a user rate limit across different match ids', async () => {
    const harness = createHarness();
    for (let index = 0; index < 10; index += 1) {
      const matchId = index % 2 === 0 ? 'demo' : 'match-two';
      const response = await authorized(request(harness.app).post(`/api/matches/${matchId}/ask`), harness.fanId)
        .send({ question: 'current score' });
      expect(response.status).toBe(200);
    }
    const limited = await authorized(request(harness.app).post('/api/matches/match-two/ask'), harness.fanId)
      .send({ question: 'current score' });
    expect(limited.status).toBe(429);
  });

  it('allows requests again after a fixed-window expires', async () => {
    let now = 10_000;
    const harness = createHarness({ checkAskRateLimit: createAskRateLimiter({ now: () => now }) });
    for (let index = 0; index < 10; index += 1) {
      await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
        .send({ question: 'current score' });
    }
    const limited = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'current score' });
    expect(limited.status).toBe(429);

    now += 60_000;
    const afterExpiry = await authorized(request(harness.app).post('/api/matches/demo/ask'), harness.fanId)
      .send({ question: 'current score' });
    expect(afterExpiry.status).toBe(200);
  });
});
