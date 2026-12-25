import { describe, it, expect } from 'vitest';
import request from 'supertest';
import { makeMatchRoutes } from '../src/routes/matchRoutes.js';
import { createApp } from '../src/app.js';
const fake={Match:{find:()=>({sort:()=>({lean:async()=>[]})}),exists:async()=>true},Ball:{find:filter=>({sort:()=>({lean:async()=>[{seq:filter.seq.$gt+1}]})}),create:async()=>({})},MatchCounter:{}};
describe('balls history route',()=>{const app=createApp({matchRoutes:makeMatchRoutes({models:fake})});it('returns balls strictly after since',async()=>{const r=await request(app).get('/api/matches/demo/balls?since=8');expect(r.status).toBe(200);expect(r.body.balls).toEqual([{seq:9}]);});it('rejects invalid since',async()=>{const r=await request(app).get('/api/matches/demo/balls?since=-1');expect(r.status).toBe(400);});});
