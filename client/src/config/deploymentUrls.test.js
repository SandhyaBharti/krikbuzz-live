import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolveDeploymentUrls } from './deploymentUrls.js';

test('development uses localhost defaults and accepts overrides', () => {
  assert.deepEqual(resolveDeploymentUrls({}), {
    apiUrl: 'http://localhost:4000/api', wsUrl: 'ws://localhost:4000/ws'
  });
  assert.deepEqual(resolveDeploymentUrls({ VITE_API_URL: 'http://localhost:5000/api', VITE_WS_URL: 'ws://localhost:5000/ws' }), {
    apiUrl: 'http://localhost:5000/api', wsUrl: 'ws://localhost:5000/ws'
  });
});

test('production requires deployed HTTPS and WSS endpoints', () => {
  assert.deepEqual(resolveDeploymentUrls({
    VITE_API_URL: 'https://backend.example/api', VITE_WS_URL: 'wss://backend.example/ws'
  }, true), { apiUrl: 'https://backend.example/api', wsUrl: 'wss://backend.example/ws' });
  assert.throws(() => resolveDeploymentUrls({}, true), /VITE_API_URL/);
  assert.throws(() => resolveDeploymentUrls({ VITE_API_URL: 'https://backend.example/api' }, true), /VITE_WS_URL/);
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.throws(() => resolveDeploymentUrls({ VITE_API_URL: 'https://' + host + '/api', VITE_WS_URL: 'wss://backend.example/ws' }, true), /VITE_API_URL/);
    assert.throws(() => resolveDeploymentUrls({ VITE_API_URL: 'https://backend.example/api', VITE_WS_URL: 'wss://' + host + '/ws' }, true), /VITE_WS_URL/);
  }
  assert.throws(() => resolveDeploymentUrls({ VITE_API_URL: 'http://backend.example/api', VITE_WS_URL: 'wss://backend.example/ws' }, true), /VITE_API_URL/);
  assert.throws(() => resolveDeploymentUrls({ VITE_API_URL: 'https://backend.example/api', VITE_WS_URL: 'ws://backend.example/ws' }, true), /VITE_WS_URL/);
});

test('Vercel rewrites client routes to the SPA entry point', async () => {
  const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
  assert.deepEqual(config.rewrites, [{ source: '/(.*)', destination: '/index.html' }]);
});
