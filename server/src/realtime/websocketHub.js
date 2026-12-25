import { WebSocketServer } from 'ws';

const MATCH_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

function parseSince(rawSince) {
  if (rawSince === null) return 0;
  if (!/^(0|[1-9]\d*)$/.test(rawSince)) return null;
  const since = Number(rawSince);
  return Number.isSafeInteger(since) ? since : null;
}

export function attachWebSocketHub(server, { loadAfter } = {}) {
  if (typeof loadAfter !== 'function') {
    throw new TypeError('WebSocket hub requires a loadAfter(matchId, since) function.');
  }

  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: false });
  const clients = new Map();

  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') return socket.destroy();
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws, req));
  });

  function addPending(subscriber, event) {
    if (!event || event.type !== 'ball' || !Number.isSafeInteger(event.seq) || event.seq < 1) return;
    if (event.seq <= subscriber.lastSeq) return;
    // A seq key prevents duplicate replay/live copies entering the send queue.
    subscriber.pending.set(event.seq, event);
  }

  function drain(subscriber) {
    if (subscriber.draining || subscriber.ws.readyState !== 1) return;
    subscriber.draining = true;

    (async () => {
      while (subscriber.ws.readyState === 1) {
        // Registering before this first read closes the replay/subscription gap.
        // While this read is pending, published balls are added to pending too.
        const persisted = await loadAfter(subscriber.matchId, subscriber.lastSeq);
        for (const event of persisted) addPending(subscriber, event);

        const ordered = [...subscriber.pending.values()].sort((a, b) => a.seq - b.seq);
        if (ordered.length === 0) break;

        for (const event of ordered) {
          subscriber.pending.delete(event.seq);
          if (event.seq <= subscriber.lastSeq) continue;
          if (subscriber.ws.readyState !== 1) return;
          subscriber.ws.send(JSON.stringify(event));
          subscriber.lastSeq = event.seq;
        }
      }
    })().catch(error => {
      if (subscriber.ws.readyState === 1) subscriber.ws.close(1011, 'Replay unavailable');
      console.error('WebSocket replay failed:', error.message);
    }).finally(() => {
      subscriber.draining = false;
      if (subscriber.pending.size > 0 && subscriber.ws.readyState === 1) drain(subscriber);
    });
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url, 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const since = parseSince(url.searchParams.get('since'));
    if (!MATCH_ID_PATTERN.test(matchId) || since === null) {
      ws.close(1008, 'Invalid matchId or since');
      return;
    }

    const subscriber = { ws, matchId, lastSeq: since, pending: new Map(), draining: false };
    if (!clients.has(matchId)) clients.set(matchId, new Set());
    clients.get(matchId).add(subscriber);
    ws.on('close', () => clients.get(matchId)?.delete(subscriber));

    // The client is subscribed before replay begins; live events buffer in pending.
    drain(subscriber);
  });

  function publish(matchId, event) {
    for (const subscriber of clients.get(matchId) || []) {
      addPending(subscriber, event);
      drain(subscriber);
    }
  }

  async function close() {
    for (const subscribers of clients.values()) {
      for (const subscriber of subscribers) subscriber.ws.close();
    }
    await new Promise(resolve => wss.close(() => resolve()));
  }

  return { wss, publish, close, clientCount: matchId => clients.get(matchId)?.size || 0 };
}
