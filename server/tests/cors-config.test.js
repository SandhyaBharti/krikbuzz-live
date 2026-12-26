import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';

const originalClientOrigin = process.env.CLIENT_ORIGIN;

describe('CORS configuration', () => {
  let app;

  beforeEach(() => {
    process.env.CLIENT_ORIGIN = 'https://frontend-one.example,https://frontend-two.example';
    app = createApp();
  });

  afterEach(() => {
    if (originalClientOrigin === undefined) {
      delete process.env.CLIENT_ORIGIN;
    } else {
      process.env.CLIENT_ORIGIN = originalClientOrigin;
    }
  });

  it('allows the first configured origin', async () => {
    const response = await request(app)
      .get('/api/health')
      .set('Origin', 'https://frontend-one.example');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin'])
      .toBe('https://frontend-one.example');
  });

  it('allows the second configured origin', async () => {
    const response = await request(app)
      .get('/api/health')
      .set('Origin', 'https://frontend-two.example');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin'])
      .toBe('https://frontend-two.example');
  });

  it('does not send CORS headers when Origin is missing', async () => {
    const response = await request(app).get('/api/health');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('does not allow an unconfigured origin', async () => {
    const response = await request(app)
      .get('/api/health')
      .set('Origin', 'https://unapproved.example');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
});
