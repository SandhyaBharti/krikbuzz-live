import { beforeEach, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';

vi.mock('../src/models/User.js', () => ({ User: { findById: vi.fn() } }));

import { User } from '../src/models/User.js';
import { createApp } from '../src/app.js';
import { createChatRateLimiter, makeMatchRoutes } from '../src/routes/matchRoutes.js';

const secret = 'fan-chat-api-test-secret-long-enough';
const fanId = new mongoose.Types.ObjectId();
const otherId = new mongoose.Types.ObjectId();

function tokenFor(id) {
  return jwt.sign({}, secret, { subject: String(id), issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });
}

function auth(req, id = fanId) {
  return req.set('Authorization', `Bearer ${tokenFor(id)}`);
}

function createHarness({
  seed = [],
  validMatches = ['demo', 'other'],
  moderateMessage = vi.fn(async () => ({ allowed: true })),
  checkChatRateLimit = createChatRateLimiter(),
  publishChat = vi.fn(),
  createError = null,
  names = new Map([[String(fanId), 'Fan One'], [String(otherId), 'Fan Two']])
} = {}) {
  const state = { messages: seed.map(row => ({ ...row })), events: [] };
  const findQueries = [];
  const Match = {
    exists: vi.fn(async ({ matchId }) => validMatches.includes(matchId))
  };
  const ChatMessage = {
    create: vi.fn(async input => {
      if (createError) throw createError;
      const saved = {
        _id: new mongoose.Types.ObjectId(),
        ...input,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
        passwordHash: 'private-message-field',
        moderation: { allowed: true }
      };
      state.messages.push(saved);
      state.events.push('saved');
      return saved;
    }),
    find: vi.fn(filter => {
      const query = { filter, sort: null, limit: null, populateArgs: null };
      findQueries.push(query);
      const chain = {
        sort(value) { query.sort = value; return this; },
        limit(value) { query.limit = value; return this; },
        populate(...args) { query.populateArgs = args; return this; },
        lean: async () => {
          let rows = state.messages.filter(row => row.matchId === filter.matchId);
          if (filter.$or) {
            const before = filter.$or[0].createdAt.$lt;
            const tiedId = filter.$or[1]._id.$lt;
            rows = rows.filter(row => row.createdAt < before ||
              (row.createdAt.getTime() === before.getTime() && String(row._id) < String(tiedId)));
          }
          rows.sort((a, b) => b.createdAt - a.createdAt || String(b._id).localeCompare(String(a._id)));
          return rows.slice(0, query.limit).map(row => ({
            ...row,
            userId: { _id: row.userId, name: names.get(String(row.userId)) ?? 'Fan', email: 'private@example.test' }
          }));
        }
      };
      return chain;
    })
  };
  const models = { Match, ChatMessage, User };
  const app = createApp({ matchRoutes: makeMatchRoutes({ models, moderateMessage, checkChatRateLimit, publishChat }) });
  return { app, models, state, moderateMessage, checkChatRateLimit, publishChat, findQueries };
}

beforeEach(() => {
  process.env.JWT_SECRET = secret;
  User.findById.mockImplementation(async id => ({
    _id: new mongoose.Types.ObjectId(String(id)),
    name: String(id) === String(otherId) ? 'Fan Two' : 'Fan One',
    email: 'private@example.test',
    passwordHash: 'private-hash',
    role: 'fan'
  }));
});

describe('POST /api/matches/:id/chat', () => {
  it('requires authentication and does not moderate or persist', async () => {
    const harness = createHarness();
    const response = await request(harness.app).post('/api/matches/demo/chat').send({ text: 'Go team!' });
    expect(response.status).toBe(401);
    expect(harness.moderateMessage).not.toHaveBeenCalled();
    expect(harness.models.ChatMessage.create).not.toHaveBeenCalled();
  });

  it('rejects an invalid match id before rate limiting or moderation', async () => {
    const checkChatRateLimit = vi.fn(createChatRateLimiter());
    const harness = createHarness({ checkChatRateLimit });
    const response = await auth(request(harness.app).post('/api/matches/bad.id/chat'))
      .send({ text: 'Go team!' });
    expect(response.status).toBe(400);
    expect(checkChatRateLimit).not.toHaveBeenCalled();
    expect(harness.moderateMessage).not.toHaveBeenCalled();
  });

  it.each([undefined, null, 7, '', '   ', 'x'.repeat(501)])(
    'rejects invalid message text without consuming the limit: %s', async text => {
      const checkChatRateLimit = vi.fn(createChatRateLimiter());
      const harness = createHarness({ checkChatRateLimit });
      const response = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text });
      expect(response.status).toBe(400);
      expect(checkChatRateLimit).not.toHaveBeenCalled();
      expect(harness.moderateMessage).not.toHaveBeenCalled();
    }
  );

  it('returns 404 for an unknown match without consuming the limit', async () => {
    const checkChatRateLimit = vi.fn(createChatRateLimiter());
    const harness = createHarness({ validMatches: [], checkChatRateLimit });
    const response = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text: 'Hello' });
    expect(response.status).toBe(404);
    expect(checkChatRateLimit).not.toHaveBeenCalled();
    expect(harness.moderateMessage).not.toHaveBeenCalled();
  });

  it('trims text and returns only safe message fields after persistence', async () => {
    const harness = createHarness();
    harness.publishChat.mockImplementation(() => harness.state.events.push('broadcast'));
    const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
      .send({ text: '  What a shot!  ' });

    expect(response.status).toBe(201);
    expect(harness.moderateMessage).toHaveBeenCalledWith('What a shot!');
    expect(harness.models.ChatMessage.create).toHaveBeenCalledWith({
      matchId: 'demo', userId: fanId, text: 'What a shot!'
    });
    expect(Object.keys(response.body.message).sort()).toEqual(['createdAt', 'id', 'matchId', 'text', 'user']);
    expect(Object.keys(response.body.message.user).sort()).toEqual(['id', 'name']);
    expect(response.body.message.user).toEqual({ id: String(fanId), name: 'Fan One' });
    expect(JSON.stringify(response.body)).not.toContain('private@example.test');
    expect(JSON.stringify(response.body)).not.toContain('private-hash');
    expect(JSON.stringify(response.body)).not.toContain('moderation');
    expect(harness.state.events).toEqual(['saved', 'broadcast']);
    expect(harness.publishChat).toHaveBeenCalledWith('demo', response.body.message);
  });

  it('accepts text at the 500-character boundary', async () => {
    const harness = createHarness();
    const text = 'x'.repeat(500);
    const response = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text });
    expect(response.status).toBe(201);
    expect(harness.moderateMessage).toHaveBeenCalledWith(text);
  });

  it('does not persist or broadcast a blocked message', async () => {
    const harness = createHarness({
      moderateMessage: vi.fn(async () => ({ allowed: false, reasonCode: 'ABUSE' }))
    });
    const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
      .send({ text: 'blocked text' });
    expect(response.status).toBe(422);
    expect(response.body).toEqual({ error: 'CHAT_MESSAGE_BLOCKED', message: 'This message cannot be sent.' });
    expect(harness.models.ChatMessage.create).not.toHaveBeenCalled();
    expect(harness.publishChat).not.toHaveBeenCalled();
  });

  it('counts a blocked moderation result as a valid rate-limited attempt', async () => {
    const checkChatRateLimit = createChatRateLimiter();
    const harness = createHarness({
      checkChatRateLimit,
      moderateMessage: vi.fn()
        .mockResolvedValueOnce({ allowed: false, reasonCode: 'ABUSE' })
        .mockResolvedValue({ allowed: true })
    });
    const blocked = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text: 'blocked' });
    expect(blocked.status).toBe(422);
    for (let index = 0; index < 4; index += 1) {
      const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
        .send({ text: `allowed ${index}` });
      expect(response.status).toBe(201);
    }
    const sixth = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text: 'sixth' });
    expect(sixth.status).toBe(429);
    expect(sixth.headers['retry-after']).toBe('10');
  });

  it('counts a moderation-provider failure as a valid rate-limited attempt', async () => {
    const harness = createHarness({
      moderateMessage: vi.fn()
        .mockRejectedValueOnce(new Error('private provider failure'))
        .mockResolvedValue({ allowed: true })
    });
    const failed = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text: 'first' });
    expect(failed.status).toBe(503);
    for (let index = 0; index < 4; index += 1) {
      const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
        .send({ text: `allowed ${index}` });
      expect(response.status).toBe(201);
    }
    const sixth = await auth(request(harness.app).post('/api/matches/demo/chat')).send({ text: 'sixth' });
    expect(sixth.status).toBe(429);
  });

  it('fails closed with a safe 503 when moderation fails or returns invalid output', async () => {
    for (const moderateMessage of [
      vi.fn(async () => { throw new Error('provider body and private text'); }),
      vi.fn(async () => ({ allowed: true, raw: 'unexpected' }))
    ]) {
      const harness = createHarness({ moderateMessage });
      const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
        .send({ text: 'hello' });
      expect(response.status).toBe(503);
      expect(response.body).toEqual({
        error: 'CHAT_MODERATION_UNAVAILABLE',
        message: 'Chat moderation is temporarily unavailable.'
      });
      expect(harness.models.ChatMessage.create).not.toHaveBeenCalled();
      expect(harness.publishChat).not.toHaveBeenCalled();
      expect(JSON.stringify(response.body)).not.toContain('provider body');
    }
  });

  it.each(['throw', 'reject', 'decline'])('returns the saved message when publishing fails (%s)', async mode => {
    const privateDetail = 'private publisher detail';
    const publishChat = vi.fn(() => {
      if (mode === 'throw') throw new Error(privateDetail);
      if (mode === 'reject') return Promise.reject(new Error(privateDetail));
      return false;
    });
    const harness = createHarness({ publishChat });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
        .send({ text: 'private chat text' });
      expect(response.status).toBe(201);
      expect(harness.state.messages).toHaveLength(1);
      expect(response.body).toEqual({ message: {
        id: String(harness.state.messages[0]._id), matchId: 'demo',
        user: { id: String(fanId), name: 'Fan One' }, text: 'private chat text',
        createdAt: '2026-01-01T00:00:00.000Z'
      } });
      expect(publishChat).toHaveBeenCalledWith('demo', response.body.message);
      expect(log).toHaveBeenCalledTimes(1);
      expect(log).toHaveBeenCalledWith('Chat publish failed after persistence.');
    } finally {
      log.mockRestore();
    }
  });

  it('does not broadcast if database persistence fails', async () => {
    const harness = createHarness({ createError: new Error('database private detail') });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
      .send({ text: 'hello' });
    log.mockRestore();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Internal server error.' });
    expect(harness.publishChat).not.toHaveBeenCalled();
  });

  it('limits one user to five valid attempts and includes Retry-After', async () => {
    const harness = createHarness();
    for (let i = 0; i < 5; i += 1) {
      const response = await auth(request(harness.app).post('/api/matches/demo/chat'))
        .send({ text: `message ${i}` });
      expect(response.status).toBe(201);
    }
    const limited = await auth(request(harness.app).post('/api/matches/demo/chat'))
      .send({ text: 'sixth message' });
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBe('10');
    expect(harness.moderateMessage).toHaveBeenCalledTimes(5);
  });

  it('enforces the limit under concurrent requests in this process', async () => {
    const harness = createHarness();
    const responses = await Promise.all(Array.from({ length: 12 }, (_, i) =>
      auth(request(harness.app).post('/api/matches/demo/chat')).send({ text: `message ${i}` })
    ));
    expect(responses.filter(response => response.status === 201)).toHaveLength(5);
    expect(responses.filter(response => response.status === 429)).toHaveLength(7);
    expect(harness.models.ChatMessage.create).toHaveBeenCalledTimes(5);
  });

  it('shares a user limit across matches but gives different users independent limits', async () => {
    const harness = createHarness();
    for (let i = 0; i < 5; i += 1) {
      const matchId = i === 0 ? 'demo' : 'other';
      expect((await auth(request(harness.app).post(`/api/matches/${matchId}/chat`)).send({ text: `m${i}` })).status)
        .toBe(201);
    }
    expect((await auth(request(harness.app).post('/api/matches/other/chat')).send({ text: 'same user' })).status)
      .toBe(429);
    expect((await auth(request(harness.app).post('/api/matches/demo/chat'), otherId).send({ text: 'other fan' })).status)
      .toBe(201);
  });

  it('allows messages again after the fixed window expires', () => {
    let now = 1_000;
    const limit = createChatRateLimiter({ now: () => now });
    for (let i = 0; i < 5; i += 1) expect(limit(fanId)).toBeNull();
    expect(limit(fanId)).toBe(10);
    now += 10_000;
    expect(limit(fanId)).toBeNull();
  });
});

