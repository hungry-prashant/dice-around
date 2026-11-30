import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const ADMIN_APP_NAME = 'dice-around-admin';

export function createFirebaseTokenVerifier(environment = process.env) {
  const projectId = environment.FIREBASE_PROJECT_ID?.trim();
  const clientEmail = environment.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKey = environment.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n').trim();
  const configuredValues = [projectId, clientEmail, privateKey].filter(Boolean).length;

  if (configuredValues === 0) return null;
  if (configuredValues !== 3) {
    throw new Error('FIREBASE_PROJECT_ID, FIREBASE_CLIENT_EMAIL, and FIREBASE_PRIVATE_KEY must be configured together.');
  }

  let app = getApps().find((candidate) => candidate.name === ADMIN_APP_NAME);
  if (!app) {
    app = initializeApp({
      credential: cert({ projectId, clientEmail, privateKey }),
      projectId,
    }, ADMIN_APP_NAME);
  }

  const auth = getAuth(app);
  return async (token) => {
    const decodedToken = await auth.verifyIdToken(token, true);
    if (typeof decodedToken.uid !== 'string' || decodedToken.uid.length === 0) {
      throw new Error('Firebase ID token did not contain a valid account ID.');
    }
    return decodedToken.uid;
  };
}
