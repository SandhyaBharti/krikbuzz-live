# Repository instructions for Codex

## Project
Build Krikbuzz Live as a four-day, explainable MVP for a live cricket match centre.

## Stack
- Client: React + Vite, Tailwind CSS, React Router, Axios.
- API: Node.js + Express, Mongoose + MongoDB Atlas, JWT, bcrypt.
- Realtime: native `ws` server is mandatory for `/ws?matchId=<id>&since=<seq>`. Socket.IO may be used for chat only if it does not replace or interfere with the required raw WebSocket contract.
- AI: Gemini through a server-side service using environment configuration. AI failure must not delay ball persistence or live broadcasting.
- Tests: Vitest or Jest, Supertest, and WebSocket integration tests.

## Working rules
1. Read `PLAN.md` before implementation and stay within the active phase.
2. Before changing code, inspect existing files and report the phase's planned changes.
3. Implement one phase at a time. Run relevant tests and fix failures before proceeding.
4. Preserve working features unless a change is needed to meet the documented requirements; explain migrations and breaking changes first.
5. Never claim an endpoint, integration, test, or deployment works unless it was actually run and verified.
6. Keep secrets in ignored `.env` files; only commit `.env.example` placeholders.
7. Validate input, use consistent API errors, enforce roles in middleware, and document edge cases.
8. Do not add Redis, PWA, push notification, voice, or other bonus scope before mandatory M1-M7 works.
9. Explain each completed phase in beginner-friendly terms: files, data flow, verification, limitations, and viva notes.

## Acceptance contract
Preserve exact routes and response shapes in `PLAN.md`. The demo match id is `demo`; fan/admin role checks happen on the server; raw WebSocket balls include `type: "ball"` and strictly increasing integer `seq`.
