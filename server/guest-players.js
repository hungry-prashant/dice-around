import { createHash, randomInt, randomUUID } from 'node:crypto';
import { STARTING_RATING } from '../src/game/scoring.js';

const GUEST_TOKEN_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isValidGuestToken(value) {
  return typeof value === 'string' && GUEST_TOKEN_PATTERN.test(value);
}

const ADJECTIVES = [
  'Breezy', 'Bright', 'Brisk', 'Bubbly', 'Clever', 'Cozy', 'Daring', 'Dreamy',
  'Fancy', 'Fearless', 'Golden', 'Happy', 'Jolly', 'Lucky', 'Mellow', 'Mighty',
  'Nimble', 'Peppy', 'Playful', 'Quiet', 'Radiant', 'Rapid', 'Sandy', 'Sleepy',
  'Snappy', 'Sparkly', 'Sunny', 'Swift', 'Witty', 'Zesty',
];
const ANIMALS = [
  'Badger', 'Bear', 'Bison', 'Bunny', 'Cat', 'Cobra', 'Crane', 'Dingo',
  'Dolphin', 'Dragon', 'Eagle', 'Falcon', 'Ferret', 'Fox', 'Gecko', 'Goose',
  'Hawk', 'Heron', 'Koala', 'Lemur', 'Lynx', 'Mantis', 'Marten', 'Otter',
  'Panda', 'Pigeon', 'Puma', 'Raven', 'Robin', 'Shark', 'Tiger', 'Wolf',
];

function hashGuestToken(guestToken) {
  return createHash('sha256').update(guestToken).digest('hex');
}

function createInitialRatings() {
  return { 2: STARTING_RATING, 3: STARTING_RATING };
}

function createInitialRatedGames() {
  return { 2: 0, 3: 0 };
}

function createInitialRatedMatchIds() {
  return { 2: null, 3: null };
}

function createDefaultDisplayName(attempt) {
  const adjective = ADJECTIVES[randomInt(ADJECTIVES.length)];
  const animal = ANIMALS[randomInt(ANIMALS.length)];
  return attempt === 0 ? `${adjective} ${animal}` : `${adjective} ${animal}${randomInt(10, 1000)}`;
}

function toGuestIdentity(player, guestToken, accountId = null) {
  return {
    guestToken,
    playerId: player.playerId,
    defaultDisplayName: player.defaultDisplayName,
    displayName: player.customDisplayName || player.defaultDisplayName,
    isCustomName: Boolean(player.customDisplayName),
    accountId,
    profile: {
      ratings: { ...player.ratings },
      ratedGames: { ...player.ratedGames },
    },
  };
}

async function loadGuestRecord(players, id) {
  let player = await players.findOne({ _id: id });
  if (!player) throw new Error('Guest player record could not be loaded.');

  if (!player.ratings) {
    await players.updateOne(
      { _id: id, ratings: { $exists: false } },
      { $set: { ratings: createInitialRatings() } },
    );
  }
  if (!player.ratedGames) {
    await players.updateOne(
      { _id: id, ratedGames: { $exists: false } },
      { $set: { ratedGames: createInitialRatedGames() } },
    );
  }
  if (!player.lastRatedMatchId) {
    await players.updateOne(
      { _id: id, lastRatedMatchId: { $exists: false } },
      { $set: { lastRatedMatchId: createInitialRatedMatchIds() } },
    );
  }

  if (!player.ratings || !player.ratedGames || !player.lastRatedMatchId) {
    player = await players.findOne({ _id: id });
  }
  if (!player?.ratings || !player.ratedGames || !player.lastRatedMatchId) {
    throw new Error('Guest rating profile could not be initialized.');
  }
  return player;
}

