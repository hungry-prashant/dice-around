export const TOTAL_SPACES = 15;
export const START_SPACE = 7;
export const LEFT_FINISH = 0;
export const RIGHT_FINISH = TOTAL_SPACES - 1;
export const FAN_START = 0;
export const FAN_FINISH = 7;

export function createInitialGameState() {
  return {
    position: START_SPACE,
    fanPawnLane: null,
    fanPawnProgress: FAN_START,
    currentPlayer: 1,
    winner: null,
  };
}

function assertPlayerCount(playerCount) {
  if (playerCount !== 2 && playerCount !== 3) {
    throw new RangeError('A game must have 2 or 3 players.');
  }
}

function getRequiredScore(state, playerCount, player) {
  if (playerCount === 2) {
    return player === 1
      ? RIGHT_FINISH - state.position
      : state.position - LEFT_FINISH;
  }

  return state.fanPawnLane === player - 1
    ? FAN_FINISH - state.fanPawnProgress
    : state.fanPawnProgress + FAN_FINISH;
}

function hasReachedFinish(state, playerCount, player) {
  if (playerCount === 3) {
    return state.fanPawnLane === player - 1
      && state.fanPawnProgress === FAN_FINISH;
  }

  return (player === 1 && state.position === RIGHT_FINISH)
    || (player === 2 && state.position === LEFT_FINISH);
}

export function resolveRoll(state, playerCount, roll) {
  assertPlayerCount(playerCount);
  if (!Number.isInteger(roll) || roll < 1 || roll > 6) {
    throw new RangeError('A die roll must be an integer from 1 to 6.');
  }
  if (state.winner !== null) {
    throw new Error('Cannot resolve a roll after the game has ended.');
  }

  const player = state.currentPlayer;
  const requiredScore = getRequiredScore(state, playerCount, player);
  if (roll > requiredScore) {
    return {
      state,
      steps: [],
      requiredScore,
      overshotFinish: true,
      winner: null,
    };
  }

  const steps = [];
  let nextState = state;

  if (playerCount === 2) {
    const direction = player === 1 ? 1 : -1;
    for (let step = 0; step < roll && nextState.position > LEFT_FINISH && nextState.position < RIGHT_FINISH; step += 1) {
      nextState = { ...nextState, position: nextState.position + direction };
      steps.push(nextState);
    }
  } else {
    let fanPawnLane = state.fanPawnLane;
    let fanPawnProgress = state.fanPawnProgress;
    let headingOutward = fanPawnLane === null || fanPawnLane === player - 1;

    for (let step = 0; step < roll; step += 1) {
      if (!headingOutward && fanPawnLane !== null && fanPawnProgress > FAN_START) {
        fanPawnProgress -= 1;
        if (fanPawnProgress === FAN_START) {
          fanPawnLane = null;
          headingOutward = true;
        }
      } else {
        fanPawnLane = player - 1;
        fanPawnProgress += 1;
      }

      nextState = { ...nextState, fanPawnLane, fanPawnProgress };
      steps.push(nextState);
      if (hasReachedFinish(nextState, playerCount, player)) break;
    }
  }

  const winner = hasReachedFinish(nextState, playerCount, player) ? player : null;
  const finalState = winner === null ? nextState : { ...nextState, winner };

  return {
    state: finalState,
    steps,
    requiredScore,
    overshotFinish: false,
    winner,
  };
}

export function advanceTurn(state, playerCount) {
  assertPlayerCount(playerCount);
  if (state.winner !== null) return state;

  return {
    ...state,
    currentPlayer: state.currentPlayer >= playerCount ? 1 : state.currentPlayer + 1,
  };
}
