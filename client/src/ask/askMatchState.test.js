import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ASK_MATCH_MAX_QUESTION_LENGTH,
  askMatchErrorMessage,
  normalizeAskMatchResponse,
  validateAskQuestion
} from './askMatchState.js';

test('question validation accepts non-empty text within the 500 character limit', () => {
  assert.equal(validateAskQuestion('Who is the top scorer?'), '');
  assert.equal(validateAskQuestion('x'.repeat(ASK_MATCH_MAX_QUESTION_LENGTH)), '');
});

test('question validation rejects empty, whitespace, non-string, and oversized values', () => {
  assert.match(validateAskQuestion(''), /Enter a question/);
  assert.match(validateAskQuestion('   '), /Enter a question/);
  assert.match(validateAskQuestion(null), /Enter a question/);
  assert.match(validateAskQuestion('x'.repeat(ASK_MATCH_MAX_QUESTION_LENGTH + 1)), /500 characters/);
});

test('normalizes supported and unsupported API responses without inventing answer text', () => {
  assert.deepEqual(normalizeAskMatchResponse({ supported: true, answer: ' Verified score. ' }), {
    supported: true, answer: 'Verified score.'
  });
  assert.deepEqual(normalizeAskMatchResponse({ supported: false, answer: 'Unsupported from match data.' }), {
    supported: false, answer: 'Unsupported from match data.'
  });
  assert.equal(normalizeAskMatchResponse({ supported: true, answer: '' }), null);
  assert.equal(normalizeAskMatchResponse({ answer: 'No support flag.' }), null);
});

test('maps expected HTTP errors to safe, helpful messages', () => {
  assert.match(askMatchErrorMessage({ response: { status: 400 } }), /check your question/);
  assert.match(askMatchErrorMessage({ response: { status: 401 } }), /session has expired/);
  assert.match(askMatchErrorMessage({ response: { status: 404 } }), /match is not available/);
  assert.match(askMatchErrorMessage({ response: { status: 502 } }), /temporarily unavailable/);
  assert.match(askMatchErrorMessage({ response: { status: 504 } }), /too long to respond/);
});

test('shows Retry-After duration for a 429 response', () => {
  assert.match(askMatchErrorMessage({ response: { status: 429, headers: { 'retry-after': '17' } } }), /17 seconds/);
  assert.match(askMatchErrorMessage({ response: { status: 429 } }), /try again shortly/);
});

test('uses a safe network message and never displays raw response details', () => {
  assert.match(askMatchErrorMessage(new Error('private stack and provider response')), /Check your connection/);
  assert.doesNotMatch(askMatchErrorMessage({ response: { status: 502, data: { error: 'secret provider failure' } } }), /secret provider failure/);
});
