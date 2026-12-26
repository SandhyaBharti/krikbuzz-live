import { rateLimit } from 'express-rate-limit';

export function createAuthRateLimiters() {
  return {
    loginLimiter: rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: 10,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many login attempts. Please try again later.' }
    }),
    signupLimiter: rateLimit({
      windowMs: 60 * 60 * 1000,
      limit: 5,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many signup attempts. Please try again later.' }
    })
  };
}

const { loginLimiter, signupLimiter } = createAuthRateLimiters();

export { loginLimiter, signupLimiter };
