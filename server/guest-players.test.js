import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createMongoGuestStore } from './guest-players.js';

function createFakeDatabase() {
  function getPath(document, path) {
    return path.split('.').reduce((value, part) => value?.[part], document);
  }
  function setPath(document, path, value) {
    const parts = path.split('.');
    const last = parts.pop();
    const parent = parts.reduce((value, part) => {
      value[part] ??= {};
      return value[part];
    }, document);
    parent[last] = value;
  }
  function matches(document, query) {
    return Object.entries(query).every(([path, expected]) => {
      if (path === '$or') return expected.some((condition) => matches(document, condition));
      const actual = getPath(document, path);
      if (expected?.$exists === false) return actual === undefined;
      if (expected?.$exists === true) return actual !== undefined;
      if (Object.hasOwn(expected ?? {}, '$ne')) return actual !== expected.$ne;
      return Array.isArray(actual) ? actual.includes(expected) : actual === expected;
    });
  }
  function createCollection() {
    const documents = new Map();
    const indexes = [];
    return {
      documents,
      indexes,
      async createIndex(fields, options) {
        indexes.push({ fields, options });
      },
      async findOne(query) {
        return [...documents.values()].find((document) => matches(document, query)) ?? null;
      },
      async insertOne(document) {
        const duplicateId = documents.has(document._id);
        const duplicateName = document.defaultDisplayName
          && [...documents.values()].some((existing) => existing.defaultDisplayName === document.defaultDisplayName);
        const duplicatePlayerId = document.playerId
          && [...documents.values()].some((existing) => existing.playerId === document.playerId);
        if (duplicateId || duplicateName || duplicatePlayerId) {
          const error = new Error('Duplicate key.');
          error.code = 11000;
          throw error;
        }
        documents.set(document._id, document);
      },
      async updateOne(query, update) {
        const document = await this.findOne(query);
        if (!document) return { matchedCount: 0 };
        for (const [path, value] of Object.entries(update.$set ?? {})) {
          setPath(document, path, value);
        }
        for (const [path, amount] of Object.entries(update.$inc ?? {})) {
          setPath(document, path, (getPath(document, path) ?? 0) + amount);
        }
        for (const [path, value] of Object.entries(update.$addToSet ?? {})) {
          const values = getPath(document, path) ?? [];
          if (!values.includes(value)) values.push(value);
          setPath(document, path, values);
        }
        return { matchedCount: 1 };
      },
    };
  }
  const collections = new Map();
  function getCollection(name) {
    if (!collections.has(name)) collections.set(name, createCollection());
    return collections.get(name);
  }
  const players = getCollection('players');
  const accounts = getCollection('accounts');
  return {
    database: { collection: getCollection },
    documents: players.documents,
    indexes: players.indexes,
    accountDocuments: accounts.documents,
  };
}