describe('GET /api/matches/:id/chat', () => {
  const baseDate = new Date('2026-03-01T12:00:00.000Z');
  const seed = [1, 2, 3].map(index => ({
    _id: new mongoose.Types.ObjectId(index.toString(16).padStart(24, '0')),
    matchId: 'demo',
    userId: fanId,
    text: `message ${index}`,
    createdAt: new Date(baseDate.getTime() + index)
  }));

  it('requires authentication', async () => {
    const harness = createHarness({ seed });
    const response = await request(harness.app).get('/api/matches/demo/chat');
    expect(response.status).toBe(401);
    expect(harness.models.ChatMessage.find).not.toHaveBeenCalled();
  });

  it('returns 404 when chat history is requested for a missing match', async () => {
    const harness = createHarness({ validMatches: [] });
    const response = await auth(request(harness.app).get('/api/matches/demo/chat'));
    expect(response.status).toBe(404);
    expect(harness.models.ChatMessage.find).not.toHaveBeenCalled();
  });

  it('returns chronological, match-scoped messages with a stable cursor', async () => {
    const harness = createHarness({ seed });
    const first = await auth(request(harness.app).get('/api/matches/demo/chat?limit=2'));
    expect(first.status).toBe(200);
    expect(first.body.messages.map(message => message.text)).toEqual(['message 2', 'message 3']);
    expect(first.body.nextCursor).toBeTruthy();
    expect(harness.models.ChatMessage.find).toHaveBeenCalledWith({ matchId: 'demo' });
    const [filter] = harness.models.ChatMessage.find.mock.calls[0];
    expect(filter.matchId).toBe('demo');

    const second = await auth(request(harness.app).get(`/api/matches/demo/chat?limit=2&cursor=${first.body.nextCursor}`));
    expect(second.status).toBe(200);
    expect(second.body.messages.map(message => message.text)).toEqual(['message 1']);
    expect(second.body.nextCursor).toBeNull();
    expect(harness.models.ChatMessage.find.mock.calls[1][0].matchId).toBe('demo');
  });

  it('uses _id as the stable tie-breaker when messages share a timestamp', async () => {
    const tied = seed.map((message, index) => ({
      ...message,
      createdAt: baseDate,
      text: `tied ${index + 1}`
    }));
    const harness = createHarness({ seed: tied });
    const first = await auth(request(harness.app).get('/api/matches/demo/chat?limit=2'));
    expect(first.body.messages.map(message => message.text)).toEqual(['tied 2', 'tied 3']);
    const second = await auth(request(harness.app).get(`/api/matches/demo/chat?limit=2&cursor=${first.body.nextCursor}`));
    expect(second.body.messages.map(message => message.text)).toEqual(['tied 1']);
  });

  it('uses default 50, caps at 100, and rejects invalid limits and cursors', async () => {
    const harness = createHarness({ seed });
    await auth(request(harness.app).get('/api/matches/demo/chat'));
    expect(harness.findQueries[0].limit).toBe(51);
    for (const query of ['?limit=0', '?limit=101', '?limit=1.2', '?cursor=bad']) {
      const response = await auth(request(harness.app).get(`/api/matches/demo/chat${query}`));
      expect(response.status).toBe(400);
    }
    const max = await auth(request(harness.app).get('/api/matches/demo/chat?limit=100'));
    expect(max.status).toBe(200);
    expect(harness.findQueries.at(-1).limit).toBe(101);
  });

  it('returns only safe fields and does not include another match', async () => {
    const otherMessage = { ...seed[0], _id: new mongoose.Types.ObjectId(), matchId: 'other', text: 'other match' };
    const harness = createHarness({ seed: [...seed, otherMessage] });
    const response = await auth(request(harness.app).get('/api/matches/demo/chat'));
    expect(response.status).toBe(200);
    expect(response.body.messages).toHaveLength(3);
    expect(response.body.messages.every(message => message.matchId === 'demo')).toBe(true);
    expect(Object.keys(response.body.messages[0]).sort()).toEqual(['createdAt', 'id', 'matchId', 'text', 'user']);
    expect(Object.keys(response.body.messages[0].user).sort()).toEqual(['id', 'name']);
    expect(JSON.stringify(response.body)).not.toContain('private@example.test');
    expect(JSON.stringify(response.body)).not.toContain('passwordHash');
    expect(JSON.stringify(response.body)).not.toContain('moderation');
  });
});
