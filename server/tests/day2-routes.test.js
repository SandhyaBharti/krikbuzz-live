import { describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { makeMatchRoutes } from '../src/routes/matchRoutes.js';
import { createApp } from '../src/app.js';

function buildApp({ matchExists = true, storedBalls = [], matchError, ballsError } = {}) {
  const Match = {
    exists: vi.fn(async () => {
      if (matchError) throw matchError;
      return matchExists;
    }),
    find: () => ({ sort: () => ({ lean: async () => [] }) })
  };
  const Ball = {
    find: vi.fn(query => ({
      sort: vi.fn(order => ({
        lean: async () => {
          if (ballsError) throw ballsError;
          const rows = storedBalls.filter(ball =>
            ball.matchId === query.matchId && ball.seq > query.seq.$gt
          );
          return order.seq === 1 ? rows.sort((a, b) => a.seq - b.seq) : rows;
        }
      }))
    }))
  };
  const models = { Match, Ball, MatchCounter: {} };
  return { app: createApp({ matchRoutes: makeMatchRoutes({ models }) }), Match, Ball };
}

const stored = [
  { matchId: 'demo', seq: 4, totalRuns: 2 },
  { matchId: 'demo', seq: 2, totalRuns: 4 },
  { matchId: 'demo', seq: 3, totalRuns: 1 }
];

describe('GET /api/matches/:id/balls', () => {
  it('returns persisted deliveries after since in ascending seq order', async () => {
    const { app, Ball } = buildApp({ storedBalls: stored });
    const response = await request(app).get('/api/matches/demo/balls?since=2');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ balls: [stored[2], stored[0]] });
    expect(Ball.find).toHaveBeenCalledWith({ matchId: 'demo', seq: { $gt: 2 } });
  });

  it('defaults missing since to zero for a first history request', async () => {
    const { app, Ball } = buildApp({ storedBalls: stored });
    const response = await request(app).get('/api/matches/demo/balls');
    expect(response.status).toBe(200);
    expect(response.body.balls.map(ball => ball.seq)).toEqual([2, 3, 4]);
    expect(Ball.find).toHaveBeenCalledWith({ matchId: 'demo', seq: { $gt: 0 } });
  });

  it.each(['-1', '1.2', 'abc', '', '1e2', '9007199254740992'])(
    'rejects invalid since value %s', async since => {
      const { app, Match, Ball } = buildApp();
      const response = await request(app).get(`/api/matches/demo/balls?since=${encodeURIComponent(since)}`);
      expect(response.status).toBe(400);
      expect(Match.exists).not.toHaveBeenCalled();
      expect(Ball.find).not.toHaveBeenCalled();
    }
  );

  it('rejects malformed match ids before querying MongoDB', async () => {
    const { app, Match } = buildApp();
    const response = await request(app).get('/api/matches/bad.id/balls?since=0');
    expect(response.status).toBe(400);
    expect(Match.exists).not.toHaveBeenCalled();
  });

  it('returns 404 when the match does not exist', async () => {
    const { app, Match, Ball } = buildApp({ matchExists: false });
    const response = await request(app).get('/api/matches/demo/balls?since=0');
    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: 'Match not found.' });
    expect(Match.exists).toHaveBeenCalledWith({ matchId: 'demo' });
    expect(Ball.find).not.toHaveBeenCalled();
  });

  it('returns the standard 500 response when MongoDB match lookup fails', async () => {
    const { app } = buildApp({ matchError: new Error('database unavailable') });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await request(app).get('/api/matches/demo/balls?since=0');
    log.mockRestore();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Internal server error.' });
  });

  it('returns the standard 500 response when MongoDB ball lookup fails', async () => {
    const { app } = buildApp({ ballsError: new Error('database unavailable') });
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    const response = await request(app).get('/api/matches/demo/balls?since=0');
    log.mockRestore();
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Internal server error.' });
  });
});
