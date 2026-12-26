import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';

import { User } from '../src/models/User.js';
import { requireAuth } from '../src/middleware/auth.js';

const SECRET = 'test-secret-that-is-long-enough-for-jwt';

function makeRequest(token) {
  return {
    get: vi.fn((header) =>
      header === 'authorization' && token ? `Bearer ${token}` : ''
    )
  };
}

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

function makeToken(options = {}) {
  return jwt.sign({}, SECRET, {
    subject: 'user-123',
    expiresIn: '1h',
    issuer: 'krikbuzz-live',
    audience: 'krikbuzz-client',
    algorithm: 'HS256',
    ...options
  });
}

describe('JWT authentication middleware', () => {
  let findByIdSpy;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.JWT_SECRET = SECRET;

    findByIdSpy = vi.spyOn(User, 'findById').mockResolvedValue({
      id: 'user-123',
      role: 'fan'
    });
  });

  afterEach(() => {
    findByIdSpy.mockRestore();
  });

  it('accepts a valid HS256 token with the expected issuer and audience', async () => {
    const req = makeRequest(makeToken());
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(findByIdSpy).toHaveBeenCalledWith('user-123');
    expect(req.user.role).toBe('fan');
    expect(next).toHaveBeenCalledOnce();
    expect(res.statusCode).toBe(200);
  });

  it('rejects an expired token', async () => {
    const req = makeRequest(makeToken({ expiresIn: -1 }));
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(next).not.toHaveBeenCalled();
    expect(findByIdSpy).not.toHaveBeenCalled();
  });

  it('rejects a token with the wrong issuer', async () => {
    const req = makeRequest(makeToken({ issuer: 'untrusted-issuer' }));
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a token with the wrong audience', async () => {
    const req = makeRequest(makeToken({ audience: 'another-client' }));
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a token signed with an unsupported algorithm', async () => {
    const req = makeRequest(makeToken({ algorithm: 'HS384' }));
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects authentication when JWT_SECRET is missing', async () => {
    delete process.env.JWT_SECRET;

    const req = makeRequest(makeToken());
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects authentication when JWT_SECRET is too short', async () => {
    process.env.JWT_SECRET = 'short';

    const req = makeRequest(makeToken());
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });

  it('rejects a token signed with a different secret', async () => {
    const wrongSecretToken = jwt.sign({}, 'a-different-secret-that-is-long-enough', {
      subject: 'user-123',
      expiresIn: '1h',
      issuer: 'krikbuzz-live',
      audience: 'krikbuzz-client',
      algorithm: 'HS256'
    });

    const req = makeRequest(wrongSecretToken);
    const res = makeResponse();
    const next = vi.fn();

    await requireAuth(req, res, next);

    expect(res.statusCode).toBe(401);
    expect(findByIdSpy).not.toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});