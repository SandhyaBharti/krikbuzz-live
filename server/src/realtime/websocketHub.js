
import { WebSocketServer } from 'ws';
import { isAllowedOrigin, getAllowedOrigins } from '../config/allowedOrigins.js';

const MATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function parseSince(rawSince) {
  if (rawSince === null) return 0;
  if (!/^(0|[1-9]\d*)$/.test(rawSince)) return null;
  const since = Number(rawSince);
  return Number.isSafeInteger(since) ? since : null;
}

function sanitizeChatMessage(matchId, message) {
  if (!MATCH_ID_PATTERN.test(matchId) || !message || typeof message !== 'object' || Array.isArray(message)) return null;
  if (typeof message.id !== 'string' || message.id.length === 0 || message.matchId !== matchId) return null;
  if (typeof message.text !== 'string' || message.text.trim().length === 0 || message.text.length > 500) return null;
  if (typeof message.createdAt !== 'string' || Number.isNaN(Date.parse(message.createdAt))) return null;

  const user = message.user;

  if (
    !user ||
    typeof user !== 'object' ||
    Array.isArray(user) ||
    typeof user.id !== 'string' ||
    user.id.length === 0 ||
    typeof user.name !== 'string' ||
    user.name.trim().length === 0
  ) {
    return null;
  }

  // Rebuild the event payload from an explicit allow list.
  return {
    id: message.id,
    matchId,
    user: { id: user.id, name: user.name },
    text: message.text,
    createdAt: message.createdAt
  };
}

export function attachWebSocketHub(
  server,
  {
    loadAfter,
    allowedOrigins = getAllowedOrigins(),
    consumeTicket
  } = {}
) {
  if (typeof loadAfter !== 'function') {
    throw new TypeError('WebSocket hub requires a loadAfter(matchId, since) function.');
  }

  if (typeof consumeTicket !== 'function') {
    throw new TypeError('WebSocket hub requires a consumeTicket(ticket, matchId) function.');
  }

  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false
  });

  const clients = new Map();
  const drains = new Set();

  let closing = false;
  let closePromise;

  // Authenticate every WebSocket upgrade before accepting the connection.
  server.on('upgrade', (req, socket, head) => {
    if (closing) return socket.destroy();

    const origin = req.headers.origin;

    // Browser connections must provide an explicitly allowed Origin.
    if (!isAllowedOrigin(origin, allowedOrigins)) {
      socket.write(
        'HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }

    let url;

    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws') {
      socket.destroy();
      return;
    }

    const matchId = url.searchParams.get('matchId') || 'demo';
    const since = parseSince(url.searchParams.get('since'));
    const ticket = url.searchParams.get('ticket');

    if (!MATCH_ID_PATTERN.test(matchId) || since === null) {
      socket.write(
        'HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }

    if (!ticket) {
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }

    let identity;

    try {
      // A successful ticket is consumed exactly once.
      identity = consumeTicket(ticket, matchId);
    } catch {
      identity = null;
    }

    if (!identity || identity.matchId !== matchId || !identity.userId) {
      socket.write(
        'HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'
      );
      socket.destroy();
      return;
    }

    // Attach only the verified identity to the upgrade request.
    req.krikbuzzIdentity = {
      userId: String(identity.userId),
      matchId: identity.matchId
    };

    wss.handleUpgrade(req, socket, head, ws => {
      wss.emit('connection', ws, req);
    });
  });

  function addPending(subscriber, event) {
    if (!event || event.type !== 'ball' || !Number.isSafeInteger(event.seq) || event.seq < 1) return;
    if (event.seq <= subscriber.lastSeq) return;

    // A seq key prevents duplicate replay/live copies entering the send queue.
    subscriber.pending.set(event.seq, event);
  }

  function drain(subscriber) {
    if (closing || subscriber.draining || subscriber.ws.readyState !== 1) return;

    subscriber.draining = true;

    const task = (async () => {
      while (!closing && subscriber.ws.readyState === 1) {
        // Registering before this first read closes the replay/subscription gap.
        const persisted = await loadAfter(subscriber.matchId, subscriber.lastSeq);

        for (const event of persisted) {
          addPending(subscriber, event);
        }

        const ordered = [...subscriber.pending.values()]
          .sort((a, b) => a.seq - b.seq);

        if (ordered.length === 0) break;

        for (const event of ordered) {
          subscriber.pending.delete(event.seq);

          if (event.seq <= subscriber.lastSeq) continue;
          if (subscriber.ws.readyState !== 1) return;

          subscriber.ws.send(JSON.stringify(event));
          subscriber.lastSeq = event.seq;
        }
      }
    })()
      .catch(error => {
        if (subscriber.ws.readyState === 1) {
          subscriber.ws.close(1011, 'Replay unavailable');
        }

        console.error('WebSocket replay failed:', error.message);
      })
      .finally(() => {
        subscriber.draining = false;
        drains.delete(task);

        if (
          !closing &&
          subscriber.pending.size > 0 &&
          subscriber.ws.readyState === 1
        ) {
          drain(subscriber);
        }
      });

    drains.add(task);
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const since = parseSince(url.searchParams.get('since'));

    if (!MATCH_ID_PATTERN.test(matchId) || since === null || !req.krikbuzzIdentity) {
      ws.close(1008, 'Invalid connection');
      return;
    }

    const subscriber = {
      ws,
      matchId,
      userId: req.krikbuzzIdentity.userId,
      lastSeq: since,
      pending: new Map(),
      draining: false
    };

    if (!clients.has(matchId)) {
      clients.set(matchId, new Set());
    }

    clients.get(matchId).add(subscriber);

    ws.on('close', () => {
      clients.get(matchId)?.delete(subscriber);

      if (clients.get(matchId)?.size === 0) {
        clients.delete(matchId);
      }
    });

    // Subscribe before replay begins so live events are not lost.
    drain(subscriber);
  });

  function publish(matchId, event) {
    if (
      event?.type === 'match-status' &&
      event.matchId === matchId &&
      event.status === 'completed'
    ) {
      const payload = JSON.stringify({
        type: 'match-status',
        matchId,
        status: event.status
      });

      for (const subscriber of clients.get(matchId) || []) {
        if (subscriber.ws.readyState === 1) {
          subscriber.ws.send(payload);
        }
      }

      return;
    }

    for (const subscriber of clients.get(matchId) || []) {
      addPending(subscriber, event);
      drain(subscriber);
    }
  }

  // Chat is live-only and is never replayed as a ball event.
  function publishChat(matchId, message) {
    const safeMessage = sanitizeChatMessage(matchId, message);

    if (!safeMessage) return false;

    const event = JSON.stringify({
      type: 'chat',
      message: safeMessage
    });

    for (const subscriber of clients.get(matchId) || []) {
      if (subscriber.ws.readyState === 1) {
        subscriber.ws.send(event);
      }
    }

    return true;
  }

  function close() {
    if (closePromise) return closePromise;

    closing = true;

    closePromise = (async () => {
      for (const subscribers of clients.values()) {
        for (const subscriber of subscribers) {
          subscriber.ws.close();
        }
      }

      await Promise.all([
        new Promise((resolve, reject) => {
          wss.close(error => error ? reject(error) : resolve());
        }),
        ...drains
      ]);
    })();

    return closePromise;
  }

  return {
    wss,
    publish,
    publishChat,
    close,
    clientCount: matchId => clients.get(matchId)?.size || 0
  };
}
