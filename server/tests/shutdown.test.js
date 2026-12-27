
import { afterEach, describe, expect, it, vi } from 'vitest';
import { once } from 'node:events';
import { createServer } from 'node:http';
import WebSocket from 'ws';
import {
  createShutdownCoordinator,
  closeHttpServer
} from '../src/services/shutdownCoordinator.js';
import { attachWebSocketHub } from '../src/realtime/websocketHub.js';
import { createWebSocketTicketService } from '../src/services/websocketTicketService.js';

const ALLOWED_ORIGIN = 'http://localhost:5173';

function deferred() {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return { promise, resolve };
}

afterEach(() => vi.useRealTimers());

describe('graceful shutdown', () => {
  it('stops and drains work before disconnecting, once even with repeated signals', async () => {
    const drain = deferred();
    const calls = [];

    const shutdown = createShutdownCoordinator({
      closeHttp: () => { calls.push('http'); },
      closeWebSockets: () => { calls.push('sockets'); },
      stopSimulator: async () => {
        calls.push('stop');
        await drain.promise;
        calls.push('drained');
      },
      disconnectDatabase: () => { calls.push('database'); }
    });

    const first = shutdown();

    expect(shutdown()).toBe(first);
    expect(calls).toEqual(['http', 'sockets', 'stop']);

    drain.resolve();
    await first;

    expect(calls).toEqual([
      'http',
      'sockets',
      'stop',
      'drained',
      'database'
    ]);

    expect(shutdown()).toBe(first);
  });

  it('reports cleanup failures and does not disconnect while a drain may have failed', async () => {
    const disconnectDatabase = vi.fn();
    const closeHttp = vi.fn();

    const shutdown = createShutdownCoordinator({
      closeHttp,
      closeWebSockets: () => {
        throw new Error('close failed');
      },
      stopSimulator: vi.fn(),
      disconnectDatabase
    });

    await expect(shutdown()).rejects.toThrow('websockets');

    expect(closeHttp).toHaveBeenCalledOnce();
    expect(disconnectDatabase).not.toHaveBeenCalled();
  });

  it('reports database disconnect failures', async () => {
    const shutdown = createShutdownCoordinator({
      closeHttp: vi.fn(),
      closeWebSockets: vi.fn(),
      stopSimulator: vi.fn(),
      disconnectDatabase: async () => {
        throw new Error('disconnect failed');
      }
    });

    await expect(shutdown()).rejects.toThrow('Database shutdown failed');
  });

  it('times out a stalled drain without disconnecting the database', async () => {
    vi.useFakeTimers();

    const drain = deferred();
    const disconnectDatabase = vi.fn();

    const shutdown = createShutdownCoordinator({
      closeHttp: vi.fn(),
      closeWebSockets: vi.fn(),
      stopSimulator: () => drain.promise,
      disconnectDatabase,
      timeoutMs: 50
    });

    const result = expect(shutdown()).rejects.toThrow('timed out');

    await vi.advanceTimersByTimeAsync(50);
    await result;

    drain.resolve();
    await vi.runAllTimersAsync();

    expect(disconnectDatabase).not.toHaveBeenCalled();
  });

  it('closes HTTP and WebSockets and waits for pending replay work', async () => {
    const replay = deferred();
    const entered = deferred();
    const server = createServer();
    const ticketService = createWebSocketTicketService();

    const hub = attachWebSocketHub(server, {
      allowedOrigins: new Set([ALLOWED_ORIGIN]),
      consumeTicket: ticketService.consume,
      loadAfter: async () => {
        entered.resolve();
        await replay.promise;
        return [];
      }
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const ticket = ticketService.issue({
      userId: 'shutdown-test-fan',
      matchId: 'demo'
    }).ticket;

    const url = new URL(
      `ws://127.0.0.1:${server.address().port}/ws`
    );

    url.searchParams.set('matchId', 'demo');
    url.searchParams.set('since', '0');
    url.searchParams.set('ticket', ticket);

    const socket = new WebSocket(url.toString(), {
      origin: ALLOWED_ORIGIN
    });

    try {
      await once(socket, 'open');
      await entered.promise;

      const closed = once(socket, 'close');

      let hubFinished = false;

      const hubClose = hub.close().then(() => {
        hubFinished = true;
      });

      const httpClose = closeHttpServer(server);

      await closed;

      expect(hubFinished).toBe(false);

      replay.resolve();

      await Promise.all([hubClose, httpClose]);

      expect(server.listening).toBe(false);
      expect(socket.readyState).toBe(WebSocket.CLOSED);

      await hub.close();
    } finally {
      replay.resolve();
      socket.close();
      await hub.close();
      await closeHttpServer(server);
    }
  });
});
