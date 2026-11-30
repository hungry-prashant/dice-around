# Dice Around game rules

This is the proposed rules contract for online games. It preserves the behavior of the current local game so the browser client and future server can use the same rules.

## Match setup

- A match has exactly **2 or 3 players**.
- Players take turns in seat order: red, blue, then green when the match has three players.
- The game uses one shared pawn and a six-sided die.
- The optional **10-second turn timer** is enabled by default. In an online room, the timer setting is chosen before the match starts and stays fixed for that match.

## Turn and movement rules

- A player's turn begins when they are given control to roll. A roll is an integer from 1 to 6.
- In **2-player mode**, both players start from the center. Red moves toward the right-hand finish; blue moves toward the left-hand finish.
- In **3-player mode**, all players share the center start, and each player has a separate route to their own finish. If the pawn is already on the active player's route, it moves outward along that route. If it is on another route, it moves backward toward the shared start; any remaining movement after reaching the start continues outward on the active player's route.
- A roll must land exactly on the active player's finish to win. If it would pass that finish, the pawn does not move and the turn passes to the next player.
- A legal roll that does not win completes the turn and passes control to the next player.

## Timer

- When enabled, a player has 10 seconds to roll.
- If time expires before the player rolls, the turn passes without a roll or pawn movement.
- A timed-out turn counts as a turn taken for the winner's turn count in [score.md](./score.md), just like a turn that ended in an overshoot.
- For online matches, the server owns the timer and decides when it expires; client countdowns are display-only.

## Match completion

- In normal play, the match ends immediately when the active player lands exactly on their own finish.
- The server records the normal winner and completed result. No more rolls are accepted for that match.
- There are no draws in these rules.
- Abandoned, cancelled, or technically interrupted matches are incomplete and do not change ratings. See [score.md](./score.md) for rating updates and persistence rules.
- Player departure and disconnect outcomes are handled as defined in [room-rules.md](./room-rules.md).

## Reset behavior

- Starting a new match resets the pawn, turn order, timer, and match result.
- Starting a new match does not reset a player's saved ratings.

## Current implementation boundary

The current app implements local 2- and 3-player games and the optional turn timer. Online rooms, server-authoritative game state, and persistent results are future work; online requirements in this document describe the contract they should follow.
