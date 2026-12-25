import { Router } from 'express';
import mongoose from 'mongoose';
import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { MatchCounter } from '../models/MatchCounter.js';
import { Prediction } from '../models/Prediction.js';
import { User } from '../models/User.js';
import { getScore } from '../services/scoreService.js';
import { getLeaderboard } from '../services/leaderboardService.js';
import { askMatchQuestion } from '../services/askMatchService.js';
import { generateMatchAnswer, GeminiServiceError } from '../services/geminiService.js';
import { matchOperationQueue } from '../services/matchOperationQueue.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const MATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PREDICTION_BUCKETS = new Set(['0-5', '6-10', '11+']);
const LEGACY_PREDICTION_RANGES = new Set(['0-5', '6-10', '11-15', '16+']);
const ILLEGAL_EXTRA_TYPES = new Set(['wide', 'no-ball']);
const T20_MAX_LEGAL_BALLS = 20 * 6;
const ASK_QUESTION_MAX_LENGTH = 500;

const GEMINI_ERROR_RESPONSES = Object.freeze({
  INVALID_QUESTION: { status: 400, message: 'The question is invalid.' },
  CONTEXT_TOO_LARGE: { status: 400, message: 'The question exceeds the supported size.' },
  TIMEOUT: { status: 504, message: 'Ask Match timed out. Please try again.' },
  NETWORK_ERROR: { status: 502, message: 'Ask Match is temporarily unavailable.' },
  PROVIDER_ERROR: { status: 502, message: 'Ask Match is temporarily unavailable.' },
  API_KEY_MISSING: { status: 502, message: 'Ask Match is temporarily unavailable.' },
  INVALID_MODEL: { status: 502, message: 'Ask Match is temporarily unavailable.' },
  INVALID_CONTEXT: { status: 502, message: 'Ask Match is temporarily unavailable.' },
  INVALID_RESPONSE: { status: 502, message: 'Ask Match is temporarily unavailable.' },
  EMPTY_RESPONSE: { status: 502, message: 'Ask Match is temporarily unavailable.' }
});

/** Create a fixed-window Ask Match limiter. `now` can be injected in tests. */
export function createAskRateLimiter({ now = Date.now, maxRequests = 10, windowMs = 60_000 } = {}) {
  const userWindows = new Map();

  return userId => {
    const currentTime = now();
    for (const [key, window] of userWindows) {
      if (currentTime >= window.resetAt) userWindows.delete(key);
    }

    const key = String(userId);
    let window = userWindows.get(key);
    if (!window || currentTime >= window.resetAt) {
      window = { count: 0, resetAt: currentTime + windowMs };
      userWindows.set(key, window);
    }

    if (window.count >= maxRequests) {
      return Math.max(1, Math.ceil((window.resetAt - currentTime) / 1000));
    }

    window.count += 1;
    return null;
  };
}

const consumeAskRateLimit = createAskRateLimiter();

