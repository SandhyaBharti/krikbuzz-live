export const PREDICTION_RANGES = ['0-5', '6-10', '11-15', '16+'];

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
  if (!matchState || matchState.status !== 'live') return null;
  const pending = predictions.filter(prediction => prediction.status === 'pending');
  if (pending.length === 0) return null;

  const latestBall = balls.reduce((latest, ball) => !latest || ball.seq > latest.seq ? ball : latest, null);
  const score = matchState?.score;
  const matchInnings = Number.isInteger(score?.innings) ? score.innings : null;

  const eligible = pending.filter(prediction => {
    if (predictionOverHasStarted(prediction, balls, matchState)) return false;
    if (matchInnings !== null && prediction.innings < matchInnings) return false;
    if (!latestBall) {
      if (matchInnings !== null && prediction.innings === matchInnings && prediction.over === 0) return true;
      return matchInnings !== null && score?.legalBalls >= 120 && prediction.innings === matchInnings + 1 && prediction.over === 0;
    }
    if (prediction.innings < latestBall.innings) return false;
    if (prediction.innings === latestBall.innings) return prediction.over === latestBall.over + 1;
    return prediction.innings === latestBall.innings + 1 && prediction.over === 0;
  });

  return eligible.sort((a, b) => a.innings - b.innings || a.over - b.over)[0] ?? null;
}

export function isPredictionCorrect(prediction) {
  return prediction?.status === 'scored' && prediction.points === 10;
}
