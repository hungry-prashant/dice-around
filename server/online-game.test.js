import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Server } from 'socket.io';
import { io as createClient } from 'socket.io-client';
import { createApiServer } from './app.js';
import { createInMemoryGuestStore } from './guest-players.js';
import { attachOnlineGame } from './online-game.js';

async function createTestConnection({ verifyAccountToken } = {}) {
  const guestStore = createInMemoryGuestStore();
  const httpServer = createApiServer({ guestStore, verifyAccountToken });
  const ioServer = new Server(httpServer);
  const onlineGame = attachOnlineGame(ioServer, {
    turnDurationMs: 5_000,
    guestStore,
    verifyAccountToken,
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const address = httpServer.address();
  const clients = [];

  return {
    ioServer,
    onlineGame,
    guestStore,
    url: `http://127.0.0.1:${address.port}`,
    clients,
    async close() {
      onlineGame.close();
      clients.forEach((client) => client.disconnect());
      await new Promise((resolve) => ioServer.close(resolve));
    },
  };
}

function connectClient(testConnection, guestToken, accountToken) {
  return new Promise((resolve, reject) => {
    const client = createClient(testConnection.url, {
      transports: ['websocket'],
      reconnection: false,
      auth: {
        ...(guestToken ? { guestToken } : {}),
        ...(accountToken ? { accountToken } : {}),
      },
    });
    client.guestSession = new Promise((resolveSession) => {
      client.once('guest:session', resolveSession);
    });
    testConnection.clients.push(client);
    client.once('connect', () => resolve(client));
    client.once('connect_error', reject);
  });
}

function waitForEvent(client, eventName, predicate = () => true) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      client.off(eventName, handleEvent);
      reject(new Error(`Timed out waiting for ${eventName}.`));
    }, 3_000);

    function handleEvent(payload) {
      if (!predicate(payload)) return;
      clearTimeout(timeout);
      client.off(eventName, handleEvent);
      resolve(payload);
    }

    client.on(eventName, handleEvent);
  });
}

function emitWithAck(client, eventName, payload) {
  return new Promise((resolve, reject) => {
    client.timeout(3_000).emit(eventName, payload, (error, response) => {
      if (error) reject(error);
      else resolve(response);
    });
  });
}

function queueRequest(requestId, playerCount, displayName) {
  return {
    protocolVersion: 1,
    requestId,
    playerCount,
    timerEnabled: false,
    displayName,
  };
}

