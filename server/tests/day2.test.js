import { describe, it, expect, vi } from 'vitest';
import { createMatchEngine } from '../src/services/matchEngine.js';
import { getScore } from '../src/services/scoreService.js';
import { attachWebSocketHub } from '../src/realtime/websocketHub.js';
import { createServer } from 'node:http';
import WebSocket from 'ws';
import { once } from 'node:events';
function fakeModels(initial = []) {
  const state = { balls:[...initial], seq:initial.reduce((n,b)=>Math.max(n,b.seq),0), match:{matchId:'demo',innings:1,save:async function(){}} };
  return { state,
    Match:{findOne:()=>Object.assign(Promise.resolve(state.match),{lean:async()=>state.match}),find:()=>({sort:()=>({lean:async()=>state.balls.filter(b=>b.innings===state.match.innings)})}),exists:async()=>true},
    MatchCounter:{findOneAndUpdate:async()=>({seq:++state.seq})},
    Ball:{create:async b=>{state.balls.push(b);return b},find:f=>({sort:()=>({lean:async()=>state.balls.filter(b=>b.matchId===f.matchId&&(!f.innings||b.innings===f.innings)&&(!f.seq||b.seq>f.seq.$gt)).sort((a,b)=>a.seq-b.seq)})})}
  };
}
const ball=(seq,legal=true,totalRuns=1,extraType=null)=>({matchId:'demo',innings:1,seq,over:Math.floor((seq-1)/6),ball:(seq-1)%6+1,batter:'Batter',bowler:'Bowler',batterRuns:totalRuns,extras:0,extraType,totalRuns,legal,wicket:false,createdAt:new Date().toISOString()});
async function openServer(options){const server=createServer(),hub=attachWebSocketHub(server,options);server.listen(0);await once(server,'listening');return{server,hub,url:`ws://127.0.0.1:${server.address().port}/ws?matchId=demo`};}
async function closeServer(server,hub,...sockets){for(const ws of sockets)if(ws.readyState<2)ws.close();await hub.close();await new Promise(resolve=>server.close(resolve));}
describe('Day 2 live engine',()=>{
 it('scores legal and illegal deliveries correctly',async()=>{const m=fakeModels([ball(1,true,4),ball(2,false,1,'wide'),ball(3,true,2)]);expect(await getScore(m,'demo')).toMatchObject({runs:7,wickets:0,legalBalls:2,overs:'0.2',runRate:'21.00'});});
 it('assigns increasing sequence and does not count a wide toward the over',async()=>{const m=fakeModels(),published=[],engine=createMatchEngine({models:m,publish:(id,e)=>published.push(e),random:()=>0});const a=await engine.deliver(),b=await engine.deliver(),c=await engine.deliver(),d=await engine.deliver();expect([a.seq,b.seq,c.seq,d.seq]).toEqual([1,2,3,4]);expect(d.ball.extraType).toBe('wide');expect(d.score.legalBalls).toBe(3);expect(d.ball.over).toBe(0);expect(published).toHaveLength(4);});
 it('counts no-balls as illegal and wicket balls in the score',async()=>{const m=fakeModels(),engine=createMatchEngine({models:m,random:()=>0});let last;for(let i=0;i<8;i++)last=await engine.deliver();expect(m.state.balls[6].extraType).toBe('no-ball');expect(m.state.balls[6].legal).toBe(false);expect(last.ball.wicket).toBe(true);expect(last.score).toMatchObject({wickets:1,legalBalls:6,overs:'1.0'});});
 it('keeps generating deliveries on a repeating timer',async()=>{const m=fakeModels(),engine=createMatchEngine({models:m,random:()=>0,intervalMs:15});engine.start();await new Promise(resolve=>setTimeout(resolve,75));await engine.stop();expect(m.state.balls.length).toBeGreaterThanOrEqual(3);});
 it('buffers a ball published during replay and sends it once in sequence order',async()=>{let finishLoad;const {server,hub,url}=await openServer({loadAfter:(_id,since)=>since>0?Promise.resolve([]):new Promise(resolve=>{finishLoad=resolve;})});const ws=new WebSocket(`${url}&since=0`),events=[];ws.on('message',d=>events.push(JSON.parse(d)));await once(ws,'open');await vi.waitFor(()=>expect(finishLoad).toBeTypeOf('function'));hub.publish('demo',{type:'ball',seq:2,ball:ball(2),score:{runs:2}});finishLoad([{type:'ball',seq:1,ball:ball(1),score:{runs:1}}]);await vi.waitFor(()=>expect(events.map(e=>e.seq)).toEqual([1,2]));expect(events.every(e=>e.type==='ball'&&Number.isInteger(e.seq)&&e.ball&&e.score)).toBe(true);await closeServer(server,hub,ws);});
 it('broadcasts each newly published ball to multiple connected clients',async()=>{const {server,hub,url}=await openServer({loadAfter:async()=>[]});const a=new WebSocket(`${url}&since=0`),b=new WebSocket(`${url}&since=0`),gotA=[],gotB=[];a.on('message',d=>gotA.push(JSON.parse(d)));b.on('message',d=>gotB.push(JSON.parse(d)));await Promise.all([once(a,'open'),once(b,'open')]);await vi.waitFor(()=>expect(hub.clientCount('demo')).toBe(2));const event={type:'ball',seq:1,ball:ball(1),score:{runs:1}};hub.publish('demo',event);await vi.waitFor(()=>{expect(gotA).toEqual([event]);expect(gotB).toEqual([event]);});await closeServer(server,hub,a,b);});
 it('replays every missed persisted delivery after reconnect in ascending order',async()=>{const persisted=[ball(1),ball(2),ball(3),ball(4)],{server,hub,url}=await openServer({loadAfter:async(_id,since)=>persisted.filter(b=>b.seq>since).map(b=>({type:'ball',seq:b.seq,ball:b,score:{runs:b.seq}}))});const ws=new WebSocket(`${url}&since=1`),events=[];ws.on('message',d=>events.push(JSON.parse(d)));await once(ws,'open');await vi.waitFor(()=>expect(events.map(e=>e.seq)).toEqual([2,3,4]));await closeServer(server,hub,ws);});
 it.each(['-1','1.5','abc','9007199254740992'] )('rejects invalid since=%s with policy close',async since=>{const {server,hub,url}=await openServer({loadAfter:async()=>[]});const ws=new WebSocket(`${url}&since=${since}`);const [code]=await once(ws,'close');expect(code).toBe(1008);await closeServer(server,hub,ws);});
});