export async function createMongoGuestStore(database, {
  nameGenerator = createDefaultDisplayName,
  playerIdGenerator = randomUUID,
} = {}) {
  const players = database.collection('players');
  const accounts = database.collection('accounts');
  await players.createIndex(
    { defaultDisplayName: 1 },
    { unique: true, name: 'unique_guest_default_display_name' },
  );
  await players.createIndex(
    { playerId: 1 },
    { unique: true, name: 'unique_internal_player_id' },
  );
  await accounts.createIndex(
    { playerId: 1 },
    { unique: true, name: 'unique_account_player_id' },
  );

  async function findOrCreateGuestRecord(guestToken) {
    const id = hashGuestToken(guestToken);
    let player = await players.findOne({ _id: id });
    if (player) return { id, player: await loadGuestRecord(players, id) };

    for (let attempt = 0; attempt < 100; attempt += 1) {
      player = {
        _id: id,
        playerId: playerIdGenerator(),
        defaultDisplayName: nameGenerator(attempt),
        customDisplayName: null,
        ratings: createInitialRatings(),
        ratedGames: createInitialRatedGames(),
        lastRatedMatchId: createInitialRatedMatchIds(),
        createdAt: new Date(),
        updatedAt: new Date(),
      };

      try {
        await players.insertOne(player);
        return { id, player };
      } catch (error) {
        if (error?.code !== 11000) throw error;
        const concurrentInsert = await players.findOne({ _id: id });
        if (concurrentInsert) return { id, player: await loadGuestRecord(players, id) };
      }
    }

    throw new Error('Could not allocate a unique guest display name.');
  }

  async function resolveGuestIdentity(guestToken, accountId = null) {
    const { id, player } = await findOrCreateGuestRecord(guestToken);
    if (player.linkedAccountId) {
      if (accountId !== player.linkedAccountId) {
        const error = new Error('This guest profile requires its linked account.');
        error.code = 'ACCOUNT_AUTH_REQUIRED';
        throw error;
      }
      const account = await accounts.findOne({
        _id: accountId,
        linkedGuestIds: id,
      });
      if (!account) {
        throw new Error('The linked account profile could not be loaded.');
      }
      return toGuestIdentity(account, guestToken, accountId);
    }
    if (accountId) {
      const error = new Error('This guest profile is not linked to the signed-in account.');
      error.code = 'GUEST_ACCOUNT_NOT_LINKED';
      throw error;
    }
    return toGuestIdentity(player, guestToken);
  }

  return {
    getOrCreateGuest: resolveGuestIdentity,

    async getAccountProfile(accountId) {
      const account = await accounts.findOne({ _id: accountId });
      if (!Array.isArray(account?.linkedGuestIds) || account.linkedGuestIds.length === 0) return null;
      return toGuestIdentity(account, null, accountId);
    },

    async isGuestLinkedToAccount(guestToken, accountId) {
      const guestId = hashGuestToken(guestToken);
      const player = await players.findOne({ _id: guestId });
      if (!player?.linkedAccountId) return false;
      if (player.linkedAccountId !== accountId) {
        const error = new Error('This guest profile is already linked to another account.');
        error.code = 'GUEST_ALREADY_LINKED';
        throw error;
      }
      const account = await accounts.findOne({ _id: accountId, linkedGuestIds: guestId });
      if (!account) throw new Error('The linked account profile could not be loaded.');
      return true;
    },

    async linkGuestProfile(guestToken, accountId) {
      if (typeof accountId !== 'string' || accountId.length === 0 || accountId.length > 128) {
        throw new Error('Invalid verified account ID.');
      }

      const { id, player } = await findOrCreateGuestRecord(guestToken);
      if (player.linkedAccountId && player.linkedAccountId !== accountId) {
        const error = new Error('This guest profile is already linked to another account.');
        error.code = 'GUEST_ALREADY_LINKED';
        throw error;
      }

      if (!player.linkedAccountId) {
        const linkResult = await players.updateOne(
          {
            _id: id,
            $or: [
              { linkedAccountId: { $exists: false } },
              { linkedAccountId: accountId },
            ],
          },
          { $set: { linkedAccountId: accountId, linkedAt: new Date(), updatedAt: new Date() } },
        );
        if (linkResult.matchedCount !== 1) {
          const current = await players.findOne({ _id: id });
          if (current?.linkedAccountId !== accountId) {
            const error = new Error('This guest profile is already linked to another account.');
            error.code = 'GUEST_ALREADY_LINKED';
            throw error;
          }
        }
      }

      let account = await accounts.findOne({ _id: accountId });
      if (!account) {
        const newAccount = {
          _id: accountId,
          playerId: playerIdGenerator(),
          defaultDisplayName: player.defaultDisplayName,
          customDisplayName: player.customDisplayName,
          ratings: { ...player.ratings },
          ratedGames: { ...player.ratedGames },
          lastRatedMatchId: { ...player.lastRatedMatchId },
          linkedGuestIds: [],
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        try {
          await accounts.insertOne(newAccount);
          account = newAccount;
        } catch (error) {
          if (error?.code !== 11000) throw error;
          account = await accounts.findOne({ _id: accountId });
          if (!account) throw error;
        }
      }

      await accounts.updateOne(
        { _id: accountId },
        { $addToSet: { linkedGuestIds: id }, $set: { updatedAt: new Date() } },
      );
      return resolveGuestIdentity(guestToken, accountId);
    },

    async updateDisplayName(guestToken, customDisplayName, accountId = null) {
      const id = hashGuestToken(guestToken);
      const result = accountId
        ? await accounts.updateOne(
          { _id: accountId, linkedGuestIds: id },
          { $set: { customDisplayName, updatedAt: new Date() } },
        )
        : await players.updateOne(
          { _id: id, linkedAccountId: { $exists: false } },
          { $set: { customDisplayName, updatedAt: new Date() } },
        );
      if (result.matchedCount !== 1) {
        throw new Error('Guest player record was not found or requires account authentication.');
      }

      return resolveGuestIdentity(guestToken, accountId);
    },

    async updateRatings(guestToken, matchId, mode, ratingDelta, accountId = null) {
      if (typeof matchId !== 'string' || matchId.length === 0
        || !['2', '3'].includes(mode) || !Number.isInteger(ratingDelta)) {
        throw new Error('Invalid rating update.');
      }

      const id = hashGuestToken(guestToken);
      const ratedMatchField = `lastRatedMatchId.${mode}`;
      const collection = accountId ? accounts : players;
      const profileFilter = accountId
        ? { _id: accountId, linkedGuestIds: id }
        : { _id: id, linkedAccountId: { $exists: false } };
      await collection.updateOne(
        { ...profileFilter, [ratedMatchField]: { $ne: matchId } },
        {
          $inc: {
            [`ratings.${mode}`]: ratingDelta,
            [`ratedGames.${mode}`]: 1,
          },
          $set: {
            [ratedMatchField]: matchId,
            updatedAt: new Date(),
          },
        },
      );

      return resolveGuestIdentity(guestToken, accountId);
    },
  };
}

export function createInMemoryGuestStore({
  nameGenerator = createDefaultDisplayName,
  playerIdGenerator = randomUUID,
} = {}) {
  const players = new Map();
  const accounts = new Map();
  const names = new Set();

  function getByToken(guestToken) {
    return players.get(hashGuestToken(guestToken));
  }

  function createGuest(guestToken) {
    const id = hashGuestToken(guestToken);
    const player = {
      _id: id,
      playerId: playerIdGenerator(),
      defaultDisplayName: allocateName(),
      customDisplayName: null,
      ratings: createInitialRatings(),
      ratedGames: createInitialRatedGames(),
      lastRatedMatchId: createInitialRatedMatchIds(),
    };
    players.set(id, player);
    return player;
  }

  function resolveIdentity(guestToken, accountId = null) {
    const player = getByToken(guestToken);
    if (!player) throw new Error('Guest player record was not found.');
    if (player.linkedAccountId) {
      if (accountId !== player.linkedAccountId) {
        const error = new Error('This guest profile requires its linked account.');
        error.code = 'ACCOUNT_AUTH_REQUIRED';
        throw error;
      }
      const account = accounts.get(accountId);
      if (!account?.linkedGuestIds.has(player._id)) {
        throw new Error('The linked account profile could not be loaded.');
      }
      return toGuestIdentity(account, guestToken, accountId);
    }
    if (accountId) {
      const error = new Error('This guest profile is not linked to the signed-in account.');
      error.code = 'GUEST_ACCOUNT_NOT_LINKED';
      throw error;
    }
    return toGuestIdentity(player, guestToken);
  }

  function allocateName() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const name = nameGenerator(attempt);
      if (names.has(name)) continue;
      names.add(name);
      return name;
    }
    throw new Error('Could not allocate a unique guest display name.');
  }

  return {
    async getOrCreateGuest(guestToken, accountId = null) {
      if (!getByToken(guestToken)) createGuest(guestToken);
      return resolveIdentity(guestToken, accountId);
    },

    async getAccountProfile(accountId) {
      const account = accounts.get(accountId);
      if (!account || account.linkedGuestIds.size === 0) return null;
      return toGuestIdentity(account, null, accountId);
    },

    async isGuestLinkedToAccount(guestToken, accountId) {
      const player = getByToken(guestToken);
      if (!player?.linkedAccountId) return false;
      if (player.linkedAccountId !== accountId) {
        const error = new Error('This guest profile is already linked to another account.');
        error.code = 'GUEST_ALREADY_LINKED';
        throw error;
      }
      return true;
    },

    async linkGuestProfile(guestToken, accountId) {
      let player = getByToken(guestToken);
      if (!player) player = createGuest(guestToken);
      if (player.linkedAccountId && player.linkedAccountId !== accountId) {
        const error = new Error('This guest profile is already linked to another account.');
        error.code = 'GUEST_ALREADY_LINKED';
        throw error;
      }

      let account = accounts.get(accountId);
      if (!account) {
        account = {
          _id: accountId,
          playerId: playerIdGenerator(),
          defaultDisplayName: player.defaultDisplayName,
          customDisplayName: player.customDisplayName,
          ratings: { ...player.ratings },
          ratedGames: { ...player.ratedGames },
          lastRatedMatchId: { ...player.lastRatedMatchId },
          linkedGuestIds: new Set(),
        };
        accounts.set(accountId, account);
      }
      player.linkedAccountId = accountId;
      account.linkedGuestIds.add(player._id);
      return resolveIdentity(guestToken, accountId);
    },

    async updateDisplayName(guestToken, customDisplayName, accountId = null) {
      const player = getByToken(guestToken);
      if (!player) throw new Error('Guest player record was not found.');
      const profile = accountId ? accounts.get(accountId) : player;
      if (!profile || (accountId && !profile.linkedGuestIds.has(player._id))) {
        throw new Error('Guest player record was not found or requires account authentication.');
      }
      if (player.linkedAccountId && player.linkedAccountId !== accountId) {
        throw new Error('Guest player record requires linked account authentication.');
      }
      profile.customDisplayName = customDisplayName;
      return resolveIdentity(guestToken, accountId);
    },

    async updateRatings(guestToken, matchId, mode, ratingDelta, accountId = null) {
      if (typeof matchId !== 'string' || matchId.length === 0
        || !['2', '3'].includes(mode) || !Number.isInteger(ratingDelta)) {
        throw new Error('Invalid rating update.');
      }

      const player = getByToken(guestToken);
      if (!player) throw new Error('Guest player record was not found.');
      const profile = accountId ? accounts.get(accountId) : player;
      if (!profile || (accountId && !profile.linkedGuestIds.has(player._id))) {
        throw new Error('Guest player record was not found or requires account authentication.');
      }
      if (player.linkedAccountId && player.linkedAccountId !== accountId) {
        throw new Error('Guest player record requires linked account authentication.');
      }
      if (profile.lastRatedMatchId[mode] !== matchId) {
        profile.ratings[mode] += ratingDelta;
        profile.ratedGames[mode] += 1;
        profile.lastRatedMatchId[mode] = matchId;
      }
      return resolveIdentity(guestToken, accountId);
    },
  };
}
