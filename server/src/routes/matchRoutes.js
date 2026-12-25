import { Router } from 'express';
import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { MatchCounter } from '../models/MatchCounter.js';
import { getScore } from '../services/scoreService.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
const router=Router();
export function makeMatchRoutes({models={Match,Ball,MatchCounter},engine=null}={}){
 const routes=Router();
 routes.get('/',async(req,res,next)=>{try{const matches=await models.Match.find().sort({createdAt:1}).lean();const result=await Promise.all(matches.map(async m=>({id:m.matchId,teamA:m.teamA,teamB:m.teamB,status:m.status,format:m.format,score:await getScore(models,m.matchId)})));res.json({matches:result});}catch(e){next(e);}});
 routes.get('/:id/balls',async(req,res,next)=>{try{const since=Number(req.query.since??0);if(!Number.isSafeInteger(since)||since<0)return res.status(400).json({error:'since must be a non-negative integer.'});const match=await models.Match.exists({matchId:req.params.id});if(!match)return res.status(404).json({error:'Match not found.'});const balls=await models.Ball.find({matchId:req.params.id,seq:{$gt:since}}).sort({seq:1}).lean();res.json({balls});}catch(e){next(e);}});
 routes.post('/:id/simulate',requireAuth,requireRole('admin'),async(req,res,next)=>{try{if(req.params.id!=='demo')return res.status(404).json({error:'Match not found.'});const event=await engine.deliver();res.status(201).json(event);}catch(e){next(e);}});
 return routes;
}
export default makeMatchRoutes();
