import mongoose from 'mongoose';

const counterSchema = new mongoose.Schema({
  matchId: { type: String, required: true, unique: true, trim: true, minlength: 1 },
  seq: {
    type: Number,
    default: 0,
    required: true,
    min: 0,
    validate: { validator: Number.isSafeInteger, message: 'seq must be a safe integer.' }
  }
}, { versionKey: false });

export const MatchCounter = mongoose.model('MatchCounter', counterSchema);
