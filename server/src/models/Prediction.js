import mongoose from 'mongoose';

const integer = {
  validator: Number.isInteger,
  message: '{PATH} must be an integer.'
};

const predictionSchema = new mongoose.Schema({
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  // Match uses a stable string matchId; keep that same identifier convention.
  matchId: { type: String, required: true, trim: true, minlength: 1 },
  innings: { type: Number, required: true, min: 1, validate: integer },
  over: { type: Number, required: true, min: 0, validate: integer },
  predictedRange: {
    type: String,
    required: true,
    enum: ['0-5', '6-10', '11-15', '16+']
  },
  actualRuns: {
    type: Number,
    default: null,
    min: 0,
    validate: [{
      validator(value) {
        return value === null || Number.isInteger(value);
      },
      message: 'actualRuns must be an integer or null.'
    }, {
      validator(value) {
        return this.status !== 'pending' || value === null;
      },
      message: 'Pending predictions cannot have actualRuns.'
    }],
    required() {
      return this.status === 'scored';
    }
  },
  points: {
    type: Number,
    default: 0,
    min: 0,
    enum: [0, 10],
    validate: [integer, {
      validator(value) {
        return this.status !== 'pending' || value === 0;
      },
      message: 'Pending predictions must have zero points.'
    }]
  },
  status: {
    type: String,
    enum: ['pending', 'scored'],
    default: 'pending',
    required: true
  }
}, { timestamps: true });

predictionSchema.index(
  { userId: 1, matchId: 1, innings: 1, over: 1 },
  { unique: true }
);
predictionSchema.index({ matchId: 1, innings: 1, over: 1 });
predictionSchema.index({ userId: 1, createdAt: -1 });

export const Prediction = mongoose.model('Prediction', predictionSchema);


