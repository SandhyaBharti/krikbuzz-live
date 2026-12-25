import { describe, expect, it } from 'vitest';
import { createMatchEngine } from '../src/services/matchEngine.js';
import { getScore } from '../src/services/scoreService.js';
import { allocateNextSequence } from '../src/services/sequenceService.js';
function createModels() {
  const state = { balls: [], seq: 0, match: { matchId: 'demo', innings: 1, save: async function () {} } };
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
    }
  };
  return models;
}
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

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
});

