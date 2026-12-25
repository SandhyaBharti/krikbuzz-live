# Krikbuzz Live

A mobile-first cricket match centre. Day 1 foundation and Day 2 live scoring are implemented using React/Vite/Tailwind, Express, MongoDB/Mongoose, JWT/bcrypt and a native `ws` endpoint.

See [PLAN.md](PLAN.md) for architecture, data model, replay behavior, risks and phase acceptance criteria. See [AGENTS.md](AGENTS.md) for project working rules.

## Local setup

Requirements: Node.js 20+ and MongoDB Atlas.

1. In Atlas, create a database user/database and allow your development IP.
2. Copy `server/.env.example` to `server/.env`. Set the Atlas `MONGODB_URI`, and a random `JWT_SECRET` of at least 32 characters. To seed the admin, set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` of at least 12 characters. Keep `.env` private.
3. From the root, install dependencies with `npm install`, `npm --prefix server install`, and `npm --prefix client install`.
4. Run `npm run dev`. The API and native WebSocket endpoint use port 4000; the web app uses port 5173.
5. Run backend checks using `npm test`. Build the client using `npm run build`.

## Day 2 live flow

The server seeds match `demo`, then writes a simulated delivery every two seconds after the prior delivery finishes. Each delivery receives its sequence through an atomic MongoDB counter, is persisted, and only then is published to connected WebSocket clients. Overs count legal deliveries only; wides and no-balls add their extras but do not increment the legal-ball count. The score is derived from the current innings' stored deliveries.

- `GET /api/matches` includes the current score.
- `GET /api/matches/:id/balls?since=<seq>` returns stored balls with greater sequence numbers in ascending order.
- `POST /api/matches/:id/simulate` is admin protected and manually delivers one ball.
- Native WebSocket: `/ws?matchId=demo&since=<seq>`. Each ball event has `type`, increasing `seq`, `ball`, and `score`.

On connection the WebSocket server registers the client in replay-buffer mode before querying stored history. It sends replay in order, drains buffered live events above the replay high-water sequence, deduplicates by sequence, then switches the client to live mode. This closes the replay/subscription gap in the single-process hub.

The current tests use an injected in-memory model adapter for business logic and raw WebSocket integration, so they do not require Atlas credentials. A real Atlas startup and DB-backed signup/live run still require your private connection string in `server/.env`.
