import helmet from 'helmet';
import express from 'express'; import cors from 'cors';
import { getAllowedOrigins } from './config/allowedOrigins.js';
import authRoutes from './routes/authRoutes.js'; import {makeMatchRoutes} from './routes/matchRoutes.js'; import {makeLeaderboardRoutes} from './routes/leaderboardRoutes.js';
import {requireAuth,requireRole} from './middleware/auth.js';
export function createApp({matchRoutes,leaderboardRoutes,httpWork}={}){
 const app=express();app.disable('x-powered-by');app.use(helmet({contentSecurityPolicy:false}));const origins=[...getAllowedOrigins()];
 if(httpWork)app.use(httpWork.admit);
 app.use(cors({origin:origins,credentials:true}));app.use(express.json({limit:'20kb'}));
 app.get('/api/health',(req,res)=>res.json({status:'ok'}));app.use('/api/auth',authRoutes);app.use('/api/matches',matchRoutes||makeMatchRoutes());app.use('/api/leaderboard',leaderboardRoutes||makeLeaderboardRoutes());
 app.get('/api/auth/me',requireAuth,(req,res)=>res.json({user:req.user.toSafeJSON()}));app.get('/api/admin/check',requireAuth,requireRole('admin'),(req,res)=>res.json({status:'ok'}));
 app.use((req,res)=>res.status(404).json({error:'Route not found.'}));app.use((error,req,res,next)=>{
  if(error?.type==='entity.parse.failed')return res.status(400).json({error:'Invalid JSON request body.'});
  if(error?.type==='entity.too.large')return res.status(413).json({error:'Request body is too large.'});
  console.error(error);res.status(500).json({error:'Internal server error.'});
 });if(httpWork)httpWork.instrument(app);return app;
}
