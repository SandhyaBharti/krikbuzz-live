import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Run with: node --test browser-tests/chat-scroll.test.mjs
// Set CHROME_BIN to a local Chromium executable if it is not in a standard location.
const root = fileURLToPath(new URL('../', import.meta.url));
const browser = process.env.CHROME_BIN || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/google-chrome', '/usr/bin/chromium'
].find(existsSync);

async function until(check, label) {
  for (let i = 0; i < 150; i++) {
    try { const value = await check(); if (value) return value; } catch {}
    await delay(100);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function connectPage(port, url) {
  const response = await fetch(`http://127.0.0.1:${port}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  const page = await response.json();
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await until(() => ws.readyState === 1, 'browser connection');
  let id = 0;
  const pending = new Map();
  ws.addEventListener('message', event => {
    const data = JSON.parse(event.data);
    if (!pending.has(data.id)) return;
    const { resolve, reject } = pending.get(data.id);
    pending.delete(data.id);
    if (data.error) reject(new Error(data.error.message)); else resolve(data.result);
  });
  async function evaluate(expression) {
    const result = await new Promise((resolve, reject) => {
      const key = ++id;
      pending.set(key, { resolve, reject });
      ws.send(JSON.stringify({ id: key, method: 'Runtime.evaluate',
        params: { expression, returnByValue: true, awaitPromise: true } }));
    });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
    return result.result.value;
  }
  return { evaluate, close: () => ws.close() };
}

function rows(start, end, matchId = 'demo') {
  return Array.from({ length: end - start }, (_, i) => {
    const n = start + i;
    return { id: `m${n}`, matchId, user: { id: 'fan', name: 'Fan' },
      text: `Message ${n} ` + 'wrapped text '.repeat(((n % 5) + 5) % 5 + 1),
      createdAt: new Date(Date.UTC(2025, 0, 1, 0, 0, n)).toISOString() };
  });
}

test('Fan Chat scroll in headless Chromium', { skip: !browser && 'Set CHROME_BIN to a local Chromium browser' }, async t => {
  const profile = await mkdtemp(join(tmpdir(), 'chat-scroll-'));
  let server, chrome, page;
  try {
    server = await createServer({
      root, configFile: false,
      plugins: [{
        name: 'chat-scroll-fixture', enforce: 'pre',
        resolveId(source, importer) {
          if (source === '../api/client' && importer?.endsWith('/src/chat/FanChatPanel.jsx')) {
            return join(root, 'browser-tests/chat-api.js');
          }
        },
        configureServer(vite) {
          vite.middlewares.use('/__chat_scroll__', async (_req, res) => {
            res.setHeader('Content-Type', 'text/html');
            const html = '<!doctype html><html><body><div id="root"></div><script type="module" src="/browser-tests/chat-scroll.fixture.jsx"></script></body></html>';
            res.end(await vite.transformIndexHtml('/__chat_scroll__', html));
          });
        }
      }, react(), tailwindcss()],
      server: { host: '127.0.0.1', port: 0 }
    });
    await server.listen();
    chrome = spawn(browser, ['--headless=new', '--disable-gpu', '--disable-background-networking',
      '--disable-component-update', '--disable-sync', '--no-first-run',
      '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'],
      { windowsHide: true, stdio: 'ignore' });
    let launchError;
    chrome.on('error', error => { launchError = error; });
    const port = await until(async () => {
      if (launchError) throw launchError;
      return Number((await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]);
    }, 'Chromium startup');
    page = await connectPage(port, `http://127.0.0.1:${server.httpServer.address().port}/__chat_scroll__`);
    const run = page.evaluate;
    const wait = (expression, label) => until(() => run(expression), label);
    const resolve = (index, messages, nextCursor) => run(
      `chatHarness.requests[${index}].resolve(${JSON.stringify({ messages, nextCursor })})`);
    await wait('window.chatHarness?.requests.length === 1', 'initial request');
    await resolve(0, rows(100, 150), 'page-2');
    await wait('document.querySelectorAll("article").length === 50', 'initial messages');
    await run(`window.list = () => document.querySelector('[aria-label="Fan chat messages"]');
      window.probe = () => {
        const box = list().getBoundingClientRect();
        const row = [...list().querySelectorAll('article')].find(el => el.getBoundingClientRect().bottom > box.top + 1);
        return { text: row?.querySelector('p').textContent, offset: row?.getBoundingClientRect().top - box.top, top: list().scrollTop };
      };
      window.older = () => [...document.querySelectorAll('button')].find(b => b.textContent.includes('Load older messages')).click();
      list().scrollTop = 530;`);
    const frame = () => run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const sameAnchor = (before, after) => {
      assert.equal(after.text, before.text);
      assert.ok(Math.abs(after.offset - before.offset) <= 2, `anchor moved ${after.offset - before.offset}px`);
    };
    await frame();
    let before = await run('probe()');
    await run('older()');
    await wait('chatHarness.requests.length === 2', 'older request');
    await resolve(1, rows(50, 100), 'page-3');
    await wait('document.querySelectorAll("article").length === 100', 'older messages');
    await frame();
    await t.test('older page preserves visible message', async () => sameAnchor(before, await run('probe()')));
    before = await run('probe()');
    await run('older()');
    await wait('chatHarness.requests.length === 3', 'second older request');
    const live = rows(150, 151)[0];
    await run(`chatHarness.live(${JSON.stringify(live)}); chatHarness.requests[2].resolve(${JSON.stringify({
      messages: rows(0, 50), nextCursor: 'page-4'
    })});`);
    await wait('document.querySelectorAll("article").length === 151', 'older and live messages');
    await frame();
    await t.test('concurrent live append preserves visible message', async () => sameAnchor(before, await run('probe()')));
    before = await run('probe()');
    await run('older()');
    await wait('chatHarness.requests.length === 4', 'third older request');
    await resolve(3, rows(-50, 0), 'page-5');
    await wait('document.querySelectorAll("article").length === 201', 'third older page');
    await frame();
    await t.test('repeated pagination preserves visible message', async () => sameAnchor(before, await run('probe()')));
    before = await run('probe()');
    await run('older()');
    await wait('chatHarness.requests.length === 5', 'failing older request');
    await frame();
    sameAnchor(before, await run('probe()'));
    await run('chatHarness.requests[4].reject()');
    await wait('!!document.querySelector("[role=alert]")', 'error message');
    await frame();
    sameAnchor(before, await run('probe()'));
    await run('older()');
    await wait('chatHarness.requests.length === 6', 'retry request');
    await resolve(5, rows(-100, -50), null);
    await wait('document.querySelectorAll("article").length === 251', 'retry result');
    await frame();
    await t.test('loading and error states preserve visible message', async () => sameAnchor(before, await run('probe()')));
    await run('chatHarness.switchMatch("other")');
    await wait('chatHarness.requests.length === 7', 'other match request');
    await resolve(6, rows(0, 50, 'other'), null);
    await wait('document.querySelectorAll("article").length === 50', 'other match messages');
    await frame();
    await t.test('switching matches resets scroll', async () => assert.equal(await run('list().scrollTop'), 0));
  } finally {
    page?.close();
    if (chrome) {
      const exited = new Promise(resolve => chrome.once('exit', resolve));
      chrome.kill();
      await Promise.race([exited, delay(3000)]);
    }
    await server?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
