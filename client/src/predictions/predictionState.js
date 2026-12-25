export const PREDICTION_BUCKETS = ['0-5', '6-10', '11+'];
export const PREDICTION_RANGES = PREDICTION_BUCKETS;
const LEGACY_COMPATIBLE_BUCKETS = new Set(['0-5', '6-10']);

export function bucketForPrediction(prediction) {
  if (PREDICTION_BUCKETS.includes(prediction?.bucket)) return prediction.bucket;
  return LEGACY_COMPATIBLE_BUCKETS.has(prediction?.predictedRange) ? prediction.predictedRange : null;
}

export function predictionChoiceLabel(prediction) {
  return prediction?.bucket ?? prediction?.predictedRange ?? 'Unknown legacy bucket';
}

export function upcomingPredictionTarget(balls, matchState) {
  if (!matchState || matchState.status !== 'live') return null;
  const score = matchState.score;
  const matchInnings = Number.isInteger(score?.innings)
    ? score.innings
    : Number.isInteger(matchState.innings) ? matchState.innings : null;
  const latestBall = balls.reduce((latest, ball) => !latest || ball.seq > latest.seq ? ball : latest, null);

  if (latestBall && matchInnings !== null && matchInnings > latestBall.innings) {
    return { innings: matchInnings, over: 0 };
  }
  if (matchInnings !== null && score?.legalBalls >= 120) {
    return { innings: matchInnings + 1, over: 0 };
  }
  if (latestBall) return { innings: latestBall.innings, over: latestBall.over + 1 };
  if (matchInnings !== null) return { innings: matchInnings, over: 0 };
  return null;
}

export function predictionSubmissionPayload(target, bucket) {
  if (!target || !Number.isInteger(target.innings) || target.innings < 1 ||
      !Number.isInteger(target.over) || target.over < 0 || !PREDICTION_BUCKETS.includes(bucket)) return null;
  return { innings: target.innings, over: target.over, bucket };
}

export function samePredictionTarget(prediction, ball) {
  return Boolean(prediction && ball && prediction.innings === ball.innings && prediction.over === ball.over);
}

export function legalDeliveriesForTarget(prediction, balls) {
  if (!prediction) return 0;
  return balls.filter(ball => samePredictionTarget(prediction, ball) &&
    ball.legal === true && ball.extraType !== 'wide' && ball.extraType !== 'no-ball').length;
}

export function targetHasStarted(prediction, balls) {
  return Boolean(prediction && balls.some(ball => samePredictionTarget(prediction, ball)));
}

export function predictionOverHasStarted(prediction, balls, matchState = null) {
  if (!prediction) return false;
  if (targetHasStarted(prediction, balls)) return true;
  const latestBall = balls.reduce((latest, ball) => !latest || ball.seq > latest.seq ? ball : latest, null);
  if (latestBall && (prediction.innings < latestBall.innings ||
      (prediction.innings === latestBall.innings && prediction.over <= latestBall.over))) return true;
  const innings = matchState?.score?.innings;
  return Number.isInteger(innings) && prediction.innings < innings;
}

export function getAuthenticatedUserId(user) {
  const id = user?.id ?? user?._id;
  return id === undefined || id === null ? '' : String(id);
}

export function isLatestHistoryRequest(requestId, latestRequestId) {
  return requestId === latestRequestId;
}

/** Select only a pending record whose over is still ahead of persisted match state. */
export function selectCurrentPrediction(predictions, balls, matchState = null) {
  const target = upcomingPredictionTarget(balls, matchState);
  if (!target) return null;
  return predictions.find(prediction => prediction.status === 'pending' &&
    prediction.innings === target.innings && prediction.over === target.over &&
    !predictionOverHasStarted(prediction, balls, matchState)) ?? null;
}

export function isPredictionCorrect(prediction) {
  return prediction?.status === 'scored' && prediction.points === 10;
}
