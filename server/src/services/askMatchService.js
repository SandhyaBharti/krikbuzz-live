import { getScore } from './scoreService.js';

const DEFAULT_RECENT_LIMIT = 6;
const MAX_RECENT_LIMIT = 12;

function normalizedQuestion(question) {
  return typeof question === 'string'
    ? question.trim().toLowerCase().replace(/[?!.,]+/g, ' ').replace(/\s+/g, ' ')
    : '';
}

export function detectMatchQuestionIntent(question) {
  const text = normalizedQuestion(question);
  if (!text) return null;

  if (/\b(previous innings|historical|past season|last season|last match|career|all time|final score|who won|winner|venue|toss)\b/.test(text)) {
    return null;
  }

  if (/\b(will|predict|prediction|project(?:ion)?|forecast|future|expected|likely|might|next|upcoming|tomorrow|estimate(?:d)?)\b/.test(text)) {
    return null;
  }

  if (/\blast over\b/.test(text)) return { type: 'last_over' };

  if (/\b(top scorer|top run scorer|highest scorer|most runs|who scored the most|who has scored the most)\b/.test(text)) {
    const requestedInnings = text.match(/\binnings?\s+(\d+)\b/);
    return { type: 'top_scorer', innings: requestedInnings ? Number(requestedInnings[1]) : null };
  }

  if (/\b(recent deliveries|recent balls|latest deliveries|latest balls|last (?:\d+ )?(?:balls|deliveries)|recent \d+ (?:balls|deliveries))\b/.test(text)) {
    const requested = text.match(/\b(?:last|recent|latest)\s+(\d+)\s+(?:balls|deliveries)\b/);
    const requestedCount = requested ? Number(requested[1]) : DEFAULT_RECENT_LIMIT;
    return {
      type: 'recent_deliveries',
      limit: Number.isInteger(requestedCount) && requestedCount > 0
        ? Math.min(requestedCount, MAX_RECENT_LIMIT)
        : DEFAULT_RECENT_LIMIT,
      wasLimited: Number.isInteger(requestedCount) && requestedCount > MAX_RECENT_LIMIT
    };
  }

  if (text === 'score' || /\b(current score|score right now|current innings(?: score)?|score of current innings|scoreboard|scorecard|run rate|what(?: is|'s) (?:the )?score|how many (?:runs|wickets|overs))\b/.test(text)) {
    return { type: 'current_score' };
  }

  return null;
}

function supported(answer) {
  return { supported: true, answer, source: 'match_data' };
}

function unsupported(answer, reason = 'unsupported_question') {
  return { supported: false, answer, reason };
}

function deliveryRuns(ball) {
  if (Number.isFinite(ball.totalRuns)) return ball.totalRuns;
  return (Number(ball.batterRuns) || 0) + (Number(ball.extras) || 0);
}

function formatDelivery(ball) {
  const position = `innings ${ball.innings}, over ${ball.over + 1}${Number.isInteger(ball.ball) && ball.ball >= 1 && ball.ball <= 6 ? `, ball ${ball.ball}` : ''}`;
  const extras = Number(ball.extras) || 0;
  const extraText = extras > 0
    ? `, ${extras} extra run${extras === 1 ? '' : 's'}${ball.extraType ? ` (${ball.extraType})` : ''}`
    : '';
  const wicketText = ball.wicket === true
    ? `, wicket${ball.wicketInfo?.kind ? ` (${ball.wicketInfo.kind})` : ''}${ball.wicketInfo?.playerOut ? `: ${ball.wicketInfo.playerOut}` : ''}`
    : '';
  return `${position}: ${ball.batter} faced ${ball.bowler}; ${deliveryRuns(ball)} total run${deliveryRuns(ball) === 1 ? '' : 's'} (${Number(ball.batterRuns) || 0} off the bat${extraText})${wicketText}.`;
}

/**
 * Answer a small set of cricket questions from persisted match data only.
 * models must provide Match and Ball Mongoose-style models.
 */
export async function askMatchQuestion(models, { matchId, question } = {}) {
  const match = await models.Match.findOne({ matchId }).lean();
  if (!match) return unsupported('I could not find that match in the stored match data.', 'match_not_found');

  const intent = detectMatchQuestionIntent(question);
  if (!intent) {
    return unsupported('I can answer questions about the current score, top scorer, or recent deliveries from this match.');
  }

  if (intent.type === 'current_score') {
    const score = await getScore(models, matchId);
    if (!score) return unsupported('A persisted score is not available for this match.', 'score_unavailable');
    return supported(
      `Current score: ${score.runs}/${score.wickets} in ${score.overs} overs, innings ${score.innings}, at a run rate of ${score.runRate}.`
    );
  }

  if (intent.type === 'top_scorer') {
    const currentInnings = Number.isInteger(match.innings) && match.innings > 0 ? match.innings : 1;
    const innings = intent.innings ?? currentInnings;
    if (!Number.isInteger(innings) || innings < 1 || innings > currentInnings) {
      return unsupported(`Innings ${innings} is not available in the stored match state.`, 'innings_unavailable');
    }
    const totals = await models.Ball.aggregate([
      { $match: { matchId, innings } },
      { $group: { _id: '$batter', batterRuns: { $sum: '$batterRuns' } } },
      { $sort: { batterRuns: -1, _id: 1 } }
    ]);
    if (totals.length === 0) {
      return supported(`No batter runs have been recorded in innings ${innings} yet.`);
    }

    const highestRuns = totals[0].batterRuns;
    const tiedBatters = totals.filter(row => row.batterRuns === highestRuns).map(row => row._id);
    if (tiedBatters.length === 1) {
      return supported(`Top scorer in innings ${innings}: ${tiedBatters[0]} with ${highestRuns} batter runs.`);
    }
    return supported(`Top scorers in innings ${innings}: ${tiedBatters.join(', ')}, tied on ${highestRuns} batter runs.`);
  }

  if (intent.type === 'last_over') {
    const [latest] = await models.Ball.find({ matchId }).sort({ seq: -1 }).limit(1).lean();
    if (!latest) return supported('No persisted deliveries are available for this match yet.');

    const overDeliveries = await models.Ball.find({
      matchId,
      innings: latest.innings,
      over: latest.over
    }).sort({ seq: 1 }).lean();
    const lines = overDeliveries.map(formatDelivery);
    return supported(`Latest over in innings ${latest.innings} (over ${latest.over + 1}): ${lines.join(' ')}`);
  }

  const deliveries = await models.Ball.find({ matchId })
    .sort({ seq: -1 })
    .limit(intent.limit)
    .lean();
  if (deliveries.length === 0) return supported('No persisted deliveries are available for this match yet.');

  const lines = deliveries.slice().reverse().map(formatDelivery);
  const capNote = intent.wasLimited ? ` Showing the most recent ${MAX_RECENT_LIMIT} deliveries. ` : ' ';
  return supported(`Recent persisted deliveries:${capNote}${lines.join(' ')}`);
}
