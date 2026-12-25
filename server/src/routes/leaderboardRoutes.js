import { Router } from 'express';
import { Prediction } from '../models/Prediction.js';
import { User } from '../models/User.js';
import { requireAuth } from '../middleware/auth.js';
import { getLeaderboard } from '../services/leaderboardService.js';

export function makeLeaderboardRoutes({ models = { Prediction, User } } = {}) {
  const routes = Router();

  routes.get('/global', requireAuth, async (req, res, next) => {
    try {
      const leaderboard = await getLeaderboard(models);
      return res.json({ success: true, leaderboard });
    } catch (error) {
      return next(error);
    }
  });

  return routes;
}

export default makeLeaderboardRoutes();
