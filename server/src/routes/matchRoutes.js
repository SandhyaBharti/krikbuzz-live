import { Router } from 'express';
import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { MatchCounter } from '../models/MatchCounter.js';
import { getScore } from '../services/scoreService.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const MATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function parseSince(value) {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function makeMatchRoutes({ models = { Match, Ball, MatchCounter }, engine = null } = {}) {
  const routes = Router();

  routes.get('/', async (req, res, next) => {
    try {
      const matches = await models.Match.find().sort({ createdAt: 1 }).lean();
      const result = await Promise.all(matches.map(async match => ({
        id: match.matchId,
        teamA: match.teamA,
        teamB: match.teamB,
        status: match.status,
        format: match.format,
        score: await getScore(models, match.matchId)
      })));
      res.json({ matches: result });
    } catch (error) {
      next(error);
    }
  });

  routes.get('/:id/balls', async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!MATCH_ID_PATTERN.test(id)) {
        return res.status(400).json({ error: 'Invalid match id.' });
      }

      const since = parseSince(req.query.since);
      if (since === null) {
        return res.status(400).json({ error: 'since must be a non-negative safe integer.' });
      }

      const matchExists = await models.Match.exists({ matchId: id });
      if (!matchExists) return res.status(404).json({ error: 'Match not found.' });

      const balls = await models.Ball.find({ matchId: id, seq: { $gt: since } })
        .sort({ seq: 1 })
        .lean();
      return res.json({ balls });
    } catch (error) {
      return next(error);
    }
  });

  routes.post('/:id/simulate', requireAuth, requireRole('admin'), async (req, res, next) => {
    try {
      if (req.params.id !== 'demo') return res.status(404).json({ error: 'Match not found.' });
      const event = await engine.deliver();
      return res.status(201).json(event);
    } catch (error) {
      return next(error);
    }
  });

  return routes;
}

export default makeMatchRoutes();
