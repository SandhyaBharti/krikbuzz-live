import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import { Router } from 'express';
import { createApp } from '../src/app.js';
import { createHttpWorkTracker } from '../src/services/httpWorkTracker.js';
import { closeHttpServer, createShutdownCoordinator } from '../src/services/shutdownCoordinator.js';

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

async function fixture(handler, ...middleware) {
  const httpWork = createHttpWorkTracker();
  const routes = Router();
  routes.get('/work', ...middleware, handler);
  const server = createServer(createApp({ httpWork, matchRoutes: routes }));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { httpWork, server, url: 'http://127.0.0.1:' + server.address().port + '/api/matches/work' };
}

function coordinator(httpWork, server, disconnectDatabase, timeoutMs) {
  return createShutdownCoordinator({
    closeHttp: () => { httpWork.stop(); return closeHttpServer(server); },
    drainHttpWork: () => httpWork.drain(),
    closeWebSockets: () => {}, stopSimulator: () => {}, disconnectDatabase, timeoutMs
  });
}

async function abortRequest(url, entered) {
  const client = get(url);
  client.on('error', () => {});
  const closed = new Promise(resolve => client.once('close', resolve));
  await entered.promise;
  client.destroy();
  await closed;
}

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('in-flight HTTP work', () => {
  it('finishes an ordinary request before disconnecting', async () => {
    const entered = deferred(), gate = deferred();
    let completed = false;
    const { httpWork, server, url } = await fixture(async (_req, res) => {
      entered.resolve();
      await gate.promise;
      completed = true;
      res.json({ ok: true });
    });
    const response = fetch(url, { headers: { connection: 'close' } });
    await entered.promise;
    const disconnect = vi.fn(() => expect(completed).toBe(true));
    const shutdown = coordinator(httpWork, server, disconnect);
    const first = shutdown();
    expect(shutdown()).toBe(first);
    expect(disconnect).not.toHaveBeenCalled();
    gate.resolve();
    expect((await response).status).toBe(200);
    await first;
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('waits after the client aborts and the HTTP server closes', async () => {
    const entered = deferred(), gate = deferred(), httpClosed = deferred();
    let completed = false;
    const { httpWork, server, url } = await fixture(async (_req, res) => {
      entered.resolve();
      await gate.promise;
      completed = true;
      if (!res.destroyed) res.json({ ok: true });
    });
    await abortRequest(url, entered);
    const disconnect = vi.fn(() => expect(completed).toBe(true));
    const shutdown = createShutdownCoordinator({
      closeHttp: () => {
        httpWork.stop();
        return closeHttpServer(server).then(httpClosed.resolve);
      },
      drainHttpWork: () => httpWork.drain(),
      closeWebSockets: () => {}, stopSimulator: () => {}, disconnectDatabase: disconnect
    });
    const result = shutdown();
    await httpClosed.promise;
    expect(server.listening).toBe(false);
    expect(disconnect).not.toHaveBeenCalled();
    gate.resolve();
    await result;
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('releases rejected handlers and preserves Express error handling', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { httpWork, server, url } = await fixture(async () => { throw new Error('failed'); });
    expect((await fetch(url, { headers: { connection: 'close' } })).status).toBe(500);
    const disconnect = vi.fn();
    await coordinator(httpWork, server, disconnect)();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('rejects new work after admission stops', async () => {
    const handler = vi.fn((_req, res) => res.json({ ok: true }));
    const { httpWork, server, url } = await fixture(handler);
    httpWork.stop();
    expect((await fetch(url, { headers: { connection: 'close' } })).status).toBe(503);
    expect(handler).not.toHaveBeenCalled();
    await closeHttpServer(server);
    await httpWork.drain();
  });

  it('times out a stalled handler without disconnecting the database', async () => {
    const entered = deferred(), gate = deferred();
    const { httpWork, server, url } = await fixture(async (_req, res) => {
      entered.resolve();
      await gate.promise;
      if (!res.destroyed) res.end();
    });
    await abortRequest(url, entered);
    httpWork.stop();
    await closeHttpServer(server);
    vi.useFakeTimers();
    const disconnect = vi.fn();
    const shutdown = createShutdownCoordinator({
      closeHttp: () => {}, closeWebSockets: () => {}, stopSimulator: () => {},
      drainHttpWork: () => httpWork.drain(), disconnectDatabase: disconnect, timeoutMs: 50
    });
    const result = expect(shutdown()).rejects.toThrow('timed out');
    await vi.advanceTimersByTimeAsync(50);
    await result;
    gate.resolve();
    await httpWork.drain();
    expect(disconnect).not.toHaveBeenCalled();
  });
});

it('keeps shared router work scoped to the current application', async () => {
  const entered = deferred(), gate = deferred();
  const routes = Router();
  routes.get('/work', async (_req, res) => {
    entered.resolve();
    await gate.promise;
    res.json({ ok: true });
  });
  const first = createHttpWorkTracker(), second = createHttpWorkTracker();
  const a = createServer(createApp({ httpWork: first, matchRoutes: routes }));
  const b = createServer(createApp({ httpWork: second, matchRoutes: routes }));
  a.listen(0, '127.0.0.1');
  b.listen(0, '127.0.0.1');
  await Promise.all([once(a, 'listening'), once(b, 'listening')]);
  try {
    first.stop();
    await first.drain();
    const response = fetch('http://127.0.0.1:' + b.address().port + '/api/matches/work', {
      headers: { connection: 'close' }
    });
    await entered.promise;
    second.stop();
    let drained = false;
    const drain = second.drain().then(() => { drained = true; });
    await Promise.resolve();
    expect(drained).toBe(false);
    gate.resolve();
    expect((await response).status).toBe(200);
    await drain;
  } finally {
    gate.resolve();
    await Promise.all([closeHttpServer(a), closeHttpServer(b)]);
  }
});

it.each([false, true])('drains downstream work after an aborted middleware chain, rejection=%s', async rejects => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const middlewareEntered = deferred(), middlewareGate = deferred(), responseClosed = deferred();
  const downstreamEntered = deferred(), downstreamGate = deferred();
  let completed = false;
  const { httpWork, server, url } = await fixture(async (_req, res) => {
    downstreamEntered.resolve();
    await downstreamGate.promise;
    completed = true;
    if (rejects) throw new Error('downstream failed');
    if (!res.destroyed) res.json({ ok: true });
  }, async (_req, res, next) => {
    res.once('close', responseClosed.resolve);
    middlewareEntered.resolve();
    await middlewareGate.promise;
    next();
  });
  await abortRequest(url, middlewareEntered);
  await responseClosed.promise;
  const disconnect = vi.fn(() => expect(completed).toBe(true));
  const shutdown = coordinator(httpWork, server, disconnect);
  const first = shutdown();
  expect(shutdown()).toBe(first);
  middlewareGate.resolve();
  await downstreamEntered.promise;
  expect(disconnect).not.toHaveBeenCalled();
  downstreamGate.resolve();
  await first;
  expect(disconnect).toHaveBeenCalledOnce();
});

it('drains a delayed callback continuation after the client disconnects', async () => {
  const entered = deferred(), nextGate = deferred(), closed = deferred(), httpClosed = deferred();
  const downstream = deferred(), databaseGate = deferred();
  let completed = false;
  const { httpWork, server, url } = await fixture(async (_req, res) => {
    downstream.resolve();
    await databaseGate.promise;
    completed = true;
    if (!res.destroyed) res.json({ ok: true });
  }, (_req, res, next) => {
    res.once('close', closed.resolve);
    entered.resolve();
    void nextGate.promise.then(() => next());
  });
  await abortRequest(url, entered);
  await closed.promise;
  const disconnect = vi.fn(() => expect(completed).toBe(true));
  const shutdown = createShutdownCoordinator({
    closeHttp: () => {
      httpWork.stop();
      return closeHttpServer(server).then(httpClosed.resolve);
    },
    drainHttpWork: () => httpWork.drain(),
    closeWebSockets: () => {}, stopSimulator: () => {}, disconnectDatabase: disconnect
  });
  const first = shutdown();
  expect(shutdown()).toBe(first);
  await httpClosed.promise;
  expect(server.listening).toBe(false);
  expect(disconnect).not.toHaveBeenCalled();
  nextGate.resolve();
  await downstream.promise;
  expect(disconnect).not.toHaveBeenCalled();
  databaseGate.resolve();
  await first;
  expect(disconnect).toHaveBeenCalledOnce();
});

it('handles delayed callback next(error) through Express', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const gate = deferred();
  const handler = vi.fn((_req, res) => res.end());
  const { httpWork, server, url } = await fixture(handler, (_req, _res, next) => {
    void gate.promise.then(() => next(new Error('callback failed')));
  });
  const response = fetch(url, { headers: { connection: 'close' } });
  gate.resolve();
  expect((await response).status).toBe(500);
  expect(handler).not.toHaveBeenCalled();
  await coordinator(httpWork, server, vi.fn())();
});

it('runs a downstream handler only once for duplicate callbacks', async () => {
  const handler = vi.fn((_req, res) => res.json({ ok: true }));
  const { httpWork, server, url } = await fixture(handler, (_req, _res, next) => {
    queueMicrotask(() => { next(); next(); });
  });
  expect((await fetch(url, { headers: { connection: 'close' } })).status).toBe(200);
  expect(handler).toHaveBeenCalledOnce();
  await coordinator(httpWork, server, vi.fn())();
});

it('releases a callback middleware that intentionally ends the response', async () => {
  const handler = vi.fn((_req, res) => res.end());
  const { httpWork, server, url } = await fixture(handler, (_req, res) => {
    queueMicrotask(() => res.status(204).end());
  });
  expect((await fetch(url, { headers: { connection: 'close' } })).status).toBe(204);
  expect(handler).not.toHaveBeenCalled();
  await coordinator(httpWork, server, vi.fn())();
});

it('bounds a callback middleware that never continues after an abort', async () => {
  const entered = deferred(), closed = deferred(), gate = deferred();
  const { httpWork, server, url } = await fixture((_req, res) => {
    res.end();
  }, (_req, res, next) => {
    res.once('close', closed.resolve);
    entered.resolve();
    void gate.promise.then(() => next());
  });
  await abortRequest(url, entered);
  await closed.promise;
  httpWork.stop();
  await closeHttpServer(server);
  vi.useFakeTimers();
  const disconnect = vi.fn();
  const shutdown = createShutdownCoordinator({
    closeHttp: () => {}, closeWebSockets: () => {}, stopSimulator: () => {},
    drainHttpWork: () => httpWork.drain(), disconnectDatabase: disconnect, timeoutMs: 50
  });
  const result = expect(shutdown()).rejects.toThrow('timed out');
  await vi.advanceTimersByTimeAsync(50);
  await result;
  expect(disconnect).not.toHaveBeenCalled();
  gate.resolve();
  await httpWork.drain();
});
it('drains mixed promise and callback middleware after an aborted request', async () => {
  const entered = deferred(), closed = deferred(), httpClosed = deferred();
  const nextGate = deferred(), downstream = deferred(), databaseGate = deferred();
  const promiseFulfilled = deferred();
  let completed = false;
  const { httpWork, server, url } = await fixture(async (_req, res) => {
    downstream.resolve();
    await databaseGate.promise;
    completed = true;
    if (!res.destroyed) res.json({ ok: true });
  }, (_req, res, next) => {
    res.once('close', closed.resolve);
    entered.resolve();
    void nextGate.promise.then(() => next());
    const result = Promise.resolve();
    void result.then(promiseFulfilled.resolve);
    return result;
  });
  await abortRequest(url, entered);
  await Promise.all([closed.promise, promiseFulfilled.promise]);
  const disconnect = vi.fn(() => expect(completed).toBe(true));
  const shutdown = createShutdownCoordinator({
    closeHttp: () => {
      httpWork.stop();
      return closeHttpServer(server).then(httpClosed.resolve);
    },
    drainHttpWork: () => httpWork.drain(),
    closeWebSockets: () => {}, stopSimulator: () => {}, disconnectDatabase: disconnect
  });
  const result = shutdown();
  await httpClosed.promise;
  expect(disconnect).not.toHaveBeenCalled();
  nextGate.resolve();
  await downstream.promise;
  expect(disconnect).not.toHaveBeenCalled();
  databaseGate.resolve();
  await result;
  expect(disconnect).toHaveBeenCalledOnce();
});