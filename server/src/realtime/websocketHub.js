import {WebSocketServer} from 'ws';
export function attachWebSocketHub(server,{loadAfter,getScore=async()=>null}={}){
 const wss=new WebSocketServer({noServer:true}),clients=new Map();
 server.on('upgrade',(req,socket,head)=>{const url=new URL(req.url,'http://localhost');if(url.pathname!=='/ws')return socket.destroy();wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));});
 wss.on('connection',(ws,req)=>{
  const url=new URL(req.url,'http://localhost'),matchId=url.searchParams.get('matchId')||'demo',since=Math.max(0,Number(url.searchParams.get('since'))||0);
  const subscriber={ws,replaying:true,buffer:[],lastSeq:since};
  if(!clients.has(matchId))clients.set(matchId,new Set());clients.get(matchId).add(subscriber);
  ws.on('close',()=>clients.get(matchId)?.delete(subscriber));
  (async()=>{try{
   const replay=await loadAfter(matchId,since);
   let highWater=since;
   for(const event of replay){if(event.seq<=subscriber.lastSeq)continue;if(ws.readyState!==1)return;ws.send(JSON.stringify(event));subscriber.lastSeq=event.seq;highWater=Math.max(highWater,event.seq);}
   const queued=subscriber.buffer.sort((a,b)=>a.seq-b.seq);subscriber.buffer=[];
   for(const event of queued){if(event.seq<=Math.max(highWater,subscriber.lastSeq))continue;if(ws.readyState!==1)return;ws.send(JSON.stringify(event));subscriber.lastSeq=event.seq;}
   subscriber.replaying=false;
  }catch(error){ws.close(1011,'Replay unavailable');console.error('WebSocket replay failed:',error.message);}})();
 });
 function publish(matchId,event){for(const subscriber of clients.get(matchId)||[]){if(subscriber.ws.readyState!==1)continue;if(event.seq<=subscriber.lastSeq)continue;if(subscriber.replaying)subscriber.buffer.push(event);else{subscriber.ws.send(JSON.stringify(event));subscriber.lastSeq=event.seq;}}}
 async function close(){for(const set of clients.values())for(const sub of set)sub.ws.close();await new Promise(resolve=>wss.close(()=>resolve()));}
 return {wss,publish,close,clientCount:id=>clients.get(id)?.size||0};
}
