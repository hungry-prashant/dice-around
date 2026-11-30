import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  calculateRatingAward,
  calculateRatingChanges,
  getRatingTier,
  PLACEMENT_GAMES_REQUIRED,
  STARTING_RATING,
} from './scoring.js';

describe('competitive ratings', () => {
  it('starts in the documented provisional tier', () => {
    assert.equal(STARTING_RATING, 1000);
    assert.equal(PLACEMENT_GAMES_REQUIRED, 5);
    assert.equal(getRatingTier(STARTING_RATING), 'Track Runner');
  });

  it('maps the rating boundaries to their tiers', () => {
    assert.deepEqual([
      getRatingTier(799),
      getRatingTier(800),
      getRatingTier(1000),
      getRatingTier(1200),
      getRatingTier(1400),
      getRatingTier(1600),
      getRatingTier(1800),
    ], [
      'Loop Rookie',
      'Dice Scout',
      'Track Runner',
      'Roll Ranger',
      'Dice Ace',
      'Crown Chaser',
      'Loop Legend',
    ]);
  });

  it('awards more points for faster wins and uses the base for a no-turn forfeit', () => {
    assert.equal(calculateRatingAward(2), 40);
    assert.equal(calculateRatingAward(5), 34);
    assert.equal(calculateRatingAward(11), 30);
    assert.equal(calculateRatingAward(0), 30);
  });

  it('transfers the full award in two-player games', () => {
    assert.deepEqual(
      calculateRatingChanges(2, {
        reason: 'finish',
        winnerSeats: [1],
        forfeitedSeat: null,
      }, [0, 2, 0]),
      { 1: 40, 2: -40 },
    );
  });

  it('splits the losses evenly in a three-player finish', () => {
    assert.deepEqual(
      calculateRatingChanges(3, {
        reason: 'finish',
        winnerSeats: [2],
        forfeitedSeat: null,
      }, [0, 0, 5, 0]),
      { 1: -17, 2: 34, 3: -17 },
    );
  });

  it('awards the base points to a two-player forfeit winner with no turns', () => {
    assert.deepEqual(
      calculateRatingChanges(2, {
        reason: 'forfeit',
        winnerSeats: [2],
        forfeitedSeat: 1,
      }, [0, 0, 0]),
      { 1: -30, 2: 30 },
    );
  });

  it('uses the slower co-winner and splits a three-player forfeit award', () => {
    assert.deepEqual(
      calculateRatingChanges(3, {
        reason: 'forfeit',
        winnerSeats: [1, 3],
        forfeitedSeat: 2,
      }, [0, 4, 0, 7]),
      { 1: 16, 2: -32, 3: 16 },
    );
  });

  it('rejects invalid results and turn counts', () => {
    assert.throws(() => calculateRatingAward(-1), /non-negative integer/);
    assert.throws(() => getRatingTier(1000.5), /integer/);
    assert.throws(() => calculateRatingChanges(3, {
      reason: 'finish',
      winnerSeats: [1, 2],
      forfeitedSeat: null,
    }, [0, 0, 0, 0]), /expected winner seats/);
  });
});
