import mongoose from 'mongoose';

const integer = {
  validator: Number.isInteger,
  message: '{PATH} must be an integer.'
};

const OFFICIAL_BUCKETS = ['0-5', '6-10', '11+'];
const LEGACY_RANGES = ['0-5', '6-10', '11-15', '16+'];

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
  // New predictions use bucket. Keep predictedRange optional for untouched
  // historical records created under the original four-range contract.
  bucket: {
    type: String,
    required() {
      return this.predictedRange === undefined || this.predictedRange === null;
    },
    enum: OFFICIAL_BUCKETS,
    validate: {
      validator(value) {
        return value === undefined || value === null || this.predictedRange === undefined || this.predictedRange === null;
      },
      message: 'bucket and predictedRange cannot both be set.'
    }
  },
  predictedRange: {
    type: String,
    required() {
      return this.bucket === undefined || this.bucket === null;
    },
    enum: LEGACY_RANGES,
    validate: {
      validator(value) {
        return value === undefined || value === null || this.bucket === undefined || this.bucket === null;
      },
      message: 'bucket and predictedRange cannot both be set.'
    }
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
    enum: [0, 3, 10],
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


