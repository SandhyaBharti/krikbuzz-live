
import { describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import WebSocket from 'ws';
import { attachWebSocketHub } from '../src/realtime/websocketHub.js';
import { createWebSocketTicketService } from '../src/services/websocketTicketService.js';

const ALLOWED_ORIGIN = 'http://localhost:5173';

async function openServer({
  loadAfter = async () => [],
  allowedOrigins = new Set([ALLOWED_ORIGIN]),
  ticketService = createWebSocketTicketService()
} = {}) {
  const server = createServer();

  const hub = attachWebSocketHub(server, {
    loadAfter,
    allowedOrigins,
    consumeTicket: ticketService.consume
  });

  server.listen(0);
  await once(server, 'listening');

  const base = `ws://127.0.0.1:${server.address().port}/ws`;

  return { server, hub, base, ticketService };
}

function createClient(base, ticketService, {
  matchId = 'demo',
  since = 0,
  origin = ALLOWED_ORIGIN,
  ticket
} = {}) {
  const issuedTicket = ticket ?? ticketService.issue({
    userId: 'fan-id',
    matchId
  }).ticket;

  const url = new URL(base);
  url.searchParams.set('matchId', matchId);
  url.searchParams.set('since', String(since));

  if (issuedTicket) {
    url.searchParams.set('ticket', issuedTicket);
  }

  return new WebSocket(url.toString(), {
    ...(origin ? { origin } : {})
  });
}

async function expectRejected(ws, expectedStatus) {
  const statusCode = await new Promise((resolve, reject) => {
    ws.once('unexpected-response', (request, response) => {
      response.resume();
      resolve(response.statusCode);
    });

    ws.once('open', () => {
      reject(new Error('WebSocket connection was unexpectedly accepted.'));
    });

    ws.once('error', error => {
      reject(error);
    });
  });

  expect(statusCode).toBe(expectedStatus);
}

async function closeServer(server, hub, ...sockets) {
  for (const socket of sockets) {
    if (socket && socket.readyState < 2) {
      socket.close();
    }
  }

  await hub.close();
  await new Promise(resolve => server.close(resolve));
}

describe('chat WebSocket broadcast', () => {
  it('broadcasts chat only to subscribers of that match, outside the ball replay queue', async () => {
    const { server, hub, base, ticketService } = await openServer();

    const demo = createClient(base, ticketService);
    const other = createClient(base, ticketService, { matchId: 'other' });

    const demoEvents = [];
    const otherEvents = [];

    demo.on('message', data => demoEvents.push(JSON.parse(data)));
    other.on('message', data => otherEvents.push(JSON.parse(data)));

    await Promise.all([once(demo, 'open'), once(other, 'open')]);
    await vi.waitFor(() => expect(hub.clientCount('demo')).toBe(1));

    const message = {
      id: 'chat-id',
      matchId: 'demo',
      user: { id: 'fan-id', name: 'Fan' },
      text: 'Great over!',
      createdAt: '2026-01-01T00:00:00.000Z'
    };

    hub.publishChat('demo', message);

    await vi.waitFor(() => {
      expect(demoEvents).toEqual([{ type: 'chat', message }]);
    });

    expect(otherEvents).toEqual([]);

    const ballEvent = {
      type: 'ball',
      seq: 1,
      ball: { seq: 1 },
      score: { runs: 1 }
    };

    hub.publish('demo', ballEvent);

    await vi.waitFor(() => {
      expect(demoEvents).toEqual([
        { type: 'chat', message },
        ballEvent
      ]);
    });

    expect(otherEvents).toEqual([]);

    await closeServer(server, hub, demo, other);
  });

  it('delivers chat during held ball replay without changing replay order', async () => {
    let resolveReplay;
    let replayStarted;

    const started = new Promise(resolve => {
      replayStarted = resolve;
    });

    const { server, hub, base, ticketService } = await openServer({
      loadAfter: (matchId, since) => {
        if (matchId !== 'demo' || since > 0) {
          return Promise.resolve([]);
        }

        replayStarted();

        return new Promise(resolve => {
          resolveReplay = resolve;
        });
      }
    });

    const demo = createClient(base, ticketService);
    const other = createClient(base, ticketService, { matchId: 'other' });

    const demoEvents = [];
    const otherEvents = [];

    demo.on('message', data => demoEvents.push(JSON.parse(data)));
    other.on('message', data => otherEvents.push(JSON.parse(data)));

    await Promise.all([once(demo, 'open'), once(other, 'open')]);
    await started;

    const message = {
      id: 'chat-id',
      matchId: 'demo',
      user: { id: 'fan-id', name: 'Fan' },
      text: 'Live while replay waits',
      createdAt: '2026-01-01T00:00:00.000Z'
    };

    const firstBall = {
      type: 'ball',
      seq: 1,
      ball: { seq: 1 },
      score: { runs: 1 }
    };

    const liveBall = {
      type: 'ball',
      seq: 2,
      ball: { seq: 2 },
      score: { runs: 2 }
    };

    expect(hub.publishChat('demo', message)).toBe(true);
    hub.publish('demo', liveBall);

    await vi.waitFor(() => {
      expect(demoEvents).toEqual([{ type: 'chat', message }]);
    });

    expect(otherEvents).toEqual([]);

    resolveReplay([firstBall]);

    await vi.waitFor(() => {
      expect(demoEvents).toEqual([
        { type: 'chat', message },
        firstBall,
        liveBall
      ]);
    });

    expect(
      demoEvents
        .filter(event => event.type === 'ball')
        .map(event => event.seq)
    ).toEqual([1, 2]);

    expect(otherEvents).toEqual([]);

    await closeServer(server, hub, demo, other);
  });

  it('strips private fields from chat payloads at the hub boundary', async () => {
    const { server, hub, base, ticketService } = await openServer();

    const ws = createClient(base, ticketService);
    const events = [];

    ws.on('message', data => events.push(JSON.parse(data)));

    await once(ws, 'open');

    const accepted = hub.publishChat('demo', {
      id: 'chat-id',
      matchId: 'demo',
      email: 'private@example.test',
      passwordHash: 'secret',
      role: 'admin',
      user: {
        id: 'fan-id',
        name: 'Fan',
        email: 'private@example.test',
        passwordHash: 'secret',
        role: 'admin'
      },
      text: 'Safe chat text',
      createdAt: '2026-01-01T00:00:00.000Z',
      moderation: { allowed: true }
    });

    expect(accepted).toBe(true);

    await vi.waitFor(() => expect(events).toHaveLength(1));

    expect(events[0]).toEqual({
      type: 'chat',
      message: {
        id: 'chat-id',
        matchId: 'demo',
        user: { id: 'fan-id', name: 'Fan' },
        text: 'Safe chat text',
        createdAt: '2026-01-01T00:00:00.000Z'
      }
    });

    expect(JSON.stringify(events)).not.toContain('private@example.test');
    expect(JSON.stringify(events)).not.toContain('secret');
    expect(JSON.stringify(events)).not.toContain('admin');

    await closeServer(server, hub, ws);
  });

  it('drops malformed or cross-match chat payloads', async () => {
    const { server, hub, base, ticketService } = await openServer();

    const ws = createClient(base, ticketService);
    const events = [];

    ws.on('message', data => events.push(JSON.parse(data)));

    await once(ws, 'open');

    const validMessage = {
      id: 'chat-id',
      matchId: 'demo',
      user: { id: 'fan-id', name: 'Fan' },
      text: 'Safe chat text',
      createdAt: '2026-01-01T00:00:00.000Z'
    };

    expect(
      hub.publishChat('demo', { ...validMessage, matchId: 'other' })
    ).toBe(false);

    expect(
      hub.publishChat('demo', {
        ...validMessage,
        user: { name: 'No user id' }
      })
    ).toBe(false);

    expect(
      hub.publishChat('demo', {
        ...validMessage,
        createdAt: 'not-a-date'
      })
    ).toBe(false);

    expect(hub.publishChat('demo', null)).toBe(false);
    expect(events).toEqual([]);

    await closeServer(server, hub, ws);
  });

  it('accepts a WebSocket connection from an allowed browser origin with a valid ticket', async () => {
    const allowedOrigins = new Set(['https://frontend.example']);

    const { server, hub, base, ticketService } = await openServer({
      allowedOrigins
    });

    const ws = createClient(base, ticketService, {
      origin: 'https://frontend.example'
    });

    try {
      await once(ws, 'open');
      await vi.waitFor(() => expect(hub.clientCount('demo')).toBe(1));
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects a WebSocket connection from an unapproved browser origin with HTTP 403', async () => {
    const allowedOrigins = new Set(['https://frontend.example']);

    const { server, hub, base, ticketService } = await openServer({
      allowedOrigins
    });

    const ws = createClient(base, ticketService, {
      origin: 'https://unapproved.example'
    });

    try {
      await expectRejected(ws, 403);
      expect(hub.clientCount('demo')).toBe(0);
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects a WebSocket client with no Origin header', async () => {
    const { server, hub, base, ticketService } = await openServer();

    const ws = createClient(base, ticketService, {
      origin: null
    });

    try {
      await expectRejected(ws, 403);
      expect(hub.clientCount('demo')).toBe(0);
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects a connection when the ticket is missing', async () => {
    const { server, hub, base } = await openServer();

    const ws = new WebSocket(
      `${base}?matchId=demo&since=0`,
      { origin: ALLOWED_ORIGIN }
    );

    try {
      await expectRejected(ws, 401);
      expect(hub.clientCount('demo')).toBe(0);
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects an invalid ticket', async () => {
    const { server, hub, base } = await openServer();

    const ws = new WebSocket(
      `${base}?matchId=demo&since=0&ticket=invalid-ticket-value`,
      { origin: ALLOWED_ORIGIN }
    );

    try {
      await expectRejected(ws, 401);
      expect(hub.clientCount('demo')).toBe(0);
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects an expired ticket', async () => {
    let currentTime = 1000;

    const ticketService = createWebSocketTicketService({
      now: () => currentTime
    });

    const { server, hub, base } = await openServer({
      ticketService
    });

    const ticket = ticketService.issue({
      userId: 'fan-id',
      matchId: 'demo'
    }).ticket;

    currentTime += 31_000;

    const ws = createClient(base, ticketService, { ticket });

    try {
      await expectRejected(ws, 401);
      expect(hub.clientCount('demo')).toBe(0);
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects a ticket issued for a different match', async () => {
    const { server, hub, base, ticketService } = await openServer();

    const ticket = ticketService.issue({
      userId: 'fan-id',
      matchId: 'other'
    }).ticket;

    const ws = createClient(base, ticketService, {
      matchId: 'demo',
      ticket
    });

    try {
      await expectRejected(ws, 401);
      expect(hub.clientCount('demo')).toBe(0);
    } finally {
      await closeServer(server, hub, ws);
    }
  });

  it('rejects reuse of a previously consumed ticket', async () => {
    const { server, hub, base, ticketService } = await openServer();

    const ticket = ticketService.issue({
      userId: 'fan-id',
      matchId: 'demo'
    }).ticket;

    const first = createClient(base, ticketService, { ticket });

    try {
      await once(first, 'open');

      await vi.waitFor(() => {
        expect(hub.clientCount('demo')).toBe(1);
      });

      const second = createClient(base, ticketService, { ticket });

      try {
        await expectRejected(second, 401);
        expect(hub.clientCount('demo')).toBe(1);
      } finally {
        if (second.readyState < 2) {
          second.close();
        }
      }
    } finally {
      await closeServer(server, hub, first);
    }
  });

  it('rejects malformed upgrade URLs without crashing the server', async () => {
    const { server, hub } = await openServer();

    const socket = {
      destroy: vi.fn(),
      write: vi.fn()
    };

    try {
      server.emit('upgrade', {
        url: 'http://[invalid',
        headers: {}
      }, socket, Buffer.alloc(0));

      expect(socket.write).toHaveBeenCalledOnce();
      expect(socket.write.mock.calls[0][0]).toContain('403 Forbidden');
      expect(socket.destroy).toHaveBeenCalledOnce();
    } finally {
      await closeServer(server, hub);
    }
  });
});
