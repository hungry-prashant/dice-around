import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createFirebaseTokenVerifier } from './firebase-auth.js';

describe('Firebase account authentication configuration', () => {
  it('keeps account linking disabled when no Admin credentials are configured', () => {
    assert.equal(createFirebaseTokenVerifier({}), null);
  });

  it('rejects partial Admin credentials instead of disabling verification silently', () => {
    assert.throws(
      () => createFirebaseTokenVerifier({ FIREBASE_PROJECT_ID: 'dice-around' }),
      /must be configured together/,
    );
  });
});
