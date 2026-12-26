import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHAT_MAX_LENGTH,
  chatErrorMessage,
  isCurrentChatRequest,
  loadChatCatchUp,
  mergeChatMessages,
  normalizeChatMessage,
  validateChatText
} from './chatState.js';

test('initial history loads one page and reconnect walks back to the previous page', async () => {
  const pages = [
    { messages: [{ id: 'new' }], nextCursor: 'older' },
    { messages: [{ id: 'middle' }], nextCursor: 'oldest' },
    { messages: [{ id: 'known' }], nextCursor: 'unused' }
  ];
  const calls = [];
  const fetchPage = async cursor => {
    calls.push(cursor);
    return pages[calls.length - 1];
  };
  assert.equal((await loadChatCatchUp(fetchPage)).messages.length, 1);
  calls.length = 0;
  const recovered = await loadChatCatchUp(fetchPage, ['known']);
  assert.deepEqual(calls, [null, 'older', 'oldest']);
  assert.deepEqual(recovered.messages.map(row => row.id), ['new', 'middle', 'known']);
});

test('catch-up stops on cancellation and rejects repeating cursors', async () => {
  let current = true;
  assert.equal(await loadChatCatchUp(async () => {
    current = false;
    return { messages: [], nextCursor: null };
  }, [], () => current), null);
  await assert.rejects(loadChatCatchUp(async () => ({ messages: [], nextCursor: 'repeat' }), []), /cursor/);
});

test('characterizes delayed writes below the overlap boundary', async () => {
  const known = message('b', '2025-01-01T00:00:00.000Z');
  const late = message('a', '2025-01-01T00:00:00.000Z');
  const newer = message('c', '2025-01-01T00:00:01.000Z');
  const calls = [];
  const fetchPage = async cursor => {
    calls.push(cursor);
    return cursor === null
      ? { messages: [known, newer], nextCursor: 'before-b' }
      : { messages: [late], nextCursor: null };
  };
  // The late commit sorts before the known anchor, so overlap ends catch-up early.
  const recovered = await loadChatCatchUp(fetchPage, ['b']);
  assert.deepEqual(calls, [null]);
  assert.deepEqual(recovered.messages.map(row => row.id), ['b', 'c']);
  assert.deepEqual((await fetchPage('before-b')).messages.map(row => row.id), ['a']);
});

function message(id, createdAt, text = id, matchId = 'demo') {
  return { id, matchId, user: { id: `user-${id}`, name: `Fan ${id}` }, text, createdAt };
}

test('normalizes safe message fields and rejects malformed history entries', () => {
  assert.deepEqual(normalizeChatMessage({ ...message('m1', '2025-01-01T00:00:00.000Z'), role: 'admin', email: 'hidden' }), {
    id: 'm1', matchId: 'demo', user: { id: 'user-m1', name: 'Fan m1' }, text: 'm1', createdAt: '2025-01-01T00:00:00.000Z'
  });
  assert.equal(normalizeChatMessage({ text: 'missing id' }), null);
});

test('history messages are chronological with a stable tie-break and isolated by match', () => {
  const rows = mergeChatMessages([], [
    message('b', '2025-01-01T00:00:02.000Z'),
    message('z', '2025-01-01T00:00:01.000Z'),
    message('a', '2025-01-01T00:00:01.000Z'),
    message('other', '2025-01-01T00:00:00.000Z', 'private', 'another-match')
  ], 'demo');
  assert.deepEqual(rows.map(row => row.id), ['a', 'z', 'b']);
});

test('message merge deduplicates POST and WebSocket delivery races', () => {
  const posted = message('same-id', '2025-01-01T00:00:00.000Z', 'hello');
  assert.deepEqual(mergeChatMessages([posted], [posted], 'demo'), [posted]);
  assert.deepEqual(mergeChatMessages([], [message('one', '2025-01-01'), message('two', '2025-01-02')], 'demo').map(row => row.id), ['one', 'two']);
});

test('late history responses are rejected after cancellation or a newer request', () => {
  assert.equal(isCurrentChatRequest(2, 2), true);
  assert.equal(isCurrentChatRequest(1, 2), false);
  assert.equal(isCurrentChatRequest(2, 2, true), false);
});

test('chat text validation enforces non-empty trimmed content and the 500 character bound', () => {
  assert.equal(CHAT_MAX_LENGTH, 500);
  assert.match(validateChatText('   '), /Enter a message/);
  assert.equal(validateChatText('hello'), '');
  assert.match(validateChatText('x'.repeat(501)), /500 characters/);
});

test('chat errors use safe messages and include Retry-After for rate limits', () => {
  assert.match(chatErrorMessage({ response: { status: 401 } }), /session has expired/);
  assert.match(chatErrorMessage({ response: { status: 422 } }), /revise it/);
  assert.match(chatErrorMessage({ response: { status: 429, headers: { 'retry-after': '7' } } }), /7 seconds/);
  assert.match(chatErrorMessage({ response: { status: 503, data: { error: 'secret stack' } } }), /moderation is temporarily unavailable/);
  assert.match(chatErrorMessage(new Error('private network detail')), /Check your connection/);
  assert.doesNotMatch(chatErrorMessage({ response: { status: 503, data: { error: 'secret stack' } } }), /secret stack/);
});
