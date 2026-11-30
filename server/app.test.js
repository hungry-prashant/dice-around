import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createApiServer } from './app.js';

describe('backend HTTP API', () => {
  let server;
  let baseUrl;
  let databaseReady = true;
  const guestToken = '123e4567-e89b-12d3-a456-426614174000';
  let requestedGuestToken = null;
  const guestIdentity = {
    guestToken,
    playerId: 'player-123',
    defaultDisplayName: 'Swift Fox',
    displayName: 'Nova Fox',
    isCustomName: true,
    profile: {
      ratings: { 2: 1234, 3: 980 },
      ratedGames: { 2: 2, 3: 5 },
    },
  };
  let linkConflict = false;

  before(async () => {
    server = createApiServer({
      checkDatabase: async () => databaseReady,
      corsOrigins: ['https://dice-around.netlify.app'],
      guestStore: {
        async getOrCreateGuest(token) {
          requestedGuestToken = token;
          return guestIdentity;
        },
        async getAccountProfile(accountId) {
          return accountId === 'firebase-account-1'
            ? { ...guestIdentity, accountId }
            : null;
        },
        async isGuestLinkedToAccount(token, accountId) {
          return token === guestToken && accountId === 'firebase-account-1';
        },
        async linkGuestProfile(token, accountId) {
          if (linkConflict) {
            const error = new Error('Already linked.');
            error.code = 'GUEST_ALREADY_LINKED';
            throw error;
          }
          requestedGuestToken = token;
          return { ...guestIdentity, accountId };
        },
      },
      verifyAccountToken: async (token) => {
        if (token !== 'valid-firebase-id-token') {
          const error = new Error('Invalid token.');
          error.code = 'auth/invalid-id-token';
          throw error;
        }
        return 'firebase-account-1';
      },
    });
    await new Promise((resolve) => {
      server.listen(0, '127.0.0.1', resolve);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });

  it('reports the backend as healthy', async () => {
    const response = await fetch(`${baseUrl}/health`, { headers: { connection: 'close' } });

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /application\/json/);
    assert.deepEqual(await response.json(), {
      status: 'ok',
      service: 'dice-around-api',
      database: 'connected',
    });
  });

  it('reports the backend as not ready when MongoDB is unavailable', async () => {
    databaseReady = false;
    const response = await fetch(`${baseUrl}/health`, { headers: { connection: 'close' } });

    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      status: 'not_ready',
      service: 'dice-around-api',
      database: 'unavailable',
    });
    databaseReady = true;
  });

  it('allows the configured frontend to make account API requests cross-origin', async () => {
    const origin = 'https://dice-around.netlify.app';
    const preflight = await fetch(`${baseUrl}/api/profile/link`, {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,x-guest-token',
        connection: 'close',
      },
    });

    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.equal(preflight.headers.get('access-control-allow-methods'), 'GET, POST, OPTIONS');
    assert.equal(
      preflight.headers.get('access-control-allow-headers'),
      'authorization, content-type, x-guest-token',
    );

    const disallowed = await fetch(`${baseUrl}/api/profile/link`, {
      method: 'OPTIONS',
      headers: {
        origin: 'https://not-dice-around.example',
        'access-control-request-method': 'POST',
        connection: 'close',
      },
    });
    assert.equal(disallowed.headers.get('access-control-allow-origin'), null);
  });

  it('rejects non-GET health requests', async () => {
    const response = await fetch(`${baseUrl}/health`, {
      method: 'POST',
      headers: { connection: 'close' },
    });

    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
    assert.deepEqual(await response.json(), { error: 'Method not allowed' });
  });

  it('returns the authenticated guest profile and per-mode statistics', async () => {
    const response = await fetch(`${baseUrl}/api/profile`, {
      headers: {
        authorization: `Bearer ${guestToken}`,
        origin: 'https://dice-around.netlify.app',
        connection: 'close',
      },
    });

    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('access-control-allow-origin'), 'https://dice-around.netlify.app');
    assert.equal(requestedGuestToken, guestToken);
    assert.deepEqual(await response.json(), {
      player: {
        playerId: 'player-123',
        displayName: 'Nova Fox',
        defaultDisplayName: 'Swift Fox',
        isCustomName: true,
        accountLinked: false,
      },
      statistics: {
        totalRatedGames: 7,
        modes: {
          2: {
            rating: 1234,
            tier: 'Roll Ranger',
            ratedGames: 2,
            placementGamesRequired: 5,
            placementGamesRemaining: 3,
            isProvisional: true,
          },
          3: {
            rating: 980,
            tier: 'Dice Scout',
            ratedGames: 5,
            placementGamesRequired: 5,
            placementGamesRemaining: 0,
            isProvisional: false,
          },
        },
      },
    });
  });

  it('rejects missing and malformed guest bearer tokens', async () => {
    requestedGuestToken = null;
    for (const authorization of [undefined, 'Bearer not-a-uuid']) {
      const response = await fetch(`${baseUrl}/api/profile`, {
        headers: {
          ...(authorization ? { authorization } : {}),
          connection: 'close',
        },
      });

      assert.equal(response.status, 401);
      assert.equal(response.headers.get('www-authenticate'), 'Bearer realm="dice-around"');
      assert.deepEqual(await response.json(), { error: 'Authentication required' });
    }
    assert.equal(requestedGuestToken, null);
  });

  it('rejects non-GET profile requests', async () => {
    const response = await fetch(`${baseUrl}/api/profile`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${guestToken}`,
        connection: 'close',
      },
    });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), 'GET');
    assert.deepEqual(await response.json(), { error: 'Method not allowed' });
  });

  it('links a guest profile only after verifying the Firebase account token', async () => {
    const response = await fetch(`${baseUrl}/api/profile/link`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer valid-firebase-id-token',
        'x-guest-token': guestToken,
        connection: 'close',
      },
    });

    assert.equal(response.status, 200);
    assert.equal(requestedGuestToken, guestToken);
    assert.deepEqual((await response.json()).player, {
      playerId: 'player-123',
      displayName: 'Nova Fox',
      defaultDisplayName: 'Swift Fox',
      isCustomName: true,
      accountLinked: true,
    });
  });

  it('rejects guest linking with invalid account tokens and reports conflicts', async () => {
    const invalid = await fetch(`${baseUrl}/api/profile/link`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer invalid-token',
        'x-guest-token': guestToken,
        connection: 'close',
      },
    });
    assert.equal(invalid.status, 401);

    linkConflict = true;
    const conflict = await fetch(`${baseUrl}/api/profile/link`, {
      method: 'POST',
      headers: {
        authorization: 'Bearer valid-firebase-id-token',
        'x-guest-token': guestToken,
        connection: 'close',
      },
    });
    linkConflict = false;
    assert.equal(conflict.status, 409);
  });

  it('returns account profiles only for verified Firebase tokens', async () => {
    const response = await fetch(`${baseUrl}/api/account/profile`, {
      headers: {
        authorization: 'Bearer valid-firebase-id-token',
        connection: 'close',
      },
    });

    assert.equal(response.status, 200);
    assert.equal((await response.json()).player.accountLinked, true);
  });

  it('reports whether the current guest profile is linked to the signed-in account', async () => {
    const response = await fetch(`${baseUrl}/api/profile/link-status`, {
      headers: {
        authorization: 'Bearer valid-firebase-id-token',
        'x-guest-token': guestToken,
        connection: 'close',
      },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { linked: true });
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const response = await fetch(`${baseUrl}/missing`, { headers: { connection: 'close' } });

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'Not found' });
  });
});
