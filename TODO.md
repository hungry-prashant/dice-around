# Dice Around — Implementation Roadmap

This roadmap is ordered so each stage builds on the previous one. Preserve the existing browser-based local game throughout the work; online and mobile features should extend it rather than replace it.

## Current baseline

- Svelte 5 and Vite browser game with local 2-player and 3-player modes.
- Shared game rules and server-authoritative guest matchmaking and private rooms for 2- and 3-player online games.
- A Node.js HTTP and Socket.IO backend with MongoDB-backed guest and linked Google account profiles; match history and rating-based matchmaking are not implemented.
- Cloudflare Web Analytics is integrated.
- The backend is deployed to Render; production Netlify-to-Render configuration still needs end-to-end verification.

## Implementation principles

- Keep the first backend as a small Node.js service; do not introduce microservices.
- Use MongoDB Atlas for persistence if its current free-tier limits fit the project. Database hosting is not the same as free application hosting; verify the limits and availability of both before deployment.
- The browser and mobile clients must never connect directly to MongoDB.
- The server is authoritative for online dice rolls, turns, timers, wins, and room state. The client handles rendering and animation.
- Keep local play available, including when a player is not signed in or online.
- Define and test game rules independently of the Svelte UI before building network play.
- Prefer packaging the existing Svelte app with Capacitor for Android and iOS. Reconsider a native rewrite only if product or platform requirements make a shared web app unsuitable.

## Pending work

### 1. Define the game contract and prepare the rules

- [x] Define the first-release competitive rating and turn-speed bonus in [score.md](./score.md).
- [x] Confirm the online game rules: supported player counts, exact-finish and overshoot behavior, turn timer behavior, and when a match is considered complete in [game-rules.md](./game-rules.md).
- [x] Define room behavior: private room codes, player capacity, spectators, and player departure/disconnect handling in [room-rules.md](./room-rules.md).
- [x] Extract the game rules and state transitions from `src/App.svelte` into [src/game/rules.js](./src/game/rules.js), usable by the app and server.
- [x] Add focused tests for 2-player and 3-player movement, exact finishes, overshoots, turn changes, timeouts, win detection, and the 3-player route back to the shared start in [src/game/rules.test.js](./src/game/rules.test.js).
- [x] Define a versioned game-state shape and allowed client commands in [game-protocol.md](./game-protocol.md); clients cannot submit trusted dice results or arbitrary state changes.

**Done when:** rules and edge cases are documented, tested, and usable without a browser UI.

### 2. Establish the Node.js and MongoDB backend

- [x] Add a small Node.js HTTP backend and health-check endpoint. Add Socket.IO in the real-time stage.
- [x] Configure the Vite-to-backend proxy and backend host, port, and CORS origins through environment variables; validate configuration and return explicit HTTP/Socket.IO errors.
- [x] Add backend-only MongoDB connection support; configure `MONGODB_URI` in the ignored local `.env` before starting the backend.
- [x] Define the guest-player document with stable player ID, hashed guest token, default/custom names, timestamps, and a unique default-name index.
- [x] Keep rooms and match details transient; persist guest player identity and per-mode scores only, as documented in [database-schema.md](./database-schema.md).
- [x] Configure a single Render web-service deployment in [render.yaml](./render.yaml), including MongoDB configuration and production CORS.
- [x] Verify the deployed Render health endpoint and Socket.IO polling handshake.
- [ ] Confirm MongoDB Atlas free-tier limits and production suitability before relying on them.

**Done when:** the backend starts locally, reports health, connects securely to the database, and can be tested independently of the UI.

### 3. Add player identity and social sign-in

- [x] Choose Google sign-in through Firebase Authentication; verify Firebase ID tokens with the Firebase Admin SDK.
- [x] Assign each linked account a stable internal player ID, separate from the Firebase UID.
- [x] Add guest play so users can try local or online games without being forced to create an account.
- [x] Support signing out when switching Google accounts and enforce/document display-name limits.
- [ ] Define standalone sign-out, guest/Firebase session expiry, and account-unlinking behavior.
- [x] Protect account profile APIs and validate linked-account identity for online room actions.

