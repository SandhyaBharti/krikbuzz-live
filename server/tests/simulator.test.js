import { describe, expect, it, vi } from 'vitest';
import { createMatchEngine } from '../src/services/matchEngine.js';
import { getScore } from '../src/services/scoreService.js';
import { allocateNextSequence } from '../src/services/sequenceService.js';
function createModels() {
  const state = { balls: [], predictions: [], seq: 0, match: { matchId: 'demo', innings: 1, status: 'live', format: 'T20', save: async function () {} } };
  const models = {
    state,
    Match: {
      findOne: () => Object.assign(Promise.resolve(state.match), { lean: async () => state.match }),
      find: () => ({ sort: () => ({ lean: async () => state.balls.filter(ball => ball.innings === state.match.innings) }) })
    },
    MatchCounter: {
      findOneAndUpdate: async ({ matchId }, update) => {
        if (matchId !== 'demo') throw new Error('unexpected match id');
        state.seq += update.$inc.seq;
        return { matchId, seq: state.seq };
      }
    },
    Ball: {
      create: async ball => {
        state.balls.push({ ...ball });
        return ball;
      },
      find: ({ matchId, innings }) => ({ sort: () => ({ lean: async () => state.balls.filter(ball => ball.matchId === matchId && ball.innings === innings).sort((a, b) => a.seq - b.seq) }) })
    },
    Prediction: {
      find: query => ({ lean: async () => state.predictions.filter(row => row.matchId === query.matchId && row.innings === query.innings && row.over === query.over && row.status === query.status) }),
      updateOne: async (query, update) => {
        const row = state.predictions.find(item => item._id === query._id && item.status === query.status);
        if (!row) return { modifiedCount: 0 };
        Object.assign(row, update.$set);
        return { modifiedCount: 1 };
      }
    }
  };
  return models;
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

function seedInnings(models, innings, count, { runs = 0, wickets = 0 } = {}) {
  for (let index = 0; index < count; index += 1) {
    models.state.balls.push({
      matchId: 'demo', innings, seq: ++models.state.seq, legal: true,
      totalRuns: index === 0 ? runs : 0, wicket: index < wickets
    });
  }
}

describe('automatic demo simulator', () => {
  it('persists sequenced demo deliveries with runs, extras and wickets', async () => {
    const models = createModels();
    const engine = createMatchEngine({ models, random: () => 0 });
    const generated = [];
    for (let index = 0; index < 8; index += 1) generated.push(await engine.deliver());

    expect(models.state.balls).toHaveLength(8);
    expect(generated.map(event => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(models.state.balls.every(ball => ball.matchId === 'demo')).toBe(true);
    expect(models.state.balls[2]).toMatchObject({ batterRuns: 4, extras: 0, totalRuns: 4, legal: true });
    expect(models.state.balls[3]).toMatchObject({ extraType: 'wide', extras: 1, totalRuns: 1, legal: false });
    expect(models.state.balls[6]).toMatchObject({ extraType: 'no-ball', extras: 1, totalRuns: 2, legal: false });
    expect(models.state.balls[7]).toMatchObject({ wicket: true, legal: true });
  });

  it('scores an over after the sixth legal delivery and includes illegal-extra runs', async () => {
    const models = createModels();
    models.state.predictions.push({ _id: 'p1', userId: 'fan1', matchId: 'demo', innings: 1, over: 0, predictedRange: '16+', points: 0, status: 'pending', actualRuns: null });
    const engine = createMatchEngine({ models, random: () => 0 });
    for (let index = 0; index < 8; index += 1) await engine.deliver();
    await engine.waitForScoring();
    expect(models.state.predictions[0]).toMatchObject({ actualRuns: 16, points: 10, status: 'scored' });
  });

  it('contains scoring errors without breaking publication or later deliveries', async () => {
    const models = createModels();
    models.Prediction.find = () => { throw new Error('prediction store unavailable'); };
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {});
    const published = [];
    const engine = createMatchEngine({ models, random: () => 0, publish: (_matchId, event) => published.push(event) });
    for (let index = 0; index < 8; index += 1) await engine.deliver();
    await engine.waitForScoring();
    const next = await engine.deliver();
    errorLog.mockRestore();
    expect(published).toHaveLength(9);
    expect(next.seq).toBe(9);
  });

  it('starts one automatic loop and ignores repeated starts', async () => {
    const models = createModels();
    const engine = createMatchEngine({ models, random: () => 0, intervalMs: 15 });
    expect(engine.start()).toBe(true);
    expect(engine.start()).toBe(false);
    await wait(55);
    await engine.stop();
    const stoppedAt = models.state.balls.length;
    await wait(40);
    expect(stoppedAt).toBeGreaterThanOrEqual(2);
    expect(models.state.balls).toHaveLength(stoppedAt);
  });

  it('prevents a second engine instance from starting another loop', async () => {
    const firstModels = createModels();
    const secondModels = createModels();
    const first = createMatchEngine({ models: firstModels, intervalMs: 15 });
    const second = createMatchEngine({ models: secondModels, intervalMs: 15 });
    expect(first.start()).toBe(true);
    expect(second.start()).toBe(false);
    await wait(40);
    await first.stop();
    expect(firstModels.state.balls.length).toBeGreaterThan(0);
    expect(secondModels.state.balls).toHaveLength(0);
    expect(second.start()).toBe(true);
    await second.stop();
  });

  it('continues at a fresh innings after 20 legal overs without reusing old innings data', async () => {
    const models = createModels();
    const engine = createMatchEngine({ models, random: () => 0 });
    for (let index = 0; index < 120; index += 1) {
      models.state.balls.push({ matchId: 'demo', innings: 1, seq: index + 1, legal: true, totalRuns: 0, wicket: false });
    }
    models.state.seq = 120;
    const event = await engine.deliver();
    expect(event.ball.innings).toBe(2);
    expect(event.score).toMatchObject({ innings: 2, runs: 0, legalBalls: 1, overs: '0.1' });
    expect(await getScore(models, 'demo')).toMatchObject({ innings: 2, legalBalls: 1 });
  });

  it('ends the first innings on the 120th legal ball and starts the second at zero', async () => {
    const models = createModels();
    seedInnings(models, 1, 119, { runs: 40 });
    const original = [...models.state.balls];
    const engine = createMatchEngine({ models, random: () => 0 });
    const last = await engine.deliver();
    expect(last).toMatchObject({ seq: 120, ball: { innings: 1, over: 19, ball: 6 }, score: { innings: 2, runs: 0, legalBalls: 0 } });
    expect(models.state.match).toMatchObject({ status: 'live', innings: 2 });
    expect(models.state.balls.slice(0, 119)).toEqual(original);
    const firstChase = await engine.deliver();
    expect(firstChase).toMatchObject({ seq: 121, ball: { innings: 2, over: 0, ball: 1 } });
  });

  it('ends the first innings on the tenth wicket', async () => {
    const models = createModels();
    seedInnings(models, 1, 9, { wickets: 9, runs: 20 });
    const engine = createMatchEngine({ models, random: () => 0 });
    let event;
    for (let i = 0; i < 8; i += 1) event = await engine.deliver();
    expect(event).toMatchObject({ seq: 17, ball: { innings: 1, wicket: true }, score: { innings: 2, runs: 0, wickets: 0 } });
    expect(models.state.match).toMatchObject({ status: 'live', innings: 2 });
    expect(models.state.balls).toHaveLength(17);
    expect((await getScore(models, 'demo')).legalBalls).toBe(0);
  });

  it('completes the second innings at 120 legal balls without creating innings 3', async () => {
    const models = createModels();
    seedInnings(models, 1, 120, { runs: 1000 });
    seedInnings(models, 2, 119);
    models.state.match.innings = 2;
    const engine = createMatchEngine({ models, random: () => 0 });
    expect(await engine.deliver()).toMatchObject({ seq: 240, ball: { innings: 2 }, score: { legalBalls: 120 } });
    expect(models.state.match).toMatchObject({ status: 'completed', innings: 2 });
    expect(await engine.deliver()).toBeNull();
    expect(models.state.seq).toBe(240);
    expect(models.state.balls).toHaveLength(240);
    expect(models.state.balls.every(ball => ball.innings <= 2)).toBe(true);
  });

  it('completes the second innings on the tenth wicket', async () => {
    const models = createModels();
    seedInnings(models, 1, 120, { runs: 1000 });
    seedInnings(models, 2, 9, { wickets: 9 });
    models.state.match.innings = 2;
    const engine = createMatchEngine({ models, random: () => 0 });
    let event;
    for (let i = 0; i < 8; i += 1) event = await engine.deliver();
    expect(event).toMatchObject({ seq: 137, ball: { innings: 2, wicket: true }, score: { wickets: 10 } });
    expect(models.state.match).toMatchObject({ status: 'completed', innings: 2 });
    expect(await engine.deliver()).toBeNull();
    expect(models.state.balls).toHaveLength(137);
  });

  it('completes immediately when the chase reaches the target', async () => {
    const models = createModels();
    seedInnings(models, 1, 120, { runs: 1 });
    models.state.match.innings = 2;
    const engine = createMatchEngine({ models, random: () => 0 });
    await engine.deliver(); // dot
    const winning = await engine.deliver(); // single
    expect(winning).toMatchObject({ seq: 122, ball: { innings: 2 }, score: { runs: 1 } });
    // A single ties the first innings; the next boundary reaches the target.
    expect(models.state.match.status).toBe('live');
    const target = await engine.deliver();
    expect(target.score.runs).toBeGreaterThanOrEqual(2);
    expect(models.state.match).toMatchObject({ status: 'completed', innings: 2 });
    expect(await engine.deliver()).toBeNull();
    expect(models.state.seq).toBe(123);
  });

  it.each([
    { firstRuns: 5, deliveries: 4, extraType: 'wide', chaseRuns: 6 },
    { firstRuns: 15, deliveries: 7, extraType: 'no-ball', chaseRuns: 16 }
  ])('can finish the chase on a $extraType', async ({ firstRuns, deliveries, extraType, chaseRuns }) => {
    const models = createModels();
    seedInnings(models, 1, 120, { runs: firstRuns });
    models.state.match.innings = 2;
    const engine = createMatchEngine({ models, random: () => 0 });
    let event;
    for (let i = 0; i < deliveries; i += 1) event = await engine.deliver();
    expect(event.ball).toMatchObject({ innings: 2, extraType, legal: false });
    expect(event.score.runs).toBe(chaseRuns);
    expect(models.state.match).toMatchObject({ status: 'completed', innings: 2 });
    expect(await engine.deliver()).toBeNull();
    expect(models.state.seq).toBe(120 + deliveries);
  });

  it.each([
    { count: 120, wickets: 0, runs: 0 },
    { count: 10, wickets: 10, runs: 0 },
    { count: 1, wickets: 0, runs: 11 }
  ])('stops an already finished chase without allocating a sequence', async ({ count, wickets, runs }) => {
    const models = createModels();
    seedInnings(models, 1, 120, { runs: 10 });
    seedInnings(models, 2, count, { wickets, runs });
    models.state.match.innings = 2;
    const engine = createMatchEngine({ models });
    const previous = models.state.seq;
    expect(await engine.deliver()).toBeNull();
    expect(models.state.match).toMatchObject({ status: 'completed', innings: 2 });
    expect(models.state.seq).toBe(previous);
    expect(models.state.balls).toHaveLength(previous);
  });

  it('does not count wides or no-balls toward the innings limit', async () => {
    const models = createModels();
    seedInnings(models, 1, 114);
    const engine = createMatchEngine({ models, random: () => 0 });
    for (let i = 0; i < 7; i += 1) await engine.deliver();
    expect(models.state.balls[117]).toMatchObject({ extraType: 'wide', legal: false });
    expect(models.state.balls[120]).toMatchObject({ extraType: 'no-ball', legal: false });
    expect(models.state.match).toMatchObject({ status: 'live', innings: 1 });
    expect(await getScore(models, 'demo')).toMatchObject({ legalBalls: 119 });
    await engine.deliver();
    expect(models.state.match).toMatchObject({ status: 'live', innings: 2 });
    expect(models.state.seq).toBe(122);
  });

  it('stops a legacy innings without changing its number or any of its 12,558 balls', async () => {
    const models = createModels();
    for (let index = 0; index < 12558; index += 1) {
      models.state.balls.push({ matchId: 'demo', innings: 79, seq: ++models.state.seq, legal: true, totalRuns: 0 });
    }
    const original = structuredClone(models.state.balls);
    models.state.match.innings = 79;
    const publish = vi.fn();
    const engine = createMatchEngine({ models, publish });
    expect(await engine.deliver()).toBeNull();
    expect(models.state.match).toMatchObject({ status: 'completed', innings: 79 });
    expect(models.state.balls).toEqual(original);
    expect(models.state.seq).toBe(12558);
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith('demo', { type: 'match-status', matchId: 'demo', status: 'completed' });
  });

  it('does not schedule another tick after the final delivery', async () => {
    vi.useFakeTimers();
    const models = createModels();
    seedInnings(models, 1, 120, { runs: 1000 });
    seedInnings(models, 2, 119);
    models.state.match.innings = 2;
    const engine = createMatchEngine({ models, random: () => 0 });
    try {
      expect(engine.start()).toBe(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(models.state.match).toMatchObject({ status: 'completed', innings: 2 });
      expect(engine.isRunning()).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10000);
      expect(models.state.balls).toHaveLength(240);
      expect(models.state.seq).toBe(240);
    } finally {
      await engine.stop();
      vi.useRealTimers();
    }
  });
});


it('shutdown drains an in-flight delivery and rejects new simulator work', async () => {
  const models = createModels();
  let entered, release;
  const started = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const create = models.Ball.create;
  models.Ball.create = async ball => {
    entered();
    await gate;
    return create(ball);
  };
  const engine = createMatchEngine({ models });
  const delivery = engine.deliver();
  await started;
  let stopped = false;
  const shutdown = engine.shutdown().then(() => { stopped = true; });
  expect(engine.start()).toBe(false);
  await expect(engine.deliver()).rejects.toThrow('shutting down');
  expect(stopped).toBe(false);
  release();
  await delivery;
  await shutdown;
  expect(models.state.balls).toHaveLength(1);
  expect(stopped).toBe(true);
});
