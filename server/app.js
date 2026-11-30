import { createServer } from 'node:http';
import { PLACEMENT_GAMES_REQUIRED, getRatingTier } from '../src/game/scoring.js';
import { isValidGuestToken } from './guest-players.js';

function sendJson(response, statusCode, body, headers = {}) {
  response.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function createProfileResponse(identity) {
  const modes = ['2', '3'];
  const modeStatistics = Object.fromEntries(modes.map((mode) => {
    const rating = identity.profile.ratings[mode];
    const ratedGames = identity.profile.ratedGames[mode];
    const placementGamesRemaining = Math.max(0, PLACEMENT_GAMES_REQUIRED - ratedGames);
    return [mode, {
      rating,
      tier: getRatingTier(rating),
      ratedGames,
      placementGamesRequired: PLACEMENT_GAMES_REQUIRED,
      placementGamesRemaining,
      isProvisional: placementGamesRemaining > 0,
    }];
  }));

  return {
    player: {
      playerId: identity.playerId,
      displayName: identity.displayName,
      defaultDisplayName: identity.defaultDisplayName,
      isCustomName: identity.isCustomName,
      accountLinked: Boolean(identity.accountId),
    },
    statistics: {
      totalRatedGames: modes.reduce(
        (total, mode) => total + identity.profile.ratedGames[mode],
        0,
      ),
      modes: modeStatistics,
    },
  };
}

export function createApiServer({
  checkDatabase = async () => false,
  guestStore,
  verifyAccountToken,
  corsOrigins = [],
} = {}) {
  return createServer((request, response) => {
    const pathname = new URL(request.url || '/', 'http://localhost').pathname;
    const requestOrigin = request.headers.origin;
    const corsAllowed = typeof requestOrigin === 'string' && corsOrigins.includes(requestOrigin);

    if (corsAllowed) {
      response.setHeader('access-control-allow-origin', requestOrigin);
      response.setHeader('vary', 'Origin');
    }

    if (request.method === 'OPTIONS' && pathname.startsWith('/api/')) {
      if (corsAllowed) {
        response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
        response.setHeader('access-control-allow-headers', 'authorization, content-type, x-guest-token');
        response.setHeader('access-control-max-age', '600');
      }
      response.writeHead(204);
      response.end();
      return;
    }

    if (pathname === '/api/profile') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Method not allowed' }, { allow: 'GET' });
        return;
      }

      const authorization = request.headers.authorization;
      const tokenMatch = typeof authorization === 'string'
        ? /^Bearer ([^\s]+)$/i.exec(authorization)
        : null;
      const guestToken = tokenMatch?.[1];
      if (!isValidGuestToken(guestToken)) {
        sendJson(
          response,
          401,
          { error: 'Authentication required' },
          { 'www-authenticate': 'Bearer realm="dice-around"' },
        );
        return;
      }
      if (!guestStore) {
        sendJson(response, 503, { error: 'Profile service unavailable' });
        return;
      }

      void guestStore.getOrCreateGuest(guestToken)
        .then((identity) => sendJson(response, 200, createProfileResponse(identity)))
        .catch((error) => {
          if (error?.code === 'ACCOUNT_AUTH_REQUIRED') {
            sendJson(response, 401, { error: 'Sign in to access this linked profile' });
            return;
          }
          console.error('Could not load player profile:', error);
          sendJson(response, 500, { error: 'Could not load player profile' });
        });
      return;
    }

    if (pathname === '/api/profile/link') {
      if (request.method !== 'POST') {
        sendJson(response, 405, { error: 'Method not allowed' }, { allow: 'POST' });
        return;
      }

      const guestToken = request.headers['x-guest-token'];
      const authorization = request.headers.authorization;
      const tokenMatch = typeof authorization === 'string'
        ? /^Bearer ([^\s]+)$/i.exec(authorization)
        : null;
      if (!isValidGuestToken(guestToken) || !tokenMatch) {
        sendJson(response, 401, { error: 'Guest and account authentication are required' });
        return;
      }
      if (!guestStore || typeof verifyAccountToken !== 'function') {
        sendJson(response, 503, { error: 'Account linking is not configured' });
        return;
      }

      void verifyAccountToken(tokenMatch[1])
        .then(async (accountId) => {
          try {
            const identity = await guestStore.linkGuestProfile(guestToken, accountId);
            sendJson(response, 200, createProfileResponse(identity));
          } catch (error) {
            if (error?.code === 'GUEST_ALREADY_LINKED') {
              sendJson(response, 409, { error: error.message });
              return;
            }
            console.error('Could not link guest profile:', error);
            sendJson(response, 500, { error: 'Could not link guest profile' });
          }
        })
        .catch((error) => {
          console.warn('Firebase account token verification failed:', error?.code ?? 'unknown error');
          sendJson(response, 401, { error: 'Could not verify this account' });
        });
      return;
    }

    if (pathname === '/api/profile/link-status') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Method not allowed' }, { allow: 'GET' });
        return;
      }

      const guestToken = request.headers['x-guest-token'];
      const authorization = request.headers.authorization;
      const tokenMatch = typeof authorization === 'string'
        ? /^Bearer ([^\s]+)$/i.exec(authorization)
        : null;
      if (!isValidGuestToken(guestToken) || !tokenMatch) {
        sendJson(response, 401, { error: 'Guest and account authentication are required' });
        return;
      }
      if (!guestStore || typeof verifyAccountToken !== 'function') {
        sendJson(response, 503, { error: 'Account profiles are not configured' });
        return;
      }

      void verifyAccountToken(tokenMatch[1])
        .then(async (accountId) => {
          try {
            const linked = await guestStore.isGuestLinkedToAccount(guestToken, accountId);
            sendJson(response, 200, { linked });
          } catch (error) {
            if (error?.code === 'GUEST_ALREADY_LINKED') {
              sendJson(response, 409, { error: error.message });
              return;
            }
            console.error('Could not check guest profile link:', error);
            sendJson(response, 500, { error: 'Could not check guest profile link' });
          }
        })
        .catch((error) => {
          console.warn('Firebase account token verification failed:', error?.code ?? 'unknown error');
          sendJson(response, 401, { error: 'Could not verify this account' });
        });
      return;
    }

    if (pathname === '/api/account/profile') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Method not allowed' }, { allow: 'GET' });
        return;
      }

      const authorization = request.headers.authorization;
      const tokenMatch = typeof authorization === 'string'
        ? /^Bearer ([^\s]+)$/i.exec(authorization)
        : null;
      if (!tokenMatch) {
        sendJson(
          response,
          401,
          { error: 'Authentication required' },
          { 'www-authenticate': 'Bearer realm="dice-around"' },
        );
        return;
      }
      if (!guestStore || typeof verifyAccountToken !== 'function') {
        sendJson(response, 503, { error: 'Account profiles are not configured' });
        return;
      }

      void verifyAccountToken(tokenMatch[1])
        .then(async (accountId) => {
          try {
            const identity = await guestStore.getAccountProfile(accountId);
            if (!identity) {
              sendJson(response, 404, { error: 'No linked player profile was found' });
              return;
            }
            sendJson(response, 200, createProfileResponse(identity));
          } catch (error) {
            console.error('Could not load account profile:', error);
            sendJson(response, 500, { error: 'Could not load account profile' });
          }
        })
        .catch((error) => {
          console.warn('Firebase account token verification failed:', error?.code ?? 'unknown error');
          sendJson(response, 401, { error: 'Could not verify this account' });
        });
      return;
    }

    if (pathname === '/health') {
      if (request.method !== 'GET') {
        sendJson(response, 405, { error: 'Method not allowed' }, { allow: 'GET' });
        return;
      }

      void checkDatabase()
        .then((connected) => {
          const healthy = connected === true;
          sendJson(response, healthy ? 200 : 503, {
            status: healthy ? 'ok' : 'not_ready',
            service: 'dice-around-api',
            database: healthy ? 'connected' : 'unavailable',
          });
        })
        .catch((error) => {
          console.error('MongoDB health check failed:', error);
          sendJson(response, 503, {
            status: 'not_ready',
            service: 'dice-around-api',
            database: 'unavailable',
          });
        });
      return;
    }

    sendJson(response, 404, { error: 'Not found' });
  });
}
