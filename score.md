# Dice Around scoring rules

This document proposes the first version of Dice Around's competitive scoring system. It is designed for the existing 2- and 3-player game modes and can be tuned after playtesting.

## What the score represents

- Each player has a persistent competitive rating for **2-player games** and a separate rating for **3-player games**. Keep the two ratings separate because the modes have different routes and turn patterns.
- A rating is a measure of game results, not a count of games played. It is saved to the guest player's MongoDB profile and carries over between sessions and backend restarts when the same guest token is retained.
- A new player starts at **1000 rating points** in each mode. Their rating is provisional until they have completed five rated games in that mode.
- Display names do not identify a rating. Store ratings against the stable guest player ID.

## Rating change for a completed game

Only a completed, server-verified game result changes ratings. In a normal game, the winner earns rating points and the other players lose the same total amount. There are no draws in the current rules.

1. Count **T**, the winner's turns taken in the game, including turns that ended in an overshoot or a timer timeout. Do not count other players' turns.
2. Calculate the winner's award:

   `award = 30 + 2 × floor(10 / T)`

   The award is always at least 30 points. A win in fewer turns earns more points; for example, winning in 2 turns earns 40 points, while winning in 5 turns earns 34 points.
3. Apply the award:
   - **2 players:** winner gains the full award; the other player loses the full award.
   - **3 players:** winner gains the full award; each other player loses half the award.

The award is always an even number, so the 3-player loss is a whole number. Apply all rating changes together after the game ends. Opponents' ratings do not change the award in this first version.

| Winner's turns (T) | Award | 2-player result | 3-player result |
| ---: | ---: | --- | --- |
| 2 | 40 | Winner +40, opponent -40 | Winner +40, each opponent -20 |
| 5 | 34 | Winner +34, opponent -34 | Winner +34, each opponent -17 |
| 10 | 32 | Winner +32, opponent -32 | Winner +32, each opponent -16 |
| 11 or more | 30 | Winner +30, opponent -30 | Winner +30, each opponent -15 |

### When a game does not count

- Do not change ratings for a game that is abandoned, cancelled, or ends because of a technical failure.
- Do not award points unless the server confirms a normal win or a verified forfeit outcome.
- Apply each completed game's rating change once only, even if a client retries after a disconnect.
- A verified forfeit is a match result: award the remaining player or co-winners, and apply the same turn-speed formula. For a 3-player forfeit, the two remaining players share the award equally; use the slower co-winner's turn count. If the remaining winner(s) have taken no turns, award only the base 30 points with no speed bonus. See [room-rules.md](./room-rules.md).
- Local games do not affect online ratings unless a trusted service records and verifies the result.

## Player tiers

Show a player's tier using their rating for the selected game mode:

| Rating | Tier |
| ---: | --- |
| Below 800 | Loop Rookie |
| 800–999 | Dice Scout |
| 1000–1199 | Track Runner |
| 1200–1399 | Roll Ranger |
| 1400–1599 | Dice Ace |
| 1600–1799 | Crown Chaser |
| 1800 and above | Loop Legend |

Use the tier as a friendly label, not as a substitute for the numeric rating. Provisional players can show **Placement Games** until they finish five rated games; their provisional rating still helps find opponents.

## Online matchmaking

- Match players only in the same game mode, using that mode's rating.
- Prefer rooms where the highest and lowest player ratings differ by no more than **100 points**. For 3-player games, the limit applies across all three players.
- If a player waits 30 seconds without a match, widen the allowed rating spread to 200 points; widen it by another 100 points every 15 seconds, up to 500 points.
- Prioritize provisional players with other provisional players in the same mode. If none are available, match them near the starting rating of 1000.
- Use the rating stored by the server, not a rating supplied by the client. Update ratings only after the server confirms the final game result.

## Persistence

- Persist each mode's rating and number of completed rated games against the player's stable guest identity.
- Do not persist room state or match details. Keep active rooms in backend memory and discard them when the backend session ends.
- Store only the latest rated match ID per mode as an idempotency marker; do not use it as match history.
- Derive the displayed tier from the current rating so tier labels cannot drift out of sync with scores.
- A new game or backend restart must not reset a saved rating. A new browser/device without the existing guest token is a new guest until account linking is implemented.

## Implementation status

The server applies these rating rules to completed guest online matches, and online player profiles show each mode's rating, tier, and placement-game progress. Ratings and rated-game counts persist in MongoDB against the guest identity; active rooms remain in memory and no match history is stored. Local play does not change online ratings.
