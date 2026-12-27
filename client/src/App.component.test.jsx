
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import api from './api/client';

vi.mock('./api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn()
  }
}));

vi.mock('./predictions/PredictionPanel', () => ({
  default: () => null
}));

vi.mock('./ask/AskMatchPanel', () => ({
  default: () => null
}));

class TestSocket {
  static instances = [];

  constructor(url) {
    this.url = String(url);
    TestSocket.instances.push(this);
  }

  open() {
    this.onopen?.();
  }

  message(event) {
    this.onmessage?.({ data: JSON.stringify(event) });
  }

  close() {
    this.onclose?.();
  }
}

function deferred() {
  let resolve;

  const promise = new Promise(done => {
    resolve = done;
  });

  return { promise, resolve };
}

const fan = {
  id: 'fan',
  name: 'Fan',
  role: 'fan'
};

const message = (id, text) => ({
  id,
  matchId: 'demo',
  user: { id: 'fan', name: 'Fan' },
  text,
  createdAt: '2026-01-01T00:00:00.000Z'
});

const historyCalls = () =>
  api.get.mock.calls.filter(([url]) => url.includes('/chat?'));

const ticketCalls = () =>
  api.post.mock.calls.filter(([url]) => url.includes('/ws-ticket'));

async function waitForSocket(count = 1) {
  await waitFor(() => {
    expect(TestSocket.instances).toHaveLength(count);
  });

  return TestSocket.instances[count - 1];
}

beforeEach(() => {
  TestSocket.instances = [];

  vi.stubGlobal('WebSocket', TestSocket);

  localStorage.setItem('krikbuzz-token', 'test-token');

  api.get.mockReset();
  api.post.mockReset();

  let ticketNumber = 0;

  api.post.mockImplementation(async url => {
    if (url.includes('/ws-ticket')) {
      ticketNumber += 1;

      return {
        data: {
          ticket: `test-ticket-${ticketNumber}`,
          expiresIn: 30
        }
      };
    }

    throw new Error(`Unexpected POST request: ${url}`);
  });
});

afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('dashboard chat connection recovery', () => {
  it('catches up on first open and reconnect without repeating a socket open', async () => {
    const known = message('known', 'Initial history');
    const missed = message('missed', 'Published before connection');
    const later = message('later', 'Published while disconnected');

    const pages = [
      [known],
      [known, missed],
      [known, missed, later]
    ];

    api.get.mockImplementation(async url => {
      if (url === '/auth/me') {
        return { data: { user: fan } };
      }

      if (url === '/matches') {
        return { data: { matches: [{ id: 'demo' }] } };
      }

      if (url.includes('/balls?')) {
        return { data: { balls: [] } };
      }

      if (url.includes('/chat?')) {
        return {
          data: {
            messages: pages.shift(),
            nextCursor: null
          }
        };
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    render(<App />);

    await screen.findByText('Initial history');

    const first = await waitForSocket(1);

    expect(first.url).toContain('matchId=demo');

    const firstTicketUrl = new URL(first.url);

    expect(firstTicketUrl.searchParams.get('ticket')).toBe('test-ticket-1');
    expect(firstTicketUrl.searchParams.has('token')).toBe(false);

    expect(ticketCalls()).toHaveLength(1);
    expect(historyCalls()).toHaveLength(1);

    act(() => {
      first.open();
      first.open();
    });

    await screen.findByText('Published before connection');

    expect(historyCalls()).toHaveLength(2);

    vi.useFakeTimers();

    act(() => {
      first.close();
      first.close();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
    });

    expect(TestSocket.instances).toHaveLength(2);

    const second = TestSocket.instances[1];

    const secondTicketUrl = new URL(second.url);

    expect(secondTicketUrl.searchParams.get('ticket')).toBe('test-ticket-2');
    expect(secondTicketUrl.searchParams.has('token')).toBe(false);

    expect(ticketCalls()).toHaveLength(2);

    await act(async () => {
      second.open();
    });

    expect(screen.getByText('Published while disconnected')).toBeTruthy();

    act(() => {
      first.open();

      first.message({
        type: 'chat',
        message: message('stale', 'Stale socket')
      });
    });

    expect(screen.queryByText('Stale socket')).toBeNull();
    expect(historyCalls()).toHaveLength(3);
  });

  it('retains live messages arriving while first-open catch-up is pending', async () => {
    const known = message('known', 'Known history');
    const missed = message('missed', 'Recovered message');
    const live = message('live', 'Live during catch-up');

    const pending = deferred();

    let reads = 0;

    api.get.mockImplementation(async url => {
      if (url === '/auth/me') {
        return { data: { user: fan } };
      }

      if (url === '/matches') {
        return { data: { matches: [{ id: 'demo' }] } };
      }

      if (url.includes('/balls?')) {
        return { data: { balls: [] } };
      }

      if (url.includes('/chat?')) {
        return ++reads === 1
          ? { data: { messages: [known] } }
          : pending.promise;
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    render(<App />);

    await screen.findByText('Known history');

    const socket = await waitForSocket(1);

    act(() => {
      socket.open();
    });

    await waitFor(() => {
      expect(reads).toBe(2);
    });

    act(() => {
      socket.message({
        type: 'chat',
        message: live
      });
    });

    expect(screen.getByText('Live during catch-up')).toBeTruthy();

    await act(async () => {
      pending.resolve({
        data: {
          messages: [known, missed, live],
          nextCursor: null
        }
      });
    });

    expect(screen.getByText('Recovered message')).toBeTruthy();

    expect(screen.getAllByText('Live during catch-up')).toHaveLength(1);

    expect(screen.getByText('Known history')).toBeTruthy();
  });
});

describe('dashboard match completion', () => {
  async function openDashboard() {
    api.get.mockImplementation(async url => {
      if (url === '/auth/me') {
        return { data: { user: fan } };
      }

      if (url === '/matches') {
        return {
          data: {
            matches: [{
              id: 'demo',
              status: 'live',
              format: 'T20'
            }]
          }
        };
      }

      if (url.includes('/balls?')) {
        return { data: { balls: [] } };
      }

      if (url.includes('/chat?')) {
        return {
          data: {
            messages: [],
            nextCursor: null
          }
        };
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    render(<App />);

    await screen.findByText(/LIVE · T20 DEMO/);

    const socket = await waitForSocket(1);

    act(() => {
      socket.open();
    });

    return socket;
  }

  it('keeps ordinary deliveries live and displays completion without reconnecting', async () => {
    const socket = await openDashboard();

    act(() => {
      socket.message({
        type: 'ball',
        seq: 1,
        ball: {
          matchId: 'demo',
          seq: 1
        },
        score: {
          runs: 1
        }
      });
    });

    expect(screen.getByText(/LIVE · T20 DEMO/)).toBeTruthy();

    act(() => {
      socket.message({
        type: 'ball',
        seq: 2,
        ball: {
          matchId: 'demo',
          seq: 2
        },
        score: {
          runs: 2
        }
      });

      socket.message({
        type: 'match-status',
        matchId: 'demo',
        status: 'completed'
      });
    });

    expect(screen.getByText(/COMPLETED · T20 DEMO/)).toBeTruthy();

    expect(TestSocket.instances).toHaveLength(1);
  });

  it('ignores balls and status events for another match', async () => {
    const socket = await openDashboard();

    act(() => {
      socket.message({
        type: 'ball',
        seq: 99,
        ball: {
          matchId: 'old',
          seq: 99,
          batter: 'Stale batter'
        },
        score: {
          runs: 999
        }
      });

      socket.message({
        type: 'match-status',
        matchId: 'old',
        status: 'completed'
      });
    });

    expect(screen.getByText(/LIVE · T20 DEMO/)).toBeTruthy();
    expect(screen.queryByText(/Stale batter/)).toBeNull();

    act(() => {
      socket.message({
        type: 'ball',
        seq: 1,
        ball: {
          matchId: 'demo',
          seq: 1
        },
        score: {
          runs: 1
        }
      });
    });

    expect(screen.getByText(/LIVE · T20 DEMO/)).toBeTruthy();
  });
});

describe('dashboard completion recovery', () => {
  it('refreshes the authoritative status when completion happened while disconnected', async () => {
    let matchReads = 0;

    api.get.mockImplementation(async url => {
      if (url === '/auth/me') {
        return { data: { user: fan } };
      }

      if (url === '/matches') {
        return {
          data: {
            matches: [{
              id: 'demo',
              status: ++matchReads >= 3 ? 'completed' : 'live',
              format: 'T20'
            }]
          }
        };
      }

      if (url.includes('/balls?')) {
        return { data: { balls: [] } };
      }

      if (url.includes('/chat?')) {
        return {
          data: {
            messages: [],
            nextCursor: null
          }
        };
      }

      throw new Error(`Unexpected request: ${url}`);
    });

    render(<App />);

    await screen.findByText(/LIVE · T20 DEMO/);

    const first = await waitForSocket(1);

    await act(async () => {
      first.open();
    });

    vi.useFakeTimers();

    act(() => {
      first.close();
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
    });

    expect(TestSocket.instances).toHaveLength(2);

    const second = TestSocket.instances[1];

    await act(async () => {
      second.open();
    });

    expect(screen.getByText(/COMPLETED · T20 DEMO/)).toBeTruthy();
  });
});

describe('public landing page', () => {
  it('shows visitors the landing page without requesting protected match data', async () => {
    localStorage.removeItem('krikbuzz-token');

    render(<App />);

    expect(await screen.findByText('Create fan account')).toBeTruthy();

    expect(api.get).not.toHaveBeenCalled();

    expect(TestSocket.instances).toHaveLength(0);
  });
});
