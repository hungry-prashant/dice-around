import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { advanceTurn, createInitialGameState, resolveRoll } from './rules.js';

function stateWith(overrides) {
  return { ...createInitialGameState(), ...overrides };
}

describe('two-player rules', () => {
  it('moves red toward the right finish and blue toward the left finish', () => {
    const redMove = resolveRoll(createInitialGameState(), 2, 3);
    const blueMove = resolveRoll(stateWith({ currentPlayer: 2 }), 2, 2);

    assert.deepEqual(redMove.steps.map((state) => state.position), [8, 9, 10]);
    assert.deepEqual(blueMove.steps.map((state) => state.position), [6, 5]);
  });

  it('declares a win when either player lands exactly on their finish', () => {
    const redWin = resolveRoll(stateWith({ position: 13 }), 2, 1);
    const blueWin = resolveRoll(stateWith({ position: 1, currentPlayer: 2 }), 2, 1);

    assert.equal(redWin.winner, 1);
    assert.equal(redWin.state.position, 14);
    assert.equal(redWin.state.winner, 1);
    assert.equal(blueWin.winner, 2);
    assert.equal(blueWin.state.position, 0);
    assert.equal(blueWin.state.winner, 2);
  });

  it('leaves the pawn in place when a roll overshoots the finish', () => {
    const state = stateWith({ position: 13 });
    const result = resolveRoll(state, 2, 2);

    assert.equal(result.overshotFinish, true);
    assert.equal(result.requiredScore, 1);
    assert.deepEqual(result.steps, []);
    assert.strictEqual(result.state, state);
  });
});

describe('three-player rules', () => {
  it('moves outward from the shared start on the active player route', () => {
    const result = resolveRoll(createInitialGameState(), 3, 3);

    assert.deepEqual(
      result.steps.map(({ fanPawnLane, fanPawnProgress }) => [fanPawnLane, fanPawnProgress]),
      [[0, 1], [0, 2], [0, 3]],
    );
  });

  it('requires an exact roll to win on the active player route', () => {
    const winningState = stateWith({ fanPawnLane: 0, fanPawnProgress: 6 });
    const overshootState = stateWith({ fanPawnLane: 0, fanPawnProgress: 6 });
    overshootState.currentPlayer = 1;
    const win = resolveRoll(winningState, 3, 1);
    const overshoot = resolveRoll(overshootState, 3, 2);

    assert.equal(win.winner, 1);
    assert.equal(win.state.fanPawnProgress, 7);
    assert.equal(overshoot.overshotFinish, true);
    assert.deepEqual(overshoot.steps, []);
    assert.equal(overshoot.state.fanPawnProgress, 6);
  });

  it('returns to the shared start before moving along the active route', () => {
    const state = stateWith({
      fanPawnLane: 0,
      fanPawnProgress: 5,
      currentPlayer: 2,
    });
    const result = resolveRoll(state, 3, 6);

    assert.deepEqual(
      result.steps.map(({ fanPawnLane, fanPawnProgress }) => [fanPawnLane, fanPawnProgress]),
      [[0, 4], [0, 3], [0, 2], [0, 1], [null, 0], [1, 1]],
    );
    assert.equal(result.state.fanPawnLane, 1);
    assert.equal(result.state.fanPawnProgress, 1);
  });

  it('can finish the return to the shared start without entering another route', () => {
    const state = stateWith({
      fanPawnLane: 0,
      fanPawnProgress: 6,
      currentPlayer: 2,
    });
    const result = resolveRoll(state, 3, 6);

    assert.equal(result.state.fanPawnLane, null);
    assert.equal(result.state.fanPawnProgress, 0);
    assert.equal(result.steps.length, 6);
  });
});

describe('turn transitions', () => {
  it('advances after a timed-out turn without changing pawn state', () => {
    const state = stateWith({
      currentPlayer: 2,
      position: 10,
      fanPawnLane: 0,
      fanPawnProgress: 4,
    });
    const nextState = advanceTurn(state, 3);

    assert.equal(nextState.currentPlayer, 3);
    assert.equal(nextState.position, state.position);
    assert.equal(nextState.fanPawnLane, state.fanPawnLane);
    assert.equal(nextState.fanPawnProgress, state.fanPawnProgress);
  });

  it('wraps from the last player to the first and does not advance after a win', () => {
    const finalTurn = advanceTurn(stateWith({ currentPlayer: 3 }), 3);
    const won = resolveRoll(stateWith({ position: 13 }), 2, 1).state;

    assert.equal(finalTurn.currentPlayer, 1);
    assert.strictEqual(advanceTurn(won, 2), won);
  });

  it('rejects invalid die values', () => {
    assert.throws(() => resolveRoll(createInitialGameState(), 2, 0), RangeError);
    assert.throws(() => resolveRoll(createInitialGameState(), 3, 7), RangeError);
  });
});
