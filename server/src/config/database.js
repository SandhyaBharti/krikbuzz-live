
import mongoose from 'mongoose';
import dns from 'node:dns';

export async function connectDatabase(uri = process.env.MONGODB_URI) {
  if (!uri) {
    throw new Error('MONGODB_URI is required. Set it in server/.env.');
  }

  // Use Cloudflare DNS for MongoDB Atlas SRV lookup.
  dns.setServers(['1.1.1.1', '1.0.0.1']);

  mongoose.set('strictQuery', true);

  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 8000
  });

  console.log('MongoDB Atlas connected successfully!');

  return mongoose.connection;
}
