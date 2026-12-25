import { Router } from 'express';
import { Match } from '../models/Match.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
const router = Router();
router.get('/', async (req, res, next) => { try { const matches = await Match.find().sort({ createdAt: 1 }).lean(); res.json({ matches: matches.map(m => ({ id: m.matchId, teamA: m.teamA, teamB: m.teamB, status: m.status, format: m.format })) }); } catch (e) { next(e); } });
router.get('/:id/balls', (req, res) => res.json({ balls: [] }));
router.post('/:id/simulate', requireAuth, requireRole('admin'), (req, res) => res.status(501).json({ error: 'Simulation will be implemented in Day 2.' }));
export default router;
