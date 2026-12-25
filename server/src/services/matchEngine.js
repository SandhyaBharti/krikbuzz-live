import { MatchCounter } from '../models/MatchCounter.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { Prediction } from '../models/Prediction.js';
import { getScore } from './scoreService.js';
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
  let timer = null;
  let loopGeneration = 0;
  let cursor = 0;
  let tail = Promise.resolve();
  const scoringTasks = new Set();

  async function deliver() {
    const match = await models.Match.findOne({ matchId: 'demo' });
    if (!match) throw new Error('Demo match is missing.');

    let score = await getScore(models, 'demo');
    if (score.legalBalls >= 120) {
      // Never reuse an innings number: old stored innings must not enter the new score.
      match.innings += 1;
      await match.save();
      score = await getScore(models, 'demo');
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
    const event = { type: 'ball', seq: ball.seq, ball, score: await getScore(models, 'demo') };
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
    const result = operationQueue.run('demo', deliver);
    tail = result.catch(error => console.error('Ball simulator delivery failed:', error.message));
    return result;
  }

  function start() {
    if (running || (activeLoopOwner && activeLoopOwner !== owner)) return false;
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
    if (activeLoopOwner === owner) {
      await tail;
      if (activeLoopOwner === owner) activeLoopOwner = null;
    }
  }

  return {
    deliver: enqueue,
    start,
    stop,
    isRunning: () => running,
    waitForScoring: () => Promise.allSettled([...scoringTasks])
  };
}
