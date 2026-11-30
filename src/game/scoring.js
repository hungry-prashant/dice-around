export const STARTING_RATING = 1000;
export const PLACEMENT_GAMES_REQUIRED = 5;

const PLAYER_TIERS = [
  { minimum: 1800, name: 'Loop Legend' },
  { minimum: 1600, name: 'Crown Chaser' },
  { minimum: 1400, name: 'Dice Ace' },
  { minimum: 1200, name: 'Roll Ranger' },
  { minimum: 1000, name: 'Track Runner' },
  { minimum: 800, name: 'Dice Scout' },
  { minimum: Number.NEGATIVE_INFINITY, name: 'Loop Rookie' },
];

export function getRatingTier(rating) {
  if (!Number.isInteger(rating)) {
    throw new RangeError('A rating must be an integer.');
  }
  return PLAYER_TIERS.find((tier) => rating >= tier.minimum).name;
}

export function calculateRatingAward(turnsTaken) {
  if (!Number.isInteger(turnsTaken) || turnsTaken < 0) {
    throw new RangeError('Turns taken must be a non-negative integer.');
  }
  if (turnsTaken === 0) return 30;
  return 30 + 2 * Math.floor(10 / turnsTaken);
}

export function calculateRatingChanges(playerCount, result, turnsTakenBySeat) {
  if (playerCount !== 2 && playerCount !== 3) {
    throw new RangeError('A rated game must have 2 or 3 players.');
  }
  if (!Array.isArray(turnsTakenBySeat)
    || turnsTakenBySeat.length <= playerCount
    || turnsTakenBySeat.slice(1, playerCount + 1)
      .some((turns) => !Number.isInteger(turns) || turns < 0)) {
    throw new RangeError('Turn counts must be non-negative integers for every player.');
  }

  const isForfeit = result?.reason === 'forfeit';
  const expectedWinners = isForfeit ? playerCount - 1 : 1;
  if ((result?.reason !== 'finish' && !isForfeit)
    || !Array.isArray(result.winnerSeats)
    || result.winnerSeats.length !== expectedWinners
    || new Set(result.winnerSeats).size !== expectedWinners
    || result.winnerSeats.some((seat) => !Number.isInteger(seat) || seat < 1 || seat > playerCount)) {
    throw new Error('A rated result must contain the expected winner seats.');
  }
  if (isForfeit
    ? !Number.isInteger(result.forfeitedSeat)
      || result.forfeitedSeat < 1
      || result.forfeitedSeat > playerCount
      || result.winnerSeats.includes(result.forfeitedSeat)
    : result.forfeitedSeat !== null) {
    throw new Error('The forfeited seat does not match the game result.');
  }

  const winnerTurnCounts = result.winnerSeats.map((seat) => turnsTakenBySeat[seat]);
  const turnsForAward = isForfeit && winnerTurnCounts.length > 1
    ? Math.max(...winnerTurnCounts)
    : winnerTurnCounts[0];
  const award = calculateRatingAward(turnsForAward);
  const changes = Object.fromEntries(
    Array.from({ length: playerCount }, (_, index) => [index + 1, 0]),
  );

  if (isForfeit) {
    changes[result.forfeitedSeat] = -award;
    for (const seat of result.winnerSeats) changes[seat] = award / result.winnerSeats.length;
  } else {
    const winnerSeat = result.winnerSeats[0];
    changes[winnerSeat] = award;
    for (let seat = 1; seat <= playerCount; seat += 1) {
      if (seat !== winnerSeat) changes[seat] = -award / (playerCount - 1);
    }
  }

  return changes;
}
