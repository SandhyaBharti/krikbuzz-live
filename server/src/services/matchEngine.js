import { MatchCounter } from '../models/MatchCounter.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import { getScore } from './scoreService.js';
const outcomes=[
 {batterRuns:0,extras:0,extraType:null,legal:true,wicket:false},
 {batterRuns:1,extras:0,extraType:null,legal:true,wicket:false},
 {batterRuns:4,extras:0,extraType:null,legal:true,wicket:false},
 {batterRuns:0,extras:1,extraType:'wide',legal:false,wicket:false},
 {batterRuns:2,extras:0,extraType:null,legal:true,wicket:false},
 {batterRuns:6,extras:0,extraType:null,legal:true,wicket:false},
 {batterRuns:1,extras:1,extraType:'no-ball',legal:false,wicket:false},
 {batterRuns:0,extras:0,extraType:null,legal:true,wicket:true}
];
const batters=['S. Iyer','R. Sharma','T. Varma'],bowlers=['D. Chahar','M. Pathirana','R. Jadeja'];
export function createMatchEngine({models={Ball,MatchCounter,Match},publish=()=>{},random=Math.random,clock=()=>new Date(),intervalMs=2000}={}){
 let running=false,timer=null,cursor=0,tail=Promise.resolve();
 async function deliver(){
  const match=await models.Match.findOne({matchId:'demo'});
  if(!match) throw new Error('Demo match is missing.');
  let score=await getScore(models,'demo');
  if(score.legalBalls>=120){match.innings=match.innings>=2?1:match.innings+1;await match.save();score=await getScore(models,'demo');}
  const outcome=outcomes[cursor++%outcomes.length];
  const counter=await models.MatchCounter.findOneAndUpdate({matchId:'demo'},{$inc:{seq:1}},{new:true,upsert:true,setDefaultsOnInsert:true});
  const row=await models.Ball.create({matchId:'demo',innings:match.innings,seq:counter.seq,over:Math.floor(score.legalBalls/6),ball:score.legalBalls%6+1,batter:batters[Math.floor(random()*batters.length)],bowler:bowlers[Math.floor(random()*bowlers.length)],...outcome,totalRuns:outcome.batterRuns+outcome.extras,createdAt:clock()});
  const ball=row.toObject?row.toObject():row;
  const nextScore=await getScore(models,'demo');
  const event={type:'ball',seq:ball.seq,ball,score:nextScore};
  publish('demo',event);
  return event;
 }
 function enqueue(){const result=tail.then(deliver);tail=result.catch(e=>console.error('Ball simulator delivery failed:',e.message));return result;}
 function start(){if(running)return;running=true;const tick=async()=>{if(!running)return;await enqueue().catch(()=>{});if(running)timer=setTimeout(tick,intervalMs);};tick();}
 function stop(){running=false;if(timer)clearTimeout(timer);timer=null;}
 return {deliver:enqueue,start,stop,isRunning:()=>running};
}

