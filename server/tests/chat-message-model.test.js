import mongoose from 'mongoose';
import { describe, expect, it } from 'vitest';
import { ChatMessage } from '../src/models/ChatMessage.js';

const makeMessage = (overrides = {}) => new ChatMessage({
  matchId: 'demo',
  userId: new mongoose.Types.ObjectId(),
  text: 'Great shot!',
  ...overrides
});

async function validationError(document) {
  return document.validate().then(() => null, error => error);
}

describe('ChatMessage model', () => {
  it('accepts a valid message and enables Mongoose timestamps', async () => {
    const message = makeMessage();
    await expect(message.validate()).resolves.toBeUndefined();

    expect(message.matchId).toBe('demo');
    expect(message.userId).toBeInstanceOf(mongoose.Types.ObjectId);
    expect(ChatMessage.schema.options.timestamps).toBe(true);
  });

  it('trims match id and message text', async () => {
    const message = makeMessage({ matchId: '  demo  ', text: '  Nice boundary!  ' });
    await message.validate();
    expect(message.matchId).toBe('demo');
    expect(message.text).toBe('Nice boundary!');
  });

  it('requires match id, user id, and text', async () => {
    const error = await validationError(new ChatMessage({}));
    for (const field of ['matchId', 'userId', 'text']) {
      expect(error.errors[field]).toBeDefined();
    }
  });

  it('rejects empty or whitespace-only values after trimming', async () => {
    const emptyMatch = await validationError(makeMessage({ matchId: '   ' }));
    const emptyText = await validationError(makeMessage({ text: '   ' }));
    expect(emptyMatch.errors.matchId).toBeDefined();
    expect(emptyText.errors.text).toBeDefined();
  });

  it('limits message text to 500 characters', async () => {
    const error = await validationError(makeMessage({ text: 'x'.repeat(501) }));
    expect(error.errors.text).toBeDefined();
    await expect(makeMessage({ text: 'x'.repeat(500) }).validate()).resolves.toBeUndefined();
  });

  it('references User and declares an index for match history', () => {
    expect(ChatMessage.schema.path('userId').options.ref).toBe('User');
    const index = ChatMessage.schema.indexes().find(([keys]) =>
      keys.matchId === 1 && keys.createdAt === -1 && keys._id === -1
    );
    expect(index).toBeDefined();
  });
});
