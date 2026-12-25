import jwt from 'jsonwebtoken';
import { User } from '../models/User.js';
export async function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Authentication required.' });

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }

  if (!payload || typeof payload !== 'object' || typeof payload.sub !== 'string' || !payload.sub) {
    return res.status(401).json({ error: 'Invalid or expired token.' });
  }

  try {
    const user = await User.findById(payload.sub);
    if (!user) return res.status(401).json({ error: 'User account not found.' });
    req.user = user;
    return next();
  } catch (error) {
    return next(error);
  }
}
export function requireRole(...roles) {
  return (req, res, next) => req.user && roles.includes(req.user.role)
    ? next() : res.status(req.user ? 403 : 401).json({ error: 'You do not have permission to do that.' });
}
