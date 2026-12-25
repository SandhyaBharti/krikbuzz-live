import mongoose from 'mongoose';
const matchSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true, trim: true },
  teamA: { type: String, required: true, trim: true }, teamB: { type: String, required: true, trim: true },
  status: { type: String, enum: ['scheduled', 'live', 'completed'], default: 'live' },
  format: { type: String, default: 'T20' },
  innings: { type: Number, min: 1, default: 1 }
}, { timestamps: true });
export const Match = mongoose.model('Match', matchSchema);
