# Dice Around online game protocol

This document defines version 1 of the online game-state contract. Guest matchmaking and server-authoritative gameplay use this contract. MongoDB stores guest player IDs, display names, and per-mode ratings; active sessions, queues, rooms, and match details remain in memory.

## Versioning and message envelope

- Every client command and server message includes `protocolVersion: 1`.
- Every server room snapshot includes `stateVersion: 2`; version 2 adds guest rating and rated-game counts to each player's profile.
- A breaking change to a command or snapshot shape requires a new version. A client or server that does not support the received version rejects it explicitly; it must not guess or silently reinterpret fields.
- Client commands include a unique `requestId`. State-changing commands also include the latest `expectedRevision` when the client has a snapshot.
- The server serializes room commands. A successful state change increments the room's integer `revision` once and publishes a complete authoritative snapshot.
- Repeating a `requestId` returns the original outcome and must not apply the command twice.

## Authoritative room snapshot

The server sends the complete snapshot after joining, reconnecting, or any committed room/game transition:

```json
{
  "type": "room.snapshot",
  "protocolVersion": 1,
  "stateVersion": 2,
  "revision": 12,
  "room": {
    "roomId": "server-generated-id",
    "status": "playing",
    "capacity": 2,
    "turnTimerSeconds": 10,
    "ratingPersistence": "pending"
  },
  "players": [
    {
      "seat": 1,
      "playerId": "server-player-id",
      "displayName": "Player 1",
      "connection": "connected",
      "profile": {
        "ratings": { "2": 1000, "3": 1000 },
        "ratedGames": { "2": 0, "3": 0 },
        "placementGamesRequired": 5
      }
    },
    {
      "seat": 2,
      "playerId": "another-server-player-id",
      "displayName": "Player 2",
      "connection": "connected",
      "profile": {
        "ratings": { "2": 1000, "3": 1000 },
        "ratedGames": { "2": 0, "3": 0 },
        "placementGamesRequired": 5
      }
    }
  ],
  "game": {
    "currentPlayerSeat": 1,
    "pawn": { "position": 7, "lane": null, "progress": 0 },
    "turnsTakenBySeat": { "1": 0, "2": 0 },
    "lastAction": null,
    "result": null
  },
  "turnDeadline": "2026-11-29T12:00:10.000Z"
}
```

### Snapshot fields

- `room.status` is `waiting`, `playing`, `finished`, or `cancelled`.
- `room.capacity` is 2 or 3 and is fixed when the room is created. `turnTimerSeconds` is `10` when enabled or `null` when disabled.
- Private room snapshots also include `roomCode`, `hostSeat`, and `readySeats`. `roomCode` is visible to seated players; only the host may start a full, ready room.
- `room.ratingPersistence` is `pending` until the result is rated, then `saved`, `failed`, or `not-applicable` for cancelled matches. A `failed` status means at least one player score could not be persisted.
- `players` contains seated players only. Seats are numbered 1 through `capacity`; player IDs are issued by the server, not chosen by the client. `connection` is `connected` or `reconnecting`.
- In a private waiting room, `players[].ready` is `true` or `false`. Public matchmaking players may receive `ready: false`.
- `players[].profile` contains the guest's server-calculated rating and completed rated-game count for each mode, plus the placement-game threshold. Ratings start at 1000 and persist after a verified finish or forfeit. Room state and match details are not persisted.
- `game` is `null` while waiting. Otherwise:
  - `currentPlayerSeat` is the active seat, or `null` after the match ends.
  - `pawn.position` is 0–14 in 2-player mode. In that mode, `lane` is `null` and `progress` is 0.
  - In 3-player mode, `position` is `null`; `lane` is `null` or a 1-based player seat, and `progress` is 0–7. The shared start is represented by `lane: null` and `progress: 0`. The server translates this 1-based lane to the zero-based lane index used by `src/game/rules.js`.
  - `turnsTakenBySeat` counts turns resolved by a roll or timeout for each seat. The server uses these counts when recording the result and calculating ratings.
  - `lastAction` is `null` or `{ "type": "roll" | "timeout" | "forfeit", "actorSeat": 1, "rollValue": 1 }`. `rollValue` is 1–6 for a roll and `null` for a timeout or forfeit. It is generated or determined by the server.
  - `result` is `null` during play, or `{ "reason": "finish" | "forfeit" | "cancelled", "winnerSeats": [1], "forfeitedSeat": null }`. A normal finish has one winner seat; a 3-player forfeit may have two co-winner seats. A cancellation has no winner seats.
