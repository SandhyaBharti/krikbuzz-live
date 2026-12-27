import { websocketTicketService } from "./services/websocketTicketService.js";
import dns from "node:dns";
import "dotenv/config";
import http from "node:http";

import { createApp } from "./app.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { Match } from "./models/Match.js";
import { User } from "./models/User.js";
import { Ball } from "./models/Ball.js";
import { MatchCounter } from "./models/MatchCounter.js";
import { Prediction } from "./models/Prediction.js";
import { ChatMessage } from "./models/ChatMessage.js";
import { makeMatchRoutes } from "./routes/matchRoutes.js";
import { createMatchEngine } from "./services/matchEngine.js";
import {
  createShutdownCoordinator,
  closeHttpServer,
} from "./services/shutdownCoordinator.js";
import { createHttpWorkTracker } from "./services/httpWorkTracker.js";
import { getScore } from "./services/scoreService.js";
import { attachWebSocketHub } from "./realtime/websocketHub.js";
import { getAllowedOrigins } from "./config/allowedOrigins.js";

const port = Number(process.env.PORT || 4000);

// Use configured DNS servers when supplied.
// For local development, use public DNS because the system resolver
// currently points to an unavailable local DNS service (127.0.0.1).
// In production, retain the hosting provider's DNS unless explicitly configured.
const configuredDnsServers = process.env.DNS_SERVERS?.split(",")
  .map((server) => server.trim())
  .filter(Boolean);

const dnsServers = configuredDnsServers?.length
  ? configuredDnsServers
  : process.env.NODE_ENV === "production"
    ? null
    : ["1.1.1.1", "8.8.8.8"];

let shutdown;
let stopping = false;
let finishStartup;

const startupFinished = new Promise((resolve) => {
  finishStartup = resolve;
});

function handleShutdown() {
  if (stopping) return;

  stopping = true;

  // Bound the entire shutdown, including a signal received during startup.
  const deadline = setTimeout(() => {
    console.error("Backend shutdown timed out.");
    process.exit(1);
  }, 10000);

  void (async () => {
    await startupFinished;

    if (shutdown) {
      await shutdown();
    } else {
      await disconnectDatabase();
    }
  })().then(
    () => {
      clearTimeout(deadline);
      process.exit(0);
    },
    () => {
      clearTimeout(deadline);
      console.error("Backend shutdown failed.");
      process.exit(1);
    },
  );
}

process.on("SIGTERM", handleShutdown);
process.on("SIGINT", handleShutdown);

try {
  // Configure DNS before Mongoose attempts the MongoDB SRV lookup.
  if (dnsServers) {
    dns.setServers(dnsServers);
    console.log("DNS servers configured:", dns.getServers());
  }

  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
    throw new Error("JWT_SECRET must contain at least 32 characters.");
  }

  await connectDatabase();

  await Match.updateOne(
    { matchId: "demo" },
    {
      $setOnInsert: {
        matchId: "demo",
        teamA: "Mumbai",
        teamB: "Chennai",
        status: "live",
        format: "T20",
        innings: 1,
      },
    },
    { upsert: true },
  );

  if (
    process.env.ADMIN_EMAIL &&
    process.env.ADMIN_PASSWORD &&
    process.env.ADMIN_PASSWORD.length >= 12
  ) {
    const email = process.env.ADMIN_EMAIL.toLowerCase().trim();
    let admin = await User.findOne({ email });

    if (!admin) {
      admin = new User({
        email,
        name: "Match Admin",
        role: "admin",
      });

      await admin.setPassword(process.env.ADMIN_PASSWORD);
      await admin.save();
    } else if (admin.role !== "admin") {
      admin.role = "admin";
      await admin.save();
    }
  }

  let hub;

  const models = {
    Match,
    Ball,
    MatchCounter,
    Prediction,
    User,
    ChatMessage,
  };

  const engine = createMatchEngine({
    models,
    publish: (id, event) => hub.publish(id, event),
  });

  const httpWork = createHttpWorkTracker();

  const app = createApp({
    httpWork,
    matchRoutes: makeMatchRoutes({
      models,
      engine,
      publishChat: (id, message) => hub.publishChat(id, message),
    }),
  });

  const server = http.createServer(app);

  hub = attachWebSocketHub(server, {
    allowedOrigins: getAllowedOrigins(),
    consumeTicket: websocketTicketService.consume,
    loadAfter: async (matchId, since) => {
      const rows = await Ball.find({
        matchId,
        seq: { $gt: since },
      })
        .sort({ seq: 1 })
        .lean();

      const score = await getScore(models, matchId);

      return rows.map((ball) => ({
        type: "ball",
        seq: ball.seq,
        ball,
        score,
      }));
    },
  });

  shutdown = createShutdownCoordinator({
    stopSimulator: () => engine.shutdown(),
    closeHttp: () => {
      httpWork.stop();
      return closeHttpServer(server);
    },
    drainHttpWork: () => httpWork.drain(),
    closeWebSockets: () => hub.close(),
    disconnectDatabase,
  });

  if (!stopping) {
    engine.start();

    server.listen(port, () => {
      console.log(
        `Krikbuzz API and WebSocket listening on http://localhost:${port}`,
      );
    });
  }

  finishStartup();
} catch (error) {
  finishStartup();
  console.error(`Startup failed: ${error.message}`);
  process.exit(1);
}
