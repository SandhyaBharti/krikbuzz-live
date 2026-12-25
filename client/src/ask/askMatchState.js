export const ASK_MATCH_MAX_QUESTION_LENGTH = 500;

export function validateAskQuestion(question) {
  if (typeof question !== 'string' || question.trim().length === 0) {
    return 'Enter a question about this match.';
  }
  if (question.length > ASK_MATCH_MAX_QUESTION_LENGTH) {
    return 'Keep your question to 500 characters or fewer.';
  }
  return '';
}

export function normalizeAskMatchResponse(data) {
  if (typeof data?.supported !== 'boolean' || typeof data?.answer !== 'string' || !data.answer.trim()) {
    return null;
  }
  return { supported: data.supported, answer: data.answer.trim() };
}

function retryAfterSeconds(error) {
  const headers = error?.response?.headers;
  const raw = typeof headers?.get === 'function'
    ? headers.get('retry-after')
    : headers?.['retry-after'] ?? headers?.['Retry-After'];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? Math.ceil(seconds) : null;
}

export function askMatchErrorMessage(error) {
  const status = error?.response?.status;
  if (status === 400) return 'Please check your question and try again.';
  if (status === 401) return 'Your session has expired. Log in again to use Ask the Match.';
  if (status === 404) return 'This match is not available right now.';
  if (status === 429) {
    const seconds = retryAfterSeconds(error);
    return seconds
      ? `You have asked too many questions. Try again in ${seconds} seconds.`
      : 'You have asked too many questions. Please try again shortly.';
  }
  if (status === 502) return 'Ask the Match is temporarily unavailable. Please try again.';
  if (status === 504) return 'Ask the Match took too long to respond. Please try again.';
  if (!error?.response) return 'Could not reach the match service. Check your connection and try again.';
  return 'Your question could not be answered right now. Please try again.';
}
