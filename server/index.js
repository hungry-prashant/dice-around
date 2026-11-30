import 'dotenv/config';
import { Server } from 'socket.io';
import { createApiServer } from './app.js';
import { readServerConfig } from './config.js';
import { createFirebaseTokenVerifier } from './firebase-auth.js';
import { connectToMongo } from './mongo.js';
import { attachOnlineGame } from './online-game.js';

async function startBackend() {
  const { host, port, corsOrigins, mongodbUri, mongodbDatabase } = readServerConfig();
  const verifyAccountToken = createFirebaseTokenVerifier();
  if (!mongodbUri) {
    throw new Error('MONGODB_URI is required. Add your MongoDB connection string to the ignored .env file.');
  }

  const mongo = await connectToMongo(mongodbUri, mongodbDatabase);
  const server = createApiServer({
    checkDatabase: async () => {
      await mongo.database.command({ ping: 1 });
      return true;
    },
    guestStore: mongo.guestStore,
    verifyAccountToken,
    corsOrigins,
  });
  const io = new Server(server, {
    path: '/socket.io',
    cors: {
      origin: corsOrigins,
      methods: ['GET', 'POST'],
    },
  });
  const onlineGame = attachOnlineGame(io, {
    guestStore: mongo.guestStore,
    verifyAccountToken,
  });

  try {
    await new Promise((resolve, reject) => {
      const handleListening = () => {
        server.off('error', handleError);
        resolve();
      };
      const handleError = (error) => {
        server.off('listening', handleListening);
        reject(error);
      };
      server.once('error', handleError);
      server.once('listening', handleListening);
      server.listen(port, host);
    });
  } catch (error) {
    onlineGame.close();
    await new Promise((resolve) => io.close(resolve));
    await mongo.client.close();
    throw error;
  }

  server.on('error', (error) => {
    console.error(`Dice Around backend failed: ${error.message}`);
    process.exitCode = 1;
  });
  console.log(`Dice Around backend listening at http://${host}:${port}`);

  async function closeBackend() {
    onlineGame.close();
    await new Promise((resolve) => io.close(resolve));
    await mongo.client.close();
  }

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      void closeBackend().catch((error) => {
        console.error(`Dice Around backend shutdown failed: ${error.message}`);
        process.exitCode = 1;
      });
    });
  }
}

startBackend().catch((error) => {
  console.error(`Dice Around backend failed: ${error.message}`);
  if (error.cause instanceof Error) {
    console.error(`MongoDB initialization cause: ${error.cause.name}: ${error.cause.message}`);
  }
  process.exitCode = 1;
});
