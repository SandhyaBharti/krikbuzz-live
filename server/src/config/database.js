
import mongoose from 'mongoose';

export async function connectDatabase(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error('MONGODB_URI is required. Set it in server/.env.');
  }


  mongoose.set('strictQuery', true);

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 8000
  });

  console.log('MongoDB Atlas connected successfully!');

  return mongoose.connection;
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
}
