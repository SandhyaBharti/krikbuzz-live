const ILLEGAL_EXTRA_TYPES = new Set(['wide', 'no-ball']);

function numericRuns(value) {
  const number = Number(value ?? 0);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function runsForDelivery(ball) {
  if (Number.isFinite(Number(ball.totalRuns)) && ball.totalRuns !== null && ball.totalRuns !== undefined) {
    return numericRuns(ball.totalRuns);
  }
  return numericRuns(ball.batterRuns) + numericRuns(ball.extras);
}

function isLegalDelivery(ball) {
  return ball.legal === true && !ILLEGAL_EXTRA_TYPES.has(ball.extraType);
}

/** Calculate a particular innings without changing the match's current innings. */
export async function getInningsScore({ Ball }, matchId, innings) {
  const deliveries = await Ball.find({ matchId, innings }).sort({ seq: 1 }).lean();
  const runs = deliveries.reduce((total, ball) => total + runsForDelivery(ball), 0);
  const wickets = deliveries.reduce((total, ball) => total + (ball.wicket === true ? 1 : 0), 0);
  const legalBalls = deliveries.reduce((total, ball) => total + (isLegalDelivery(ball) ? 1 : 0), 0);
  const runRate = legalBalls === 0 ? 0 : (runs * 6) / legalBalls;

  return {
    innings,
    runs,
    wickets,
    legalBalls,
    overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
    runRate: runRate.toFixed(2)
  };
}

/** Calculate the stored score for the match's current innings. */
export async function getScore(models, matchId) {
  const match = await models.Match.findOne({ matchId }).lean();
  if (!match) return null;
  const innings = Number.isInteger(match.innings) && match.innings > 0 ? match.innings : 1;
  return getInningsScore(models, matchId, innings);
}
