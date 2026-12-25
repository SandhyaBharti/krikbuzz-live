import 'dotenv/config';
import { createApp } from './app.js'; import { connectDatabase } from './config/database.js';
import { Match } from './models/Match.js'; import { User } from './models/User.js';
const port = Number(process.env.PORT || 4000);
try {
  await connectDatabase();
  await Match.updateOne({ matchId: 'demo' }, { $setOnInsert: { matchId: 'demo', teamA: 'Mumbai', teamB: 'Chennai', status: 'live', format: 'T20', innings: 1 } }, { upsert: true });
  if (process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD && process.env.ADMIN_PASSWORD.length >= 12) {
    const email = process.env.ADMIN_EMAIL.toLowerCase().trim();
    let admin = await User.findOne({ email });
    if (!admin) { admin = new User({ email, name: 'Match Admin', role: 'admin' }); await admin.setPassword(process.env.ADMIN_PASSWORD); await admin.save(); }
    else if (admin.role !== 'admin') { admin.role = 'admin'; await admin.save(); }
  }
  createApp().listen(port, () => console.log(`Krikbuzz API listening on http://localhost:${port}`));
} catch (error) { console.error(`Startup failed: ${error.message}`); process.exit(1); }
