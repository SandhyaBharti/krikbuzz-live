/**
 * Track both admitted responses and the actual promises returned by Express 5
 * handlers. A closed response alone cannot establish that a handler has ended.
 */
const requestTracker = Symbol('httpWorkTracker');
const responseContinuations = Symbol('responseContinuations');
const wrappedLayers = new WeakSet();

export function createHttpWorkTracker() {
  const pending = new Set();

  let closing = false;

  function track(promise) {
    pending.add(promise);
    const remove = () => pending.delete(promise);
    // Observe both outcomes without creating an unhandled rejected promise.
    Promise.resolve(promise).then(remove, remove);
  }

  function admit(req, res, next) {
    if (closing) return res.status(503).json({ error: 'Server is shutting down.' });
    req[requestTracker] = invoke;
    const continuations = new Set();
    res[responseContinuations] = continuations;
    const end = res.end;
    res.end = function (...args) {
      const result = end.apply(this, args);
      for (const complete of [...continuations]) complete();
      return result;
    };
    let finish;
    const response = new Promise(resolve => { finish = resolve; });
    track(response);
    const done = () => {
      res.off('finish', done);
      res.off('close', done);
      finish();
    };
    res.once('finish', done);
    res.once('close', done);
    next();
  }

  function invoke(handler, context, args) {
    const res = args[args.length - 2];
    const next = args[args.length - 1];
    const continuations = res[responseContinuations];
    // A callback middleware can return before calling next(). Keep its
    // continuation alive until next(), an intentional response end, or
    // rejection of its returned promise. Fulfillment alone does not prove
    // that a scheduled next() has run. A socket close is insufficient.
    let resolveContinuation;
    const continuation = new Promise(resolve => { resolveContinuation = resolve; });
    let finished = false;
    const complete = () => {
      if (finished) return;
      finished = true;
      continuations?.delete(complete);
      resolveContinuation();
    };
    continuations?.add(complete);
    track(continuation);
    args[args.length - 1] = (...nextArgs) => {
      if (finished) return;
      complete();
      return next(...nextArgs);
    };
    try {
      const result = handler.apply(context, args);
      if (result && typeof result.then === 'function') {
        track(result);
        // Middleware can schedule next() even after its promise fulfills.
        // A terminal handler without a next parameter has no continuation
        // to await once its returned work settles (including after an abort).
        Promise.resolve(result).then(handler.length < 3 ? complete : () => {}, complete);
      }
      return result;
    } catch (error) {
      complete();
      throw error;
    }
  }

  function instrument(app) {
    // Express 5 exposes mounted routers and route handlers through these stacks.
    // Keep error middleware's four-argument signature for Express dispatch.
    const visit = stack => {
      for (const layer of stack) {
        if (layer.route) {
          visit(layer.route.stack);
        } else if (Array.isArray(layer.handle?.stack)) {
          visit(layer.handle.stack);
        } else if (typeof layer.handle === 'function' && !wrappedLayers.has(layer)) {
          const handler = layer.handle;
          const wrapper = handler.length === 4
            ? function(error, req, res, next) {
                const track = req[requestTracker];
                return track ? track(handler, this, [error, req, res, next]) : handler.call(this, error, req, res, next);
              }
            : function(req, res, next) {
                const track = req[requestTracker];
                return track ? track(handler, this, [req, res, next]) : handler.call(this, req, res, next);
              };
          wrappedLayers.add(layer);
          layer.handle = wrapper;
        }
      }
    };
    visit(app.router.stack);
  }

  async function drain() {
    closing = true;
    // A still-running handler can call next() and start another tracked handler.
    while (pending.size) await Promise.allSettled([...pending]);
  }

  return { admit, instrument, stop: () => { closing = true; }, drain };
}
