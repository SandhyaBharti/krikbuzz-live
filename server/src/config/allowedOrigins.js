const DEFAULT_CLIENT_ORIGIN = 'http://localhost:5173';

export function getAllowedOrigins(configuredOrigins = process.env.CLIENT_ORIGIN) {
  const source = configuredOrigins || DEFAULT_CLIENT_ORIGIN;
  const entries = source.split(',').map(value => value.trim()).filter(Boolean);

  if (entries.length === 0) {
    throw new TypeError('CLIENT_ORIGIN must contain at least one valid origin.');
  }

  const origins = entries.map(value => {
    let url;

    try {
      url = new URL(value);
    } catch {
      throw new TypeError('CLIENT_ORIGIN contains an invalid URL.');
    }

    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash ||
      url.origin === 'null'
    ) {
      throw new TypeError(
        'CLIENT_ORIGIN entries must be HTTP or HTTPS origins without paths, credentials, queries, or fragments.'
      );
    }

    return url.origin;
  });

  return new Set(origins);
}

export function isAllowedOrigin(origin, allowedOrigins) {
  if (typeof origin !== 'string' || !origin) return false;

  try {
    const parsed = new URL(origin);

    if (!['http:', 'https:'].includes(parsed.protocol)) return false;

    return parsed.origin === origin && allowedOrigins.has(parsed.origin);
  } catch {
    return false;
  }
}