- `turnDeadline` is the server's UTC deadline for the active turn, or `null` when the timer is disabled, the room is waiting, or the match has ended. Clients display the countdown but do not decide expiry.
- A `room.snapshot` is a full replacement for the client's previous snapshot, not a partial patch. Clients ignore older or duplicate revisions and apply any newer full snapshot, even if revisions were skipped. Clients request a sync on reconnect or if local state is inconsistent.

## Implemented client events

The connected guest session identifies the player. Commands do not include a trusted `playerId`.

| Event | Required fields | Server checks and effect |
| --- | --- | --- |
| `matchmaking:join` | `requestId`, `playerCount` (2 or 3), `timerEnabled`, `displayName` | Queues a guest. An empty name keeps the assigned default; a custom name is limited to 20 characters and two words. Players are matched only with the same player count and timer setting. |
| `matchmaking:cancel` | `requestId` | Removes the connected guest from matchmaking. |
| `room:create` | `requestId`, `playerCount` (2 or 3), `timerEnabled`, `displayName` | Creates a private waiting room and returns a six-character room code. The creator is host and seat 1. |
| `room:join` | `requestId`, `roomCode`, `displayName` | Joins a waiting private room by code. Join attempts are rate-limited and seats are assigned by the server. |
| `room:ready` | `requestId`, `matchId`, `expectedRevision`, `ready` | Sets or clears a seated player's ready state while the room is waiting. |
| `room:start` | `requestId`, `matchId`, `expectedRevision` | Starts a full private room. Only the host can start it, and every connected player must be ready. |
| `turn:roll` | `requestId`, `matchId`, `expectedRevision` | Active player only; the server rolls the die, applies the rules, and publishes the result. The request has **no roll value**. |
| `room:leave` | `requestId`, `matchId`, `expectedRevision` | Leaves an active match as a forfeit, according to [room-rules.md](./room-rules.md). |
| `room:sync` | `requestId`, `matchId`, optional `afterRevision` | Returns the current full snapshot for reconnect or recovery. |

The server issues a guest token in `guest:session`, together with the guest's assigned display name and whether it is custom. The client retains the token to reconnect; MongoDB stores only its SHA-256 hash. Generated default names are unique and remain associated with the guest token. A successful queue match sends `match:joined`, followed by the initial `room:snapshot`.

Private room creation and joining by room code are implemented for waiting rooms. Private room state is transient and is not persisted to MongoDB.

Example roll request:

```json
{
  "type": "turn.roll",
  "protocolVersion": 1,
  "requestId": "unique-request-id",
  "roomId": "server-generated-id",
  "expectedRevision": 12
}
```

The server does not accept client commands to set a die result, pawn position, lane, progress, active player, turn count, winner, result, timer deadline, or rating. It also rejects commands from the wrong player, stale revisions, full or locked rooms, and finished matches.

## Server-side transitions and errors

- The server generates dice values, enforces exact finishes and overshoots using [src/game/rules.js](./src/game/rules.js), advances turns, runs the authoritative timer, and applies the room's leave/disconnect rules.
- A timeout is a server transition, not a client command. It advances the turn without moving the pawn and is included in `turnsTakenBySeat`.
- After an accepted roll, timeout, leave, start, or other room transition, the server publishes a new full snapshot with an incremented revision.
- Reject unsupported protocol versions, invalid commands, unauthorized actions, and stale revisions explicitly. A rejection includes the request ID and a stable error code, for example `UNSUPPORTED_VERSION`, `NOT_YOUR_TURN`, `STALE_REVISION`, `ROOM_FULL`, or `MATCH_FINISHED`. A stale-revision response includes the latest snapshot.
- Validate all fields and room membership on the server. Client animation, displayed dice, countdowns, and cached snapshots are never authoritative.

## Current implementation boundary

The web client uses server-issued snapshots and commands for guest matchmaking, private rooms, and play. The backend is single-process: restarts clear queues, active sessions, private rooms, and active matches, while guest identities and ratings remain in MongoDB. Match history, persistent private rooms, accounts, and multi-instance coordination are future work.
