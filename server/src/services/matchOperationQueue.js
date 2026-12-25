/** Serialize writes that affect prediction eligibility for each match in this process. */
export function createMatchOperationQueue() {
  const matches = new Map();

  function run(matchId, operation) {
    if (typeof matchId !== 'string' || matchId.length === 0) {
      return Promise.reject(new TypeError('matchId must be a non-empty string.'));
    }
    if (typeof operation !== 'function') {
      return Promise.reject(new TypeError('operation must be a function.'));
    }

    let entry = matches.get(matchId);
    if (!entry) {
      entry = { tail: Promise.resolve(), pending: 0 };
      matches.set(matchId, entry);
    }

    entry.pending += 1;
    const result = entry.tail.then(operation);
    // Keep the queue moving after a failed operation while returning the
    // original rejection to its caller.
    entry.tail = result.catch(() => {});

    return result.finally(() => {
      entry.pending -= 1;
      if (entry.pending === 0 && matches.get(matchId) === entry) {
        matches.delete(matchId);
      }
    });
  }

  return {
    run,
    pendingFor(matchId) { return matches.get(matchId)?.pending ?? 0; },
    get size() { return matches.size; }
  };
}

export const matchOperationQueue = createMatchOperationQueue();
