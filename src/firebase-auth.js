import { getApps, initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
  signOut,
} from 'firebase/auth';

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};
const firebaseConfigured = Object.values(firebaseConfig).every(
  (value) => typeof value === 'string' && value.length > 0,
);
const appName = 'dice-around-web';
const firebaseApp = firebaseConfigured
  ? getApps().find((app) => app.name === appName)
    ?? initializeApp(firebaseConfig, appName)
  : null;

export const firebaseAuth = firebaseApp ? getAuth(firebaseApp) : null;
export const firebaseAuthConfigured = firebaseAuth !== null;

const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });

export function subscribeToFirebaseUser(callback, onError) {
  if (!firebaseAuth) return () => {};
  return onAuthStateChanged(firebaseAuth, callback, onError);
}

export async function signInWithGoogle() {
  if (!firebaseAuth) throw new Error('Google sign-in is not configured.');
  const result = await signInWithPopup(firebaseAuth, googleProvider);
  return result.user;
}

export async function getFirebaseIdToken() {
  if (!firebaseAuth?.currentUser) return null;
  return firebaseAuth.currentUser.getIdToken();
}

export async function signOutFromFirebase() {
  if (!firebaseAuth) return;
  await signOut(firebaseAuth);
}
