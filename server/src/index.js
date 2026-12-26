import 'dotenv/config';
import http from 'node:http';
import {createApp} from './app.js';
import {connectDatabase} from './config/database.js';
import {Match} from './models/Match.js';
import {User} from './models/User.js';
import {Ball} from './models/Ball.js';
import {MatchCounter} from './models/MatchCounter.js';
import {Prediction} from './models/Prediction.js';
import {ChatMessage} from './models/ChatMessage.js';
import {makeMatchRoutes} from './routes/matchRoutes.js';
import {createMatchEngine} from './services/matchEngine.js';
import {getScore} from './services/scoreService.js';
import {attachWebSocketHub} from './realtime/websocketHub.js';
const port=Number(process.env.PORT||4000);
try{
 if(!process.env.JWT_SECRET||process.env.JWT_SECRET.length<32)throw new Error('JWT_SECRET must contain at least 32 characters.');
 await connectDatabase();
 await Match.updateOne({matchId:'demo'},{$setOnInsert:{matchId:'demo',teamA:'Mumbai',teamB:'Chennai',status:'live',format:'T20',innings:1}},{upsert:true});
 if(process.env.ADMIN_EMAIL&&process.env.ADMIN_PASSWORD&&process.env.ADMIN_PASSWORD.length>=12){const email=process.env.ADMIN_EMAIL.toLowerCase().trim();let admin=await User.findOne({email});if(!admin){admin=new User({email,name:'Match Admin',role:'admin'});await admin.setPassword(process.env.ADMIN_PASSWORD);await admin.save();}else if(admin.role!=='admin'){admin.role='admin';await admin.save();}}
 let hub;
 const models = { Match, Ball, MatchCounter, Prediction, User, ChatMessage };
 const engine=createMatchEngine({models,publish:(id,event)=>hub.publish(id,event)});
 const app=createApp({matchRoutes:makeMatchRoutes({models,engine,publishChat:(id,message)=>hub.publishChat(id,message)})});
 const server=http.createServer(app);
 hub=attachWebSocketHub(server,{loadAfter:async(matchId,since)=>{const rows=await Ball.find({matchId,seq:{$gt:since}}).sort({seq:1}).lean();const score=await getScore(models,matchId);return rows.map(ball=>({type:'ball',seq:ball.seq,ball,score}));}});
 engine.start();
 server.listen(port,()=>console.log(`Krikbuzz API and WebSocket listening on http://localhost:${port}`));
}catch(error){console.error(`Startup failed: ${error.message}`);process.exit(1);}
