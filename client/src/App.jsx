import React,{useEffect,useState} from 'react';
import {BrowserRouter,Link,Route,Routes,useNavigate} from 'react-router-dom';
import {Activity,ArrowRight,LogOut,Radio,Shield,Wifi} from 'lucide-react';
import api from './api/client';
import { resolveDeploymentUrls } from './config/deploymentUrls.js';
import PredictionPanel from './predictions/PredictionPanel';
import AskMatchPanel from './ask/AskMatchPanel';
import FanChatPanel from './chat/FanChatPanel';
function Header({user,onLogout}){return <header className="flex items-center justify-between border-b border-white/10 px-5 py-4 md:px-10"><Link to="/" className="flex items-center gap-2 font-extrabold tracking-tight text-white"><span className="grid h-8 w-8 place-items-center rounded-lg border border-lime-300/40 text-lime-300"><Activity size={18}/></span>krik<span className="-ml-2 text-lime-300">buzz</span><small className="rounded bg-lime-300/10 px-1.5 py-1 font-mono text-[9px] tracking-widest text-lime-300">LIVE</small></Link>{user?<div className="flex items-center gap-3 text-sm text-slate-300"><span>{user.name} <span className="text-lime-300">· {user.role}</span></span><button onClick={onLogout} className="rounded-lg border border-white/10 p-2 hover:border-lime-300/60" aria-label="Log out"><LogOut size={15}/></button></div>:<Link className="text-sm text-slate-300 hover:text-lime-300" to="/login">Log in</Link>}</header>}
function AuthPage({mode,onAuth}){const nav=useNavigate(),[form,setForm]=useState({name:'',email:'',password:''}),[error,setError]=useState(''),[busy,setBusy]=useState(false);const signup=mode==='signup';async function submit(e){e.preventDefault();setError('');setBusy(true);try{const {data}=await api.post(`/auth/${mode}`,signup?form:{email:form.email,password:form.password});localStorage.setItem('krikbuzz-token',data.token);onAuth(data.user);nav('/')}catch(err){setError(err.response?.data?.error||'Could not connect to the API. Check that the server is running.')}finally{setBusy(false)}}return <div className="mx-auto grid min-h-[75vh] max-w-5xl items-center gap-10 px-5 py-10 md:grid-cols-2"><div><p className="font-mono text-xs tracking-[.2em] text-lime-300">YOUR FRONT ROW SEAT</p><h1 className="mt-4 text-4xl font-bold leading-tight md:text-5xl">Every ball.<br/><span className="text-lime-300">Every moment.</span></h1><p className="mt-4 max-w-md text-sm leading-6 text-slate-400">Follow the live match, back your instincts and find your people in the stands.</p><div className="mt-7 flex items-center gap-2 text-xs text-slate-500"><Radio size={14} className="text-lime-300"/> Demo match centre · Mumbai v Chennai</div></div><form onSubmit={submit} className="rounded-2xl border border-white/10 bg-[#0c1b16] p-6 shadow-2xl"><h2 className="text-xl font-semibold">{signup?'Create your fan account':'Welcome back'}</h2><p className="mt-1 text-sm text-slate-400">{signup?'Join the match conversation.':'Sign in to Krikbuzz Live.'}</p>{signup&&<label className="mt-5 block text-xs text-slate-300">Name<input required minLength="2" maxLength="60" value={form.name} onChange={e=>setForm({...form,name:e.target.value})} className="mt-2 w-full rounded-lg border border-white/10 bg-[#071310] px-3 py-3 text-sm outline-none focus:border-lime-300" autoComplete="name"/></label>}<label className="mt-4 block text-xs text-slate-300">Email<input required type="email" value={form.email} onChange={e=>setForm({...form,email:e.target.value})} className="mt-2 w-full rounded-lg border border-white/10 bg-[#071310] px-3 py-3 text-sm outline-none focus:border-lime-300" autoComplete="email"/></label><label className="mt-4 block text-xs text-slate-300">Password<input required type="password" minLength="8" value={form.password} onChange={e=>setForm({...form,password:e.target.value})} className="mt-2 w-full rounded-lg border border-white/10 bg-[#071310] px-3 py-3 text-sm outline-none focus:border-lime-300" autoComplete={signup?'new-password':'current-password'}/></label>{error&&<p role="alert" className="mt-4 rounded-lg border border-rose-400/20 bg-rose-400/10 p-3 text-xs text-rose-200">{error}</p>}<button disabled={busy} className="mt-5 flex w-full items-center justify-center gap-2 rounded-lg bg-lime-300 py-3 text-sm font-semibold text-[#10200e] disabled:opacity-60">{busy?'Please wait…':signup?'Create account':'Log in'} <ArrowRight size={16}/></button><p className="mt-4 text-center text-xs text-slate-400">{signup?'Already a fan?':'New to the match?'} <Link className="text-lime-300" to={signup?'/login':'/signup'}>{signup?'Log in':'Create an account'}</Link></p></form></div>}
function Dashboard({user}){
 const [match,setMatch]=useState(null),[balls,setBalls]=useState([]),[error,setError]=useState(''),[loading,setLoading]=useState(true),[connection,setConnection]=useState('connecting'),[chatEvents,setChatEvents]=useState([]),[chatRefreshKey,setChatRefreshKey]=useState(0);
 const lastSeq=React.useRef(0);
 const activeMatchId=React.useRef('demo');
 activeMatchId.current=match?.id||'demo';
 useEffect(() => {
  let cancelled = false, socket = null, retryTimer = null, attempt = 0;

  function connect(matchId) {
    if (cancelled) return;
    const base = resolveDeploymentUrls(import.meta.env, import.meta.env.PROD).wsUrl;
    const url = new URL(base);
    url.searchParams.set('matchId', matchId);
    url.searchParams.set('since', String(lastSeq.current));
    const currentSocket = new WebSocket(url);
    socket = currentSocket;
    let opened = false, closed = false;
    const isCurrent = () => !cancelled && socket === currentSocket && !closed;

    currentSocket.onopen = () => {
      if (!isCurrent() || opened) return;
      opened = true;
      attempt = 0;
      setConnection('live');
      // The initial history snapshot may predate even the first connection.
      setChatRefreshKey(key => key + 1);
      // Completion may have occurred before this connection opened.
      void api.get('/matches').then(({ data }) => {
        if (!isCurrent() || activeMatchId.current !== matchId) return;
        const fresh = (data.matches || []).find(item => item.id === matchId);
        if (fresh?.status === 'completed') {
          setMatch(old => old?.id === matchId ? { ...old, status: 'completed' } : old);
        }
      }).catch(() => {});
    };
    currentSocket.onmessage = e => {
      if (!isCurrent()) return;
      try {
        const event = JSON.parse(e.data);
        if (event.type === 'chat') {
          if (event.message?.matchId === activeMatchId.current) {
            setChatEvents(old => [...old, event.message].slice(-100));
          }
          return;
        }
        if (event.type === 'match-status') {
          if (event.matchId === activeMatchId.current && event.status === 'completed') {
            setMatch(old => old?.id === event.matchId ? { ...old, status: 'completed' } : old);
          }
          return;
        }
        if (event.type !== 'ball' || event.ball?.matchId !== activeMatchId.current ||
          !Number.isInteger(event.seq) || event.seq <= lastSeq.current) return;
        lastSeq.current = event.seq;
        setBalls(old => [...old, event.ball].slice(-40));
        setMatch(old => old ? { ...old, score: event.score } : old);
      } catch {
        setError('Received an invalid live update.');
      }
    };
    currentSocket.onerror = () => { if (isCurrent()) currentSocket.close(); };
    currentSocket.onclose = () => {
      if (!isCurrent()) return;
      closed = true;
      setConnection('reconnecting');
      const delay = Math.min(1000 * 2 ** attempt, 8000);
      attempt += 1;
      retryTimer = setTimeout(() => connect(matchId), delay);
    };
  }

  async function start() {
    try {
      const { data } = await api.get('/matches');
      const m = (data.matches || []).find(x => x.id === 'demo');
      if (!m) throw new Error('Demo match not found.');
      if (cancelled) return;
      setMatch(m);
      const history = await api.get(`/matches/${encodeURIComponent(m.id)}/balls?since=0`);
      if (cancelled) return;
      const rows = history.data.balls || [];
      lastSeq.current = rows.reduce((n, b) => Math.max(n, b.seq), 0);
      setBalls(rows.slice(-40));
      connect(m.id);
    } catch (e) {
      if (!cancelled) setError(e.response?.data?.error || e.message || 'Could not load the match. Check the API and MongoDB connection.');
    } finally {
      if (!cancelled) setLoading(false);
    }
  }
  void start();
  return () => {
    cancelled = true;
    clearTimeout(retryTimer);
    socket?.close();
  };
 }, []);
 const score=match?.score||{runs:0,wickets:0,overs:'0.0',runRate:'0.00'};
 return <main className="mx-auto max-w-6xl px-5 py-9 md:px-10"><div className="text-xs font-mono tracking-widest text-slate-500">CRICKET / T20 LEAGUE / TODAY</div><div className="mt-5 flex flex-wrap items-end justify-between gap-4"><div><p className="text-xs font-mono tracking-widest text-lime-300">THE MATCH CENTRE</p><h1 className="mt-2 text-3xl font-bold tracking-tight md:text-4xl">Tonight’s <span className="text-lime-300">showdown.</span></h1><p className="mt-2 text-sm text-slate-400">Two sides. One stage. Every ball, as it happens.</p></div><div className="flex items-center gap-2 rounded-full border border-lime-300/20 bg-lime-300/5 px-3 py-2 text-[10px] font-mono tracking-widest text-lime-300"><Wifi size={13}/>{connection==='live'?'LIVE UPDATES':connection==='reconnecting'?'RECONNECTING':'CONNECTING'}</div></div>
 {error&&<div role="alert" className="mt-7 rounded-xl border border-rose-400/20 bg-rose-400/10 p-4 text-sm text-rose-200">{error}</div>}{loading?<div className="mt-8 animate-pulse rounded-2xl border border-white/10 bg-[#0c1b16] p-10 text-sm text-slate-400">Loading live match…</div>:!match?<div className="mt-8 rounded-2xl border border-white/10 bg-[#0c1b16] p-10 text-center text-sm text-slate-400">Demo match is unavailable.</div>:<>
 <section className="mt-8 overflow-hidden rounded-2xl border border-[#2b4235] bg-gradient-to-br from-[#14251c] to-[#0b1813] shadow-xl"><div className="flex items-center justify-between border-b border-white/5 px-5 py-4"><span className="flex items-center gap-2 font-mono text-[10px] tracking-widest text-lime-300"><i className="h-1.5 w-1.5 animate-pulse rounded-full bg-lime-300"/> {match.status?.toUpperCase()} · {match.format||'T20'} DEMO</span><span className="text-[10px] font-mono text-slate-500">INNINGS {score.innings||1}</span></div><div className="grid items-center gap-4 p-5 text-center sm:grid-cols-[1fr_auto_1fr] sm:p-8"><div className="flex items-center justify-center gap-3 sm:justify-start"><span className="grid h-12 w-12 place-items-center rounded-xl border border-blue-400/30 bg-blue-950/60 text-xs font-bold text-blue-200">MI</span><div className="text-left"><b className="block">{match.teamA}</b><small className="text-[10px] text-slate-500">HOME · BATTING</small></div></div><div><div className="text-3xl font-semibold tracking-tight">{score.runs}<span className="ml-1 text-xl text-slate-400">/ {score.wickets}</span></div><p className="mt-2 font-mono text-[10px] text-slate-400">{score.overs} OVERS <span className="px-1 text-slate-600">·</span> CRR {score.runRate}</p></div><div className="flex items-center justify-center gap-3 sm:justify-end"><div className="text-right"><b className="block">{match.teamB}</b><small className="text-[10px] text-slate-500">AWAY · BOWLING</small></div><span className="grid h-12 w-12 place-items-center rounded-xl border border-amber-400/30 bg-amber-950/50 text-xs font-bold text-amber-200">CSK</span></div></div></section>
 <PredictionPanel matchId="demo" user={user} match={match} balls={balls}/>
 <AskMatchPanel key={match.id} matchId={match.id} user={user}/>
 <FanChatPanel key={`chat-${match.id}`} matchId={match.id} user={user} chatEvents={chatEvents} refreshKey={chatRefreshKey}/>
 <section className="mt-5 rounded-2xl border border-white/10 bg-[#0c1b16] p-5"><div className="flex items-center justify-between"><div><p className="font-mono text-[10px] tracking-widest text-slate-500">LIVE COMMENTARY</p><h2 className="mt-1 text-lg font-semibold">Ball by ball</h2></div><span className="rounded bg-lime-300/10 px-2 py-1 font-mono text-[9px] text-lime-300">LAST {balls.length}</span></div><div className="mt-4 divide-y divide-white/5">{balls.length===0?<p className="py-8 text-center text-sm text-slate-500">Waiting for the first delivery…</p>:balls.slice(-12).reverse().map(b=><article key={b.seq} className="flex items-start gap-3 py-3"><span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full font-mono text-[10px] font-semibold ${b.wicket?'bg-rose-400/15 text-rose-300':b.totalRuns>=4?'bg-lime-300 text-[#12200e]':'bg-[#1a2c21] text-lime-200'}`}>{b.wicket?'W':b.totalRuns}</span><div className="min-w-0 flex-1"><div className="text-[10px] font-mono text-slate-400">{b.over}.{b.ball} · {b.batter}{b.extraType&&<span className="ml-2 text-amber-300">{b.extraType.toUpperCase()}</span>}</div><p className="mt-1 text-sm text-slate-200">{b.wicket?'Wicket falls.':b.totalRuns===6?'That’s gone all the way for six!':b.totalRuns===4?'Cracked away to the boundary for four!':`${b.totalRuns} run${b.totalRuns===1?'':'s'} from the delivery.`}</p></div><span className="font-mono text-[9px] text-slate-600">#{b.seq}</span></article>)}</div></section></>}
 </main>
}
function AppInner(){const [user,setUser]=useState(null),[checking,setChecking]=useState(!!localStorage.getItem('krikbuzz-token'));useEffect(()=>{if(!localStorage.getItem('krikbuzz-token'))return;api.get('/auth/me').then(r=>setUser(r.data.user)).catch(()=>localStorage.removeItem('krikbuzz-token')).finally(()=>setChecking(false))},[]);function logout(){localStorage.removeItem('krikbuzz-token');setUser(null)}if(checking)return <div className="grid min-h-screen place-items-center text-sm text-slate-400">Loading your fan profile…</div>;return <><Header user={user} onLogout={logout}/><Routes><Route path="/" element={<Dashboard user={user}/>}/><Route path="/login" element={<AuthPage mode="login" onAuth={setUser}/>}/><Route path="/signup" element={<AuthPage mode="signup" onAuth={setUser}/>}/><Route path="*" element={<Dashboard user={user}/>}/></Routes><footer className="mx-auto flex max-w-6xl justify-between border-t border-white/10 px-5 py-5 font-mono text-[9px] tracking-wide text-slate-500 md:px-10"><span>KRikbuzz LIVE · MADE FOR FANS</span><span>PHASE 2 · LIVE ENGINE</span></footer></>}
export default function App(){return <BrowserRouter><AppInner/></BrowserRouter>}



