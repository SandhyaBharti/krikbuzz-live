const ILLEGAL_EXTRA_TYPES = new Set(['wide', 'no-ball']);
const RANGES = ['0-5', '6-10', '11-15', '16+'];

export function isLegalDelivery(ball) {
  return ball.legal === true && !ILLEGAL_EXTRA_TYPES.has(ball.extraType);
}

export function predictionRangeForRuns(actualRuns) {
  if (!Number.isInteger(actualRuns) || actualRuns < 0) {
    throw new TypeError('actualRuns must be a non-negative integer.');
  }
  if (actualRuns <= 5) return '0-5';
  if (actualRuns <= 10) return '6-10';
  if (actualRuns <= 15) return '11-15';
  return '16+';
}

export function pointsForPrediction(predictedRange, actualRuns) {
  if (!RANGES.includes(predictedRange)) throw new TypeError('Unsupported prediction range.');
  return predictedRange === predictionRangeForRuns(actualRuns) ? 10 : 0;
}

export function actualRunsForOver(deliveries) {
  return deliveries.reduce((total, ball) => total + (Number.isInteger(ball.totalRuns) && ball.totalRuns >= 0 ? ball.totalRuns : 0), 0);
}

/** Score an over only when its persisted deliveries contain six legal balls. */
export async function scoreCompletedOver(models, { matchId, innings, over }) {
  if (typeof matchId !== 'string' || !matchId || !Number.isInteger(innings) || innings < 1 || !Number.isInteger(over) || over < 0) {
    throw new TypeError('A matchId, positive innings, and non-negative over are required.');
  }

  const deliveries = await models.Ball.find({ matchId, innings, over }).sort({ seq: 1 }).lean();
  if (deliveries.filter(isLegalDelivery).length < 6) {
    return { completed: false, actualRuns: null, scoredCount: 0 };
  }

  const actualRuns = actualRunsForOver(deliveries);
  const pending = await models.Prediction.find({ matchId, innings, over, status: 'pending' }).lean();
  let scoredCount = 0;

  for (const prediction of pending) {
    const result = await models.Prediction.updateOne(
      { _id: prediction._id, status: 'pending' },
      { $set: {
        actualRuns,
        points: pointsForPrediction(prediction.predictedRange, actualRuns),
        status: 'scored'
      } },
      { runValidators: true }
    );
    if (result.modifiedCount === 1) scoredCount += 1;
  }

  return { completed: true, actualRuns, scoredCount };
}
