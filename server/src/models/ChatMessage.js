import mongoose from 'mongoose';

const chatMessageSchema = new mongoose.Schema({
  // Match documents use their stable string matchId as the public identifier.
  matchId: { type: String, required: true, trim: true, minlength: 1 },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  text: { type: String, required: true, trim: true, minlength: 1, maxlength: 500 }
}, { timestamps: true });

// Keep match history queries ordered and stable when timestamps are equal.
chatMessageSchema.index({ matchId: 1, createdAt: -1, _id: -1 });

export const ChatMessage = mongoose.model('ChatMessage', chatMessageSchema);
