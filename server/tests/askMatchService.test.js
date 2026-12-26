import { describe, expect, it, vi } from 'vitest';
import { Ball as BallModel } from '../src/models/Ball.js';
import { askMatchQuestion, detectMatchQuestionIntent } from '../src/services/askMatchService.js';

function createModels({ match = { matchId: 'demo', innings: 1, status: 'live', format: 'T20' }, balls = [] } = {}) {
  const state = { match, balls: [...balls] };
  const Match = {
    findOne: vi.fn(({ matchId }) => ({
      lean: async () => state.match?.matchId === matchId ? state.match : null
    }))
  };
  const Ball = {
    aggregate: vi.fn(async pipeline => {
      const filter = pipeline[0].$match;
      const grouped = new Map();
      for (const delivery of state.balls) {
        if (delivery.matchId !== filter.matchId || delivery.innings !== filter.innings) continue;
        grouped.set(delivery.batter, (grouped.get(delivery.batter) ?? 0) + delivery.batterRuns);
      }
      return [...grouped].map(([_id, batterRuns]) => ({ _id, batterRuns }))
        .sort((a, b) => b.batterRuns - a.batterRuns || a._id.localeCompare(b._id));
    }),
    find: vi.fn(query => {
      let direction = 1;
      let count = Infinity;
      const chain = {
        sort: vi.fn(order => { direction = order.seq; return chain; }),
        limit: vi.fn(value => { count = value; return chain; }),
        lean: async () => state.balls.filter(delivery => delivery.matchId === query.matchId &&
          (query.innings === undefined || delivery.innings === query.innings) &&
          (query.over === undefined || delivery.over === query.over))
          .sort((a, b) => direction * (a.seq - b.seq)).slice(0, count)
      };
      return chain;
    })
  };
  return { models: { Match, Ball }, state, Match, Ball };
}

const ball = (seq, overrides = {}) => ({
  matchId: 'demo', innings: 1, seq, over: 0, ball: seq,
  batter: 'A. Batter', bowler: 'B. Bowler', batterRuns: 0, extras: 0,
  extraType: null, totalRuns: 0, wicket: false, legal: true, ...overrides
});

