const localDefaults = {
  apiUrl: 'http://localhost:4000/api',
  wsUrl: 'ws://localhost:4000/ws'
};

function configuredUrl(value, name, protocol, production) {
  if (typeof value !== 'string' || !value.trim()) {
    if (production) throw new Error(name + ' is required for production.');
    return null;
  }
  let url;
  try { url = new URL(value.trim()); }
  catch { throw new Error(name + ' must be an absolute URL.'); }
  const protocols = production ? [protocol + 's:'] : [protocol + ':', protocol + 's:'];
  if (!protocols.includes(url.protocol)) throw new Error(name + ' has an unsupported protocol.');
  const host = url.hostname.toLowerCase();
  if (production && (host === 'localhost' || host.endsWith('.localhost') ||
    host === '[::1]' || host === '0.0.0.0' || host.startsWith('127.'))) {
    throw new Error(name + ' must point to the deployed backend in production.');
  }
  return value.trim();
}

export function resolveDeploymentUrls(env, production = false) {
  return {
    apiUrl: configuredUrl(env.VITE_API_URL, 'VITE_API_URL', 'http', production) || localDefaults.apiUrl,
    wsUrl: configuredUrl(env.VITE_WS_URL, 'VITE_WS_URL', 'ws', production) || localDefaults.wsUrl
  };
}
