# Krikbuzz Live

Day 1 foundation for a mobile-first cricket match centre. The app uses React + Vite + Tailwind, Express, MongoDB/Mongoose, JWT and bcrypt. See [PLAN.md](PLAN.md) for architecture and phase contracts; [AGENTS.md](AGENTS.md) records the implementation rules.

## Local setup

Requirements: Node.js 20+ and a MongoDB Atlas database.

1. In Atlas, create a database user and database, then allow your development IP in Network Access.
2. Copy `server/.env.example` to `server/.env`. Set `MONGODB_URI` to the Atlas connection string, and set `JWT_SECRET` to a random value with at least 32 characters. Set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` (at least 12 characters) to seed an admin on startup. Keep `.env` private.
3. From the project root run `npm install`, `npm --prefix server install`, and `npm --prefix client install`.
4. Run both apps with `npm run dev`. The API listens on port 4000 and Vite on port 5173.
5. Run backend checks with `npm test`; build the client with `npm run build`.

Signup always creates a fan. Admin status is seeded from the server environment and never accepted from signup input. MongoDB is required for the server to start; the health route returns `{ "status": "ok" }` when the app is running.

## Day 1 routes

- `GET /api/health`
- `POST /api/auth/signup` with `{ "email", "password", "name" }`
- `POST /api/auth/login` with `{ "email", "password" }`
- `GET /api/auth/me` with Bearer JWT
- `GET /api/matches`
- `POST /api/matches/:id/simulate` is protected and currently returns a documented 501 until Day 2 implements simulation.

Auth success returns `{ "token": "...", "user": { "id", "email", "name", "role" } }`. Day 1 tests do not require Atlas credentials; full DB-backed signup/login and startup still need a configured Atlas URI.