describe('MongoDB guest player store', () => {
  it('creates stable guest identities with unique short default names', async () => {
    const fake = createFakeDatabase();
    const store = await createMongoGuestStore(fake.database, {
      nameGenerator: (attempt) => attempt === 0 ? 'Swift Fox' : `Swift Fox${attempt + 1}`,
      playerIdGenerator: (() => {
        let nextId = 0;
        return () => `player-${++nextId}`;
      })(),
    });

    const first = await store.getOrCreateGuest('token-one');
    const second = await store.getOrCreateGuest('token-two');
    const restartedStore = await createMongoGuestStore(fake.database, {
      nameGenerator: () => 'Another Name',
      playerIdGenerator: () => 'replacement-player-id',
    });
    const restored = await restartedStore.getOrCreateGuest('token-one');

    assert.equal(first.displayName, 'Swift Fox');
    assert.equal(second.displayName, 'Swift Fox2');
    assert.ok([first, second].every((identity) => identity.displayName.split(' ').length <= 2));
    assert.equal(restored.playerId, first.playerId);
    assert.equal(restored.displayName, first.displayName);
    assert.equal(fake.documents.size, 2);
    assert.equal([...fake.documents.keys()].includes('token-one'), false);
    assert.equal(fake.indexes[0].options.unique, true);
  });

  it('persists custom names and restores the generated default when cleared', async () => {
    const fake = createFakeDatabase();
    const store = await createMongoGuestStore(fake.database, {
      nameGenerator: () => 'Sunny Otter',
    });
    const identity = await store.getOrCreateGuest('token-one');

    const custom = await store.updateDisplayName(identity.guestToken, 'Nova Fox');
    const restartedStore = await createMongoGuestStore(fake.database, {
      nameGenerator: () => 'Different Default',
    });
    const restoredCustom = await restartedStore.getOrCreateGuest(identity.guestToken);
    const reset = await store.updateDisplayName(identity.guestToken, null);

    assert.equal(custom.displayName, 'Nova Fox');
    assert.equal(custom.isCustomName, true);
    assert.equal(restoredCustom.displayName, 'Nova Fox');
    assert.equal(reset.displayName, 'Sunny Otter');
    assert.equal(reset.isCustomName, false);
  });

  it('persists mode ratings across store restarts and ignores duplicate match results', async () => {
    const fake = createFakeDatabase();
    const store = await createMongoGuestStore(fake.database, {
      nameGenerator: () => 'Swift Fox',
    });
    const identity = await store.getOrCreateGuest('token-one');

    const updated = await store.updateRatings(identity.guestToken, 'match-1', '2', 25);
    const duplicate = await store.updateRatings(identity.guestToken, 'match-1', '2', 25);
    const restartedStore = await createMongoGuestStore(fake.database);
    const restored = await restartedStore.getOrCreateGuest(identity.guestToken);

    assert.equal(updated.profile.ratings['2'], 1025);
    assert.equal(updated.profile.ratedGames['2'], 1);
    assert.equal(duplicate.profile.ratings['2'], 1025);
    assert.equal(duplicate.profile.ratedGames['2'], 1);
    assert.equal(restored.profile.ratings['2'], 1025);
    assert.equal(restored.profile.ratedGames['2'], 1);
    assert.equal(restored.profile.ratings['3'], 1000);
    assert.equal(restored.profile.ratedGames['3'], 0);
  });

  it('initializes scores for existing guest records without rating fields', async () => {
    const fake = createFakeDatabase();
    const store = await createMongoGuestStore(fake.database, {
      nameGenerator: () => 'Swift Fox',
    });
    const identity = await store.getOrCreateGuest('token-one');
    const player = [...fake.documents.values()][0];
    delete player.ratings;
    delete player.ratedGames;
    delete player.lastRatedMatchId;

    const restored = await store.getOrCreateGuest(identity.guestToken);

    assert.deepEqual(restored.profile, {
      ratings: { 2: 1000, 3: 1000 },
      ratedGames: { 2: 0, 3: 0 },
    });
  });

  it('links guest profiles to accounts without overwriting existing account scores', async () => {
    const fake = createFakeDatabase();
    let playerId = 0;
    const store = await createMongoGuestStore(fake.database, {
      nameGenerator: (attempt) => attempt === 0 ? 'Swift Fox' : `Swift Fox${attempt}`,
      playerIdGenerator: () => `player-${++playerId}`,
    });
    const firstGuest = await store.getOrCreateGuest('guest-one');
    await store.updateRatings(firstGuest.guestToken, 'guest-match', '2', 40);

    const firstLinked = await store.linkGuestProfile(firstGuest.guestToken, 'firebase-account');
    const secondGuest = await store.getOrCreateGuest('guest-two');
    await store.updateRatings(secondGuest.guestToken, 'other-guest-match', '2', 20);
    const secondLinked = await store.linkGuestProfile(secondGuest.guestToken, 'firebase-account');

    assert.equal(firstLinked.accountId, 'firebase-account');
    assert.equal(firstLinked.profile.ratings['2'], 1040);
    assert.equal(secondLinked.profile.ratings['2'], 1040);
    assert.equal(secondLinked.profile.ratedGames['2'], 1);
    assert.equal(fake.accountDocuments.get('firebase-account').linkedGuestIds.length, 2);
    assert.equal(
      [...fake.documents.values()].find((player) => player._id !== undefined && player.linkedAccountId === 'firebase-account').ratings['2'],
      1040,
    );
    assert.equal((await store.getAccountProfile('firebase-account')).profile.ratings['2'], 1040);
    await assert.rejects(
      store.getOrCreateGuest(firstGuest.guestToken),
      (error) => error.code === 'ACCOUNT_AUTH_REQUIRED',
    );
    await assert.rejects(
      store.linkGuestProfile(secondGuest.guestToken, 'different-account'),
      (error) => error.code === 'GUEST_ALREADY_LINKED',
    );

    const accountUpdated = await store.updateRatings(
      firstGuest.guestToken,
      'account-match',
      '2',
      30,
      'firebase-account',
    );
    const duplicate = await store.updateRatings(
      firstGuest.guestToken,
      'account-match',
      '2',
      30,
      'firebase-account',
    );
    assert.equal(accountUpdated.profile.ratings['2'], 1070);
    assert.equal(accountUpdated.profile.ratedGames['2'], 2);
    assert.equal(duplicate.profile.ratings['2'], 1070);
    assert.equal(duplicate.profile.ratedGames['2'], 2);
    const restartedStore = await createMongoGuestStore(fake.database);
    const restored = await restartedStore.getOrCreateGuest(
      firstGuest.guestToken,
      'firebase-account',
    );
    assert.equal(restored.profile.ratings['2'], 1070);
    assert.equal(restored.profile.ratedGames['2'], 2);
  });
});
