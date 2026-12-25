import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, CircleHelp, LockKeyhole, RefreshCw, Target } from 'lucide-react';
import { Link } from 'react-router-dom';
import api from '../api/client';
import {
  bucketForPrediction,
  isPredictionCorrect,
  getAuthenticatedUserId,
  isLatestHistoryRequest,
  legalDeliveriesForTarget,
  PREDICTION_BUCKETS,
  predictionChoiceLabel,
  predictionSubmissionPayload,
  predictionOverHasStarted,
  selectCurrentPrediction,
  targetHasStarted,
  upcomingPredictionTarget
} from './predictionState';

function targetKey(prediction) {
  return prediction ? `${prediction.innings}:${prediction.over}` : '';
}

function errorMessage(error, fallback) {
  return error.response?.data?.error || fallback;
}

export default function PredictionPanel({ matchId, user, match = null, balls = [] }) {
  const [predictions, setPredictions] = useState([]);
  const [targetPrediction, setTargetPrediction] = useState(null);
  const [selectedBucket, setSelectedBucket] = useState('');
  const [historyLoading, setHistoryLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [historyError, setHistoryError] = useState('');
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');
  const refreshedStartedTargets = useRef(new Set());
  const refreshedScoredTargets = useRef(new Set());
  const backendLockedTarget = useRef('');
  const historyRequestId = useRef(0);
  const userKey = getAuthenticatedUserId(user);
  const upcomingTarget = upcomingPredictionTarget(balls, match);
  const ballsRef = useRef(balls);
  const matchRef = useRef(match);
  ballsRef.current = balls;
  matchRef.current = match;

  const loadHistory = useCallback(async ({ silent = false } = {}) => {
    if (!userKey) return;
    const requestId = ++historyRequestId.current;
    if (!silent) setHistoryLoading(true);
    setHistoryError('');
    try {
      const { data } = await api.get(`/matches/${matchId}/predictions/me`);
      if (!isLatestHistoryRequest(requestId, historyRequestId.current)) return;
      const rows = Array.isArray(data.predictions) ? data.predictions : [];
      setPredictions(rows);
      setTargetPrediction(selectCurrentPrediction(rows, ballsRef.current, matchRef.current));
    } catch (error) {
      if (!isLatestHistoryRequest(requestId, historyRequestId.current)) return;
      setHistoryError(error.response?.status === 401
        ? 'Your session has expired. Log in again to load your predictions.'
        : errorMessage(error, 'Your predictions could not be loaded.'));
    } finally {
      if (isLatestHistoryRequest(requestId, historyRequestId.current)) setHistoryLoading(false);
    }
  }, [matchId, userKey]);

  useEffect(() => {
    historyRequestId.current += 1;
    refreshedStartedTargets.current.clear();
    refreshedScoredTargets.current.clear();
    backendLockedTarget.current = '';
    setPredictions([]);
    setTargetPrediction(null);
    setSelectedBucket('');
    setFeedback('');
    setActionError('');
    setHistoryError('');
    if (userKey) void loadHistory();
    return () => { historyRequestId.current += 1; };
  }, [loadHistory, matchId, userKey]);

  useEffect(() => {
    if (!targetPrediction) return;
    const key = targetKey(targetPrediction);
    const deliveries = legalDeliveriesForTarget(targetPrediction, balls);
    let shouldRefresh = false;
    if (targetHasStarted(targetPrediction, balls) && !refreshedStartedTargets.current.has(key)) {
      refreshedStartedTargets.current.add(key);
      shouldRefresh = true;
    }
    if (deliveries >= 6 && !refreshedScoredTargets.current.has(key)) {
      refreshedScoredTargets.current.add(key);
      shouldRefresh = true;
    }
    if (shouldRefresh) void loadHistory({ silent: true });
  }, [balls, loadHistory, targetPrediction]);

  useEffect(() => {
    if (targetPrediction) setSelectedBucket(bucketForPrediction(targetPrediction) ?? '');
  }, [targetPrediction]);

  const targetStarted = predictionOverHasStarted(targetPrediction, balls, match) ||
    targetKey(targetPrediction) === backendLockedTarget.current;
  const isScored = targetPrediction?.status === 'scored';
  const canEdit = Boolean(targetPrediction && !targetStarted && !isScored && !busy);

  async function submitPrediction(event) {
    event.preventDefault();
    if (!userKey || !selectedBucket || busy) return;
    const target = upcomingPredictionTarget(ballsRef.current, matchRef.current);
    const payload = predictionSubmissionPayload(target, selectedBucket);
    if (!payload) {
      setActionError('The upcoming over is not available yet. Please wait for the match state to load.');
      return;
    }
    setBusy(true);
    setActionError('');
    setFeedback('');
    try {
      const { data } = await api.post(`/matches/${matchId}/predictions`, payload);
      const saved = data.prediction;
      historyRequestId.current += 1;
      setHistoryLoading(false);
      backendLockedTarget.current = '';
      setTargetPrediction(saved);
      setPredictions(current => [
        ...current.filter(row => targetKey(row) !== targetKey(saved)), saved
      ].sort((a, b) => a.innings - b.innings || a.over - b.over));
      setFeedback(`Prediction saved for innings ${saved.innings}, over ${saved.over + 1}.`);
    } catch (error) {
      if (error.response?.status === 409) {
        setFeedback(errorMessage(error, 'That over already has a prediction. Your prediction history has been refreshed.'));
        await loadHistory({ silent: true });
      } else {
        setActionError(errorMessage(error, 'Your prediction could not be submitted. Try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  async function editPrediction(event) {
    event.preventDefault();
    if (!targetPrediction || !canEdit || !selectedBucket || selectedBucket === bucketForPrediction(targetPrediction)) return;
    setBusy(true);
    setActionError('');
    setFeedback('');
    try {
      const { data } = await api.patch(
        `/matches/${matchId}/predictions/${targetPrediction.id}`,
        { bucket: selectedBucket }
      );
      historyRequestId.current += 1;
      setHistoryLoading(false);
      setTargetPrediction(data.prediction);
      setPredictions(current => current.map(row => row.id === data.prediction.id ? data.prediction : row));
      setFeedback('Your prediction has been updated.');
    } catch (error) {
      if (error.response?.status === 409) {
        backendLockedTarget.current = targetKey(targetPrediction);
        setActionError('This over has started, so your prediction is locked. Your prediction history was refreshed.');
        await loadHistory({ silent: true });
      } else {
        setActionError(errorMessage(error, 'Your prediction could not be updated. Try again.'));
      }
    } finally {
      setBusy(false);
    }
  }

  function prepareNextPrediction() {
    setTargetPrediction(null);
    setSelectedBucket('');
    setActionError('');
    setFeedback('Choose a range for the next over. The server will assign its innings and over when you submit.');
  }

  return (
    <section aria-labelledby="prediction-title" className="mt-5 rounded-2xl border border-lime-300/15 bg-gradient-to-br from-[#10231a] to-[#0c1b16] p-5 shadow-lg sm:p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="flex items-center gap-2 font-mono text-[10px] tracking-widest text-lime-300"><Target size={13} /> FAN PREDICTION</p>
          <h2 id="prediction-title" className="mt-1 text-lg font-semibold">Next-over runs</h2>
          <p className="mt-1 text-xs text-slate-400">Exact bucket earns 10 points; an adjacent bucket earns 3.</p>
        </div>
        {historyLoading && <span className="flex items-center gap-2 text-xs text-slate-400" role="status"><RefreshCw size={13} className="animate-spin" /> Loading predictions...</span>}
      </div>

      {!userKey ? (
        <div className="mt-5 rounded-xl border border-white/10 bg-black/10 p-4 text-sm text-slate-300">
          <p>Log in to predict the next over and track your points.</p>
          <Link to="/login" className="mt-3 inline-flex rounded-lg bg-lime-300 px-4 py-2 text-sm font-semibold text-[#10200e] hover:bg-lime-200">Log in to predict</Link>
        </div>
      ) : (
        <>
          {historyError && <div role="alert" className="mt-4 rounded-lg border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">{historyError}{historyError.includes('session has expired') && <Link to="/login" className="ml-2 font-semibold underline">Log in</Link>}</div>}
          {actionError && <div role="alert" className="mt-4 rounded-lg border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">{actionError}</div>}
          {feedback && <p role="status" className="mt-4 rounded-lg border border-lime-300/15 bg-lime-300/5 p-3 text-xs text-lime-200">{feedback}</p>}

          {targetPrediction && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/15 px-4 py-3">
              <span className="text-xs font-mono tracking-wide text-slate-300">INNINGS {targetPrediction.innings} | OVER {targetPrediction.over + 1}</span>
              {isScored ? (
                <span className="flex items-center gap-1.5 text-xs font-semibold text-lime-200"><CheckCircle2 size={14} /> SCORED</span>
              ) : targetStarted ? (
                <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-200"><LockKeyhole size={14} /> LOCKED | OVER STARTED</span>
              ) : (
                <span className="text-xs font-medium text-lime-200">EDITABLE UNTIL FIRST DELIVERY</span>
              )}
            </div>
          )}

          {!targetPrediction && upcomingTarget && (
            <div className="mt-4 rounded-xl border border-white/10 bg-black/15 px-4 py-3">
              <span className="text-xs font-mono tracking-wide text-slate-300">UPCOMING INNINGS {upcomingTarget.innings} | OVER {upcomingTarget.over + 1}</span>
            </div>
          )}

          {isScored && (
            <div className="mt-3 rounded-xl border border-lime-300/20 bg-lime-300/5 p-4" aria-live="polite">
              <p className="text-sm font-semibold text-white">{isPredictionCorrect(targetPrediction) ? 'Exact bucket!' : targetPrediction.points === 3 ? 'Adjacent bucket!' : 'No points earned'}</p>
              <p className="mt-1 text-xs text-slate-300">Actual runs: <strong className="text-white">{targetPrediction.actualRuns}</strong><span className="px-2 text-slate-600">|</span>Points earned: <strong className="text-lime-200">{targetPrediction.points}</strong></p>
            </div>
          )}

          {!isScored && (
            <form onSubmit={targetPrediction ? editPrediction : submitPrediction} className="mt-4">
              {targetStarted && <p className="mb-3 flex items-center gap-2 text-xs text-amber-200"><LockKeyhole size={13} /> This prediction is locked because its over has started.</p>}
              {!targetPrediction && <p className="mb-3 flex items-start gap-2 text-xs text-slate-400"><CircleHelp size={14} className="mt-0.5 shrink-0 text-lime-300" /> Confirm the displayed upcoming innings and over. The server validates them against persisted match state.</p>}
              <fieldset disabled={busy || (Boolean(targetPrediction) && !canEdit)}>
                <legend className="mb-2 text-xs font-medium text-slate-300">Select a runs bucket</legend>
                <div className="grid grid-cols-3 gap-2">
                  {PREDICTION_BUCKETS.map(bucket => {
                    const selected = selectedBucket === bucket;
                    return (
                      <label key={bucket} className={`cursor-pointer rounded-xl border px-3 py-3 text-center text-sm font-semibold transition ${selected ? 'border-lime-300 bg-lime-300 text-[#10200e]' : 'border-white/10 bg-[#0a1711] text-slate-200 hover:border-lime-300/50'} ${(targetPrediction && !canEdit) ? 'cursor-not-allowed opacity-60' : ''}`}>
                        <input className="sr-only" type="radio" name={`prediction-${matchId}`} value={bucket} checked={selected} onChange={() => setSelectedBucket(bucket)} aria-label={`${bucket} runs`} />
                        {bucket}
                      </label>
                    );
                  })}
                </div>
              </fieldset>
              <button type="submit" disabled={busy || !selectedBucket || (targetPrediction && (!canEdit || selectedBucket === bucketForPrediction(targetPrediction)))} className="mt-3 w-full rounded-xl bg-lime-300 px-4 py-3 text-sm font-bold text-[#10200e] transition hover:bg-lime-200 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto">
                {busy ? 'Saving...' : targetPrediction ? (selectedBucket === bucketForPrediction(targetPrediction) ? 'Prediction saved' : 'Save prediction change') : 'Submit prediction'}
              </button>
            </form>
          )}

          {targetPrediction && (targetStarted || isScored) && (
            <button type="button" onClick={prepareNextPrediction} className="mt-3 rounded-lg border border-white/15 px-3 py-2 text-xs font-medium text-slate-200 hover:border-lime-300/50 hover:text-lime-200">Predict the upcoming over</button>
          )}

          <div className="mt-5 border-t border-white/10 pt-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">Your predictions</h3>
            {predictions.length === 0 && !historyLoading ? (
              <p className="mt-2 text-xs text-slate-500">No predictions yet. Choose a range above to make your first pick.</p>
            ) : (
              <ul className="mt-2 divide-y divide-white/5">
                {[...predictions].reverse().map(prediction => {
                  const scored = prediction.status === 'scored';
                  const locked = !scored && predictionOverHasStarted(prediction, balls, match);
                  return (
                    <li key={prediction.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-xs">
                      <span className="text-slate-300">Inn. {prediction.innings} | Over {prediction.over + 1}: <strong className="text-white">{predictionChoiceLabel(prediction)}</strong></span>
                      {scored ? (
                        <span className="text-slate-300">{prediction.actualRuns} runs | <strong className="text-lime-200">{prediction.points} pts</strong> | {isPredictionCorrect(prediction) ? 'Correct' : 'Incorrect'}</span>
                      ) : locked ? <span className="text-amber-200">Locked</span> : <span className="text-slate-500">Pending</span>}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </section>
  );
}
