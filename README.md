# Dice Around

A browser-based racing game with local play and guest online matchmaking, built with Svelte and Vite.

**One pawn. Multiple players. Race to your finish.**

## Gameplay

- Play with **2 or 3 players**.
- Customize each player's name from the settings drawer.
- Search for guest opponents online in 2- or 3-player matches.
- Online matchmaking pairs players with the same player count and timer setting; the server controls rolls, turns, and timeouts.
- Click a player tab to view their current match profile.
- Online profiles show the mode score (rating), tier, and placement-game progress; scores update after verified online results.
- Link a guest profile to a Google account through Firebase Authentication to carry its score profile across devices.
- Take turns rolling a six-sided die and move the shared pawn toward your finish.
- The player who reaches their finish exactly wins.
- Rolls that overshoot the finish are not applied and pass the turn to the next player.
- Start a new game at any time with the **New game** button.

### 2-player mode

- The red player races from the center toward the right-hand finish.
- The blue player races from the center toward the left-hand finish.
- The board has 15 spaces, including the shared start and both finish spaces.

### 3-player mode

- Red, blue, and green players share the same center start.
- Each player follows their own colored route outward toward a finish.
- The shared pawn moves backward along a route until it reaches the start, if needed, before continuing on the active player's route.

## Features

- Animated dice rolls and pawn movement
- Configurable 2-player or 3-player mode
- Optional 10-second turn timer
- Custom player names
- Automatic turn switching
- Responsive board layouts for desktop and mobile
- Toast feedback for rolls, turn changes, timeouts, and wins
- Reduced-motion support
- Keyboard-accessible settings drawer and controls

## Tech stack

- [Svelte 5](https://svelte.dev/)
- [Vite 6](https://vite.dev/)
- [Tailwind CSS 4](https://tailwindcss.com/)
- [Socket.IO](https://socket.io/)

## Getting started

### Prerequisites

- Node.js 18 or newer
- npm
- Access to a MongoDB deployment (local or MongoDB Atlas)

### Installation

```bash
npm install
```

Copy `.env.example` to `.env` and set `MONGODB_URI` to your MongoDB connection string. Configure the Firebase values described below to enable Google account linking. The `.env` file is git-ignored; never commit MongoDB or Firebase Admin credentials.

### Development

Run the backend and frontend in separate terminals:

```bash
npm run dev:server
```

```bash
npm run dev
```

Vite prints the local development URL, usually `http://localhost:5173`, and proxies API and Socket.IO traffic to the backend.

The backend listens on `http://127.0.0.1:3001` by default and exposes `GET /health`; it reports not-ready until MongoDB responds to a ping. Configure `MONGODB_URI` and optionally `MONGODB_DATABASE` in `.env`, along with `HOST`, `PORT`, and comma-separated `CORS_ORIGINS`. Vite derives its proxy target from `HOST` and `PORT`; set `SOCKET_PROXY_TARGET` only when Vite should proxy to a different backend origin. The backend does not start without a valid MongoDB connection string, and invalid settings fail with a clear error.

### Deploying the online backend

Netlify serves the frontend but does not run this Node.js/Socket.IO backend. A Render Blueprint is provided in [render.yaml](./render.yaml); create a Blueprint from this repository and provide `MONGODB_URI` when prompted. The service binds to Render's `PORT`, exposes `/health`, and allows requests from the production Netlify origin. Confirm that your MongoDB deployment permits connections from the backend host. Add Firebase Admin credentials in Render only if Google account linking is enabled.

After Render creates the service, set `VITE_BACKEND_URL` to its HTTPS origin in the Netlify site's build environment and trigger a new deploy. The frontend uses this origin for both API and Socket.IO requests. Leave it unset for local development, where Vite proxies these requests to the local backend. Do not put backend secrets in `VITE_` variables. The Blueprint uses Render's free plan; free services may spin down when idle, and active in-memory rooms are lost whenever the backend restarts.

### Player profile API

`GET /api/profile` returns the authenticated guest's identity, 2-player and 3-player ratings, tiers, placement progress, and completed rated-game counts. Send the guest token received in `guest:session` as a bearer token:

```http
GET /api/profile
Authorization: Bearer <guest-token>
```

The endpoint returns only the profile associated with that token; it does not accept a player ID from the caller. Scores and counts are derived from the persisted player document. Since match history is intentionally not stored, the API does not provide win/loss totals or match records. Vite proxies `/api` requests to the backend during development.

For account profiles, `GET /api/account/profile` requires a Firebase ID token as its bearer token. Link the current guest profile with `POST /api/profile/link`, sending that Firebase token in `Authorization` and the guest token in `X-Guest-Token`. A linked guest token alone can no longer read or update that profile.

`GET /api/profile/link-status` uses the same headers and returns `{ "linked": true | false }` for the current browser's guest profile. Linked-account Socket.IO connections include a refreshed Firebase ID token in the handshake; guest tokens linked to another account are rejected.

The backend creates the `players` and `accounts` collections and indexes described in [database-schema.md](./database-schema.md). Guest player IDs, generated/custom display names, per-mode ratings, and linked account profiles are stored in MongoDB; generated names are unique, short, and at most two words, while custom names are limited to 20 characters and two words. The database stores a hash of the browser's guest token, not the token itself. Matchmaking queues, active rooms, and match details remain in memory and end when the backend restarts. Match history, rating-based matchmaking, and private room codes are not implemented.

### Firebase Google sign-in

Create a Firebase project and web app, enable Google under **Authentication → Sign-in method**, and add your local and production app domains under **Authorized domains**. Copy the web app values into `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, and `VITE_FIREBASE_APP_ID`. Configure the Firebase Admin service-account `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, and `FIREBASE_PRIVATE_KEY` on the backend; keep the private key only in the ignored `.env` or deployment secret store. The browser uses only the public web-app configuration.

The client uses Google sign-in to obtain a Firebase ID token. The backend verifies it before linking a guest profile or accepting online play for a linked guest. On first link, the guest scores are copied to the account profile. If the Google account already has scores, those remain primary and the guest profile is retained as linked data; scores are not added or averaged.

### Production build

```bash
npm run build
```

The production files are written to the `dist` directory.

### Preview the production build

```bash
npm run preview
```