describe('deterministic Ask the Match service', () => {
  it('answers the current score from getScore using the match current innings', async () => {
    const balls = [
      ball(1, { innings: 1, totalRuns: 100, wicket: true }),
      ball(2, { innings: 2, totalRuns: 2, batterRuns: 2 }),
      ball(3, { innings: 2, totalRuns: 1, extras: 1, extraType: 'wide', legal: false }),
      ball(4, { innings: 2, totalRuns: 2, batterRuns: 1, extras: 1, extraType: 'no-ball', legal: false }),
      ball(5, { innings: 2, totalRuns: 4, batterRuns: 4, wicket: true, wicketInfo: { kind: 'caught', playerOut: 'A. Batter' } })
    ];
    const { models, Ball } = createModels({ match: { matchId: 'demo', innings: 2 }, balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'What is the current score?' });
    expect(result).toEqual({
      supported: true,
      answer: 'Current score: 9/1 in 0.2 overs, innings 2, at a run rate of 27.00.',
      source: 'match_data'
    });
    expect(Ball.find).toHaveBeenCalledWith({ matchId: 'demo', innings: 2 });
  });

  it('aggregates batter runs only for the current innings', async () => {
    const balls = [
      ball(1, { innings: 1, batter: 'Earlier Scorer', batterRuns: 50 }),
      ball(2, { innings: 2, batter: 'N. Player', batterRuns: 4, extras: 2, totalRuns: 6 }),
      ball(3, { innings: 2, batter: 'R. Player', batterRuns: 7, totalRuns: 7 }),
      ball(4, { innings: 2, batter: 'N. Player', batterRuns: 3, totalRuns: 3 })
    ];
    const { models, Ball } = createModels({ match: { matchId: 'demo', innings: 2 }, balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'Who is the top scorer?' });
    expect(result).toEqual({
      supported: true,
      answer: 'Top scorers in innings 2: N. Player, R. Player, tied on 7 batter runs.',
      source: 'match_data'
    });
    expect(Ball.aggregate.mock.calls[0][0][0]).toEqual({ $match: { matchId: 'demo', innings: 2 } });
  });

  it('uses an explicitly requested stored innings for top scorer questions', async () => {
    const balls = [
      ball(1, { innings: 1, batter: 'Earlier Scorer', batterRuns: 12 }),
      ball(2, { innings: 2, batter: 'Current Scorer', batterRuns: 4 })
    ];
    const { models, Ball } = createModels({ match: { matchId: 'demo', innings: 2 }, balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'Top scorer in innings 1?' });
    expect(result.answer).toBe('Top scorer in innings 1: Earlier Scorer with 12 batter runs.');
    expect(Ball.aggregate.mock.calls[0][0][0]).toEqual({ $match: { matchId: 'demo', innings: 1 } });
  });

  it.each([
    'Who is the top scorer?',
    'who is the top scorer',
    'WHO IS THE TOP SCORER?!'
  ])('recognizes top-scorer wording %s', async question => {
    const { models } = createModels({ balls: [
      ball(1, { batter: 'A. Batter', batterRuns: 4 }),
      ball(2, { batter: 'B. Batter', batterRuns: 2 })
    ] });
    const result = await askMatchQuestion(models, { matchId: 'demo', question });
    expect(result).toEqual({
      supported: true, answer: 'Top scorer in innings 1: A. Batter with 4 batter runs.', source: 'match_data'
    });
  });

  it('reports tied top scorers in stable alphabetical order', async () => {
    const balls = [
      ball(1, { batter: 'Z. Batter', batterRuns: 4 }),
      ball(2, { batter: 'A. Batter', batterRuns: 4 })
    ];
    const { models } = createModels({ balls });
    await expect(askMatchQuestion(models, { matchId: 'demo', question: 'top scorer' })).resolves.toEqual({
      supported: true,
      answer: 'Top scorers in innings 1: A. Batter, Z. Batter, tied on 4 batter runs.',
      source: 'match_data'
    });
  });

  it('returns a bounded recent delivery summary in chronological sequence order', async () => {
    const balls = [
      ball(1, { batter: 'Old Batter' }),
      ball(2, { batter: 'R. Batter', bowler: 'S. Bowler', batterRuns: 2, totalRuns: 3, extras: 1, extraType: 'wide', legal: false }),
      ball(3, { batter: 'T. Batter', bowler: 'U. Bowler', batterRuns: 0, totalRuns: 0, wicket: true, wicketInfo: { kind: 'bowled', playerOut: 'T. Batter' } })
    ];
    const { models, Ball } = createModels({ balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'Show the last 2 balls' });
    expect(Ball.find).toHaveBeenCalledWith({ matchId: 'demo' });
    expect(Ball.find.mock.results[0].value.sort).toHaveBeenCalledWith({ seq: -1 });
    expect(Ball.find.mock.results[0].value.limit).toHaveBeenCalledWith(2);
    expect(result).toEqual({
      supported: true,
      answer: 'Recent persisted deliveries: innings 1, over 1, ball 2: R. Batter faced S. Bowler; 3 total runs (2 off the bat, 1 extra run (wide)). innings 1, over 1, ball 3: T. Batter faced U. Bowler; 0 total runs (0 off the bat), wicket (bowled): T. Batter.',
      source: 'match_data'
    });
  });

  it('returns all six deliveries in the latest over in chronological order', async () => {
    const balls = Array.from({ length: 6 }, (_, index) => ball(index + 1, {
      over: 2, ball: index + 1, batterRuns: index, totalRuns: index
    }));
    const { models, Ball } = createModels({ balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'What happened in the last over?' });
    expect(result.answer).toContain('Latest over in innings 1 (over 3):');
    expect(result.answer.indexOf('ball 1')).toBeLessThan(result.answer.indexOf('ball 6'));
    expect(Ball.find).toHaveBeenCalledWith({ matchId: 'demo' });
    expect(Ball.find.mock.results[0].value.limit).toHaveBeenCalledWith(1);
    expect(Ball.find.mock.results[1].value.sort).toHaveBeenCalledWith({ seq: 1 });
    expect(Ball.find.mock.results[1].value.limit).not.toHaveBeenCalled();
  });

  it('does not truncate a latest over with more than six delivery documents', async () => {
    const balls = Array.from({ length: 8 }, (_, index) => ball(index + 1, {
      over: 2,
      ball: [1, 2, 3, 4, 4, 5, 6, 6][index],
      extraType: index === 3 || index === 6 ? 'wide' : null,
      extras: index === 3 || index === 6 ? 1 : 0,
      legal: index !== 3 && index !== 6,
      totalRuns: index === 3 || index === 6 ? 1 : 0
    }));
    const { models, Ball } = createModels({ balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'last over' });
    expect(Ball.find.mock.results[1].value.limit).not.toHaveBeenCalled();
    expect(result.answer.match(/total run/g)).toHaveLength(8);
    expect(result.answer).toContain('ball 4: A. Batter faced B. Bowler; 1 total run (0 off the bat, 1 extra run (wide)).');
  });

  it('selects the latest over from the latest innings represented in stored balls', async () => {
    const balls = [
      ball(1, { innings: 1, over: 19, ball: 6, batter: 'Old Innings' }),
      ball(2, { innings: 2, over: 0, ball: 1, batter: 'New Innings First' }),
      ball(3, { innings: 2, over: 0, ball: 2, batter: 'New Innings Last' })
    ];
    const { models } = createModels({ match: { matchId: 'demo', innings: 2 }, balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'last over' });
    expect(result.answer).toContain('Latest over in innings 2 (over 1):');
    expect(result.answer).toContain('New Innings First');
    expect(result.answer).toContain('New Innings Last');
    expect(result.answer).not.toContain('Old Innings');
  });

  it('uses persisted Ball over and ball schema fields and omits unavailable ball numbers', async () => {
    expect(BallModel.schema.path('over')).toBeDefined();
    expect(BallModel.schema.path('ball')).toBeDefined();
    const { models } = createModels({ balls: [ball(1, { ball: undefined })] });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'recent deliveries' });
    expect(result.answer).toContain('innings 1, over 1:');
    expect(result.answer).not.toContain('ball undefined');
  });

  it('caps requested recent-delivery counts and makes the cap explicit', async () => {
    const balls = Array.from({ length: 15 }, (_, index) => ball(index + 1, {
      over: Math.floor(index / 6),
      ball: (index % 6) + 1
    }));
    const { models, Ball } = createModels({ balls });
    const result = await askMatchQuestion(models, { matchId: 'demo', question: 'Show the last 99 deliveries' });
    expect(Ball.find.mock.results[0].value.limit).toHaveBeenCalledWith(12);
    expect(result.answer).toContain('Showing the most recent 12 deliveries.');
    expect(result.answer).toContain('ball 4');
    expect(result.answer).toContain('innings 1, over 3, ball 3');
    expect(result.answer).not.toContain('innings 1, over 1, ball 3');
  });

  it('handles empty recent-delivery and batter histories without inventing data', async () => {
    const { models } = createModels({ balls: [] });
    await expect(askMatchQuestion(models, { matchId: 'demo', question: 'recent deliveries' })).resolves.toEqual({
      supported: true, answer: 'No persisted deliveries are available for this match yet.', source: 'match_data'
    });
    await expect(askMatchQuestion(models, { matchId: 'demo', question: 'top scorer' })).resolves.toEqual({
      supported: true, answer: 'No batter runs have been recorded in innings 1 yet.', source: 'match_data'
    });
  });

  it('returns an explicit unsupported result and avoids delivery queries', async () => {
    const { models, Ball } = createModels();
    await expect(askMatchQuestion(models, { matchId: 'demo', question: 'Who won the toss?' })).resolves.toEqual({
      supported: false,
      answer: 'I can answer questions about the current score, top scorer, or recent deliveries from this match.',
      reason: 'unsupported_question'
    });
    expect(Ball.find).not.toHaveBeenCalled();
    expect(Ball.aggregate).not.toHaveBeenCalled();
  });

  it('does not classify future score predictions as current-score questions', async () => {
    const { models, Ball } = createModels();
    const result = await askMatchQuestion(models, {
      matchId: 'demo', question: 'What score will the team make in the next over?'
    });
    expect(result.supported).toBe(false);
    expect(result.reason).toBe('unsupported_question');
    expect(Ball.find).not.toHaveBeenCalled();
  });

  it('returns a missing-match result before trying to answer the question', async () => {
    const { models, Ball } = createModels({ match: null });
    await expect(askMatchQuestion(models, { matchId: 'missing', question: 'current score' })).resolves.toEqual({
      supported: false,
      answer: 'I could not find that match in the stored match data.',
      reason: 'match_not_found'
    });
    expect(Ball.find).not.toHaveBeenCalled();
    expect(Ball.aggregate).not.toHaveBeenCalled();
  });

  it('detects only supported intent families and defaults recent delivery limits', () => {
    expect(detectMatchQuestionIntent('current innings score')).toEqual({ type: 'current_score' });
    expect(detectMatchQuestionIntent('What is the current score?')).toEqual({ type: 'current_score' });
    expect(detectMatchQuestionIntent('who is the top scorer')).toEqual({ type: 'top_scorer', innings: null });
    expect(detectMatchQuestionIntent('recent deliveries')).toEqual({ type: 'recent_deliveries', limit: 6, wasLimited: false });
    expect(detectMatchQuestionIntent('last over')).toEqual({ type: 'last_over' });
    expect(detectMatchQuestionIntent('what score will they make next over')).toBeNull();
    expect(detectMatchQuestionIntent('what is the venue')).toBeNull();
    expect(detectMatchQuestionIntent('what was last season final score')).toBeNull();
    expect(detectMatchQuestionIntent('   ')).toBeNull();
  });
});
