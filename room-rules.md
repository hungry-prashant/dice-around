# Dice Around online room rules

These are the proposed first-release rules for private online rooms.

## Creating and joining a room

- A player creates a private room and selects a fixed capacity of **2 or 3 players**. The host can start the match once all player seats are filled and connected; players do not need a separate ready confirmation.
- Generate a six-character uppercase code using `A-H`, `J-N`, `P-Z`, and `2-9`, excluding easily confused characters such as `I`, `O`, `0`, and `1`.
- Generate codes with a secure random source, rate-limit join attempts, and invalidate a code when its room closes.
- A room code is an invitation to join a player seat, not permission to bypass player identity or room-state checks.
- Only seated players are allowed. **Spectators are not supported** in the first release.
- Players can join only while the room is waiting. The room locks when the match starts; seats and capacity cannot change during a match.

## Waiting-room lifecycle

- A player who leaves before the match starts immediately frees their seat.
- If the host explicitly leaves before the match starts, transfer host controls to the longest-connected remaining player. If the room becomes empty, close it.
- If a player disconnects while waiting, reserve their seat for 60 seconds so they can reconnect. After that, free the seat; if it was the host's seat, transfer host controls. Do not start the match while the host is disconnected.
- Close a waiting room after 15 minutes without activity. A closed or expired room code cannot be reused.

## Leaving or disconnecting during a match

- A player who chooses **Leave** explicitly forfeits immediately.
- If a player loses their connection, pause the match and its turn timer, then reserve their seat for 60 seconds. Reconnecting as the same player within that window restores the match. Do not allow another player to take the reserved seat.
- If the player does not reconnect before the grace period expires, they forfeit. In a 2-player match, the remaining player wins by forfeit. In a 3-player match, the two remaining players share the forfeit win.
- Any forfeit ends the match immediately; the room accepts no further moves. Keep the outcome in transient room state and close the room.
- Do not award ratings for a room that is cancelled or interrupted by a server or other technical failure. A verified player forfeit does receive the rating change described in [score.md](./score.md).

## Forfeit rating calculation

- Use the same award formula as a normal win: `award = 30 + 2 × floor(10 / T)`.
- For a 2-player forfeit, **T** is the remaining player's number of turns taken before the forfeit.
- For a 3-player forfeit, **T** is the larger turn count of the two remaining players; they are both co-winners.
- Count turns as defined in [score.md](./score.md), including turns ending in an overshoot or timeout. If no remaining player has taken a turn, use the base award of 30 and do not award a speed bonus.
- In a 2-player forfeit, the remaining player gains the award and the forfeiting player loses it. In a 3-player forfeit, each co-winner gains half the award and the forfeiting player loses the full award.

## Current implementation boundary

Private room codes and host-managed waiting rooms are implemented for 2- and 3-player games. Public matchmaking and authoritative online matches remain available. Active room state stays in memory and is not persisted to MongoDB.