function parseSince(value) {
  if (value === undefined) return 0;
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function userIdOf(user) {
  return user?._id ?? user?.id;
}

function publicPrediction(prediction) {
  const legacyCompatibleBucket = ['0-5', '6-10'].includes(prediction.predictedRange)
    ? prediction.predictedRange
    : null;
  const bucket = prediction.bucket ?? legacyCompatibleBucket;
  return {
    id: String(prediction._id ?? prediction.id),
    matchId: prediction.matchId,
    innings: prediction.innings,
    over: prediction.over,
    bucket,
    // Keep the old response field as an alias for existing API consumers.
    predictedRange: prediction.predictedRange ?? prediction.bucket,
    actualRuns: prediction.actualRuns ?? null,
    points: prediction.points ?? 0,
    status: prediction.status,
    createdAt: prediction.createdAt,
    updatedAt: prediction.updatedAt
  };
}

async function getActivePredictionTarget(models, matchId) {
  const match = await models.Match.findOne({ matchId }).lean();
  if (!match) return { kind: 'missing' };
  if (match.status !== 'live') return { kind: 'inactive', match };

  const innings = Number.isInteger(match.innings) && match.innings > 0 ? match.innings : 1;
  const balls = await models.Ball.find({ matchId, innings }).sort({ seq: 1 }).lean();
  const legalBalls = balls.reduce((count, ball) =>
    count + (ball.legal === true && !ILLEGAL_EXTRA_TYPES.has(ball.extraType) ? 1 : 0), 0);

  // The simulator advances Match.innings when it starts the next T20 innings.
  // If the previous innings has all 120 legal balls, target the following innings.
  if (match.format === 'T20' && legalBalls >= T20_MAX_LEGAL_BALLS) {
    return { kind: 'active', innings: innings + 1, over: 0 };
  }

  const latest = balls.at(-1);
  return {
    kind: 'active',
    innings,
    // Ball.over is based on legal-ball position, so wides/no-balls do not require
    // assuming six delivery documents per over. Any stored delivery starts its over.
    over: latest ? latest.over + 1 : 0
  };
}

function isPredictionBucket(value) {
  return typeof value === 'string' && PREDICTION_BUCKETS.has(value);
}

function isLegacyPredictionRange(value) {
  return typeof value === 'string' && LEGACY_PREDICTION_RANGES.has(value);
}

function isDuplicateKey(error) {
  return error?.code === 11000;
}

export function makeMatchRoutes({
  models = { Match, Ball, MatchCounter, Prediction, User },
  engine = null,
  askMatch = askMatchQuestion,
  generateAnswer = generateMatchAnswer,
  checkAskRateLimit = consumeAskRateLimit,
  operationQueue = matchOperationQueue
} = {}) {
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

  routes.get('/:id/leaderboard', requireAuth, async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!MATCH_ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid match id.' });
      const matchExists = await models.Match.exists({ matchId: id });
      if (!matchExists) return res.status(404).json({ error: 'Match not found.' });

      const leaderboard = await getLeaderboard({ Prediction: models.Prediction, User: models.User ?? User }, id);
      return res.json({ success: true, matchId: id, leaderboard });
    } catch (error) {
      return next(error);
    }
  });

  routes.post('/:id/predictions', requireAuth, async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!MATCH_ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid match id.' });
      const { innings, over, bucket } = req.body ?? {};
      if (!Number.isInteger(innings) || innings < 1) {
        return res.status(400).json({ error: 'innings must be a positive integer.' });
      }
      if (!Number.isInteger(over) || over < 0) {
        return res.status(400).json({ error: 'over must be a non-negative integer.' });
      }
      if (!isPredictionBucket(bucket)) {
        return res.status(400).json({ error: 'bucket must be one of 0-5, 6-10, or 11+.' });
      }

      const result = await operationQueue.run(id, async () => {
        const target = await getActivePredictionTarget(models, id);
        if (target.kind === 'missing') return { status: 404, error: 'Match not found.' };
        if (target.kind === 'inactive') return { status: 409, error: 'Predictions are closed for this match.' };
        if (innings !== target.innings || over !== target.over) {
          return { status: 409, error: 'Prediction target does not match the current upcoming over.' };
        }

        const overStarted = await models.Ball.exists({ matchId: id, innings, over });
        if (overStarted) return { status: 409, error: 'This over has started; the prediction is locked.' };

        try {
          const prediction = await models.Prediction.create({
            userId: userIdOf(req.user),
            matchId: id,
            innings,
            over,
            bucket
          });
          return { status: 201, prediction };
        } catch (error) {
          if (isDuplicateKey(error)) {
            return { status: 409, error: 'A prediction already exists for this match, innings, and over.' };
          }
          throw error;
        }
      });

      if (result.error) return res.status(result.status).json({ error: result.error });
      return res.status(result.status).json({ prediction: publicPrediction(result.prediction) });
    } catch (error) {
      return next(error);
    }
  });

  routes.patch('/:id/predictions/:predictionId', requireAuth, async (req, res, next) => {
    try {
      const { id, predictionId } = req.params;
      if (!MATCH_ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid match id.' });
      if (!mongoose.isObjectIdOrHexString(predictionId)) {
        return res.status(400).json({ error: 'Invalid prediction id.' });
      }
      const hasBucket = Object.hasOwn(req.body ?? {}, 'bucket');
      const hasLegacyRange = Object.hasOwn(req.body ?? {}, 'predictedRange');
      if (hasBucket === hasLegacyRange ||
        (hasBucket && !isPredictionBucket(req.body.bucket)) ||
        (hasLegacyRange && !isLegacyPredictionRange(req.body.predictedRange))) {
        return res.status(400).json({ error: 'Provide either a supported bucket or a legacy predictedRange.' });
      }

      const result = await operationQueue.run(id, async () => {
        const prediction = await models.Prediction.findById(predictionId);
        if (!prediction || prediction.matchId !== id || String(prediction.userId) !== String(userIdOf(req.user))) {
          return { status: 404, error: 'Prediction not found.' };
        }

        const target = await getActivePredictionTarget(models, id);
        if (target.kind === 'missing') return { status: 404, error: 'Match not found.' };
        if (target.kind === 'inactive') return { status: 409, error: 'Predictions are closed for this match.' };
        if (prediction.status !== 'pending' || prediction.innings !== target.innings || prediction.over !== target.over) {
          return { status: 409, error: 'This over has started; the prediction can no longer be edited.' };
        }

        const overStarted = await models.Ball.exists({
          matchId: id,
          innings: prediction.innings,
          over: prediction.over
        });
        if (overStarted) return { status: 409, error: 'This over has started; the prediction can no longer be edited.' };

        if (hasBucket) {
          prediction.bucket = req.body.bucket;
          prediction.predictedRange = undefined;
        } else {
          prediction.bucket = undefined;
          prediction.predictedRange = req.body.predictedRange;
        }
        await prediction.save();
        return { status: 200, prediction };
      });

      if (result.error) return res.status(result.status).json({ error: result.error });
      return res.status(result.status).json({ prediction: publicPrediction(result.prediction) });
    } catch (error) {
      return next(error);
    }
  });

  routes.get('/:id/predictions/me', requireAuth, async (req, res, next) => {
    try {
      const { id } = req.params;
      if (!MATCH_ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid match id.' });
      const matchExists = await models.Match.exists({ matchId: id });
      if (!matchExists) return res.status(404).json({ error: 'Match not found.' });

      const predictions = await models.Prediction.find({ matchId: id, userId: userIdOf(req.user) })
        .sort({ innings: 1, over: 1 })
        .lean();
      return res.json({ predictions: predictions.map(publicPrediction) });
    } catch (error) {
      return next(error);
    }
  });

  routes.post('/:id/ask', requireAuth, async (req, res, next) => {
    const { id } = req.params;
    const { question } = req.body ?? {};
    if (!MATCH_ID_PATTERN.test(id)) return res.status(400).json({ error: 'Invalid match id.' });
    if (typeof question !== 'string' || question.trim().length === 0 || question.length > ASK_QUESTION_MAX_LENGTH) {
      return res.status(400).json({ error: 'question must be a non-empty string of at most 500 characters.' });
    }

    const retryAfter = checkAskRateLimit(req.user._id);
    if (retryAfter !== null) {
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'ASK_RATE_LIMITED', message: 'Too many Ask Match requests. Please try again later.' });
    }

    try {
      const deterministicResult = await askMatch(models, { matchId: id, question });
      if (deterministicResult?.reason === 'match_not_found') {
        return res.status(404).json({
          supported: false,
          answer: deterministicResult.answer,
          error: 'MATCH_NOT_FOUND'
        });
      }
      if (deterministicResult?.supported !== true) {
        return res.json({ supported: false, answer: deterministicResult?.answer ?? 'This question is not supported.' });
      }

      const answer = await generateAnswer({ question, matchContext: deterministicResult });
      return res.json({ supported: true, answer });
    } catch (error) {
      if (!(error instanceof GeminiServiceError)) return next(error);

      const mapped = GEMINI_ERROR_RESPONSES[error.code] ?? {
        status: 502,
        message: 'Ask Match is temporarily unavailable.'
      };
      return res.status(mapped.status).json({
        supported: false,
        answer: mapped.message,
        error: GEMINI_ERROR_RESPONSES[error.code] ? error.code : 'GEMINI_ERROR'
      });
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
