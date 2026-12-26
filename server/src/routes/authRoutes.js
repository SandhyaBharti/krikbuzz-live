import { Router } from 'express';
import { login, signup } from '../controllers/authController.js';
import { loginLimiter, signupLimiter } from '../middleware/authRateLimit.js';

const router = Router();

router.post('/signup', signupLimiter, signup);
router.post('/login', loginLimiter, login);

export default router;
