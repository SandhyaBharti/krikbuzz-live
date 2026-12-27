
import { once } from 'node:events';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { attachWebSocketHub } from '../src/realtime/websocketHub.js';
import { getAllowedOrigins } from '../src/config/allowedOrigins.js';

describe('match completion notification', () => {
  it('delivers the saved status to the match subscription independently of ball replay', async () => {
    const server = createServer();
    const allowedOrigins = getAllowedOrigins('http://localhost:5173');

    const hub = attachWebSocketHub(server, {
      allowedOrigins,
      consumeTicket: (ticket, matchId) => {
        if (ticket === 'valid-test-ticket' && matchId === 'demo') {
          return { userId: 'test-user', matchId };
        }

        return null;
      },
      loadAfter: async () => []
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    const socket = new WebSocket(
      `ws://127.0.0.1:${server.address().port}/ws?matchId=demo&ticket=valid-test-ticket`,
      {
        origin: 'http://localhost:5173'
      }
    );

    try {
      await once(socket, 'open');

      const received = once(socket, 'message');

      hub.publish('demo', {
        type: 'match-status',
        matchId: 'demo',
        status: 'completed'
      });

      const [message] = await received;

      expect(JSON.parse(message.toString())).toEqual({
        type: 'match-status',
        matchId: 'demo',
        status: 'completed'
      });
    } finally {
      socket.close();
      await hub.close();
      await new Promise(resolve => server.close(resolve));
    }
  });
});
