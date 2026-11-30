<script>
  import { onMount, tick } from 'svelte';
  import { io } from 'socket.io-client';
  import {
    advanceTurn,
    createInitialGameState,
    FAN_FINISH,
    LEFT_FINISH,
    resolveRoll,
    RIGHT_FINISH,
    START_SPACE,
    TOTAL_SPACES,
  } from './game/rules.js';
  import { getRatingTier } from './game/scoring.js';
  import {
    firebaseAuth,
    firebaseAuthConfigured,
    getFirebaseIdToken,
    signInWithGoogle,
    signOutFromFirebase,
    subscribeToFirebaseUser,
  } from './firebase-auth.js';

  const backendOrigin = import.meta.env.VITE_BACKEND_URL?.trim().replace(/\/+$/, '') ?? '';
  const backendApiUrl = (path) => `${backendOrigin}${path}`;
  const FAN_START_POSITION = { x: 90, y: 240 };
  const FAN_SPACE_X = [250, 335, 420, 505, 590, 675, 760];
  const DICE_FACES = ['⚀', '⚁', '⚂', '⚃', '⚄', '⚅'];
  const fanTracks = [120, 240, 360].map((laneY, playerIndex) => {
    const spaces = Array.from({ length: FAN_FINISH }, (_, index) => {
      return {
        index: index + 1,
        x: FAN_SPACE_X[index],
        y: laneY,
      };
    });
    const elbow = playerIndex === 0
      ? { x: 190, y: laneY }
      : playerIndex === 2
        ? { x: 190, y: laneY }
        : FAN_START_POSITION;
    return {
      playerIndex,
      color: ['#dc4f4b', '#3976d0', '#31845b'][playerIndex],
      laneY,
      spaces,
      elbow,
      finish: spaces[spaces.length - 1],
    };
  });
  const spaces = Array.from({ length: TOTAL_SPACES }, (_, index) => ({
    index,
    label: index === START_SPACE
      ? 'START'
      : index === LEFT_FINISH
        ? 'P2 WIN'
        : index === RIGHT_FINISH
          ? 'P1 WIN'
          : String.fromCharCode(65 + Math.abs(index - START_SPACE) - 1),
  }));

  let gameState = $state(createInitialGameState());
  let position = $derived(gameState.position);
  let fanPawnLane = $derived(gameState.fanPawnLane);
  let fanPawnProgress = $derived(gameState.fanPawnProgress);
  let fanPawnPosition = $derived(fanPawnLane === null
    ? FAN_START_POSITION
    : fanTracks[fanPawnLane].spaces[fanPawnProgress - 1]);
  let player = $derived(gameState.currentPlayer);
  let playerOneName = $state('Player 1');
  let playerTwoName = $state('Player 2');
  let playerThreeName = $state('Player 3');
  let playerCount = $state(2);
  let timerEnabled = $state(true);
  let settingsOpen = $state(false);
  let settingsDrawer = $state(null);
  let settingsButton = $state(null);
  let profileOpen = $state(false);
  let profilePlayerNumber = $state(null);
  let profileDialog = $state(null);
  let profileTrigger = null;
  let onlineLobbyOpen = $state(false);
  let onlineStatus = $state('idle');
  let onlineError = $state('');
  let onlineSnapshot = $state(null);
  let onlineMatchId = $state(null);
  let onlineSeat = $state(null);
  let onlineQueuedPlayers = $state(0);
  let onlinePlayerCount = $state(2);
  let onlineTimerEnabled = $state(true);
  let privateRoomCode = $state('');
  let privateRoomJoinCode = $state('');
  let roomActionMessage = $state('');
  let onlineDisplayName = $state('');
  let onlineNameIsCustom = $state(false);
  let onlineNameEdited = $state(false);
  let firebaseUser = $state(null);
  let accountProfile = $state(null);
  let guestProfileLinked = $state(false);
  let accountProfileLoading = $state(false);
  let accountLinkBusy = $state(false);
  let accountLinkError = $state('');
  let accountLinkConflict = $state(false);
  let accountProfileRequestSequence = 0;
  let onlineSocket = null;
  let onlineGuestSession = null;
  let onlineTurnClock;
  let onlineRequestSequence = 0;
  let localSettingsBeforeOnline = null;
  let onlineMode = $derived(['roomWaiting', 'playing', 'disconnected', 'finished'].includes(onlineStatus));
  let canLinkAccount = $derived(!onlineMode && !['searching', 'connecting'].includes(onlineStatus));
  let onlineResult = $derived(onlineSnapshot?.game?.result ?? null);
  let onlineWinners = $derived((onlineResult?.winnerSeats ?? []).map((seat) => playerNames[seat - 1]));
  let privateRoomIsHost = $derived(onlineSnapshot?.room?.hostSeat === onlineSeat);
  let privateRoomIsReady = $derived(onlineSnapshot?.players?.find((player) => player.seat === onlineSeat)?.ready === true);
  let gameOver = $derived(gameState.winner !== null || (onlineMode && onlineResult !== null));
  let moving = $state(false);
  let hopping = $state(false);
  let rolling = $state(false);
  let rolledValue = $state(null);
  let gameMessage = $state('');
  let celebrationVisible = $state(false);
  let celebrationMessage = $state('');
  let celebrationId = 0;
  let lastCelebratedMatchId = null;
  let turnSeconds = $state(10);
  let pawnLeft = $state(0);
  let pawnPositioned = $state(false);
  let gameId = 0;
  let turnTimer;
  let gameMessageTimer;
  let celebrationTimer;
  let hoppingTimer;
  let boardElement = $state(null);
  let boardScrollElement = $state(null);
  const partyPieces = Array.from({ length: 32 }, (_, index) => {
    const angle = (index / 32) * Math.PI * 2;
    const distance = 90 + (index % 4) * 28;
    return {
      id: index,
      x: Math.round(Math.cos(angle) * distance),
      y: Math.round(Math.sin(angle) * distance - 30),
      rotation: (index * 71) % 360,
      color: ['#dc4f4b', '#3976d0', '#f0b52e', '#31845b', '#a765c6'][index % 5],
    };
  });

  $effect(() => {
    document.body.style.overflow = settingsOpen ? 'hidden' : '';
    return () => {
      document.body.style.overflow = '';
    };
  });

  const playerNames = $derived([playerOneName.trim() || 'Player 1', playerTwoName.trim() || 'Player 2', playerThreeName.trim() || 'Player 3']);
  const activePlayers = $derived(Array.from({ length: playerCount }, (_, index) => index + 1));
  const activePlayerName = $derived(playerNames[player - 1]);
  const activeFanTrack = $derived(fanTracks[player - 1]);
  const profileOnlinePlayer = $derived(
    onlineSnapshot?.players?.find((onlinePlayer) => onlinePlayer.seat === profilePlayerNumber) ?? null,
  );
  const profileTurnsTaken = $derived(
    profilePlayerNumber === null
      ? null
      : onlineSnapshot?.game?.turnsTakenBySeat?.[String(profilePlayerNumber)] ?? null,
  );
  const profileRating = $derived(
    onlineMode && profileOnlinePlayer
      ? profileOnlinePlayer.profile?.ratings?.[String(playerCount)] ?? null
      : null,
  );
  const profileRatedGames = $derived(
    onlineMode && profileOnlinePlayer
      ? profileOnlinePlayer.profile?.ratedGames?.[String(playerCount)] ?? null
      : null,
  );
  const profilePlacementGamesRequired = $derived(
    profileOnlinePlayer?.profile?.placementGamesRequired ?? null,
  );
  const profileTier = $derived(profileRating === null ? null : getRatingTier(profileRating));
  const profileStatus = $derived.by(() => {
    if (profilePlayerNumber === null) return '';
    if (onlineStatus === 'disconnected') return 'Reconnecting';
    if (onlineResult) {
      if (onlineResult.forfeitedSeat === profilePlayerNumber) return 'Forfeited';
      if (onlineResult.winnerSeats.includes(profilePlayerNumber)) {
        return onlineResult.winnerSeats.length > 1 ? 'Co-winner' : 'Winner';
      }
      return onlineResult.reason === 'cancelled' ? 'Match cancelled' : 'Match complete';
    }
    if (onlineMode) return player === profilePlayerNumber ? 'Current turn' : 'Waiting for turn';
    if (gameState.winner !== null) return gameState.winner === profilePlayerNumber ? 'Winner' : 'Match complete';
    return player === profilePlayerNumber ? 'Current turn' : 'Waiting for turn';
  });
  const onlineIsMyTurn = $derived(onlineStatus === 'playing' && onlineSnapshot?.game?.currentPlayerSeat === onlineSeat);
  const statusTitle = $derived(
    onlineResult?.reason === 'forfeit'
      ? `${onlineWinners.join(' & ')} ${onlineWinners.length === 1 ? 'wins' : 'win'} by forfeit`
      : onlineStatus === 'disconnected'
        ? 'Reconnecting to match'
        : gameOver
          ? `${activePlayerName} wins!`
          : `${activePlayerName}'s turn`,
  );
  const statusDetail = $derived(
    onlineStatus === 'disconnected'
      ? 'The game is paused while reconnecting'
      : onlineStatus === 'playing'
        ? onlineIsMyTurn ? 'Your turn to roll' : `${activePlayerName} to roll`
        : onlineStatus === 'finished'
          ? 'Return to local play or find another match'
        : gameOver
          ? 'Start a new game to play again'
          : `${['Red', 'Blue', 'Green'][player - 1]} to roll`,
  );

  function updatePawnPosition() {
    const cell = boardElement?.querySelector(`[data-index="${position}"]`);
    if (cell) pawnLeft = cell.offsetLeft + cell.offsetWidth / 2;
  }

  function centerPosition(behavior = 'smooth') {
    const cell = boardElement?.querySelector(`[data-index="${position}"]`);
    if (!cell || !boardScrollElement) return;

    const center = cell.offsetLeft + cell.offsetWidth / 2;
    const left = Math.max(0, center - boardScrollElement.clientWidth / 2);
    boardScrollElement.scrollTo({ left, behavior });
  }

  function setGameMessage(message) {
    gameMessage = message;
    clearTimeout(gameMessageTimer);
    gameMessageTimer = setTimeout(() => {
      gameMessage = '';
    }, 3000);
  }

  function celebrate(message) {
    celebrationMessage = message;
    celebrationVisible = true;
    celebrationId += 1;
    clearTimeout(celebrationTimer);
    const activeCelebration = celebrationId;
    celebrationTimer = setTimeout(() => {
      if (celebrationId === activeCelebration) celebrationVisible = false;
    }, 2800);
  }

  function animatePawnHop() {
    hopping = true;
    clearTimeout(hoppingTimer);
    hoppingTimer = setTimeout(() => {
      hopping = false;
    }, 380);
  }

  function wait(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
  }

  function stopTurnTimer() {
    clearInterval(turnTimer);
    turnTimer = undefined;
  }

  function startTurnTimer() {
    stopTurnTimer();
    if (!timerEnabled || onlineMode) return;
    turnSeconds = 10;
    turnTimer = setInterval(() => {
      if (gameOver) return;
      if (turnSeconds <= 1) {
        advancePlayer();
        turnSeconds = 10;
        setGameMessage(`Time's up. ${playerNames[player - 1]}'s turn`);
      } else {
        turnSeconds -= 1;
      }
    }, 1000);
  }

  function advancePlayer() {
    gameState = advanceTurn(gameState, playerCount);
  }

  function setPlayerCount(count) {
    if (onlineMode) return;
    if (playerCount === count) return;
    playerCount = count;
    startNewGame();
  }

  function setTimerEnabled(enabled) {
    if (onlineMode) return;
    timerEnabled = enabled;
    startNewGame();
  }

  function nextOnlineRequestId() {
    onlineRequestSequence += 1;
    return `web-${Date.now()}-${onlineRequestSequence}`;
  }

  function emitOnlineWithAck(eventName, payload) {
    return new Promise((resolve, reject) => {
      if (!onlineSocket?.connected) {
        reject(new Error('Not connected to the online game server.'));
        return;
      }

      onlineSocket.timeout(5_000).emit(eventName, payload, (error, response) => {
        if (error) reject(new Error('The server did not respond. Please try again.'));
        else resolve(response);
      });
    });
  }

  function applyOnlineSnapshot(snapshot) {
    if (!snapshot || snapshot.protocolVersion !== 1 || snapshot.stateVersion !== 2) {
      onlineError = 'The server sent an unsupported game state.';
      setGameMessage(onlineError);
      return;
    }
    if (onlineSnapshot && snapshot.revision <= onlineSnapshot.revision) return;

    const previousRevision = onlineSnapshot?.revision;
    const previousRatingPersistence = onlineSnapshot?.room.ratingPersistence;
    onlineSnapshot = snapshot;
    if (snapshot.room.ratingPersistence === 'failed'
      && previousRatingPersistence !== 'failed') {
      setGameMessage('Match ended, but one or more scores could not be saved.');
    }
    playerCount = snapshot.room.capacity;
    timerEnabled = snapshot.room.turnTimerSeconds !== null;
    for (const onlinePlayer of snapshot.players) {
      if (onlinePlayer.seat === 1) playerOneName = onlinePlayer.displayName;
      if (onlinePlayer.seat === 2) playerTwoName = onlinePlayer.displayName;
      if (onlinePlayer.seat === 3) playerThreeName = onlinePlayer.displayName;
    }

    if (snapshot.game) {
      gameState = {
        position: snapshot.game.pawn.position,
        fanPawnLane: snapshot.game.pawn.lane === null ? null : snapshot.game.pawn.lane - 1,
        fanPawnProgress: snapshot.game.pawn.progress,
        currentPlayer: snapshot.game.currentPlayerSeat ?? snapshot.game.result?.winnerSeats?.[0] ?? 1,
        winner: snapshot.game.result?.reason === 'finish' ? snapshot.game.result.winnerSeats[0] : null,
      };
      rolledValue = snapshot.game.lastAction?.type === 'roll' ? snapshot.game.lastAction.rollValue : null;
    }

    if (snapshot.room.status === 'playing') {
      onlineStatus = 'playing';
      stopTurnTimer();
      moving = false;
    } else if (snapshot.room.status === 'waiting') {
      onlineStatus = 'roomWaiting';
      privateRoomCode = snapshot.room.roomCode ?? privateRoomCode;
      stopTurnTimer();
      moving = false;
    } else if (snapshot.room.status === 'finished' || snapshot.room.status === 'cancelled') {
      onlineStatus = 'finished';
      stopTurnTimer();
      moving = false;
    }

    if (snapshot.game?.lastAction && previousRevision !== undefined) {
      const action = snapshot.game.lastAction;
      if (action.type === 'roll') {
        setGameMessage(`${playerNames[action.actorSeat - 1]} rolled a ${action.rollValue}`);
        animatePawnHop();
      } else if (action.type === 'timeout') {
        setGameMessage(`Time's up. ${playerNames[snapshot.game.currentPlayerSeat - 1]}'s turn`);
      } else if (action.type === 'forfeit') {
        setGameMessage(`${playerNames[action.actorSeat - 1]} left the match`);
      }
    }
    if (snapshot.game?.result?.winnerSeats?.length
      && lastCelebratedMatchId !== snapshot.room.roomId) {
      lastCelebratedMatchId = snapshot.room.roomId;
      const winners = snapshot.game.result.winnerSeats
        .map((seat) => snapshot.players.find((onlinePlayer) => onlinePlayer.seat === seat)?.displayName)
        .filter(Boolean);
      const message = `${winners.join(' & ')} ${winners.length === 1 ? 'wins' : 'win'}!`;
      setGameMessage(message);
      celebrate(message);
    }
    if (snapshot.game?.lastAction?.type === 'timeout') rolledValue = null;
    if (previousRevision === undefined) onlineError = '';

    tick().then(() => {
      if (snapshot.room.capacity === 2) {
        updatePawnPosition();
        centerPosition();
      } else {
        boardScrollElement?.scrollTo({ left: 0, behavior: 'auto' });
      }
    });
  }

  function bindOnlineSocket(socket) {
    socket.on('guest:session', (session) => {
      onlineGuestSession = session;
      if (typeof session?.guestToken === 'string') {
        localStorage.setItem('dice-around-guest-token', session.guestToken);
      }
      if (!onlineNameEdited) {
        if (typeof session?.displayName === 'string') onlineDisplayName = session.displayName;
        onlineNameIsCustom = session?.isCustomName === true;
      }
    });
    socket.on('connect', () => {
      onlineError = '';
      if (onlineStatus === 'connecting' || onlineStatus === 'error') {
        onlineStatus = onlineMatchId ? 'disconnected' : 'idle';
      }
    });
    socket.on('connect_error', (error) => {
      onlineError = error.message || 'Could not connect to the online game server.';
      onlineStatus = onlineMatchId ? 'disconnected' : 'error';
    });
    socket.on('matchmaking:status', (status) => {
      if (status?.status === 'searching') onlineQueuedPlayers = status.queuedPlayers;
    });
    socket.on('match:joined', (match) => {
      if (!localSettingsBeforeOnline) {
        localSettingsBeforeOnline = {
          playerCount,
          timerEnabled,
          playerOneName,
          playerTwoName,
          playerThreeName,
        };
      }
      onlineMatchId = match.matchId;
      onlineSeat = match.seat;
      privateRoomCode = match.roomCode ?? privateRoomCode;
      onlineStatus = match.roomCode ? 'roomWaiting' : 'playing';
      onlineError = '';
      roomActionMessage = '';
      if (!match.roomCode) onlineLobbyOpen = false;
      stopTurnTimer();
      lastCelebratedMatchId = null;
      setGameMessage(match.roomCode ? `Private room ${match.roomCode} is ready` : 'Online match found');
    });
    socket.on('room:snapshot', applyOnlineSnapshot);
    socket.on('disconnect', () => {
      onlineGuestSession = null;
      if (onlineMatchId) {
        onlineStatus = 'disconnected';
      } else if (onlineStatus === 'searching') {
        onlineStatus = 'idle';
        setGameMessage('Disconnected. Your search was cancelled.');
      }
    });
  }

  function waitForOnlineGuestSession(socket) {
    if (onlineGuestSession) return Promise.resolve(onlineGuestSession);

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        cleanUp();
        reject(new Error('The server did not create a guest profile. Please try again.'));
      }, 5_000);
      const cleanUp = () => {
        clearTimeout(timeout);
        socket.off('guest:session', handleSession);
        socket.off('connect_error', handleError);
        socket.off('disconnect', handleDisconnect);
      };
      const handleSession = (session) => {
        cleanUp();
        resolve(session);
      };
      const handleError = (error) => {
        cleanUp();
        reject(error);
      };
      const handleDisconnect = () => {
        cleanUp();
        reject(new Error('Disconnected before the guest profile was loaded.'));
      };

      socket.once('guest:session', handleSession);
      socket.once('connect_error', handleError);
      socket.once('disconnect', handleDisconnect);
    });
  }

  async function connectOnlineSocket() {
    if (firebaseAuth?.currentUser && !accountProfile) {
      await loadAccountProfile(firebaseAuth.currentUser);
    }
    if (!onlineSocket) {
      onlineSocket = io(backendOrigin || undefined, {
        autoConnect: false,
      });
      onlineSocket.auth = (callback) => {
        const guestToken = localStorage.getItem('dice-around-guest-token');
        const accountTokenPromise = guestProfileLinked
          ? getFirebaseIdToken()
          : Promise.resolve(null);
        void accountTokenPromise
          .then((accountToken) => callback({
            ...(guestToken ? { guestToken } : {}),
            ...(accountToken ? { accountToken } : {}),
          }))
          .catch((error) => {
            onlineError = error.message || 'Could not refresh account authentication.';
            callback({ ...(guestToken ? { guestToken } : {}), accountToken: 'invalid' });
          });
      };
      bindOnlineSocket(onlineSocket);
    }
    if (!onlineSocket.connected) {
      onlineStatus = 'connecting';
      await new Promise((resolve, reject) => {
        const cleanUp = () => {
          onlineSocket.off('connect', handleConnect);
          onlineSocket.off('connect_error', handleError);
        };
        const handleConnect = () => {
          cleanUp();
          resolve();
        };
        const handleError = (error) => {
          cleanUp();
          reject(error);
        };

        onlineSocket.once('connect', handleConnect);
        onlineSocket.once('connect_error', handleError);
        onlineSocket.connect();
      });
    }

    await waitForOnlineGuestSession(onlineSocket);
    return onlineSocket;
  }

  async function searchOnline() {
    onlineError = '';
    try {
      await connectOnlineSocket();
      onlineStatus = 'searching';
      const response = await emitOnlineWithAck('matchmaking:join', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        playerCount: onlinePlayerCount,
        timerEnabled: onlineTimerEnabled,
        displayName: onlineNameIsCustom ? onlineDisplayName.trim() : '',
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not join matchmaking.');
      if (typeof response.displayName === 'string') onlineDisplayName = response.displayName;
      onlineNameIsCustom = response.isCustomName === true;
      onlineNameEdited = false;
    } catch (error) {
      onlineError = error.message;
      if (!onlineMatchId) onlineStatus = onlineSocket?.connected ? 'idle' : 'error';
      setGameMessage(onlineError);
    }
  }

  async function createPrivateRoom() {
    roomActionMessage = '';
    try {
      await connectOnlineSocket();
      onlineStatus = 'connecting';
      const response = await emitOnlineWithAck('room:create', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        playerCount: onlinePlayerCount,
        timerEnabled: onlineTimerEnabled,
        displayName: onlineNameIsCustom ? onlineDisplayName.trim() : '',
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not create the private room.');
      privateRoomCode = response.roomCode;
      onlineMatchId = response.matchId;
      onlineSeat = response.seat;
      onlineStatus = 'roomWaiting';
    } catch (error) {
      onlineError = error.message;
      if (!onlineMatchId) onlineStatus = onlineSocket?.connected ? 'idle' : 'error';
      setGameMessage(onlineError);
    }
  }

  async function joinPrivateRoom() {
    roomActionMessage = '';
    try {
      await connectOnlineSocket();
      onlineStatus = 'connecting';
      const response = await emitOnlineWithAck('room:join', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        roomCode: privateRoomJoinCode.trim(),
        displayName: onlineNameIsCustom ? onlineDisplayName.trim() : '',
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not join the private room.');
      privateRoomCode = response.roomCode;
      onlineMatchId = response.matchId;
      onlineSeat = response.seat;
      onlineStatus = 'roomWaiting';
    } catch (error) {
      onlineError = error.message;
      if (!onlineMatchId) onlineStatus = onlineSocket?.connected ? 'idle' : 'error';
      setGameMessage(onlineError);
    }
  }

  async function copyPrivateRoomCode() {
    roomActionMessage = '';
    try {
      await navigator.clipboard.writeText(privateRoomCode);
      roomActionMessage = 'Room code copied';
    } catch (error) {
      console.error('Could not copy private room code:', error);
      roomActionMessage = 'Could not copy the room code. Please select and copy it.';
    }
  }

  async function setPrivateRoomReady(ready) {
    if (!onlineMatchId || !onlineSnapshot) return;
    try {
      const response = await emitOnlineWithAck('room:ready', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        matchId: onlineMatchId,
        expectedRevision: onlineSnapshot.revision,
        ready,
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not update ready status.');
    } catch (error) {
      onlineError = error.message;
      setGameMessage(onlineError);
    }
  }

  async function startPrivateRoom() {
    if (!onlineMatchId || !onlineSnapshot) return;
    try {
      const response = await emitOnlineWithAck('room:start', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        matchId: onlineMatchId,
        expectedRevision: onlineSnapshot.revision,
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not start the private room.');
    } catch (error) {
      onlineError = error.message;
      setGameMessage(onlineError);
    }
  }

  async function cancelOnlineSearch() {
    try {
      const response = await emitOnlineWithAck('matchmaking:cancel', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not cancel matchmaking.');
      onlineStatus = 'idle';
      onlineQueuedPlayers = 0;
    } catch (error) {
      onlineError = error.message;
      setGameMessage(onlineError);
    }
  }

  async function leaveOnlineMatch() {
    if (!onlineMatchId || !onlineSnapshot) return;
    try {
      const response = await emitOnlineWithAck('room:leave', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        matchId: onlineMatchId,
        expectedRevision: onlineSnapshot.revision,
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'Could not leave the match.');
      onlineMatchId = null;
      onlineSeat = null;
      onlineSnapshot = null;
      onlineStatus = 'idle';
      onlineLobbyOpen = false;
      if (localSettingsBeforeOnline) {
        playerCount = localSettingsBeforeOnline.playerCount;
        timerEnabled = localSettingsBeforeOnline.timerEnabled;
        playerOneName = localSettingsBeforeOnline.playerOneName;
        playerTwoName = localSettingsBeforeOnline.playerTwoName;
        playerThreeName = localSettingsBeforeOnline.playerThreeName;
        localSettingsBeforeOnline = null;
      }
      await startNewGame();
    } catch (error) {
      onlineError = error.message;
      setGameMessage(onlineError);
    }
  }

  async function rollOnlineTurn() {
    if (!onlineMatchId || !onlineSnapshot || !onlineIsMyTurn || moving) return;
    moving = true;
    onlineError = '';
    try {
      const response = await emitOnlineWithAck('turn:roll', {
        protocolVersion: 1,
        requestId: nextOnlineRequestId(),
        matchId: onlineMatchId,
        expectedRevision: onlineSnapshot.revision,
      });
      if (!response?.ok) throw new Error(response?.error?.message || 'The roll was rejected.');
    } catch (error) {
      onlineError = error.message;
      setGameMessage(onlineError);
    } finally {
      moving = false;
    }
  }

  function openOnlineLobby() {
    onlineLobbyOpen = true;
    if (onlineStatus === 'idle' || onlineStatus === 'error') {
      onlinePlayerCount = playerCount;
      onlineTimerEnabled = timerEnabled;
    }
  }

  async function rollDice() {
    if (onlineMode) {
      if (onlineStatus === 'playing') await rollOnlineTurn();
      return;
    }
    if (gameOver || moving) return;

    stopTurnTimer();
    moving = true;
    rolling = true;
    const currentGame = gameId;
    const rollerName = activePlayerName;
    const roll = 1 + Math.floor(Math.random() * 6);
    await wait(550);
    if (currentGame !== gameId) return;

    rolling = false;
    rolledValue = roll;

    const outcome = resolveRoll(gameState, playerCount, roll);

    if (outcome.overshotFinish) {
      const requiredScore = outcome.requiredScore;
      advancePlayer();
      startTurnTimer();
      setGameMessage(`${rollerName} rolled ${roll}; needed ${requiredScore} to finish. ${activePlayerName}'s turn.`);
    } else {
      for (const stepState of outcome.steps) {
        hopping = false;
        await tick();
        hopping = true;
        gameState = stepState;
        await tick();
        if (playerCount === 2) {
          updatePawnPosition();
          centerPosition();
        }
        await wait(360);
        if (currentGame !== gameId) return;
      }
      gameState = outcome.state;
      if (outcome.winner !== null) {
        stopTurnTimer();
        const message = `${rollerName} wins the race!`;
        setGameMessage(`${rollerName} rolled ${roll} and wins!`);
        celebrate(message);
      } else {
        advancePlayer();
        startTurnTimer();
        setGameMessage(`${rollerName} rolled ${roll}. ${activePlayerName}'s turn.`);
      }
    }
    hopping = false;
    moving = false;
  }

  async function startNewGame() {
    if (onlineMode) return;
    gameId += 1;
    stopTurnTimer();
    gameState = createInitialGameState();
    moving = false;
    hopping = false;
    rolling = false;
    rolledValue = null;
    clearTimeout(gameMessageTimer);
    gameMessage = '';
    await tick();
    if (playerCount === 3) {
      boardScrollElement?.scrollTo({ left: 0, behavior: 'auto' });
    } else {
      updatePawnPosition();
      centerPosition();
    }
    if (timerEnabled) startTurnTimer();
    setGameMessage('New game started');
  }

  function closeSettings() {
    settingsOpen = false;
    tick().then(() => settingsButton?.focus());
  }

  async function openPlayerProfile(playerNumber, event) {
    profilePlayerNumber = playerNumber;
    profileTrigger = event.currentTarget;
    profileOpen = true;
    await tick();
    profileDialog?.querySelector('button')?.focus();
  }

  function closePlayerProfile() {
    profileOpen = false;
    tick().then(() => profileTrigger?.focus());
  }

  async function loadAccountProfile(user) {
    if (!user) {
      accountProfile = null;
      return;
    }

    const requestSequence = ++accountProfileRequestSequence;
    accountProfileLoading = true;
    try {
      const idToken = await user.getIdToken();
      const guestToken = localStorage.getItem('dice-around-guest-token') ?? crypto.randomUUID();
      localStorage.setItem('dice-around-guest-token', guestToken);
      const linkStatusResponse = await fetch(backendApiUrl('/api/profile/link-status'), {
        headers: {
          authorization: `Bearer ${idToken}`,
          'x-guest-token': guestToken,
        },
      });
      const linkStatus = await linkStatusResponse.json();
      if (!linkStatusResponse.ok) {
        if (requestSequence === accountProfileRequestSequence
          && firebaseAuth?.currentUser?.uid === user.uid) {
          accountLinkConflict = linkStatusResponse.status === 409;
        }
        throw new Error(linkStatus.error || 'Could not check your guest profile link.');
      }
      if (requestSequence !== accountProfileRequestSequence
        || firebaseAuth?.currentUser?.uid !== user.uid) return;
      guestProfileLinked = linkStatus.linked === true;

      const response = await fetch(backendApiUrl('/api/account/profile'), {
        headers: { authorization: `Bearer ${idToken}` },
      });
      const body = await response.json();
      if (requestSequence !== accountProfileRequestSequence
        || firebaseAuth?.currentUser?.uid !== user.uid) return;
      if (response.status === 404) {
        accountProfile = null;
        return;
      }
      if (!response.ok) throw new Error(body.error || 'Could not load your account profile.');
      accountProfile = body;
    } catch (error) {
      if (requestSequence === accountProfileRequestSequence) {
        accountLinkError = error.message || 'Could not load your account profile.';
      }
    } finally {
      if (requestSequence === accountProfileRequestSequence) accountProfileLoading = false;
    }
  }

  async function linkGuestProfile() {
    accountLinkError = '';
    accountLinkConflict = false;
    accountLinkBusy = true;
    try {
      const user = firebaseAuth?.currentUser ?? await signInWithGoogle();
      firebaseUser = user;
      const guestToken = onlineGuestSession?.guestToken
        ?? localStorage.getItem('dice-around-guest-token')
        ?? crypto.randomUUID();
      localStorage.setItem('dice-around-guest-token', guestToken);

      const idToken = await user.getIdToken();
      const response = await fetch(backendApiUrl('/api/profile/link'), {
        method: 'POST',
        headers: {
          authorization: `Bearer ${idToken}`,
          'x-guest-token': guestToken,
        },
      });
      const body = await response.json();
      if (!response.ok) {
        accountLinkConflict = response.status === 409;
        throw new Error(body.error || 'Could not link this guest profile.');
      }

      accountProfileRequestSequence += 1;
      accountProfileLoading = false;
      accountProfile = body;
      guestProfileLinked = true;
      setGameMessage('Guest profile linked to your Google account.');
      if (onlineSocket?.connected) {
        onlineSocket.disconnect();
        onlineSocket.connect();
      }
    } catch (error) {
      accountLinkError = error.message || 'Could not link this guest profile.';
      setGameMessage(accountLinkError);
    } finally {
      accountLinkBusy = false;
    }
  }

  async function switchGoogleAccount() {
    try {
      await signOutFromFirebase();
      accountProfile = null;
      guestProfileLinked = false;
      accountLinkConflict = false;
      await linkGuestProfile();
    } catch (error) {
      accountLinkError = error.message || 'Could not switch Google accounts.';
    }
  }

  async function openSettings() {
    settingsOpen = true;
    await tick();
    settingsDrawer?.querySelector('button')?.focus();
  }

  onMount(() => {
    const unsubscribeFirebaseUser = subscribeToFirebaseUser((user) => {
      firebaseUser = user;
      accountProfile = null;
      guestProfileLinked = false;
      accountLinkError = '';
      accountLinkConflict = false;
      if (user) void loadAccountProfile(user);
    }, (error) => {
      accountLinkError = error.message || 'Could not load Google account state.';
    });
    updatePawnPosition();
    centerPosition('auto');
    requestAnimationFrame(() => {
      pawnPositioned = true;
    });
    startTurnTimer();
    onlineTurnClock = setInterval(() => {
      if (!onlineMode || !onlineSnapshot?.turnDeadline) return;
      turnSeconds = Math.max(0, Math.ceil((Date.parse(onlineSnapshot.turnDeadline) - Date.now()) / 1000));
    }, 250);
    const handleResize = () => {
      updatePawnPosition();
      centerPosition('auto');
    };
    const handleKeydown = (event) => {
      if (event.key !== 'Escape') return;
      if (profileOpen) closePlayerProfile();
      else if (onlineLobbyOpen) onlineLobbyOpen = false;
      else if (settingsOpen) closeSettings();
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeydown);
    return () => {
      stopTurnTimer();
      clearInterval(onlineTurnClock);
      clearTimeout(gameMessageTimer);
      clearTimeout(celebrationTimer);
      clearTimeout(hoppingTimer);
      onlineSocket?.disconnect();
      unsubscribeFirebaseUser();
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeydown);
    };
  });
</script>

<main class="game-shell mx-auto w-[min(1200px,calc(100%-32px))] sm:w-[min(1200px,calc(100%-48px))]" class:three-player-layout={playerCount === 3}>
  <header class="game-header">
    <div class="game-brand">
      <h1>Dice Around</h1>
      <p>One pawn. Multiple players. Race to your finish.</p>
    </div>
    <div class="header-actions">
      <div class="player-tabs" aria-label="Players">
        {#each activePlayers as playerNumber (playerNumber)}
          <button
            class="player-tab"
            class:active={player === playerNumber}
            class:tab-red={playerNumber === 1}
            class:tab-blue={playerNumber === 2}
            class:tab-green={playerNumber === 3}
            type="button"
            aria-label={`Show ${playerNames[playerNumber - 1]} profile`}
            aria-haspopup="dialog"
            aria-expanded={profileOpen && profilePlayerNumber === playerNumber}
            aria-current={player === playerNumber ? 'true' : undefined}
            onclick={(event) => openPlayerProfile(playerNumber, event)}
          >
            <span class="player-dot"></span><span>{playerNames[playerNumber - 1]}</span>
          </button>
        {/each}
      </div>
      {#if !onlineMode}
        <button class="reset-button header-new-game" type="button" aria-label="New game" title="New game" onclick={startNewGame}>
          <span class="header-new-game-icon" aria-hidden="true">↻</span>
        </button>
      {/if}
      <button class="online-button" type="button" aria-label="Open online matchmaking" onclick={openOnlineLobby}>
        {onlineStatus === 'searching' ? 'Searching…' : onlineMode ? 'Online match' : 'Play online'}
      </button>
      <button bind:this={settingsButton} class="settings-button" type="button" aria-label="Open game settings" aria-expanded={settingsOpen} onclick={openSettings}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7Z"/><path d="m19.4 15 .1.1 1.4 1.1-1.4 2.4-1.7-.7a8.3 8.3 0 0 1-1.5.9l-.3 1.8h-2.8l-.3-1.8a8.3 8.3 0 0 1-1.5-.9l-1.7.7-1.4-2.4 1.4-1.1a7 7 0 0 1 0-1.8l-1.4-1.1 1.4-2.4 1.7.7a8.3 8.3 0 0 1 1.5-.9l.3-1.8h2.8l.3 1.8a8.3 8.3 0 0 1 1.5.9l1.7-.7 1.4 2.4-1.4 1.1a7 7 0 0 1 0 1.7Z"/></svg>
      </button>
    </div>
  </header>

  {#if settingsOpen}
    <button class="drawer-scrim" type="button" aria-label="Close settings" onclick={closeSettings}></button>
    <div bind:this={settingsDrawer} class="settings-drawer" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <div class="drawer-header">
        <div><p>GAME CONFIGURATION</p><h2 id="settings-title">Settings</h2></div>
        <button class="drawer-close" type="button" aria-label="Close settings" onclick={closeSettings}>×</button>
      </div>

      <div class="drawer-section">
        <span class="drawer-label">Players</span>
        <div class="mode-switch" role="group" aria-label="Number of players">
          <button type="button" class:chosen={playerCount === 2} aria-pressed={playerCount === 2} disabled={onlineMode} onclick={() => setPlayerCount(2)}>2 players</button>
          <button type="button" class:chosen={playerCount === 3} aria-pressed={playerCount === 3} disabled={onlineMode} onclick={() => setPlayerCount(3)}>3 players</button>
        </div>
      </div>

      <div class="drawer-section timer-setting">
        <span class="timer-setting-copy"><strong>Turn timer</strong><small>10 seconds per turn</small></span>
        <input class="timer-toggle" type="checkbox" checked={timerEnabled} disabled={onlineMode} onchange={(event) => setTimerEnabled(event.currentTarget.checked)} aria-label="Enable 10-second turn timer" />
      </div>

      <div class="drawer-section name-settings-drawer">
        <span class="drawer-label">Player names</span>
        <label class="name-field"><span>Red player</span><input bind:value={playerOneName} maxlength="20" autocomplete="off" disabled={onlineMode} aria-label="Red player name" /></label>
        <label class="name-field"><span>Blue player</span><input bind:value={playerTwoName} maxlength="20" autocomplete="off" disabled={onlineMode} aria-label="Blue player name" /></label>
        {#if playerCount === 3}
          <label class="name-field"><span>Green player</span><input bind:value={playerThreeName} maxlength="20" autocomplete="off" disabled={onlineMode} aria-label="Green player name" /></label>
        {/if}
      </div>

      <p class="settings-note">{onlineMode ? 'Game settings are locked during an online match.' : 'Changing the player count or timer starts a new game.'}</p>
    </div>
  {/if}

  <section class="game-area" class:three-player-panel={playerCount === 3} aria-label="Dice Around game board">
    <div class="board-scroll" bind:this={boardScrollElement}>
      {#if playerCount === 2}
        <div class="board" bind:this={boardElement}>
          {#each spaces as space (space.index)}
            <div data-index={space.index} class="cell" class:start={space.index === START_SPACE} class:finish-left={space.index === LEFT_FINISH} class:finish-right={space.index === RIGHT_FINISH}>
              <span class="cell-label">{space.label}</span>
            </div>
          {/each}
          <div
            class="pawn"
            class:blue={player === 2}
            class:positioned={pawnPositioned}
            class:hopping
            style:left={`${pawnLeft}px`}
            role="img"
            aria-label={`${activePlayerName} pawn, space ${position + 1}`}
          >
            <svg viewBox="0 0 48 68" width="100%" height="100%" aria-hidden="true">
              <circle cx="24" cy="13" r="10" fill="currentColor" />
              <path d="M17 25h14l-2 6c1 9 5 15 9 21H10c4-6 8-12 9-21z" fill="currentColor" />
              <path d="M10 52h28l3 5v5H7v-5z" fill="currentColor" />
              <path d="M15 29h18" fill="none" stroke="white" stroke-opacity=".3" stroke-width="2" stroke-linecap="round" />
              <path d="M12 57h24" fill="none" stroke="white" stroke-opacity=".25" stroke-width="2" stroke-linecap="round" />
            </svg>
          </div>
        </div>
      {:else}
        <div class="fan-board" aria-label="Three-player board with a shared start and three routes">
          <svg class="fan-art" viewBox="0 0 800 480" role="img" aria-label="Three race routes with a shared start and horizontal lanes">
            {#each fanTracks as track (track.playerIndex)}
              <polyline
                points={`${FAN_START_POSITION.x},${FAN_START_POSITION.y} ${track.elbow.x},${track.elbow.y} ${track.spaces[0].x},${track.spaces[0].y} ${track.finish.x},${track.finish.y}`}
                fill="none"
                stroke={track.color}
                stroke-opacity=".18"
                stroke-width="20"
                stroke-linejoin="round"
                stroke-linecap="round"
              />
              <polyline
                points={`${FAN_START_POSITION.x},${FAN_START_POSITION.y} ${track.elbow.x},${track.elbow.y} ${track.spaces[0].x},${track.spaces[0].y} ${track.finish.x},${track.finish.y}`}
                fill="none"
                stroke={track.color}
                stroke-opacity=".72"
                stroke-width="2"
                stroke-linejoin="round"
                stroke-linecap="round"
              />
              {#each track.spaces as fanSpace (fanSpace.index)}
                <circle cx={fanSpace.x} cy={fanSpace.y} r="15" fill={fanSpace.index === FAN_FINISH ? track.color : '#ffffff'} stroke={track.color} stroke-width="2" />
                <text x={fanSpace.x} y={fanSpace.y + 3} text-anchor="middle" class="fan-space-label">{fanSpace.index === FAN_FINISH ? 'FIN' : String.fromCharCode(64 + fanSpace.index)}</text>
              {/each}
              <text x={track.spaces[0].x} y={track.laneY - 28} text-anchor="start" fill={track.color} class="fan-player-label">{playerNames[track.playerIndex]}</text>
            {/each}
            <circle cx={FAN_START_POSITION.x} cy={FAN_START_POSITION.y} r="28" fill="#ffffff" stroke="#8ba18e" stroke-width="3" />
            <text x={FAN_START_POSITION.x} y={FAN_START_POSITION.y + 4} text-anchor="middle" class="fan-start-label">START</text>
          </svg>
          <div
            class="fan-pawn"
            class:at-start={fanPawnLane === null}
            class:hopping
            style:left={`${(fanPawnPosition.x / 800) * 100}%`}
            style:top={`${(fanPawnPosition.y / 480) * 100}%`}
            style:--pawn-color={activeFanTrack.color}
            role="img"
            aria-label={`Shared pawn, ${activePlayerName}'s turn, ${fanPawnLane === null ? 'shared start' : `${playerNames[fanPawnLane]} lane, space ${fanPawnProgress}`}`}
          >
            <svg viewBox="0 0 48 68" aria-hidden="true">
              <circle cx="24" cy="13" r="10" fill="currentColor" />
              <path d="M17 25h14l-2 6c1 9 5 15 9 21H10c4-6 8-12 9-21z" fill="currentColor" />
              <path d="M10 52h28l3 5v5H7v-5z" fill="currentColor" />
            </svg>
          </div>
        </div>
      {/if}
    </div>

  </section>

  <div class="controls-dock">
    <div class="controls-inner">
      <button class="roll-button" type="button" onclick={rollDice} disabled={gameOver || moving || onlineStatus === 'connecting' || onlineStatus === 'searching' || onlineStatus === 'disconnected' || (onlineStatus === 'playing' && !onlineIsMyTurn)}>
        <span aria-hidden="true">⚄</span> Roll dice
      </button>
      <div class="dice" class:rolling role="img" aria-label={rolling ? 'Rolling dice' : rolledValue ? `Dice rolled ${rolledValue}` : 'Dice not rolled'}>
        {rolledValue ? DICE_FACES[rolledValue - 1] : '⚄'}
      </div>
      {#if timerEnabled}
        <div class="turn-timer dock-turn-timer" class:urgent={turnSeconds <= 3} role="timer" aria-label={`${activePlayerName}, ${turnSeconds} seconds remaining`}>
          <svg class="timer-ring" viewBox="0 0 44 44" aria-hidden="true">
            <circle class="timer-ring-track" cx="22" cy="22" r="18" pathLength="100"></circle>
            <circle
              class="timer-ring-progress"
              cx="22"
              cy="22"
              r="18"
              pathLength="100"
              stroke-dasharray="100"
              stroke-dashoffset={100 - turnSeconds * 10}
            ></circle>
          </svg>
          <strong>{turnSeconds}</strong>
        </div>
      {/if}
      <div class="control-status" role="status" aria-live="polite">
        {statusTitle}<small class:game-message={Boolean(gameMessage)}>{gameMessage || statusDetail}</small>
      </div>
      {#if onlineMode}
        <button class="reset-button" type="button" onclick={leaveOnlineMatch} disabled={onlineStatus === 'disconnected'}>{onlineStatus === 'finished' ? 'Back to local' : 'Leave match'}</button>
      {/if}
    </div>
  </div>
</main>

{#if profileOpen && profilePlayerNumber !== null}
  <div
    class="online-modal-backdrop"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) closePlayerProfile();
    }}
  >
    <dialog bind:this={profileDialog} open class="online-modal player-profile-dialog" aria-modal="true" aria-labelledby="profile-title">
      <header class="online-modal-header profile-modal-header">
        <div class="profile-avatar" class:tab-red={profilePlayerNumber === 1} class:tab-blue={profilePlayerNumber === 2} class:tab-green={profilePlayerNumber === 3} aria-hidden="true">
          {playerNames[profilePlayerNumber - 1].slice(0, 1).toUpperCase()}
        </div>
        <div class="profile-heading">
          <p>PLAYER PROFILE</p>
          <h2 id="profile-title">{playerNames[profilePlayerNumber - 1]}</h2>
        </div>
        <button class="drawer-close" type="button" aria-label="Close player profile" onclick={closePlayerProfile}>×</button>
      </header>

      <div class="profile-details">
        <div class="profile-detail"><span>Player</span><strong>Player {profilePlayerNumber}</strong></div>
        <div class="profile-detail"><span>Color</span><strong>{['Red', 'Blue', 'Green'][profilePlayerNumber - 1]}</strong></div>
        <div class="profile-detail"><span>Match status</span><strong>{profileStatus}</strong></div>
        <div class="profile-detail">
          <span>Connection</span>
          <strong>
            {onlineMode
              ? profileOnlinePlayer?.connection === 'reconnecting' ? 'Reconnecting' : 'Connected guest'
              : 'Local player'}
          </strong>
        </div>
        {#if profileTurnsTaken !== null}
          <div class="profile-detail"><span>Turns taken this match</span><strong>{profileTurnsTaken}</strong></div>
        {:else if !onlineMode}
          <div class="profile-detail"><span>Turns taken this match</span><strong>Not tracked yet</strong></div>
        {/if}
      </div>

      <div class="profile-rating">
        <span>{playerCount}-player score</span>
        {#if profileRating !== null}
          <strong>{profileRating.toLocaleString()} · {profileTier}</strong>
          {#if profileRatedGames !== null && profilePlacementGamesRequired !== null && profileRatedGames < profilePlacementGamesRequired}
            <small>Placement games · {profileRatedGames}/{profilePlacementGamesRequired} completed</small>
          {:else if profileRatedGames !== null}
            <small>{profileRatedGames} rated games completed</small>
          {/if}
          <small>Guest ratings are saved to your player profile.</small>
        {:else}
          <strong>Unrated</strong>
          <small>Local games don’t change online ratings.</small>
        {/if}
      </div>

      <div class="profile-rating">
        <span>GOOGLE ACCOUNT</span>
        {#if !firebaseAuthConfigured}
          <strong>Not configured</strong>
          <small>Set up Firebase Google sign-in to link this guest profile.</small>
        {:else if accountProfile && guestProfileLinked}
          <strong>Profile linked</strong>
          <small>{firebaseUser?.email || 'Google account'} · 2-player {accountProfile.statistics.modes['2'].rating} · 3-player {accountProfile.statistics.modes['3'].rating}</small>
        {:else if firebaseUser}
          <strong>{accountProfileLoading ? 'Checking linked profile…' : accountProfile ? 'Google account profile found' : 'Google account signed in'}</strong>
          {#if accountProfile}
            <small>Existing account scores stay primary. Link this guest profile to keep it associated with your account.</small>
          {/if}
          <button class="online-primary-button" type="button" onclick={linkGuestProfile} disabled={accountLinkBusy || accountProfileLoading || !canLinkAccount}>
            {accountLinkBusy ? 'Linking…' : 'Link this guest profile'}
          </button>
        {:else}
          <strong>Keep scores across devices</strong>
          <small>If this Google account already has scores, they stay primary. The current guest profile is retained as a linked profile.</small>
          <button class="online-primary-button" type="button" onclick={linkGuestProfile} disabled={accountLinkBusy || !canLinkAccount}>
            {accountLinkBusy ? 'Connecting…' : 'Link with Google'}
          </button>
        {/if}
        {#if !canLinkAccount && firebaseAuthConfigured}
          <small>Finish or leave your online match before linking an account.</small>
        {/if}
        {#if accountLinkError}
          <p class="online-error" role="alert">{accountLinkError}</p>
        {/if}
        {#if accountLinkConflict}
          <button class="online-secondary-button" type="button" onclick={switchGoogleAccount} disabled={accountLinkBusy || !canLinkAccount}>
            Use a different Google account
          </button>
        {/if}
      </div>
    </dialog>
  </div>
{/if}

{#if onlineLobbyOpen}
  <div
    class="online-modal-backdrop"
    role="presentation"
    onclick={(event) => {
      if (event.target === event.currentTarget) onlineLobbyOpen = false;
    }}
  >
    <dialog open class="online-modal" aria-modal="true" aria-labelledby="online-title">
      <header class="online-modal-header">
        <div><p>GUEST MATCHMAKING</p><h2 id="online-title">Play online</h2></div>
        <button class="drawer-close" type="button" aria-label="Close online matchmaking" onclick={() => onlineLobbyOpen = false}>×</button>
      </header>

      {#if onlineMode}
        <div class="online-match-card" role="status" aria-live="polite">
          <strong>{onlineStatus === 'roomWaiting' ? 'Private room' : onlineStatus === 'disconnected' ? 'Reconnecting to your game…' : onlineStatus === 'finished' ? 'Match complete' : 'You’re in an online match'}</strong>
          <span>{onlineSnapshot?.players?.length ?? 0} / {onlineSnapshot?.room?.capacity ?? playerCount} players · {timerEnabled ? '10-second timer' : 'no timer'}</span>
          {#if onlineStatus === 'roomWaiting'}
            <div class="private-room-invite">
              <strong class="private-room-code">{privateRoomCode}</strong>
              <button class="private-room-icon-button" type="button" aria-label="Copy room code" title="Copy room code" onclick={copyPrivateRoomCode}>
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <rect x="8" y="8" width="12" height="13" rx="2"/>
                  <path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h2"/>
                </svg>
              </button>
            </div>
            {#if roomActionMessage}<small class="room-action-message">{roomActionMessage}</small>{/if}
            {#each onlineSnapshot?.players ?? [] as roomPlayer}
              <small>{roomPlayer.displayName} — {roomPlayer.ready ? 'Ready' : 'Not ready'}{roomPlayer.seat === onlineSnapshot?.room?.hostSeat ? ' · Host' : ''}</small>
            {/each}
            <button class="online-secondary-button" type="button" onclick={() => setPrivateRoomReady(!privateRoomIsReady)}>
              {privateRoomIsReady ? 'Set not ready' : 'Ready'}
            </button>
            {#if privateRoomIsHost}
              <button class="online-primary-button" type="button" onclick={startPrivateRoom} disabled={(onlineSnapshot?.room?.readySeats?.length ?? 0) !== onlineSnapshot?.room?.capacity}>
                Start match
              </button>
            {:else}
              <p class="online-hint">Waiting for the host to start the match.</p>
            {/if}
          {/if}
          {#if onlineError}<p class="online-error">{onlineError}</p>{/if}
          <button class="online-primary-button" type="button" onclick={leaveOnlineMatch} disabled={onlineStatus === 'disconnected'}>
            {onlineStatus === 'finished' ? 'Return to local game' : 'Leave match'}
          </button>
        </div>
      {:else}
        <label class="name-field online-name-field">
          <span>Guest display name</span>
          <input bind:value={onlineDisplayName} oninput={() => { onlineNameIsCustom = true; onlineNameEdited = true; }} maxlength="20" autocomplete="nickname" aria-label="Guest display name" />
        </label>
        <p class="online-hint">Your assigned name is saved for this guest. Use up to two words to choose a different name.</p>

        <div class="drawer-section online-mode-section">
          <span class="drawer-label">Match settings</span>
          <div class="mode-switch" role="group" aria-label="Online player count">
            <button type="button" class:chosen={onlinePlayerCount === 2} aria-pressed={onlinePlayerCount === 2} disabled={onlineStatus === 'searching' || onlineStatus === 'connecting'} onclick={() => onlinePlayerCount = 2}>2 players</button>
            <button type="button" class:chosen={onlinePlayerCount === 3} aria-pressed={onlinePlayerCount === 3} disabled={onlineStatus === 'searching' || onlineStatus === 'connecting'} onclick={() => onlinePlayerCount = 3}>3 players</button>
          </div>
          <label class="online-timer-option">
            <span>10-second turn timer</span>
            <input type="checkbox" bind:checked={onlineTimerEnabled} disabled={onlineStatus === 'searching' || onlineStatus === 'connecting'} />
          </label>
        </div>

        {#if onlineStatus === 'searching'}
          <div class="online-search-status" role="status" aria-live="polite">
            <span class="searching-indicator"></span>
            <div><strong>Searching for players…</strong><small>{onlineQueuedPlayers} of {onlinePlayerCount} players ready</small></div>
          </div>
          {#if onlineError}<p class="online-error" role="alert">{onlineError}</p>{/if}
          <button class="online-secondary-button" type="button" onclick={cancelOnlineSearch}>Cancel search</button>
        {:else}
          {#if onlineStatus === 'connecting'}<p class="online-hint" role="status">Connecting to the game server…</p>{/if}
          {#if onlineError}<p class="online-error" role="alert">{onlineError}</p>{/if}
          <div class="drawer-section online-mode-section">
            <span class="drawer-label">Private room</span>
            <button class="online-secondary-button" type="button" onclick={createPrivateRoom} disabled={onlineStatus === 'connecting'}>Create room</button>
            <label class="name-field online-name-field">
              <span>Room code</span>
              <input bind:value={privateRoomJoinCode} maxlength="6" autocomplete="off" aria-label="Private room code" />
            </label>
            <button class="online-primary-button" type="button" onclick={joinPrivateRoom} disabled={onlineStatus === 'connecting' || privateRoomJoinCode.trim().length !== 6}>Join room</button>
          </div>
          <p class="online-hint">We’ll match you with guests in the same game mode and timer setting.</p>
          <button class="online-primary-button" type="button" onclick={searchOnline} disabled={onlineStatus === 'connecting'}>
            {onlineStatus === 'connecting' ? 'Connecting…' : 'Find players'}
          </button>
        {/if}
      {/if}
    </dialog>
  </div>
{/if}

{#if celebrationVisible}
  <div class="celebration-overlay" aria-hidden="true">
    {#each partyPieces as piece (piece.id)}
      <span
        class="confetti-piece"
        style:--burst-x={`${piece.x}px`}
        style:--burst-y={`${piece.y}px`}
        style:--burst-rotation={`${piece.rotation}deg`}
        style:--confetti-color={piece.color}
      ></span>
    {/each}
    <div class="party-popup">
      <span aria-hidden="true">🎉</span>
      <strong>{celebrationMessage}</strong>
      <span aria-hidden="true">🎊</span>
    </div>
  </div>
{/if}