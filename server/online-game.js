import { randomInt, randomUUID } from 'node:crypto';
import {
  advanceTurn,
  createInitialGameState,
  resolveRoll,
} from '../src/game/rules.js';
import {
  calculateRatingChanges,
  PLACEMENT_GAMES_REQUIRED,
} from '../src/game/scoring.js';
import { isValidGuestToken } from './guest-players.js';

const PROTOCOL_VERSION = 1;
const STATE_VERSION = 2;
const MAX_DISPLAY_NAME_LENGTH = 20;
const PRIVATE_ROOM_CHARACTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const PRIVATE_ROOM_CODE_LENGTH = 6;

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasExactFields(value, requiredFields) {
  return isObject(value)
    && Object.keys(value).length === requiredFields.length
    && requiredFields.every((field) => Object.hasOwn(value, field));
}

function respond(acknowledge, requestId, ok, fields = {}) {
  if (typeof acknowledge !== 'function') return;
  acknowledge({ protocolVersion: PROTOCOL_VERSION, requestId, ok, ...fields });
}

function errorResponse(code, message, revision) {
  return {
    error: { code, message },
    ...(Number.isInteger(revision) ? { revision } : {}),
  };
}

export function attachOnlineGame(io, {
  turnDurationMs = 10_000,
  reconnectGraceMs = 60_000,
  finishedRoomTtlMs = 5 * 60_000,
  waitingRoomTtlMs = 15 * 60_000,
  guestStore,
  verifyAccountToken,
} = {}) {
  if (!guestStore) throw new Error('A guest player store is required.');

  const queues = new Map();
  const sessions = new Map();
  const rooms = new Map();
  const roomCodes = new Map();
  const roomJoinAttempts = new Map();
  let closing = false;

  function getRoomSnapshot(room) {
    const game = room.status === 'waiting'
      ? null
      : {
        currentPlayerSeat: room.status === 'playing' ? room.state.currentPlayer : null,
        pawn: room.capacity === 2
          ? { position: room.state.position, lane: null, progress: 0 }
          : {
            position: null,
            lane: room.state.fanPawnLane === null ? null : room.state.fanPawnLane + 1,
            progress: room.state.fanPawnProgress,
          },
        turnsTakenBySeat: Object.fromEntries(
          room.players.map((player) => [String(player.seat), room.turnsTakenBySeat[player.seat]]),
        ),
        lastAction: room.lastAction,
        result: room.result,
      };

    return {
      type: 'room.snapshot',
      protocolVersion: PROTOCOL_VERSION,
      stateVersion: STATE_VERSION,
      revision: room.revision,
      room: {
        roomId: room.id,
        status: room.status,
        capacity: room.capacity,
        turnTimerSeconds: room.timerEnabled ? 10 : null,
        ratingPersistence: room.ratingPersistence,
        ...(room.private ? {
          roomCode: room.code,
          hostSeat: room.hostSeat,
          readySeats: room.players.filter((player) => player.ready).map((player) => player.seat),
        } : {}),
      },
      players: room.players.map((player) => ({
        seat: player.seat,
        playerId: player.playerId,
        displayName: player.displayName,
        connection: player.connection,
        ready: player.ready === true,
        profile: {
          ratings: { ...player.profile.ratings },
          ratedGames: { ...player.profile.ratedGames },
          placementGamesRequired: PLACEMENT_GAMES_REQUIRED,
        },
      })),
      game,
      turnDeadline: room.turnDeadline === null
        ? null
        : new Date(room.turnDeadline).toISOString(),
    };
  }

  function publishSnapshot(room) {
    io.to(room.id).emit('room:snapshot', getRoomSnapshot(room));
  }

  function clearTurnTimer(room) {
    clearTimeout(room.turnTimer);
    room.turnTimer = null;
    room.turnDeadline = null;
  }

  function clearReconnectTimers(room) {
    for (const player of room.players) {
      clearTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
    }
  }

  function startTurnTimer(room) {
    clearTurnTimer(room);
    if (room.status !== 'playing' || room.paused || !room.timerEnabled) return;

    const currentPlayer = room.state.currentPlayer;
    room.turnDeadline = Date.now() + turnDurationMs;
    room.turnTimer = setTimeout(() => {
      if (room.status !== 'playing' || room.paused || room.state.currentPlayer !== currentPlayer) return;

      room.turnsTakenBySeat[currentPlayer] += 1;
      room.state = advanceTurn(room.state, room.capacity);
      room.lastAction = { type: 'timeout', actorSeat: currentPlayer, rollValue: null };
      room.revision += 1;
      publishSnapshot(room);
      startTurnTimer(room);
    }, turnDurationMs);
    room.turnTimer.unref?.();
  }

  function stopRoom(room) {
    clearTurnTimer(room);
    clearReconnectTimers(room);
    clearTimeout(room.cleanupTimer);
    room.cleanupTimer = setTimeout(() => rooms.delete(room.id), finishedRoomTtlMs);
    room.cleanupTimer.unref?.();
  }

  async function finishMatch(room, result) {
    if (room.status !== 'playing' || room.finishing) return;
    room.finishing = true;
    clearTurnTimer(room);
    clearReconnectTimers(room);

    if (result.reason === 'finish' || result.reason === 'forfeit') {
      const changes = calculateRatingChanges(room.capacity, result, room.turnsTakenBySeat);
      const mode = String(room.capacity);
      const updates = await Promise.allSettled(room.players.map(async (player) => {
        const identity = await guestStore.updateRatings(
          player.guestToken,
          room.id,
          mode,
          changes[player.seat],
          player.accountId,
        );
        player.profile = identity.profile;
        const session = sessions.get(player.guestToken);
        if (session) session.profile = identity.profile;
      }));
      const failures = updates.filter((update) => update.status === 'rejected');
      room.ratingPersistence = failures.length === 0 ? 'saved' : 'failed';
      for (const failure of failures) {
        console.error('Could not persist online match rating:', failure.reason);
      }
    } else {
      room.ratingPersistence = 'not-applicable';
    }

    room.status = result.reason === 'cancelled' ? 'cancelled' : 'finished';
    room.finishing = false;
    room.paused = false;
    room.result = result;
    room.revision += 1;
    for (const player of room.players) {
      const session = sessions.get(player.guestToken);
      const socket = player.socketId ? io.sockets.sockets.get(player.socketId) : null;
      if (socket?.data.matchId === room.id) socket.data.matchId = null;
    }
    publishSnapshot(room);
    stopRoom(room);
  }

  function forfeitMatch(room, forfeitedSeat) {
    if (room.status !== 'playing' || room.finishing) return Promise.resolve();
    room.lastAction = { type: 'forfeit', actorSeat: forfeitedSeat, rollValue: null };
    return finishMatch(room, {
      reason: 'forfeit',
      winnerSeats: room.players
        .filter((player) => player.seat !== forfeitedSeat)
        .map((player) => player.seat),
      forfeitedSeat,
    });
  }

  function createPrivateRoomCode() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      let code = '';
      for (let index = 0; index < PRIVATE_ROOM_CODE_LENGTH; index += 1) {
        code += PRIVATE_ROOM_CHARACTERS[randomInt(0, PRIVATE_ROOM_CHARACTERS.length)];
      }
      if (!roomCodes.has(code)) return code;
    }
    throw new Error('Could not allocate a private room code.');
  }

  function closeWaitingRoom(room) {
    clearTimeout(room.cleanupTimer);
    clearTimeout(room.waitingTimer);
    clearReconnectTimers(room);
    if (room.code) roomCodes.delete(room.code);
    for (const player of room.players) {
      const session = sessions.get(player.guestToken);
      if (session?.roomId === room.id) session.roomId = null;
      if (player.socketId) {
        const socket = io.sockets.sockets.get(player.socketId);
        if (socket) {
          socket.data.matchId = null;
          socket.leave(room.id);
        }
      }
    }
    rooms.delete(room.id);
  }

  function transferHost(room) {
    if (room.status !== 'waiting' || room.players.length === 0) return;
    const host = room.players.find((player) => player.seat === room.hostSeat);
    if (!host || host.connection !== 'connected') {
      const replacement = room.players
        .filter((player) => player.connection === 'connected')
        .sort((first, second) => first.joinedAt - second.joinedAt)[0];
      room.hostSeat = replacement?.seat ?? null;
      room.revision += 1;
    }
  }

  function canJoinRoomAttempt(socket) {
    const now = Date.now();
    const key = socket.data.guestToken;
    let entry = roomJoinAttempts.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + 60_000 };
      roomJoinAttempts.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > 10) return false;
    return true;
  }

  function queueKey(playerCount, timerEnabled) {
    return `${playerCount}:${timerEnabled ? 'timed' : 'untimed'}`;
  }

  function updateQueueStatus(key) {
    const queue = queues.get(key) ?? [];
    for (const entry of queue) {
      io.to(entry.socketId).emit('matchmaking:status', {
        protocolVersion: PROTOCOL_VERSION,
        status: 'searching',
        playerCount: entry.playerCount,
        timerEnabled: entry.timerEnabled,
        queuedPlayers: queue.length,
        playersNeeded: entry.playerCount - queue.length,
      });
    }
  }

  function removeFromQueue(socket, notify = true) {
    const key = socket.data.queueKey;
    if (!key) return;

    const queue = queues.get(key);
    if (queue) {
      const index = queue.findIndex((entry) => entry.socketId === socket.id);
      if (index >= 0) queue.splice(index, 1);
      if (queue.length === 0) queues.delete(key);
      else if (notify) updateQueueStatus(key);
    }

    socket.data.queueKey = null;
    const session = sessions.get(socket.data.guestToken);
    if (session) session.queueKey = null;
  }

  function createMatch(key) {
    const queue = queues.get(key);
    if (!queue || queue.length === 0) return;

    const capacity = queue[0].playerCount;
    if (queue.length < capacity) return;

    const entries = queue.splice(0, capacity);
    if (queue.length === 0) queues.delete(key);
    else updateQueueStatus(key);

    const id = randomUUID();
    const players = entries.map((entry, index) => {
      const session = sessions.get(entry.guestToken);
      const player = {
        guestToken: entry.guestToken,
        playerId: session.playerId,
        accountId: session.accountId,
        profile: session.profile,
        displayName: entry.displayName,
        socketId: entry.socketId,
        seat: index + 1,
        connection: 'connected',
        reconnectUntil: null,
        reconnectTimer: null,
      };
      session.displayName = entry.displayName;
      session.roomId = id;
      session.queueKey = null;

      const socket = io.sockets.sockets.get(entry.socketId);
      if (socket) {
        socket.data.queueKey = null;
        socket.data.matchId = id;
        socket.join(id);
      }
      return player;
    });

    const room = {
      id,
      capacity,
      timerEnabled: entries[0].timerEnabled,
      status: 'playing',
      paused: false,
      players,
      state: createInitialGameState(),
      turnsTakenBySeat: Array(capacity + 1).fill(0),
      lastAction: null,
      result: null,
      revision: 1,
      ratingPersistence: 'pending',
      finishing: false,
      turnDeadline: null,
      turnTimer: null,
      cleanupTimer: null,
      responses: new Map(),
    };
    rooms.set(id, room);

    for (const player of players) {
      io.to(player.socketId).emit('match:joined', {
        protocolVersion: PROTOCOL_VERSION,
        matchId: id,
        seat: player.seat,
      });
    }
    startTurnTimer(room);
    publishSnapshot(room);
  }

  function recordResponse(room, player, requestId, response) {
    const key = `${player.guestToken}:${requestId}`;
    room.responses.set(key, response);
    if (room.responses.size > 500) {
      room.responses.delete(room.responses.keys().next().value);
    }
  }

  function getPlayer(room, socket) {
    return room.players.find((player) => player.socketId === socket.id);
  }

  function clearTerminalMatch(socket, session) {
    const matchIds = new Set([socket.data.matchId, session.roomId].filter(Boolean));
    for (const matchId of matchIds) {
      const room = rooms.get(matchId);
      if (room && (room.status === 'waiting' || room.status === 'playing')) continue;

      if (socket.data.matchId === matchId) {
        socket.data.matchId = null;
        socket.leave(matchId);
      }
      if (session.roomId === matchId) session.roomId = null;
    }
  }

  function handleRoll(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId', 'matchId', 'expectedRevision'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128
      || typeof payload.matchId !== 'string'
      || !Number.isInteger(payload.expectedRevision)) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid roll request.'));
      return;
    }

    const room = rooms.get(payload.matchId);
    if (!room) {
      respond(acknowledge, requestId, false, errorResponse('MATCH_NOT_FOUND', 'Match not found.'));
      return;
    }

    const player = getPlayer(room, socket);
    if (!player) {
      respond(acknowledge, requestId, false, errorResponse('NOT_IN_MATCH', 'You are not in this match.', room.revision));
      return;
    }

    const responseKey = `${player.guestToken}:${requestId}`;
    const previousResponse = room.responses.get(responseKey);
    if (previousResponse) {
      respond(acknowledge, requestId, previousResponse.ok, previousResponse);
      return;
    }

    if (room.finishing) {
      respond(acknowledge, requestId, false, errorResponse('MATCH_FINISHING', 'The match result is being saved.', room.revision));
      return;
    }

    if (payload.expectedRevision !== room.revision) {
      const response = errorResponse('STALE_REVISION', 'The match has changed. Sync and try again.', room.revision);
      socket.emit('room:snapshot', getRoomSnapshot(room));
      respond(acknowledge, requestId, false, response);
      return;
    }
    if (room.status !== 'playing') {
      respond(acknowledge, requestId, false, errorResponse('MATCH_FINISHED', 'This match is no longer active.', room.revision));
      return;
    }
    if (room.paused) {
      respond(acknowledge, requestId, false, errorResponse('PLAYER_RECONNECTING', 'The match is paused while a player reconnects.', room.revision));
      return;
    }
    if (room.state.currentPlayer !== player.seat) {
      respond(acknowledge, requestId, false, errorResponse('NOT_YOUR_TURN', 'It is another player’s turn.', room.revision));
      return;
    }

    clearTurnTimer(room);
    const rollValue = randomInt(1, 7);
    const outcome = resolveRoll(room.state, room.capacity, rollValue);
    room.turnsTakenBySeat[player.seat] += 1;
    room.state = outcome.state;
    room.lastAction = { type: 'roll', actorSeat: player.seat, rollValue };

    if (outcome.winner !== null) {
      room.state = { ...room.state, winner: outcome.winner };
      finishMatch(room, {
        reason: 'finish',
        winnerSeats: [outcome.winner],
        forfeitedSeat: null,
      });
    } else {
      room.state = advanceTurn(room.state, room.capacity);
      room.revision += 1;
      startTurnTimer(room);
      publishSnapshot(room);
    }

    const response = { protocolVersion: PROTOCOL_VERSION, requestId, ok: true, revision: room.revision };
    recordResponse(room, player, requestId, response);
    respond(acknowledge, requestId, true, response);
  }

  async function handleLeave(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId', 'matchId', 'expectedRevision'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128
      || typeof payload.matchId !== 'string'
      || !Number.isInteger(payload.expectedRevision)) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid leave request.'));
      return;
    }

    const room = rooms.get(payload.matchId);
    const player = room && getPlayer(room, socket);
    if (!room || !player) {
      respond(acknowledge, requestId, false, errorResponse('MATCH_NOT_FOUND', 'Match not found.'));
      return;
    }

    if (payload.expectedRevision !== room.revision) {
      const response = errorResponse('STALE_REVISION', 'The match has changed. Sync and try again.', room.revision);
      socket.emit('room:snapshot', getRoomSnapshot(room));
      respond(acknowledge, requestId, false, response);
      return;
    }

    if (room.status === 'waiting') {
      room.players = room.players.filter((entry) => entry.guestToken !== player.guestToken);
      room.players.forEach((entry, index) => {
        if (entry.seat !== index + 1) entry.seat = index + 1;
      });
      transferHost(room);
      room.revision += 1;
      socket.leave(room.id);
      if (room.players.length === 0) {
        closeWaitingRoom(room);
      } else {
        publishSnapshot(room);
      }
    } else if (room.status === 'playing') {
      await forfeitMatch(room, player.seat);
    }
    const session = sessions.get(player.guestToken);
    if (session?.roomId === room.id) session.roomId = null;
    socket.data.matchId = null;
    if (room.status !== 'waiting') socket.leave(room.id);
    respond(acknowledge, requestId, true, { revision: room.revision });
  }

  async function savePrivateRoomDisplayName(socket, displayName, acknowledge, requestId) {
    const session = sessions.get(socket.data.guestToken);
    if (!session) {
      respond(acknowledge, requestId, false, errorResponse('SESSION_NOT_FOUND', 'Guest session is unavailable.'));
      return null;
    }
    const cleanedName = displayName
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .replace(/\s+/g, ' ');
    if (cleanedName.length > MAX_DISPLAY_NAME_LENGTH || cleanedName.split(' ').filter(Boolean).length > 2) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_DISPLAY_NAME', 'Use at most two words and 20 characters.'));
      return null;
    }
    try {
      const identity = await guestStore.updateDisplayName(session.guestToken, cleanedName || null, session.accountId);
      session.displayName = identity.displayName;
      session.defaultDisplayName = identity.defaultDisplayName;
      session.isCustomName = identity.isCustomName;
      return session;
    } catch (error) {
      console.error('Could not persist guest display name:', error);
      respond(acknowledge, requestId, false, errorResponse('PROFILE_SAVE_FAILED', 'Could not save your player name. Please try again.'));
      return null;
    }
  }

  async function handlePrivateRoomCreate(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId', 'playerCount', 'timerEnabled', 'displayName'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128
      || (payload.playerCount !== 2 && payload.playerCount !== 3)
      || typeof payload.timerEnabled !== 'boolean'
      || typeof payload.displayName !== 'string') {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid private room create request.'));
      return;
    }

    const session = await savePrivateRoomDisplayName(socket, payload.displayName, acknowledge, requestId);
    if (!session) return;
    clearTerminalMatch(socket, session);
    const existingRoom = session.roomId ? rooms.get(session.roomId) : null;
    if (socket.data.matchId || (existingRoom && existingRoom.status !== 'finished' && existingRoom.status !== 'cancelled')) {
      respond(acknowledge, requestId, false, errorResponse('ALREADY_IN_MATCH', 'Leave your current match before creating a room.'));
      return;
    }

    const code = createPrivateRoomCode();
    const id = randomUUID();
    const host = {
      guestToken: session.guestToken,
      playerId: session.playerId,
      accountId: session.accountId,
      profile: session.profile,
      displayName: session.displayName,
      socketId: socket.id,
      seat: 1,
      connection: 'connected',
      reconnectUntil: null,
      reconnectTimer: null,
      ready: false,
      joinedAt: Date.now(),
    };
    const room = {
      id,
      code,
      private: true,
      hostSeat: 1,
      capacity: payload.playerCount,
      timerEnabled: payload.timerEnabled,
      status: 'waiting',
      paused: false,
      players: [host],
      state: null,
      turnsTakenBySeat: Array(payload.playerCount + 1).fill(0),
      lastAction: null,
      result: null,
      revision: 1,
      ratingPersistence: 'pending',
      finishing: false,
      turnDeadline: null,
      turnTimer: null,
      cleanupTimer: null,
      waitingTimer: setTimeout(() => closeWaitingRoom(room), waitingRoomTtlMs),
      responses: new Map(),
    };
    room.waitingTimer.unref?.();
    rooms.set(id, room);
    roomCodes.set(code, id);
    session.roomId = id;
    socket.data.matchId = id;
    socket.join(id);

    socket.emit('match:joined', {
      protocolVersion: PROTOCOL_VERSION,
      matchId: id,
      seat: 1,
      roomCode: code,
    });
    publishSnapshot(room);
    respond(acknowledge, requestId, true, {
      matchId: id,
      roomCode: code,
      seat: 1,
      revision: room.revision,
    });
  }

  async function handlePrivateRoomJoin(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId', 'roomCode', 'displayName'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128
      || typeof payload.roomCode !== 'string'
      || typeof payload.displayName !== 'string') {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid private room join request.'));
      return;
    }
    if (!canJoinRoomAttempt(socket)) {
      respond(acknowledge, requestId, false, errorResponse('RATE_LIMITED', 'Too many room join attempts. Please wait and try again.'));
      return;
    }

    const session = await savePrivateRoomDisplayName(socket, payload.displayName, acknowledge, requestId);
    if (!session) return;
    const code = payload.roomCode.trim().toUpperCase();
    const roomId = roomCodes.get(code);
    const room = roomId ? rooms.get(roomId) : null;
    if (!room || room.status !== 'waiting') {
      respond(acknowledge, requestId, false, errorResponse('ROOM_NOT_FOUND', 'Private room not found or no longer available.'));
      return;
    }
    clearTerminalMatch(socket, session);
    if (socket.data.matchId || (session.roomId && session.roomId !== room.id)) {
      respond(acknowledge, requestId, false, errorResponse('ALREADY_IN_MATCH', 'Leave your current match before joining a room.'));
      return;
    }
    if (room.players.length >= room.capacity) {
      respond(acknowledge, requestId, false, errorResponse('ROOM_FULL', 'This private room is full.'));
      return;
    }

    let player = room.players.find((entry) => entry.guestToken === session.guestToken);
    if (!player) {
      const seat = room.players.length + 1;
      player = {
        guestToken: session.guestToken,
        playerId: session.playerId,
        accountId: session.accountId,
        profile: session.profile,
        displayName: session.displayName,
        socketId: socket.id,
        seat,
        connection: 'connected',
        reconnectUntil: null,
        reconnectTimer: null,
        ready: false,
        joinedAt: Date.now(),
      };
      room.players.push(player);
    } else {
      clearTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
      player.socketId = socket.id;
      player.connection = 'connected';
      player.reconnectUntil = null;
    }
    session.roomId = room.id;
    socket.data.matchId = room.id;
    socket.join(room.id);
    room.revision += 1;

    socket.emit('match:joined', {
      protocolVersion: PROTOCOL_VERSION,
      matchId: room.id,
      seat: player.seat,
      roomCode: room.code,
    });
    publishSnapshot(room);
    respond(acknowledge, requestId, true, {
      matchId: room.id,
      roomCode: room.code,
      seat: player.seat,
      revision: room.revision,
    });
  }

  function handlePrivateRoomReady(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId', 'matchId', 'expectedRevision', 'ready'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || typeof payload.matchId !== 'string'
      || typeof payload.ready !== 'boolean'
      || !Number.isInteger(payload.expectedRevision)) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid ready request.'));
      return;
    }
    const room = rooms.get(payload.matchId);
    const player = room && getPlayer(room, socket);
    if (!room || !player) {
      respond(acknowledge, requestId, false, errorResponse('ROOM_NOT_FOUND', 'Private room not found.'));
      return;
    }
    if (payload.expectedRevision !== room.revision) {
      respond(acknowledge, requestId, false, errorResponse('STALE_REVISION', 'The room has changed.', room.revision));
      return;
    }
    if (room.status !== 'waiting') {
      respond(acknowledge, requestId, false, errorResponse('ROOM_ALREADY_STARTED', 'The match has already started.', room.revision));
      return;
    }
    player.ready = payload.ready;
    room.revision += 1;
    publishSnapshot(room);
    respond(acknowledge, requestId, true, { revision: room.revision });
  }

  function handlePrivateRoomStart(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId', 'matchId', 'expectedRevision'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || typeof payload.matchId !== 'string'
      || !Number.isInteger(payload.expectedRevision)) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid room start request.'));
      return;
    }
    const room = rooms.get(payload.matchId);
    const player = room && getPlayer(room, socket);
    if (!room || !player) {
      respond(acknowledge, requestId, false, errorResponse('ROOM_NOT_FOUND', 'Private room not found.'));
      return;
    }
    if (payload.expectedRevision !== room.revision) {
      respond(acknowledge, requestId, false, errorResponse('STALE_REVISION', 'The room has changed.', room.revision));
      return;
    }
    if (room.status !== 'waiting') {
      respond(acknowledge, requestId, false, errorResponse('ROOM_ALREADY_STARTED', 'The match has already started.', room.revision));
      return;
    }
    if (player.seat !== room.hostSeat) {
      respond(acknowledge, requestId, false, errorResponse('NOT_ROOM_HOST', 'Only the room host can start the match.'));
      return;
    }
    if (room.players.length !== room.capacity) {
      respond(acknowledge, requestId, false, errorResponse('ROOM_NOT_FULL', 'Wait until every seat is filled.'));
      return;
    }
    if (!room.players.every((entry) => entry.connection === 'connected')) {
      respond(acknowledge, requestId, false, errorResponse('PLAYER_RECONNECTING', 'Wait for every player to reconnect.', room.revision));
      return;
    }

    clearTimeout(room.waitingTimer);
    room.waitingTimer = null;
    room.status = 'playing';
    room.state = createInitialGameState();
    room.revision += 1;
    startTurnTimer(room);
    publishSnapshot(room);
    respond(acknowledge, requestId, true, { revision: room.revision });
  }

  async function handleQueueJoin(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    const fields = ['protocolVersion', 'requestId', 'playerCount', 'timerEnabled', 'displayName'];
    if (!hasExactFields(payload, fields)
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128
      || (payload.playerCount !== 2 && payload.playerCount !== 3)
      || typeof payload.timerEnabled !== 'boolean'
      || typeof payload.displayName !== 'string') {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid matchmaking request.'));
      return;
    }

    const displayName = payload.displayName
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .replace(/\s+/g, ' ');
    if (displayName.length > MAX_DISPLAY_NAME_LENGTH || displayName.split(' ').filter(Boolean).length > 2) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_DISPLAY_NAME', 'Use at most two words and 20 characters.'));
      return;
    }

    const session = sessions.get(socket.data.guestToken);
    if (!session) {
      respond(acknowledge, requestId, false, errorResponse('SESSION_NOT_FOUND', 'Guest session is unavailable.'));
      return;
    }
    clearTerminalMatch(socket, session);
    const existingRoom = session.roomId && rooms.get(session.roomId);
    if (socket.data.matchId || (existingRoom && existingRoom.status !== 'finished' && existingRoom.status !== 'cancelled')) {
      respond(acknowledge, requestId, false, errorResponse('ALREADY_IN_MATCH', 'Leave your current match before searching again.'));
      return;
    }
    if (session.roomId && !existingRoom) session.roomId = null;

    let identity;
    try {
      identity = await guestStore.updateDisplayName(
        session.guestToken,
        displayName || null,
        session.accountId,
      );
    } catch (error) {
      console.error('Could not persist guest display name:', error);
      respond(acknowledge, requestId, false, errorResponse('PROFILE_SAVE_FAILED', 'Could not save your player name. Please try again.'));
      return;
    }

    session.displayName = identity.displayName;
    session.defaultDisplayName = identity.defaultDisplayName;
    session.isCustomName = identity.isCustomName;
    removeFromQueue(socket);
    const key = queueKey(payload.playerCount, payload.timerEnabled);
    const queue = queues.get(key) ?? [];
    queue.push({
      socketId: socket.id,
      guestToken: session.guestToken,
      displayName: session.displayName,
      playerCount: payload.playerCount,
      timerEnabled: payload.timerEnabled,
    });
    queues.set(key, queue);
    socket.data.queueKey = key;
    session.queueKey = key;
    updateQueueStatus(key);
    respond(acknowledge, requestId, true, {
      status: 'searching',
      displayName: session.displayName,
      isCustomName: session.isCustomName,
    });
    createMatch(key);
  }

  function handleQueueCancel(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!hasExactFields(payload, ['protocolVersion', 'requestId'])
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid matchmaking cancel request.'));
      return;
    }

    removeFromQueue(socket);
    respond(acknowledge, requestId, true, { status: 'cancelled' });
  }

  function handleSync(socket, payload, acknowledge) {
    const requestId = payload?.requestId;
    if (!isObject(payload)
      || payload.protocolVersion !== PROTOCOL_VERSION
      || typeof requestId !== 'string'
      || requestId.length === 0
      || requestId.length > 128
      || typeof payload.matchId !== 'string'
      || Object.keys(payload).some((field) => !['protocolVersion', 'requestId', 'matchId', 'afterRevision'].includes(field))
      || (payload.afterRevision !== undefined && !Number.isInteger(payload.afterRevision))) {
      respond(acknowledge, requestId, false, errorResponse('INVALID_COMMAND', 'Invalid sync request.'));
      return;
    }

    const room = rooms.get(payload.matchId);
    if (!room || !getPlayer(room, socket)) {
      respond(acknowledge, requestId, false, errorResponse('MATCH_NOT_FOUND', 'Match not found.'));
      return;
    }

    socket.emit('room:snapshot', getRoomSnapshot(room));
    respond(acknowledge, requestId, true, { revision: room.revision });
  }

  function handleDisconnect(socket) {
    if (closing) return;
    const session = sessions.get(socket.data.guestToken);
    if (!session || session.socketId !== socket.id) return;

    session.socketId = null;
    if (session.queueKey) {
      const key = session.queueKey;
      const queue = queues.get(key) ?? [];
      const index = queue.findIndex((entry) => entry.socketId === socket.id);
      if (index >= 0) queue.splice(index, 1);
      if (queue.length === 0) queues.delete(key);
      else updateQueueStatus(key);
      session.queueKey = null;
      sessions.delete(session.guestToken);
      return;
    }

    const room = session.roomId ? rooms.get(session.roomId) : null;
    const player = room?.players.find((entry) => entry.guestToken === session.guestToken);
    if (!room || !player) {
      sessions.delete(session.guestToken);
      return;
    }

    player.socketId = null;
    player.connection = 'reconnecting';
    if (room.status === 'waiting') {
      player.reconnectUntil = Date.now() + reconnectGraceMs;
      player.ready = false;
      player.reconnectTimer = setTimeout(() => {
        const current = room.players.find((entry) => entry.guestToken === player.guestToken);
        if (!current || current.connection !== 'reconnecting') return;
        room.players = room.players.filter((entry) => entry.guestToken !== player.guestToken);
        room.players.forEach((entry, index) => {
          entry.seat = index + 1;
        });
        transferHost(room);
        if (room.players.length === 0) closeWaitingRoom(room);
        else {
          room.revision += 1;
          publishSnapshot(room);
        }
      }, reconnectGraceMs);
      player.reconnectTimer.unref?.();
      transferHost(room);
      room.revision += 1;
      publishSnapshot(room);
    } else if (room.status === 'playing' && !room.finishing) {
      room.paused = true;
      clearTurnTimer(room);
      player.reconnectUntil = Date.now() + reconnectGraceMs;
      player.reconnectTimer = setTimeout(() => forfeitMatch(room, player.seat), reconnectGraceMs);
      player.reconnectTimer.unref?.();
    }
    room.revision += 1;
    publishSnapshot(room);
  }

  io.use((socket, next) => {
    const requestedToken = socket.handshake.auth?.guestToken;
    const guestToken = isValidGuestToken(requestedToken)
      ? requestedToken
      : randomUUID();
    const accountToken = socket.handshake.auth?.accountToken;

    Promise.resolve()
      .then(async () => {
        let accountId = null;
        if (accountToken !== undefined) {
          if (typeof accountToken !== 'string' || typeof verifyAccountToken !== 'function') {
            throw new Error('Could not authenticate linked player account.');
          }
          accountId = await verifyAccountToken(accountToken);
        }
        const identity = await guestStore.getOrCreateGuest(guestToken, accountId);
        return { identity, accountId };
      })
      .then(({ identity, accountId }) => {
        socket.data.guestIdentity = identity;
        socket.data.accountId = accountId;
        next();
      })
      .catch((error) => {
        console.error('Could not load guest player profile:', error);
        next(new Error('Could not load your guest profile. Please retry.'));
      });
  });

  io.on('connection', (socket) => {
    const identity = socket.data.guestIdentity;
    const requestedToken = identity.guestToken;
    let session = sessions.get(requestedToken);
    if (session?.socketId && io.sockets.sockets.get(session.socketId)?.connected) {
      session = null;
    }

    let reconnectRoom = session?.roomId ? rooms.get(session.roomId) : null;
    let reconnectPlayer = reconnectRoom?.players.find((player) => player.guestToken === session.guestToken);
    if (session && (reconnectRoom?.status === 'playing' || reconnectRoom?.status === 'waiting')
      && (!reconnectPlayer || reconnectPlayer.connection !== 'reconnecting' || reconnectPlayer.reconnectUntil < Date.now())) {
      session = null;
      reconnectRoom = null;
      reconnectPlayer = null;
    }

    if (!session) {
      session = {
        guestToken: identity.guestToken,
        playerId: identity.playerId,
        accountId: socket.data.accountId,
        socketId: socket.id,
        displayName: identity.displayName,
        defaultDisplayName: identity.defaultDisplayName,
        isCustomName: identity.isCustomName,
        queueKey: null,
        roomId: null,
        profile: identity.profile,
      };
      sessions.set(session.guestToken, session);
    } else {
      session.socketId = socket.id;
    }

    socket.data.guestToken = session.guestToken;
    socket.emit('guest:session', {
      guestToken: session.guestToken,
      displayName: session.displayName,
      defaultDisplayName: session.defaultDisplayName,
      isCustomName: session.isCustomName,
      accountLinked: Boolean(session.accountId),
    });

    if (reconnectRoom && reconnectPlayer) {
      clearTimeout(reconnectPlayer.reconnectTimer);
      reconnectPlayer.reconnectTimer = null;
      reconnectPlayer.socketId = socket.id;
      reconnectPlayer.connection = 'connected';
      reconnectPlayer.reconnectUntil = null;
      socket.data.matchId = reconnectRoom.id;
      socket.join(reconnectRoom.id);
      if (reconnectRoom.status === 'waiting') {
        if (reconnectRoom.hostSeat === null) reconnectRoom.hostSeat = reconnectPlayer.seat;
        reconnectRoom.revision += 1;
        socket.emit('match:joined', {
          protocolVersion: PROTOCOL_VERSION,
          matchId: reconnectRoom.id,
          seat: reconnectPlayer.seat,
          roomCode: reconnectRoom.code,
        });
        publishSnapshot(reconnectRoom);
      } else {
        reconnectRoom.paused = reconnectRoom.players.some((player) => player.connection !== 'connected');
        reconnectRoom.revision += 1;
        socket.emit('match:joined', {
          protocolVersion: PROTOCOL_VERSION,
          matchId: reconnectRoom.id,
          seat: reconnectPlayer.seat,
        });
        startTurnTimer(reconnectRoom);
        publishSnapshot(reconnectRoom);
      }
    } else if (reconnectRoom?.status === 'finished' || reconnectRoom?.status === 'cancelled') {
      const finishedPlayer = reconnectRoom.players.find((player) => player.guestToken === session.guestToken);
      if (finishedPlayer) {
        finishedPlayer.socketId = socket.id;
        finishedPlayer.connection = 'connected';
        socket.data.matchId = reconnectRoom.id;
        socket.join(reconnectRoom.id);
        socket.emit('match:joined', {
          protocolVersion: PROTOCOL_VERSION,
          matchId: reconnectRoom.id,
          seat: finishedPlayer.seat,
        });
        socket.emit('room:snapshot', getRoomSnapshot(reconnectRoom));
      }
    }

    socket.on('matchmaking:join', (payload, acknowledge) => {
      void handleQueueJoin(socket, payload, acknowledge);
    });
    socket.on('matchmaking:cancel', (payload, acknowledge) => handleQueueCancel(socket, payload, acknowledge));
    socket.on('room:create', (payload, acknowledge) => void handlePrivateRoomCreate(socket, payload, acknowledge));
    socket.on('room:join', (payload, acknowledge) => void handlePrivateRoomJoin(socket, payload, acknowledge));
    socket.on('room:ready', (payload, acknowledge) => handlePrivateRoomReady(socket, payload, acknowledge));
    socket.on('room:start', (payload, acknowledge) => handlePrivateRoomStart(socket, payload, acknowledge));
    socket.on('turn:roll', (payload, acknowledge) => handleRoll(socket, payload, acknowledge));
    socket.on('room:leave', (payload, acknowledge) => handleLeave(socket, payload, acknowledge));
    socket.on('room:sync', (payload, acknowledge) => handleSync(socket, payload, acknowledge));
    socket.on('disconnect', () => handleDisconnect(socket));
  });

  return {
    close() {
      closing = true;
      for (const room of rooms.values()) {
        clearTurnTimer(room);
        clearReconnectTimers(room);
        clearTimeout(room.cleanupTimer);
        clearTimeout(room.waitingTimer);
      }
      queues.clear();
      rooms.clear();
      roomCodes.clear();
      roomJoinAttempts.clear();
      sessions.clear();
    },
  };
}
