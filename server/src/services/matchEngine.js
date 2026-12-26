import { MatchCounter } from '../models/MatchCounter.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { Prediction } from '../models/Prediction.js';
import { getInningsScore } from './scoreService.js';
import { isLegalDelivery, scoreCompletedOver } from './predictionService.js';
import { allocateNextSequence } from './sequenceService.js';
import { matchOperationQueue } from './matchOperationQueue.js';

const outcomes = [
  { batterRuns: 0, extras: 0, extraType: null, legal: true, wicket: false },
  { batterRuns: 1, extras: 0, extraType: null, legal: true, wicket: false },
  { batterRuns: 4, extras: 0, extraType: null, legal: true, wicket: false },
  { batterRuns: 0, extras: 1, extraType: 'wide', legal: false, wicket: false },
  { batterRuns: 2, extras: 0, extraType: null, legal: true, wicket: false },
  { batterRuns: 6, extras: 0, extraType: null, legal: true, wicket: false },
  { batterRuns: 1, extras: 1, extraType: 'no-ball', legal: false, wicket: false },
  { batterRuns: 0, extras: 0, extraType: null, legal: true, wicket: true }
];
const batters = ['S. Iyer', 'R. Sharma', 'T. Varma'];
const bowlers = ['D. Chahar', 'M. Pathirana', 'R. Jadeja'];

// Only one automatic simulator loop may own this process at a time.
let activeLoopOwner = null;

export function createMatchEngine({
  models = { Ball, MatchCounter, Match, Prediction },
  publish = () => {},
  random = Math.random,
  clock = () => new Date(),
  intervalMs = 2000,
  operationQueue = matchOperationQueue
} = {}) {
  if (!Number.isFinite(intervalMs) || intervalMs < 0) {
    throw new TypeError('intervalMs must be a non-negative number.');
  }
  // Keep a margin below the three-second delivery requirement.
  const cadenceMs = Math.min(Math.max(intervalMs, 1), 2500);
  const owner = Symbol('demo-simulator');
  let running = false;
  let closing = false;
  let timer = null;
  let loopGeneration = 0;
  let cursor = 0;
  let tail = Promise.resolve();
  const scoringTasks = new Set();

  function haltLoop() {
    running = false;
    loopGeneration += 1;
    if (timer) clearTimeout(timer);
    timer = null;
    if (activeLoopOwner === owner) activeLoopOwner = null;
  }

  async function completeMatch(match) {
    match.status = 'completed';
    await match.save();
    haltLoop();
    publish('demo', { type: 'match-status', matchId: 'demo', status: match.status });
  }

  const inningsFinished = score => score.legalBalls >= 120 || score.wickets >= 10;

  async function deliver() {
    const match = await models.Match.findOne({ matchId: 'demo' });
    if (!match) throw new Error('Demo match is missing.');

    if (match.status === 'completed') {
      haltLoop();
      return null;
    }
    // Preserve legacy history and its innings number. Never generate another ball.
    if (match.innings > 2) {
      await completeMatch(match);
      return null;
    }
    if (!Number.isInteger(match.innings) || match.innings < 1) {
      throw new Error('Invalid demo innings.');
    }

    let score = await getInningsScore(models, 'demo', match.innings);
    if (match.innings === 1 && inningsFinished(score)) {
      // Recover a boundary already persisted by an earlier simulator.
      match.innings = 2;
      await match.save();
      score = await getInningsScore(models, 'demo', 2);
    }
    let target = null;
    if (match.innings === 2) {
      const first = await getInningsScore(models, 'demo', 1);
      target = first.runs + 1;
      if (inningsFinished(score) || score.runs >= target) {
        await completeMatch(match);
        return null;
      }
    }

    const outcome = outcomes[cursor++ % outcomes.length];
    const seq = await allocateNextSequence('demo', { Counter: models.MatchCounter });
    const stored = await models.Ball.create({
      matchId: 'demo',
      innings: match.innings,
      seq,
      over: Math.floor(score.legalBalls / 6),
      ball: (score.legalBalls % 6) + 1,
      batter: batters[Math.floor(random() * batters.length)],
      bowler: bowlers[Math.floor(random() * bowlers.length)],
      ...outcome,
      totalRuns: outcome.batterRuns + outcome.extras,
      createdAt: clock()
    });

    const ball = stored.toObject ? stored.toObject() : stored;
    const updated = await getInningsScore(models, 'demo', ball.innings);
    let currentScore = updated;
    if (ball.innings === 1 && inningsFinished(updated)) {
      match.innings = 2;
      await match.save();
      currentScore = await getInningsScore(models, 'demo', 2);
    } else if (ball.innings === 2 && (inningsFinished(updated) || updated.runs >= target)) {
      await completeMatch(match);
    }
    const event = { type: 'ball', seq: ball.seq, ball, score: currentScore };
    publish('demo', event);

    // Launch scoring only on a legal delivery that can complete an over. The
    // service verifies the persisted six-ball count; its work never delays the
    // WebSocket publish or the next simulator delivery.
    if (models.Prediction && isLegalDelivery(ball) && score.legalBalls % 6 === 5) {
      let scoringTask;
      scoringTask = Promise.resolve()
        .then(() => scoreCompletedOver(models, {
          matchId: ball.matchId,
          innings: ball.innings,
          over: ball.over
        }))
        .catch(error => {
          console.error('Prediction scoring failed:', error.message);
        })
        .finally(() => scoringTasks.delete(scoringTask));
      scoringTasks.add(scoringTask);
    }
    return event;
  }

  function enqueue() {
    if (closing) return Promise.reject(new Error('Simulator is shutting down.'));
    const result = operationQueue.run('demo', deliver);
    tail = result.catch(error => console.error('Ball simulator delivery failed:', error.message));
    return result;
  }

  function start() {
    if (closing || running || (activeLoopOwner && activeLoopOwner !== owner)) return false;
    running = true;
    activeLoopOwner = owner;
    const generation = ++loopGeneration;
    const tick = async () => {
      if (!running || generation !== loopGeneration || activeLoopOwner !== owner) return;
      await enqueue().catch(() => {});
      if (running && generation === loopGeneration && activeLoopOwner === owner) {
        timer = setTimeout(tick, cadenceMs);
      }
    };
    void tick();
    return true;
  }

  async function stop() {
    running = false;
    loopGeneration += 1;
    if (timer) clearTimeout(timer);
    timer = null;
    await tail;
    if (activeLoopOwner === owner) activeLoopOwner = null;
  }

  async function shutdown() {
    closing = true;
    await stop();
    await Promise.allSettled([...scoringTasks]);
  }

  return {
    deliver: enqueue,
    start,
    stop,
    shutdown,
    isRunning: () => running,
    waitForScoring: () => Promise.allSettled([...scoringTasks])
  };
}
