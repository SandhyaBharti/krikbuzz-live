import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';
const validEmail = value => typeof value === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length <= 254;
function issueToken(user) {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be configured with at least 32 characters.');
  return jwt.sign({}, process.env.JWT_SECRET, { subject: user.id, expiresIn: '7d', issuer: 'krikbuzz-live', audience: 'krikbuzz-client' });
}
export async function signup(req, res, next) {
  try {
    const { email, password, name } = req.body || {};
    if (!validEmail(email) || typeof password !== 'string' || password.length < 8 || password.length > 128 || typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 60)
      return res.status(400).json({ error: 'Provide a valid email, a password of 8–128 characters, and a name of 2–60 characters.' });
    if (await User.exists({ email: email.toLowerCase().trim() })) return res.status(409).json({ error: 'An account with that email already exists.' });
    const user = new User({ email, name: name.trim(), role: 'fan' }); await user.setPassword(password); await user.save();
    return res.status(201).json({ token: issueToken(user), user: user.toSafeJSON() });
  } catch (error) { if (error?.code === 11000) return res.status(409).json({ error: 'An account with that email already exists.' }); next(error); }
}
export async function login(req, res, next) {
  try {
    const { email, password } = req.body || {};
    if (!validEmail(email) || typeof password !== 'string') return res.status(400).json({ error: 'Provide a valid email and password.' });
    const user = await User.findOne({ email: email.toLowerCase().trim() }).select('+passwordHash');
    if (!user || !(await user.verifyPassword(password))) return res.status(401).json({ error: 'Email or password is incorrect.' });
    return res.json({ token: issueToken(user), user: user.toSafeJSON() });
  } catch (error) { next(error); }
}
