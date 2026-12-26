import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import api from '../api/client';
import FanChatPanel from './FanChatPanel';

vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn()
  }
}));

const fan = { id: 'user-1', name: 'Fan One' };

function deferred() {
  let resolve;
  const promise = new Promise(resolvePromise => { resolve = resolvePromise; });
  return { promise, resolve };
}

function savedMessage({ id = 'message-1', matchId = 'demo', text = 'Hello fans!' } = {}) {
  return {
    id,
    matchId,
    user: { id: fan.id, name: fan.name },
    text,
    createdAt: '2025-01-01T12:00:00.000Z'
  };
}

describe('FanChatPanel', () => {
  beforeEach(() => {
    api.get.mockResolvedValue({ data: { messages: [] } });
    api.post.mockReset();
  });

  it('shows loading while history is pending, then renders successful history', async () => {
    const history = deferred();
    api.get.mockReturnValue(history.promise);
    render(<FanChatPanel matchId="demo" user={fan} />);

    expect(screen.getByRole('status').textContent).toContain('Loading chat');
    expect(api.get).toHaveBeenCalledWith('/matches/demo/chat?limit=50');
    history.resolve({ data: { messages: [savedMessage({ text: 'History message' })] } });
    expect(await screen.findByText('History message')).toBeTruthy();
    expect(screen.getByText(fan.name)).toBeTruthy();
  });

  it('shows the empty state when history contains no messages', async () => {
    render(<FanChatPanel matchId="demo" user={fan} />);
    expect(await screen.findByText('No messages yet. Start the conversation.')).toBeTruthy();
  });

  it('shows a safe error when history loading fails', async () => {
    api.get.mockRejectedValue({ response: { status: 500, data: { error: 'private provider detail' } } });
    render(<FanChatPanel matchId="demo" user={fan} />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Chat history could not be loaded');
    expect(alert.textContent).not.toContain('private provider detail');
  });

  it('posts a valid message and clears the input only after success', async () => {
    const post = deferred();
    api.post.mockReturnValue(post.promise);
    render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('No messages yet. Start the conversation.');

    const input = screen.getByRole('textbox', { name: 'Your message' });
    fireEvent.change(input, { target: { value: 'Hello fans!' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(api.post).toHaveBeenCalledWith('/matches/demo/chat', { text: 'Hello fans!' });
    expect(input.value).toBe('Hello fans!');
    expect(screen.getByRole('button', { name: 'Sending...' }).disabled).toBe(true);
    post.resolve({ data: { message: savedMessage() } });
    expect(await screen.findByText('Hello fans!')).toBeTruthy();
    await waitFor(() => expect(input.value).toBe(''));
  });

  it('does not submit an empty or whitespace-only message', async () => {
    render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('No messages yet. Start the conversation.');
    const input = screen.getByRole('textbox', { name: 'Your message' });
    fireEvent.change(input, { target: { value: '   ' } });
    expect(screen.getByRole('button', { name: 'Send' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(api.post).not.toHaveBeenCalled();
  });

  it('enforces the 500-character limit and does not send an oversized value', async () => {
    render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('No messages yet. Start the conversation.');
    const input = screen.getByRole('textbox', { name: 'Your message' });
    fireEvent.change(input, { target: { value: 'x'.repeat(501) } });
    expect(input.maxLength).toBe(500);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByRole('alert').textContent).toContain('500 characters');
    expect(api.post).not.toHaveBeenCalled();
  });

  it.each([
    [422, 'This message could not be sent. Please revise it and try again.'],
    [429, 'You are sending messages too quickly. Try again in 9 seconds.'],
    [503, 'Chat moderation is temporarily unavailable. Your message was not sent.']
  ])('keeps the draft and shows a safe message for HTTP %i', async (status, expectedMessage) => {
    api.post.mockRejectedValue({
      response: {
        status,
        headers: status === 429 ? { 'retry-after': '9' } : {},
        data: { error: 'secret provider payload' }
      }
    });
    render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('No messages yet. Start the conversation.');
    const input = screen.getByRole('textbox', { name: 'Your message' });
    fireEvent.change(input, { target: { value: 'Keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(expectedMessage);
    expect(alert.textContent).not.toContain('secret provider payload');
    expect(input.value).toBe('Keep this draft');
  });

  it('renders current-match WebSocket messages and ignores other-match messages', async () => {
    const currentMessage = savedMessage({ text: 'Live fan message' });
    const otherMessage = savedMessage({ id: 'other-message', matchId: 'other', text: 'Other match message' });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('No messages yet. Start the conversation.');
    rerender(<FanChatPanel matchId="demo" user={fan} chatEvents={[currentMessage, otherMessage]} />);
    expect(await screen.findByText('Live fan message')).toBeTruthy();
    expect(screen.queryByText('Other match message')).toBeNull();
  });

  it('loads older pages and retries a failed page without losing history', async () => {
    const recent = savedMessage({ id: 'recent', text: 'Recent message' });
    const older = savedMessage({ id: 'older', text: 'Older message' });
    api.get.mockResolvedValueOnce({ data: { messages: [recent], nextCursor: 'older-cursor' } })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { messages: [older], nextCursor: null } });
    render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Recent message');
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
    expect(await screen.findByText('Older message')).toBeTruthy();
    expect(screen.getByText('Recent message')).toBeTruthy();
    expect(api.get).toHaveBeenLastCalledWith('/matches/demo/chat?limit=50&cursor=older-cursor');
    expect(screen.queryByRole('button', { name: 'Load older messages' })).toBeNull();
  });

  it('recovers multiple pages on reconnect and deduplicates live messages', async () => {
    const known = savedMessage({ id: 'known', text: 'Known message' });
    const missed = savedMessage({ id: 'missed', text: 'Missed message' });
    const newest = savedMessage({ id: 'newest', text: 'Newest message' });
    api.get.mockResolvedValueOnce({ data: { messages: [known], nextCursor: 'old' } })
      .mockResolvedValueOnce({ data: { messages: [newest], nextCursor: 'gap' } })
      .mockResolvedValueOnce({ data: { messages: [missed, known], nextCursor: 'old' } });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Known message');
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={1} chatEvents={[newest]} />);
    expect(await screen.findByText('Missed message')).toBeTruthy();
    expect(screen.getAllByText('Newest message')).toHaveLength(1);
    expect(screen.getAllByText('Known message')).toHaveLength(1);
    expect(api.get).toHaveBeenLastCalledWith('/matches/demo/chat?limit=50&cursor=gap');
    expect(screen.getByRole('button', { name: 'Load older messages' })).toBeTruthy();
  });

  it('does not merge a stale history response after changing matches', async () => {
    const previous = deferred();
    api.get.mockReturnValueOnce(previous.promise)
      .mockResolvedValueOnce({ data: { messages: [savedMessage({ matchId: 'other', text: 'Other history' })] } });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    rerender(<FanChatPanel matchId="other" user={fan} />);
    await screen.findByText('Other history');
    previous.resolve({ data: { messages: [savedMessage({ text: 'Stale history' })] } });
    await waitFor(() => expect(screen.queryByText('Stale history')).toBeNull());
  });

  it('retains live messages while a later recovery page is pending', async () => {
    const known = savedMessage({ id: 'known', text: 'Known history' });
    const missed = savedMessage({ id: 'missed', text: 'Missed history' });
    const newest = savedMessage({ id: 'newest', text: 'Newest history' });
    const live = savedMessage({ id: 'live', text: 'Live during second page' });
    const pending = deferred();
    api.get.mockResolvedValueOnce({ data: { messages: [known] } })
      .mockResolvedValueOnce({ data: { messages: [newest], nextCursor: 'gap' } })
      .mockReturnValueOnce(pending.promise);
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Known history');
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={1} />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(3));
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={1} chatEvents={[live]} />);
    await screen.findByText('Live during second page');
    await act(async () => { pending.resolve({ data: { messages: [missed, known, live] } }); });
    expect(screen.getByText('Missed history')).toBeTruthy();
    expect(screen.getByText('Newest history')).toBeTruthy();
    expect(screen.getAllByText('Live during second page')).toHaveLength(1);
  });

  it('retries a failed recovery from the last successful anchor', async () => {
    const known = savedMessage({ id: 'known', text: 'Known history' });
    const newest = savedMessage({ id: 'newest', text: 'Newest history' });
    const missed = savedMessage({ id: 'missed', text: 'Recovered history' });
    const live = savedMessage({ id: 'live', text: 'Live while offline' });
    api.get.mockResolvedValueOnce({ data: { messages: [known] } })
      .mockResolvedValueOnce({ data: { messages: [newest], nextCursor: 'gap' } })
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: { messages: [newest], nextCursor: 'gap' } })
      .mockResolvedValueOnce({ data: { messages: [missed, known] } });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Known history');
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={1} chatEvents={[live]} />);
    await screen.findByRole('alert');
    expect(screen.getByText('Known history')).toBeTruthy();
    expect(screen.getByText('Live while offline')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry chat history' }));
    await screen.findByText('Recovered history');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Known history')).toBeTruthy();
    expect(api.get.mock.calls.map(([url]) => url)).toEqual([
      '/matches/demo/chat?limit=50', '/matches/demo/chat?limit=50',
      '/matches/demo/chat?limit=50&cursor=gap', '/matches/demo/chat?limit=50',
      '/matches/demo/chat?limit=50&cursor=gap'
    ]);
  });

  it('ignores an older page that resolves after switching matches', async () => {
    const pending = deferred();
    api.get.mockResolvedValueOnce({ data: { messages: [savedMessage({ text: 'Demo history' })], nextCursor: 'demo-old' } })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ data: { messages: [savedMessage({ matchId: 'other', text: 'Other history' })], nextCursor: 'other-old' } });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Demo history');
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
    expect(screen.getByRole('button', { name: 'Loading older messages…' }).disabled).toBe(true);
    rerender(<FanChatPanel matchId="other" user={fan} />);
    await screen.findByText('Other history');
    await act(async () => { pending.resolve({
      data: { messages: [savedMessage({ id: 'old', text: 'Stale older page' })], nextCursor: null }
    }); });
    expect(screen.queryByText('Stale older page')).toBeNull();
    expect(screen.getByText('Other history')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Load older messages' }).disabled).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Load older messages' }));
    await waitFor(() => expect(api.get).toHaveBeenLastCalledWith('/matches/other/chat?limit=50&cursor=other-old'));
  });

  it('ignores catch-up from a previous match after switching', async () => {
    const pending = deferred();
    api.get.mockResolvedValueOnce({ data: { messages: [savedMessage({ text: 'Original history' })] } })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ data: { messages: [savedMessage({ matchId: 'other', text: 'Other history' })] } });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Original history');
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={1} />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    rerender(<FanChatPanel matchId="other" user={fan} refreshKey={2} />);
    await screen.findByText('Other history');
    await act(async () => { pending.resolve({ data: { messages: [savedMessage({ text: 'Stale catch-up' })] } }); });
    expect(screen.queryByText('Stale catch-up')).toBeNull();
    expect(screen.getByText('Other history')).toBeTruthy();
  });

  it('ignores an older catch-up after a newer connection refresh', async () => {
    const pending = deferred();
    api.get.mockResolvedValueOnce({ data: { messages: [savedMessage({ text: 'Original history' })] } })
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce({ data: { messages: [savedMessage({ id: 'new', text: 'New recovery' })] } });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('Original history');
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={1} />);
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    rerender(<FanChatPanel matchId="demo" user={fan} refreshKey={2} />);
    await screen.findByText('New recovery');
    await act(async () => { pending.resolve({ data: { messages: [savedMessage({ id: 'stale', text: 'Old recovery' })] } }); });
    expect(screen.queryByText('Old recovery')).toBeNull();
    expect(screen.getByText('Original history')).toBeTruthy();
  });

  it('does not render duplicate WebSocket deliveries for the same message ID', async () => {
    const message = savedMessage({ text: 'Delivered once' });
    const { rerender } = render(<FanChatPanel matchId="demo" user={fan} />);
    await screen.findByText('No messages yet. Start the conversation.');
    rerender(<FanChatPanel matchId="demo" user={fan} chatEvents={[message]} />);
    expect(await screen.findByText('Delivered once')).toBeTruthy();
    rerender(<FanChatPanel matchId="demo" user={fan} chatEvents={[message, { ...message }]} />);
    expect(screen.getAllByText('Delivered once')).toHaveLength(1);
  });
});