**Done when:** a user can sign in, retain a stable profile across sessions, and still play as a guest where supported.

### 4. Persist player scores

- [x] Save per-mode guest ratings and rated-game counts only after a verified finish or forfeit; do not persist room or match details.
- [x] Make rating updates idempotent so retries or duplicate finish events cannot award a score twice.
- [x] Add an authenticated API for a guest's profile, per-mode ratings, tiers, placement progress, and rated-game counts.
- [x] Define guest-link behavior and support linking a guest score profile to Google; keep an existing account's scores primary and retain linked guest profiles without storing match history.

**Done when:** guest scores survive backend restarts and no room or match history is stored.

### 5. Add online rooms and real-time multiplayer

- [x] Add guest matchmaking for 2- and 3-player games, pairing by player count and timer setting; include search and cancel controls in the web client.
- [x] Connect online gameplay to server-issued snapshots and server-generated dice rolls, with focused Socket.IO integration tests.
- [x] Show the active mode's guest rating, tier, and placement progress in player-tab profiles; keep ratings authoritative on the server.
- [x] Add private rooms that players can create and join using a room code; support the agreed 2- or 3-player capacity.
- [x] Add room states such as waiting, playing, finished, and expired, with a host-managed start once all seats are filled and connected.
- [x] Deploy Socket.IO on the Render Node service and verify its polling handshake.
- [x] Validate requested actions on the server; generate dice rolls and enforce turns, timers, movement, and wins server-side.
- [x] Broadcast versioned snapshots so clients can detect stale or missed updates.
- [x] Handle disconnects/reconnects with a grace period and restore the current authoritative room state on reconnect.
- [x] Prevent duplicate or out-of-turn actions and authorize commands against room membership.
- [x] Generate hard-to-guess room codes, rate-limit room joining, and expire abandoned rooms.
- [ ] Set `VITE_BACKEND_URL` in Netlify's production build environment and verify room creation and a full match from the deployed site.

**Done when:** players on separate devices can finish a game together, reconnect without losing the match, and cannot advance the game by sending invalid client state.

### 6. Package Android and iPhone apps

- [ ] Verify the Svelte app's mobile UX early: touch-sized controls, safe-area spacing, orientation/resizing, and no essential hover-only interactions.
- [ ] Add Capacitor after the web experience and online flow are stable, reusing the Svelte app instead of maintaining separate Android and iOS implementations.
- [ ] Configure Android and iOS app IDs, names, icons, splash screens, permissions, and production service URLs.
- [ ] Support sign-in redirects and room/invitation links returning to the installed app; use secure native storage for authentication tokens when required.
- [ ] Test local/offline play, online reconnect behavior, authentication, and invitations on real devices and emulators/simulators.
- [ ] Produce Android release builds (APK/AAB) and an iOS release build (IPA/archive), including signing and store-submission preparation.
- [ ] Document that iOS builds and signing generally require macOS with Xcode; plan access to that environment before the iOS release stage.

**Done when:** Android and iOS release builds use the same game and backend behavior as the web app and pass device-level smoke tests. Store publication is a separate release decision.

### 7. Reliability, security, and release readiness

- [x] Add automated tests across the rules engine, backend APIs, authentication configuration, database writes, and real-time room flows.
- [ ] Verify authorization, input validation, rate limits, secret handling, and safe error reporting.
- [ ] Test expired sessions, stale room state, server restarts, abandoned rooms, and simultaneous/duplicate player actions.
- [x] Add operational logging and document that match history is not persisted and active rooms are transient.
- [ ] Define and verify a backup/retention approach for persisted player data.
- [x] Confirm Render WebSocket support and document free-service idle/sleep behavior.
- [ ] Add a shared real-time adapter (for example, Redis) only if the backend is scaled to multiple instances; MongoDB persistence alone does not coordinate Socket.IO broadcasts between instances.

**Done when:** the release has repeatable test coverage, documented operations, and no reliance on client-trusted game outcomes.

## Completed

- [x] Integrate free analytics (Cloudflare Web Analytics).
