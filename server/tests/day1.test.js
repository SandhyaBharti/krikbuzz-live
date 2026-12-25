import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
vi.mock('../src/models/User.js', () => ({ User: { exists: vi.fn() } }));
vi.mock('../src/models/Match.js', () => ({ Match: { find: vi.fn() } }));
import { User } from '../src/models/User.js';
import { Match } from '../src/models/Match.js';
import { requireRole } from '../src/middleware/auth.js';
import { createApp } from '../src/app.js';
const app = createApp();
function response(){return {statusCode:200,status(n){this.statusCode=n;return this},json(body){this.body=body;return this}}}
beforeEach(() => { vi.clearAllMocks(); process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-jwt'; });
describe('Day 1 API', () => {
  it('returns the exact health contract', async () => { const r = await request(app).get('/api/health'); expect(r.status).toBe(200); expect(r.body).toEqual({status:'ok'}); });
  it('rejects invalid signup input before touching the database', async () => { const r = await request(app).post('/api/auth/signup').send({email:'bad',password:'x',name:'A',role:'admin'}); expect(r.status).toBe(400); expect(User.exists).not.toHaveBeenCalled(); });
  it('rejects duplicate signup email', async () => { User.exists.mockResolvedValue(true); const r = await request(app).post('/api/auth/signup').send({email:'fan@example.com',password:'safe-password-123',name:'Fan User',role:'admin'}); expect(r.status).toBe(409); });
  it('requires a bearer token on protected routes', async () => { const r = await request(app).get('/api/auth/me'); expect(r.status).toBe(401); });
  it('denies fan role on admin routes and allows admin role', () => { const next=vi.fn(); const res=response(); requireRole('admin')({user:{role:'fan'}},res,next); expect(res.statusCode).toBe(403); expect(next).not.toHaveBeenCalled(); const adminNext=vi.fn(); requireRole('admin')({user:{role:'admin'}},response(),adminNext); expect(adminNext).toHaveBeenCalledOnce(); });
  it('lists the seeded demo match from Mongo-backed model data', async () => { Match.find.mockReturnValue({sort:()=>({lean:async()=>[{matchId:'demo',teamA:'Mumbai',teamB:'Chennai',status:'live',format:'T20'}]})}); const r=await request(app).get('/api/matches'); expect(r.status).toBe(200); expect(r.body.matches[0]).toEqual({id:'demo',teamA:'Mumbai',teamB:'Chennai',status:'live',format:'T20'}); });
});