describe('online matchmaking and turns', () => {
  it('creates and starts a host-managed two-player private room', async () => {
    const testConnection = await createTestConnection();
    try {
      const host = await connectClient(testConnection);
      const guest = await connectClient(testConnection);

      const hostSnapshotEvent = waitForEvent(host, 'room:snapshot');
      const created = await emitWithAck(host, 'room:create', {
        protocolVersion: 1,
        requestId: 'private-create',
        playerCount: 2,
        timerEnabled: false,
        displayName: 'Host',
      });
      assert.equal(created.ok, true);
      assert.match(created.roomCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/);
      const hostSnapshot = await hostSnapshotEvent;
      assert.equal(hostSnapshot.room.status, 'waiting');
      assert.equal(hostSnapshot.room.capacity, 2);
      assert.equal(hostSnapshot.room.hostSeat, 1);
      assert.equal(hostSnapshot.room.roomCode, created.roomCode);

      const earlyStart = await emitWithAck(host, 'room:start', {
        protocolVersion: 1,
        requestId: 'private-start-too-early',
        matchId: created.matchId,
        expectedRevision: hostSnapshot.revision,
      });
      assert.equal(earlyStart.ok, false);
      assert.equal(earlyStart.error.code, 'ROOM_NOT_FULL');

      const guestSnapshotEvent = waitForEvent(guest, 'room:snapshot');
      const joined = await emitWithAck(guest, 'room:join', {
        protocolVersion: 1,
        requestId: 'private-join',
        roomCode: created.roomCode.toLowerCase(),
        displayName: 'Guest',
      });
      assert.equal(joined.ok, true);
      assert.equal(joined.seat, 2);
      const guestSnapshot = await guestSnapshotEvent;
      assert.equal(guestSnapshot.room.status, 'waiting');
      assert.equal(guestSnapshot.players.length, 2);

      const hostStartedSnapshot = waitForEvent(host, 'room:snapshot', (snapshot) => snapshot.room.status === 'playing');
      const guestStartedSnapshot = waitForEvent(guest, 'room:snapshot', (snapshot) => snapshot.room.status === 'playing');
      const started = await emitWithAck(host, 'room:start', {
        protocolVersion: 1,
        requestId: 'private-start',
        matchId: created.matchId,
        expectedRevision: guestSnapshot.revision,
      });
      assert.equal(started.ok, true);
      const [hostPlaying, guestPlaying] = await Promise.all([hostStartedSnapshot, guestStartedSnapshot]);
      assert.equal(hostPlaying.room.status, 'playing');
      assert.equal(hostPlaying.game.currentPlayerSeat, 1);
      assert.deepEqual(hostPlaying, guestPlaying);
    } finally {
      await testConnection.close();
    }
  });

  it('matches same-mode guests and accepts only server-rolled turns', async () => {
    const testConnection = await createTestConnection();
    try {
      const first = await connectClient(testConnection);
      const second = await connectClient(testConnection);
      const firstJoined = waitForEvent(first, 'match:joined');
      const secondJoined = waitForEvent(second, 'match:joined');
      const firstSnapshot = waitForEvent(first, 'room:snapshot');
      const secondSnapshot = waitForEvent(second, 'room:snapshot');

      const firstQueued = await emitWithAck(first, 'matchmaking:join', queueRequest('queue-1', 2, 'Red'));
      assert.equal(firstQueued.ok, true);
      assert.equal(firstQueued.status, 'searching');
      const secondQueued = await emitWithAck(second, 'matchmaking:join', queueRequest('queue-2', 2, 'Blue'));
      assert.equal(secondQueued.ok, true);

      const [firstMatch, secondMatch, firstState, secondState] = await Promise.all([
        firstJoined,
        secondJoined,
        firstSnapshot,
        secondSnapshot,
      ]);
      assert.equal(firstMatch.matchId, secondMatch.matchId);
      assert.notEqual(firstMatch.seat, secondMatch.seat);
      assert.equal(firstState.room.status, 'playing');
      assert.deepEqual(firstState.game.pawn, { position: 7, lane: null, progress: 0 });
      assert.equal(firstState.revision, secondState.revision);

      const forgedRoll = await emitWithAck(first, 'turn:roll', {
        protocolVersion: 1,
        requestId: 'forged-roll',
        matchId: firstMatch.matchId,
        expectedRevision: firstState.revision,
        rollValue: 6,
      });
      assert.equal(forgedRoll.ok, false);
      assert.equal(forgedRoll.error.code, 'INVALID_COMMAND');

      const nextFirstState = waitForEvent(first, 'room:snapshot', (snapshot) => snapshot.revision > firstState.revision);
      const nextSecondState = waitForEvent(second, 'room:snapshot', (snapshot) => snapshot.revision > secondState.revision);
      const rollResponse = await emitWithAck(first, 'turn:roll', {
        protocolVersion: 1,
        requestId: 'roll-1',
        matchId: firstMatch.matchId,
        expectedRevision: firstState.revision,
      });
      const [firstUpdate, secondUpdate] = await Promise.all([nextFirstState, nextSecondState]);

      assert.equal(rollResponse.ok, true);
      assert.equal(firstUpdate.game.lastAction.type, 'roll');
      assert.ok(firstUpdate.game.lastAction.rollValue >= 1 && firstUpdate.game.lastAction.rollValue <= 6);
      assert.equal(
        firstUpdate.game.pawn.position,
        7 + (firstUpdate.game.lastAction.actorSeat === 1
          ? firstUpdate.game.lastAction.rollValue
          : -firstUpdate.game.lastAction.rollValue),
      );
      assert.equal(firstUpdate.game.currentPlayerSeat, secondMatch.seat);
      assert.deepEqual(firstUpdate, secondUpdate);
    } finally {
      await testConnection.close();
    }
  });

  it('waits for the selected three-player capacity before starting a match', async () => {
    const testConnection = await createTestConnection();
    try {
      const players = await Promise.all([
        connectClient(testConnection),
        connectClient(testConnection),
        connectClient(testConnection),
      ]);
      const joinedEvents = players.map((player) => waitForEvent(player, 'match:joined'));
      const snapshotEvents = players.map((player) => waitForEvent(player, 'room:snapshot'));

      await emitWithAck(players[0], 'matchmaking:join', queueRequest('three-1', 3, 'Red'));
      await emitWithAck(players[1], 'matchmaking:join', queueRequest('three-2', 3, 'Blue'));
      const stillSearching = await emitWithAck(players[2], 'matchmaking:join', queueRequest('three-3', 3, 'Green'));
      assert.equal(stillSearching.ok, true);

      const [joined, snapshots] = await Promise.all([
        Promise.all(joinedEvents),
        Promise.all(snapshotEvents),
      ]);
      assert.equal(new Set(joined.map((entry) => entry.matchId)).size, 1);
      assert.deepEqual(joined.map((entry) => entry.seat).sort(), [1, 2, 3]);
      assert.ok(snapshots.every((snapshot) => snapshot.room.capacity === 3));
      assert.ok(snapshots.every((snapshot) => snapshot.game.pawn.position === null));
    } finally {
      await testConnection.close();
    }
  });

  it('assigns unique two-word defaults and keeps them with a guest identity', async () => {
    const testConnection = await createTestConnection();
    try {
      const first = await connectClient(testConnection);
      const second = await connectClient(testConnection);
      const [firstIdentity, secondIdentity] = await Promise.all([
        first.guestSession,
        second.guestSession,
      ]);

      assert.notEqual(firstIdentity.displayName, secondIdentity.displayName);
      for (const identity of [firstIdentity, secondIdentity]) {
        assert.equal(identity.isCustomName, false);
        assert.ok(identity.displayName.split(' ').length <= 2);
        assert.ok(identity.displayName.length <= 20);
      }

      const firstJoined = waitForEvent(first, 'match:joined');
      const secondJoined = waitForEvent(second, 'match:joined');
      const firstSnapshot = waitForEvent(first, 'room:snapshot');
      const secondSnapshot = waitForEvent(second, 'room:snapshot');
      await emitWithAck(first, 'matchmaking:join', queueRequest('default-name-1', 2, ''));
      await emitWithAck(second, 'matchmaking:join', queueRequest('default-name-2', 2, ''));
      await Promise.all([firstJoined, secondJoined, firstSnapshot, secondSnapshot]);

      first.disconnect();
      const reconnected = await connectClient(testConnection, firstIdentity.guestToken);
      const restoredIdentity = await reconnected.guestSession;
      assert.equal(restoredIdentity.playerId, firstIdentity.playerId);
      assert.equal(restoredIdentity.displayName, firstIdentity.displayName);
    } finally {
      await testConnection.close();
    }
  });

  it('saves an optional custom name and rejects names longer than two words', async () => {
    const testConnection = await createTestConnection();
    try {
      const player = await connectClient(testConnection);
      const initialIdentity = await player.guestSession;
      const invalid = await emitWithAck(
        player,
        'matchmaking:join',
        queueRequest('too-many-words', 2, 'Nova the Fox'),
      );
      assert.equal(invalid.ok, false);
      assert.equal(invalid.error.code, 'INVALID_DISPLAY_NAME');

      const accepted = await emitWithAck(
        player,
        'matchmaking:join',
        queueRequest('custom-name', 2, 'Nova   Fox'),
      );
      assert.equal(accepted.ok, true);
      assert.equal(accepted.displayName, 'Nova Fox');
      assert.equal(accepted.isCustomName, true);

      player.disconnect();
      const reconnected = await connectClient(testConnection, initialIdentity.guestToken);
      const restoredIdentity = await reconnected.guestSession;
      assert.equal(restoredIdentity.displayName, 'Nova Fox');
      assert.equal(restoredIdentity.isCustomName, true);
    } finally {
      await testConnection.close();
    }
  });

  it('allows players to start another online game after reconnecting to a finished match', async () => {
    const testConnection = await createTestConnection();
    try {
      const first = await connectClient(testConnection);
      const second = await connectClient(testConnection);
      const third = await connectClient(testConnection);
      const roomHost = await connectClient(testConnection);
      const secondIdentity = await second.guestSession;
      const thirdIdentity = await third.guestSession;
      const firstJoined = waitForEvent(first, 'match:joined');
      const secondJoined = waitForEvent(second, 'match:joined');
      const thirdJoined = waitForEvent(third, 'match:joined');
      const firstInitialSnapshot = waitForEvent(first, 'room:snapshot');
      const secondInitialSnapshot = waitForEvent(second, 'room:snapshot');
      const thirdInitialSnapshot = waitForEvent(third, 'room:snapshot');

      await emitWithAck(first, 'matchmaking:join', queueRequest('finished-match-1', 3, 'Red'));
      await emitWithAck(second, 'matchmaking:join', queueRequest('finished-match-2', 3, 'Blue'));
      await emitWithAck(third, 'matchmaking:join', queueRequest('finished-match-3', 3, 'Green'));
      const [firstMatch, secondMatch, thirdMatch, firstSnapshot, secondSnapshot, thirdSnapshot] = await Promise.all([
        firstJoined,
        secondJoined,
        thirdJoined,
        firstInitialSnapshot,
        secondInitialSnapshot,
        thirdInitialSnapshot,
      ]);
      assert.equal(firstMatch.matchId, secondMatch.matchId);
      assert.equal(firstMatch.matchId, thirdMatch.matchId);
      assert.deepEqual(firstSnapshot, secondSnapshot);
      assert.deepEqual(firstSnapshot, thirdSnapshot);

      const finishedSnapshot = waitForEvent(
        second,
        'room:snapshot',
        (snapshot) => snapshot.room.status === 'finished',
      );
      const leaveResponse = await emitWithAck(first, 'room:leave', {
        protocolVersion: 1,
        requestId: 'finished-match-forfeit',
        matchId: firstMatch.matchId,
        expectedRevision: firstSnapshot.revision,
      });
      assert.equal(leaveResponse.ok, true);
      await finishedSnapshot;

      const privateRoom = await emitWithAck(roomHost, 'room:create', {
        protocolVersion: 1,
        requestId: 'finished-match-new-private-room',
        playerCount: 2,
        timerEnabled: false,
        displayName: 'Host',
      });
      assert.equal(privateRoom.ok, true);
      const joinResponse = await emitWithAck(second, 'room:join', {
        protocolVersion: 1,
        requestId: 'finished-match-join-private-room',
        roomCode: privateRoom.roomCode,
        displayName: 'Blue',
      });
      assert.equal(joinResponse.ok, true);

      first.disconnect();
      third.disconnect();
      const reconnected = await connectClient(testConnection, thirdIdentity.guestToken);
      await reconnected.guestSession;

      const rematchResponse = await emitWithAck(
        reconnected,
        'matchmaking:join',
        queueRequest('finished-match-rematch', 2, 'Green'),
      );
      assert.equal(rematchResponse.ok, true);
      assert.equal(rematchResponse.status, 'searching');
      assert.equal(
        (await emitWithAck(reconnected, 'matchmaking:cancel', {
          protocolVersion: 1,
          requestId: 'finished-match-rematch-cancel',
        })).ok,
        true,
      );
    } finally {
      await testConnection.close();
    }
  });

  it('updates guest mode ratings after a verified forfeit', async () => {
    const testConnection = await createTestConnection();
    try {
      const first = await connectClient(testConnection);
      const second = await connectClient(testConnection);
      const firstJoined = waitForEvent(first, 'match:joined');
      const secondJoined = waitForEvent(second, 'match:joined');
      const firstInitialSnapshot = waitForEvent(first, 'room:snapshot');
      const secondInitialSnapshot = waitForEvent(second, 'room:snapshot');

      await emitWithAck(first, 'matchmaking:join', queueRequest('rating-1', 2, 'Red'));
      await emitWithAck(second, 'matchmaking:join', queueRequest('rating-2', 2, 'Blue'));
      const [firstMatch, secondMatch, firstInitial, secondInitial] = await Promise.all([
        firstJoined,
        secondJoined,
        firstInitialSnapshot,
        secondInitialSnapshot,
      ]);

      assert.equal(firstMatch.matchId, secondMatch.matchId);
      assert.equal(firstInitial.stateVersion, 2);
      assert.deepEqual(firstInitial, secondInitial);
      assert.ok(firstInitial.players.every((player) => player.profile.ratings['2'] === 1000));
      assert.ok(firstInitial.players.every((player) => player.profile.ratedGames['2'] === 0));

      const firstFinishedSnapshot = waitForEvent(first, 'room:snapshot', (snapshot) => snapshot.room.status === 'finished');
      const secondFinishedSnapshot = waitForEvent(second, 'room:snapshot', (snapshot) => snapshot.room.status === 'finished');
      const leaveResponse = await emitWithAck(first, 'room:leave', {
        protocolVersion: 1,
        requestId: 'rating-forfeit',
        matchId: firstMatch.matchId,
        expectedRevision: firstInitial.revision,
      });
      const [firstFinal, secondFinal] = await Promise.all([
        firstFinishedSnapshot,
        secondFinishedSnapshot,
      ]);

      assert.equal(leaveResponse.ok, true);
      assert.deepEqual(firstFinal, secondFinal);
      assert.equal(firstFinal.game.result.reason, 'forfeit');
      assert.equal(firstFinal.room.ratingPersistence, 'saved');
      const forfeitingSeat = firstMatch.seat;
      for (const player of firstFinal.players) {
        const ratingDelta = player.seat === forfeitingSeat ? -30 : 30;
        assert.equal(player.profile.ratings['2'], 1000 + ratingDelta);
        assert.equal(player.profile.ratedGames['2'], 1);
        assert.equal(player.profile.ratings['3'], 1000);
        assert.equal(player.profile.ratedGames['3'], 0);
      }
    } finally {
      await testConnection.close();
    }
  });

  it('uses the linked account profile for online match ratings', async () => {
    const verifyAccountToken = async (token) => {
      if (token !== 'valid-firebase-token') throw new Error('Invalid Firebase token.');
      return 'firebase-account';
    };
    const testConnection = await createTestConnection({ verifyAccountToken });
    const guestToken = '123e4567-e89b-12d3-a456-426614174000';
    try {
      const linkResponse = await fetch(`${testConnection.url}/api/profile/link`, {
        method: 'POST',
        headers: {
          authorization: 'Bearer valid-firebase-token',
          'x-guest-token': guestToken,
          connection: 'close',
        },
      });
      assert.equal(linkResponse.status, 200);

      const first = await connectClient(testConnection, guestToken, 'valid-firebase-token');
      const second = await connectClient(testConnection);
      assert.equal((await first.guestSession).accountLinked, true);

      const firstJoined = waitForEvent(first, 'match:joined');
      const secondJoined = waitForEvent(second, 'match:joined');
      const firstSnapshot = waitForEvent(first, 'room:snapshot');
      await emitWithAck(first, 'matchmaking:join', queueRequest('linked-1', 2, 'Red'));
      await emitWithAck(second, 'matchmaking:join', queueRequest('linked-2', 2, 'Blue'));
      const [firstMatch, secondMatch, initialSnapshot] = await Promise.all([
        firstJoined,
        secondJoined,
        firstSnapshot,
      ]);
      assert.equal(firstMatch.matchId, secondMatch.matchId);
      assert.equal(initialSnapshot.players[firstMatch.seat - 1].profile.ratings['2'], 1000);

      const finalSnapshot = waitForEvent(first, 'room:snapshot', (snapshot) => snapshot.room.status === 'finished');
      const leaveResponse = await emitWithAck(second, 'room:leave', {
        protocolVersion: 1,
        requestId: 'linked-account-forfeit',
        matchId: secondMatch.matchId,
        expectedRevision: initialSnapshot.revision,
      });
      assert.equal(leaveResponse.ok, true);
      await finalSnapshot;

      const accountProfile = await fetch(`${testConnection.url}/api/account/profile`, {
        headers: {
          authorization: 'Bearer valid-firebase-token',
          connection: 'close',
        },
      });
      assert.equal(accountProfile.status, 200);
      const profile = await accountProfile.json();
      assert.equal(profile.player.accountLinked, true);
      assert.equal(profile.statistics.modes['2'].rating, 1030);
      assert.equal(profile.statistics.modes['2'].ratedGames, 1);
    } finally {
      await testConnection.close();
    }
  });
});
