import mongoose from 'mongoose';

const integer = {
  validator: Number.isInteger,
  message: '{PATH} must be an integer.'
};

const wicketInfoSchema = new mongoose.Schema({
  kind: {
    type: String,
    enum: [
      'caught', 'bowled', 'lbw', 'run-out', 'stumped', 'hit-wicket',
      'retired-out', 'obstructing-field', 'timed-out', 'other'
    ]
  },
  playerOut: { type: String, trim: true, maxlength: 80 },
  fielder: { type: String, trim: true, maxlength: 80 },
  creditedToBowler: { type: Boolean, default: false }
}, { _id: false });

const ballSchema = new mongoose.Schema({
  matchId: { type: String, required: true, trim: true, minlength: 1 },
  innings: { type: Number, required: true, min: 1, validate: integer },
  seq: { type: Number, required: true, min: 1, validate: integer },
  over: { type: Number, required: true, min: 0, validate: integer },
  // Ball is the legal-ball position in the over (1–6); illegal extras may share it.
  ball: { type: Number, required: true, min: 1, max: 6, validate: integer },
  batter: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
  bowler: { type: String, required: true, trim: true, minlength: 1, maxlength: 80 },
  batterRuns: { type: Number, required: true, min: 0, validate: integer },
  extras: { type: Number, default: 0, min: 0, validate: integer },
  extraType: {
    type: String,
    enum: ['wide', 'no-ball', 'bye', 'leg-bye', 'penalty', null],
    default: null
  },
  totalRuns: { type: Number, required: true, min: 0, validate: integer },
  // Kept as a boolean for existing scoreboard consumers.
  wicket: { type: Boolean, default: false },
  wicketInfo: { type: wicketInfoSchema, default: undefined },
  legal: { type: Boolean, required: true },
  createdAt: { type: Date, default: Date.now, required: true }
}, { versionKey: false });

// Global match sequence supports replay; innings/over indexes support score queries.
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });
ballSchema.index({ matchId: 1, innings: 1, seq: 1 });
ballSchema.index({ matchId: 1, innings: 1, over: 1, ball: 1 });

export const Ball = mongoose.model('Ball', ballSchema);
