import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getAuthenticatedUserId,
  isLatestHistoryRequest,
  isPredictionCorrect,
  legalDeliveriesForTarget,
  PREDICTION_RANGES,
  predictionOverHasStarted,
  selectCurrentPrediction,
  targetHasStarted
} from './predictionState.js';

test('prediction options contain exactly the four supported ranges', () => {
  assert.deepEqual(PREDICTION_RANGES, ['0-5', '6-10', '11-15', '16+']);
});

test('selects an unstarted prediction that is ahead of persisted match state', () => {
  const rows = [
    { innings: 1, over: 0, status: 'scored' },
    { innings: 1, over: 1, status: 'pending' },
    { innings: 1, over: 2, status: 'pending' }
  ];
  const balls = [{ innings: 1, over: 1, seq: 6, legal: true }];
  assert.equal(selectCurrentPrediction(rows, balls, { status: 'live', score: { innings: 1, legalBalls: 6 } }), rows[2]);
  assert.equal(selectCurrentPrediction(rows.slice(0, 1), balls, { status: 'live', score: { innings: 1, legalBalls: 6 } }), null);
});

test('selects first-innings over one when the match response has no persisted balls', () => {
  const match = {
    id: 'demo', teamA: 'Mumbai', teamB: 'Chennai', status: 'live', format: 'T20',
    score: { innings: 1, runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: '0.00' }
  };
  const firstOver = { id: 'p1', innings: 1, over: 0, predictedRange: '6-10', status: 'pending' };
  assert.equal(selectCurrentPrediction([firstOver], [], match), firstOver);
  assert.equal(selectCurrentPrediction([firstOver], [], { id: 'demo', status: 'live' }), null);
});

test('selects the next-innings first over across the T20 innings transition', () => {
  const match = { id: 'demo', status: 'live', format: 'T20', score: { innings: 1, legalBalls: 120 } };
  const priorInningsLastOver = { innings: 1, over: 19, seq: 120, legal: true };
  const nextInningsFirstOver = { innings: 2, over: 0, seq: 121, legal: true };
  const pendingSecondInnings = { id: 'p2', innings: 2, over: 0, status: 'pending' };
  assert.equal(selectCurrentPrediction([pendingSecondInnings], [priorInningsLastOver], match), pendingSecondInnings);
  assert.equal(selectCurrentPrediction([pendingSecondInnings], [priorInningsLastOver, nextInningsFirstOver], {
    id: 'demo', status: 'live', format: 'T20', score: { innings: 2, legalBalls: 1 }
  }), null);
});

test('does not show a pending prediction whose over has already started as the next target', () => {
  const started = { id: 'p1', innings: 1, over: 2, status: 'pending' };
  const balls = [{ innings: 1, over: 2, seq: 13, legal: false, extraType: 'wide' }];
  const match = { id: 'demo', status: 'live', score: { innings: 1, legalBalls: 12 } };
  assert.equal(predictionOverHasStarted(started, balls, match), true);
  assert.equal(selectCurrentPrediction([started], balls, match), null);
});

test('an older pending prediction does not block the upcoming over after its over started', () => {
  const older = { innings: 1, over: 0, status: 'pending' };
  const current = { innings: 1, over: 2, status: 'pending' };
  const balls = [
    { innings: 1, over: 0, seq: 1, legal: true },
    { innings: 1, over: 1, seq: 7, legal: true }
  ];
  assert.equal(selectCurrentPrediction([older, current], balls, { status: 'live', score: { innings: 1, legalBalls: 7 } }), current);
  assert.equal(selectCurrentPrediction([{ innings: 1, over: 4, status: 'pending' }], balls, { status: 'live', score: { innings: 1, legalBalls: 7 } }), null);
});

test('supports both id and _id authentication response fields', () => {
  assert.equal(getAuthenticatedUserId({ id: 'safe-id' }), 'safe-id');
  assert.equal(getAuthenticatedUserId({ _id: 'mongo-id' }), 'mongo-id');
  assert.equal(getAuthenticatedUserId(null), '');
});

test('ignores a history response started before a later submission or refresh', () => {
  assert.equal(isLatestHistoryRequest(4, 5), false);
  assert.equal(isLatestHistoryRequest(5, 5), true);
});

test('a target is not started until a persisted ball matches its innings and over', () => {
  const prediction = { innings: 2, over: 4 };
  assert.equal(targetHasStarted(prediction, [{ innings: 2, over: 3 }]), false);
  assert.equal(targetHasStarted(prediction, [{ innings: 2, over: 4, legal: false, extraType: 'wide' }]), true);
});

test('counts legal deliveries without counting wides or no-balls', () => {
  const prediction = { innings: 1, over: 0 };
  const balls = [
    { innings: 1, over: 0, legal: true },
    { innings: 1, over: 0, legal: false, extraType: 'wide' },
    { innings: 1, over: 0, legal: false, extraType: 'no-ball' },
    { innings: 1, over: 0, legal: true },
    { innings: 1, over: 1, legal: true }
  ];
  assert.equal(legalDeliveriesForTarget(prediction, balls), 2);
});

test('uses backend status and points to identify scored prediction outcome', () => {
  assert.equal(isPredictionCorrect({ status: 'scored', points: 10 }), true);
  assert.equal(isPredictionCorrect({ status: 'scored', points: 0 }), false);
  assert.equal(isPredictionCorrect({ status: 'pending', points: 0 }), false);
});
