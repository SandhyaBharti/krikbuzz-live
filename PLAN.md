# Krikbuzz Live implementation plan

## Architecture

A small monorepo keeps the frontend and backend separate while allowing one local command to run both. Express owns REST and the native `ws` upgrade endpoint. MongoDB Atlas is the persistent source of truth. The demo simulator writes a delivery before emitting it. The first deployment can use one Node service and one Mongo cluster; do not claim horizontal scale without implementing and measuring it.

```text
React/Vite (mobile client)
  | REST: Axios + Bearer JWT
  | Native WebSocket: /ws?matchId=demo&since=<seq>
  v
Express API + ws hub
  | routes -> controllers -> services -> Mongoose models
  | simulator -> persist -> publish
  | async Gemini commentary/moderation/Q&A services
  v
MongoDB Atlas
```

Use Socket.IO only if needed for an additional channel. The mandated `/ws` is a native WebSocket contract and must be independently tested.

## Folder structure

```text
krikbuzz-live/
  AGENTS.md
  PLAN.md
  README.md
  .gitignore
  client/
    src/
      api/ components/ pages/ hooks/ context/ styles/
      App.jsx main.jsx
  server/
    src/
      config/ models/ routes/ controllers/ services/ middleware/ utils/
      app.js index.js
    tests/
    .env.example
```

## MongoDB data model

- `User`: normalized unique email, password hash, display name, role (`fan` or `admin`), timestamps. Never return the hash.
- `Match`: stable string `matchId` (unique; seed `demo`), team names, status, innings and metadata.
- `Ball`: `matchId`, innings, globally increasing integer `seq` per match, over index, batter, bowler, batter runs, extras and extra type, total runs, wicket details, `legal` boolean, created timestamp, optional commentary. Unique index `(matchId, seq)`; query index `(matchId, seq)`.
- `Prediction`: user ref, match id, innings, over, bucket, points, timestamps. Unique index `(userId, matchId, innings, over)`.
- `ChatMessage`: match id, user ref, safe display name, text, moderation status, timestamp. Index `(matchId, createdAt)`.

Sequence allocation must be atomic across server processes (e.g. an atomic counter document per match). Never use process memory as the persistent sequence source. Score totals are derived from stored balls or maintained transactionally with a verified reconciliation path. Overs count legal deliveries only; wides and no-balls are illegal.

## HTTP contract

- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup` body `{email,password,name}` -> `{ "token":"...", "user":{...} }`
- `POST /api/auth/login` body `{email,password}` -> same shape
- `GET /api/matches` -> list including `demo`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ "balls":[...] }`, ascending seq, strictly after `since`
- `POST /api/matches/:id/predictions` body `{innings,over,bucket}` where bucket is `0-5`, `6-10`, or `11+`; authenticated fan
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` body `{text}`; authenticated fan; HTTP 422 for blocked abuse, 429 for rate limit
- `POST /api/matches/:id/ask` body `{question}` -> `{ "answer":"..." }`
- `POST /api/matches/:id/simulate` -> admin only

All protected routes require `Authorization: Bearer <token>`. Signup must not accept a caller-selected admin role. Configure the initial admin through server environment or a documented seed process.

## WebSocket event and replay contract

Connect to `/ws?matchId=demo&since=0`. Ball event:

```json
{"type":"ball","seq":1,"ball":{"innings":1,"over":0,"ball":1,"totalRuns":4,"legal":true},"score":{"runs":4,"wickets":0,"overs":"0.1","runRate":"24.00"}}
```

Replay and live subscription must be gap-free: serialize the handoff per match so a delivery cannot be committed between replay query and subscription without being sent. A robust approach is to register in a buffering state, read persisted balls after `since`, send the replay in sequence, then drain buffered events with `seq` above the replay high-water mark, deduplicating by seq before switching to live mode. Integration tests must race an insert against connection establishment and assert ordered, gap-free delivery.

## Risk notes

- MongoDB cannot provide a simple per-match sequence with an ordinary auto-increment. Use an atomic counter document and handle write conflicts/retries.
- A replay/live race can lose or duplicate balls unless subscription handoff is explicit and tested.
- Commentary, moderation, and Gemini Q&A have latency, quota, and outage risks. Do not put commentary on the score broadcast critical path. Fail closed for clearly abusive content when moderation is unavailable using a documented fallback; never misrepresent fallback as Gemini.
- A single process and database are not proof of 100,000-fan scale. Measure 50 clients honestly; document likely bottlenecks.
- Vercel static frontend plus a Render-like long-running Node host is compatible with WebSockets; verify the chosen host supports upgrades and configure CORS/origins.

## Four-day phased implementation

### Day 1 — Foundation and auth
Set up React/Vite/Tailwind/Router/Axios; Express/Mongoose config; health; User and Match models; demo seed; signup/login; JWT and fan/admin middleware; basic responsive match page. Test signup, login, validation, protected route, fan rejection from admin route, and health exact response. Stop before simulator.

### Day 2 — Live engine and WebSocket
Implement Ball and atomic sequence model; auto simulator at least every 3 seconds; extras/legal ball calculation; score and run rate; balls-since route; native `/ws` replay and live. Test legal/illegal overs, score fixtures, increasing seq, replay ordering, replay/live race, and multiple sockets. Stop before prediction/AI.

### Day 3 — Predictions, chat, AI
Implement prediction uniqueness/lock/scoring/leaderboard; chat persistence/rate limit/moderation; asynchronous grounded commentary; Ask the Match backed by DB facts; UI integration. Test duplicate/late prediction and adjacent scoring, rate limit and moderation 422, Gemini failure fallback, commentary non-blocking, and Q&A refusal for unsupported facts.

### Day 4 — Review, deploy, viva
Review every mandatory criterion; run full API and WebSocket suite; test responsive layout and 50-client scenario if time permits; fix actual issues; deploy only after local checks; document measured deployment and known limits. Prepare walkthrough answers for replay, grounded AI, auth roles, legal deliveries, and scaling. No unverified claims.

## Phase completion report format
For each phase report: files changed, commands run, actual test results, how to verify manually, limitations, and 3-5 viva prompts. Do not begin the next phase until the current phase checks pass or a blocker is clearly recorded.
