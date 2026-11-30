import { MongoClient } from 'mongodb';
import { createMongoGuestStore } from './guest-players.js';

export async function connectToMongo(uri, databaseName) {
  let client;

  try {
    client = new MongoClient(uri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    const database = client.db(databaseName);
    const guestStore = await createMongoGuestStore(database);
    return { client, database, guestStore };
  } catch (error) {
    if (client) {
      try {
        await client.close();
      } catch (closeError) {
        console.error('Failed to close MongoDB client after initialization error:', closeError);
      }
    }
    throw new Error('MongoDB connection or player index initialization failed.', { cause: error });
  }
}
