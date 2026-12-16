import { initializeApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider, connectAuthEmulator } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore';
import { getAnalytics } from 'firebase/analytics';

const useEmulator = import.meta.env.VITE_USE_FIREBASE_EMULATOR === 'true';
const useLocalTestSandbox =
    import.meta.env.DEV && import.meta.env.VITE_LOCAL_TEST_SANDBOX === 'true';

const firebaseConfig = useLocalTestSandbox
    ? {
          apiKey: 'local-dev-sandbox-key',
          authDomain: 'localhost',
          projectId: 'demo-on-lab-sandbox',
      }
    : {
          apiKey: import.meta.env.VITE_FIREBASE_API_KEY || (useEmulator ? 'demo-api-key' : undefined),
          authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || (useEmulator ? 'localhost' : undefined),
          projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || (useEmulator ? 'on-lab-76801' : undefined),
          storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
          messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
          appId: import.meta.env.VITE_FIREBASE_APP_ID,
          measurementId: import.meta.env.VITE_FIREBASE_MEASUREMENT_ID
      };

if (!firebaseConfig.apiKey && !useEmulator && !useLocalTestSandbox) {
    console.error('Firebase configuration is missing. Please check your environment variables.');
    if (typeof window !== 'undefined') {
        alert('CRITICAL ERROR: Firebase configuration is missing. The app cannot start. Please check the console for details.');
    }
}

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();
export const db = getFirestore(app);

if (useEmulator) {
    const authPort = Number(import.meta.env.VITE_AUTH_EMULATOR_PORT || 9099);
    const firestorePort = Number(import.meta.env.VITE_FIRESTORE_EMULATOR_PORT || 8080);
    connectAuthEmulator(auth, `http://127.0.0.1:${authPort}`, { disableWarnings: true });
    connectFirestoreEmulator(db, '127.0.0.1', firestorePort);
}

export const analytics =
    !useEmulator && !useLocalTestSandbox && typeof window !== 'undefined'
        ? getAnalytics(app)
        : null;
