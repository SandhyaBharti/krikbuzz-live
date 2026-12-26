export const CHAT_MAX_LENGTH = 500;

export function isCurrentChatRequest(requestId, currentRequestId, cancelled = false) {
  return !cancelled && requestId === currentRequestId;
}

export function normalizeChatMessage(message) {
  if (!message || typeof message !== 'object' || typeof message.id !== 'string' ||
      typeof message.matchId !== 'string' || typeof message.text !== 'string' ||
      typeof message.createdAt !== 'string') return null;
  return {
    id: message.id,
    matchId: message.matchId,
    user: {
      id: typeof message.user?.id === 'string' ? message.user.id : '',
      name: typeof message.user?.name === 'string' && message.user.name.trim()
        ? message.user.name.trim()
        : 'Fan'
    },
    text: message.text,
    createdAt: message.createdAt
  };
}

export function mergeChatMessages(current, incoming, matchId) {
  const byId = new Map();
  for (const candidate of [...(current || []), ...(Array.isArray(incoming) ? incoming : [incoming])]) {
    const message = normalizeChatMessage(candidate);
    if (message && message.matchId === matchId) byId.set(message.id, message);
  }
  return [...byId.values()].sort((a, b) => {
    const timeOrder = Date.parse(a.createdAt) - Date.parse(b.createdAt);
    return (Number.isNaN(timeOrder) ? 0 : timeOrder) || a.id.localeCompare(b.id);
  });
}

// The anchor contains IDs from the last successfully loaded newest page.
// Walk backward on reconnect until that page overlaps or history ends.
export async function loadChatCatchUp(fetchPage, anchorIds = null, isCurrent = () => true) {
  const anchors = new Set(anchorIds ?? []);
  const seenCursors = new Set();
  const messages = [];
  let cursor = null;
  let newestPage;
  do {
    if (!isCurrent()) return null;
    const page = await fetchPage(cursor);
    if (!isCurrent()) return null;
    if (!Array.isArray(page?.messages)) throw new Error('Invalid chat history');
    if (!newestPage) newestPage = page;
    messages.push(...page.messages);
    if (anchorIds === null) break;
    if (page.messages.some(message => anchors.has(message?.id))) break;
    cursor = page.nextCursor ?? null;
    if (cursor !== null) {
      if (typeof cursor !== 'string' || !cursor || seenCursors.has(cursor)) throw new Error('Invalid chat cursor');
      seenCursors.add(cursor);
    }
  } while (cursor !== null);
  return { messages, newestPage };
}

function retryAfterSeconds(error) {
  const headers = error?.response?.headers;
  const raw = typeof headers?.get === 'function'
    ? headers.get('retry-after')
    : headers?.['retry-after'] ?? headers?.['Retry-After'];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

export function chatErrorMessage(error) {
  const status = error?.response?.status;
  if (status === 401) return 'Your session has expired. Log in again to use fan chat.';
  if (status === 422) return 'This message could not be sent. Please revise it and try again.';
  if (status === 429) {
    const seconds = retryAfterSeconds(error);
    return seconds ? `You are sending messages too quickly. Try again in ${seconds} seconds.`
      : 'You are sending messages too quickly. Please try again shortly.';
  }
  if (status === 503) return 'Chat moderation is temporarily unavailable. Your message was not sent.';
  if (status >= 500) return 'Chat is temporarily unavailable. Please try again.';
  if (!error?.response) return 'Could not reach chat. Check your connection and try again.';
  return 'Your message could not be sent. Please try again.';
}

export function validateChatText(text) {
  if (typeof text !== 'string' || !text.trim()) return 'Enter a message before sending.';
  if (text.length > CHAT_MAX_LENGTH) return 'Messages can be up to 500 characters.';
  return '';
}
