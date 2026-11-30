# MongoDB player data

The backend stores guest profiles and linked account profiles in `players` and `accounts`. It does not store rooms, match details, or raw authentication tokens. The browser never connects to MongoDB.

## Guest player document

```json
{
  "_id": "SHA-256 hash of the browser guest token",
  "playerId": "stable internal guest player ID",
  "defaultDisplayName": "Swift Fox",
  "customDisplayName": null,
  "ratings": { "2": 1000, "3": 1000 },
  "ratedGames": { "2": 0, "3": 0 },
  "lastRatedMatchId": { "2": null, "3": null },
  "linkedAccountId": "optional verified Firebase UID",
  "linkedAt": "optional BSON date",
  "createdAt": "BSON date",
  "updatedAt": "BSON date"
}
```

The raw guest token is never stored. Unique indexes on `defaultDisplayName` and `playerId` prevent generated-name and internal-ID collisions. `linkedAccountId` is added only after the backend verifies the Firebase ID token.

## Linked account document

```json
{
  "_id": "verified Firebase UID",
  "playerId": "stable internal account player ID",
  "defaultDisplayName": "Swift Fox",
  "customDisplayName": null,
  "ratings": { "2": 1000, "3": 1000 },
  "ratedGames": { "2": 0, "3": 0 },
  "lastRatedMatchId": { "2": null, "3": null },
  "linkedGuestIds": ["SHA-256 guest-token hash"],
  "createdAt": "BSON date",
  "updatedAt": "BSON date"
}
```

The account `_id` is taken only from a server-verified Firebase ID token. `playerId` is an application-generated stable ID, separate from the provider UID. A unique index protects it. `linkedGuestIds` contains only hashes, never bearer tokens.

## Linking and score ownership

- On the first link, copy the guest profile's current names, ratings, rated-game counts, and idempotency markers to a new account profile. Keep the original guest document.
- If the Firebase account already has a profile, keep its existing scores unchanged and retain the guest document as an additional linked profile. Do not add or average ratings.
- Once linked, online rating updates are written to the account profile and require a valid Firebase ID token. Unauthenticated use of a linked guest token is rejected.
- A guest profile can be linked to only one Firebase account. An account can retain multiple linked guest profiles.
- `lastRatedMatchId` remains an idempotency marker, not match history. Ratings change only after a verified finish or forfeit.
- Existing guest records are initialized with starting ratings and counters when next loaded.

Room state and match details remain in backend memory and end with the backend session. MongoDB retains player profiles and scores only.
