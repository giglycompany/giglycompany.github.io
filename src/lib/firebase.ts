import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAnalytics, isSupported, Analytics } from 'firebase/analytics';
import {
  getFirestore,
  initializeFirestore,
  collection,
  doc,
  setDoc,
  getDocs,
  getDoc,
  onSnapshot,
  query,
  where,
  addDoc,
  serverTimestamp,
  orderBy,
  updateDoc,
  getDocFromServer,
  getDocsFromServer,
  increment,
  deleteDoc,
  setLogLevel,
} from 'firebase/firestore';

// Silence internal Firestore SDK connection logs (e.g. offline/retry messages)
setLogLevel('silent');
import {
  getAuth,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  getRedirectResult,
  GoogleAuthProvider,
  OAuthProvider,
  signInAnonymously,
  onAuthStateChanged,
  deleteUser,
  User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  GigItem,
  MatchRecord,
  UserProfile,
  SwipeQuota,
  DAILY_SWIPE_LIMIT,
  SWIPES_PER_AD_UNLOCK,
  SWIPE_WINDOW_MS,
  isAdminEmail,
} from '../types';

// Initialize Firebase App
const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Initialize Analytics if supported in browser environment
export let analytics: Analytics | null = null;
if (typeof window !== 'undefined') {
  isSupported().then((supported) => {
    if (supported) {
      analytics = getAnalytics(app);
    }
  }).catch(() => {
    // Ignore analytics unsupported environment errors
  });
}

// Initialize Firestore with forced long polling and databaseId
let dbInstance;
try {
  dbInstance = initializeFirestore(app, {
    experimentalForceLongPolling: true,
    ignoreUndefinedProperties: true,
  }, firebaseConfig.firestoreDatabaseId || undefined);
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId || undefined);
}
export const db = dbInstance;

// Initialize Auth
export const auth = getAuth(app);

// Google Auth Provider configured with prompt and default scopes
export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
googleProvider.addScope('profile');
googleProvider.addScope('email');

/**
 * Sign in using Firebase GoogleAuthProvider
 */
export async function signInWithGoogle() {
  try {
    const result = await signInWithPopup(auth, googleProvider);
    if (result?.user) {
      const cleanEmail = (result.user.email || '').trim().toLowerCase();
      saveActiveUserSession({
        uid: result.user.uid,
        email: cleanEmail,
        displayName: result.user.displayName || cleanEmail.split('@')[0],
        isNewUser: false,
      });
    }
    return result;
  } catch (error: any) {
    // If popup is blocked or fails in iframe, offer redirect or informative error
    if (error?.code === 'auth/popup-blocked') {
      try {
        await signInWithRedirect(auth, googleProvider);
        return null;
      } catch (redirectErr) {
        throw redirectErr;
      }
    }
    throw error;
  }
}

// Apple Auth Provider configured with standard scopes
export const appleProvider = new OAuthProvider('apple.com');
appleProvider.addScope('email');
appleProvider.addScope('name');

/**
 * Sign in using Firebase OAuthProvider for Apple
 */
export async function signInWithApple() {
  try {
    const result = await signInWithPopup(auth, appleProvider);
    if (result?.user) {
      const cleanEmail = (result.user.email || '').trim().toLowerCase();
      saveActiveUserSession({
        uid: result.user.uid,
        email: cleanEmail,
        displayName: result.user.displayName || cleanEmail.split('@')[0],
        isNewUser: false,
      });
    }
    return result;
  } catch (error: any) {
    if (error?.code === 'auth/popup-blocked') {
      try {
        await signInWithRedirect(auth, appleProvider);
        return null;
      } catch (redirectErr) {
        throw redirectErr;
      }
    }
    throw error;
  }
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
) {
  const errMessage = error instanceof Error ? error.message : String(error);
  const errInfo: FirestoreErrorInfo = {
    error: errMessage,
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };

  // Keep offline, unavailable, permission, and timeout errors silent to avoid noisy console warnings
  if (
    errMessage.includes('offline') ||
    errMessage.includes('unavailable') ||
    errMessage.includes('could not be completed') ||
    errMessage.includes('PERMISSION_DENIED') ||
    errMessage.includes('timeout')
  ) {
    return;
  }
  console.warn('Firestore notice: ', JSON.stringify(errInfo));
}

export function encodeEmailKey(email: string): string {
  return email.trim().toLowerCase().replace(/[^a-z0-9]/g, '_');
}

export const SESSION_TIMEOUT_MS = 2 * 60 * 60 * 1000; // 2 hours
const SESSION_STORAGE_KEY = 'gigly_active_user';
const SESSION_EXPIRES_AT_KEY = 'gigly_session_expires_at';

export interface AuthUserSession {
  uid: string;
  email: string;
  displayName?: string;
  isNewUser?: boolean;
  loggedInAt?: number;
  expiresAt?: number;
}

export function saveActiveUserSession(
  session: Omit<AuthUserSession, 'loggedInAt' | 'expiresAt'>
): AuthUserSession {
  const now = Date.now();
  const fullSession: AuthUserSession = {
    ...session,
    loggedInAt: now,
    expiresAt: now + SESSION_TIMEOUT_MS,
  };
  try {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(fullSession));
    localStorage.setItem(SESSION_EXPIRES_AT_KEY, String(fullSession.expiresAt));
  } catch {}
  return fullSession;
}

export function isSessionExpired(now = Date.now()): boolean {
  try {
    const rawExpiry = localStorage.getItem(SESSION_EXPIRES_AT_KEY);
    if (rawExpiry) {
      const parsedExpiry = Number(rawExpiry);
      if (Number.isFinite(parsedExpiry) && parsedExpiry > 0) {
        return now >= parsedExpiry;
      }
    }

    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as AuthUserSession;
    const expiresAt =
      typeof parsed?.expiresAt === 'number'
        ? parsed.expiresAt
        : typeof parsed?.loggedInAt === 'number'
        ? parsed.loggedInAt + SESSION_TIMEOUT_MS
        : null;
    if (typeof expiresAt === 'number' && Number.isFinite(expiresAt)) {
      return now >= expiresAt;
    }
  } catch {}
  return false;
}

export function getActiveUserSession(now = Date.now()): AuthUserSession | null {
  try {
    if (isSessionExpired(now)) {
      return null;
    }
    const raw = localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as AuthUserSession;
    if (!parsed || !parsed.uid) return null;

    let expiresAt =
      typeof parsed.expiresAt === 'number'
        ? parsed.expiresAt
        : typeof parsed.loggedInAt === 'number'
        ? parsed.loggedInAt + SESSION_TIMEOUT_MS
        : Number(localStorage.getItem(SESSION_EXPIRES_AT_KEY));

    if (!Number.isFinite(expiresAt) || expiresAt <= 0) {
      // Legacy session stored prior to timeout tracking: assign a 2-hour window starting now
      const updated = saveActiveUserSession({
        uid: parsed.uid,
        email: parsed.email,
        displayName: parsed.displayName,
        isNewUser: parsed.isNewUser,
      });
      return updated;
    }

    if (now >= expiresAt) {
      return null;
    }

    return {
      ...parsed,
      expiresAt,
    };
  } catch {}
  return null;
}

export async function logoutUser() {
  try {
    await auth.signOut();
  } catch {}
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(SESSION_EXPIRES_AT_KEY);
    sessionStorage.removeItem('gigly_admin_session');
  } catch {}
}

async function hashPasswordForStorage(password: string): Promise<string> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const saltHex = Array.from(saltBytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const hashHex = Array.from(new Uint8Array(derivedBits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `pbkdf2_v1:${saltHex}:${hashHex}`;
}

async function verifyPasswordHash(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split(':');
  if (parts.length !== 3 || parts[0] !== 'pbkdf2_v1') return false;
  const [, saltHex, expectedHashHex] = parts;
  const saltMatches = saltHex.match(/.{1,2}/g);
  if (!saltMatches) return false;
  const saltBytes = new Uint8Array(saltMatches.map((b) => parseInt(b, 16)));

  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    enc.encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const candidateHex = Array.from(new Uint8Array(derivedBits))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

  if (candidateHex.length !== expectedHashHex.length) return false;
  let diff = 0;
  for (let i = 0; i < candidateHex.length; i++) {
    diff |= candidateHex.charCodeAt(i) ^ expectedHashHex.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Checks whether an email is already registered in Firestore before starting OTP signup.
 */
export async function checkEmailAlreadyRegistered(email: string): Promise<boolean> {
  const cleanEmail = email.trim().toLowerCase();
  const accountKey = encodeEmailKey(cleanEmail);
  const generatedUid = `usr_${accountKey}`;
  try {
    const accSnap = await getDoc(doc(db, 'accounts', accountKey));
    if (accSnap.exists()) return true;
    const userSnap = await getDoc(doc(db, 'users', generatedUid));
    if (userSnap.exists()) return true;
  } catch {}
  return false;
}

/**
 * Robust User Authentication:
 * Signup strictly requires a server-verified OTP token before any account is created.
 * First attempts Firebase Auth. If email/password is not enabled in Firebase project
 * (e.g. auth/operation-not-allowed), it falls back to Firestore accounts collection
 * with PBKDF2-hashed credentials.
 */
export async function loginOrRegisterAccount(
  email: string,
  pass: string,
  mode: 'login' | 'signup',
  verificationToken?: string
): Promise<AuthUserSession> {
  const cleanEmail = email.trim().toLowerCase();
  const cleanPassword = pass.trim();
  const accountKey = encodeEmailKey(cleanEmail);

  // Enforce mandatory email OTP verification BEFORE creating any account
  if (mode === 'signup') {
    if (!verificationToken || !verificationToken.trim()) {
      throw new Error('Mandatory email OTP verification is required before creating your account.');
    }

    const tokenResp = await fetch('/api/auth/consume-signup-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: cleanEmail,
        verificationToken: verificationToken.trim(),
      }),
    });
    const tokenResult = await tokenResp.json().catch(() => ({}));
    if (!tokenResp.ok || !tokenResult?.valid) {
      throw new Error(
        tokenResult?.error || 'Email verification failed or expired. Please verify your OTP again.'
      );
    }
  }

  // 1. Try Firebase Auth
  try {
    let userCred: any;
    if (mode === 'signup') {
      userCred = await createUserWithEmailAndPassword(auth, cleanEmail, cleanPassword);
    } else {
      userCred = await signInWithEmailAndPassword(auth, cleanEmail, cleanPassword);
    }

    if (userCred && userCred.user) {
      const session = saveActiveUserSession({
        uid: userCred.user.uid,
        email: cleanEmail,
        displayName: userCred.user.displayName || cleanEmail.split('@')[0],
        isNewUser: mode === 'signup',
      });

      // Also record in Firestore accounts collection for cross-system reference
      try {
        await setDoc(
          doc(db, 'accounts', accountKey),
          {
            email: cleanEmail,
            uid: userCred.user.uid,
            ...(mode === 'signup'
              ? { emailVerified: true, emailVerifiedAt: serverTimestamp() }
              : {}),
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch {}

      return session;
    }
  } catch (firebaseErr: any) {
    if (firebaseErr.code === 'auth/email-already-in-use') {
      throw new Error('This email is already registered. Switch to the Log in tab to continue.');
    }

    // If Firebase Auth fails with wrong-password, do not bypass unless Firestore holds a fallback hash
    if (firebaseErr.code === 'auth/wrong-password') {
      throw new Error('Invalid email or password. Please verify your credentials.');
    }

    // For auth/invalid-credential, auth/operation-not-allowed, auth/user-not-found, etc.,
    // fall through to check Firestore-backed accounts (which still enforces password verification).
    console.warn('Firebase Auth fallback to Firestore account:', firebaseErr?.code || firebaseErr);
  }

  // 2. Firestore-backed Account Authentication
  const accRef = doc(db, 'accounts', accountKey);
  let accSnap;
  try {
    accSnap = await getDoc(accRef);
  } catch (err) {
    console.warn('Firestore account lookup error:', err);
  }

  const generatedUid = `usr_${accountKey}`;

  if (mode === 'signup') {
    if (accSnap && accSnap.exists()) {
      throw new Error('This email is already registered. Please switch to the Log in tab.');
    }

    const passwordHash = await hashPasswordForStorage(cleanPassword);
    const newAccountData = {
      email: cleanEmail,
      passwordHash,
      uid: generatedUid,
      emailVerified: true,
      emailVerifiedAt: serverTimestamp(),
      createdAt: serverTimestamp(),
    };

    try {
      await setDoc(accRef, newAccountData);
    } catch (err) {
      console.warn('Firestore setDoc account notice:', err);
    }

    const session = saveActiveUserSession({
      uid: generatedUid,
      email: cleanEmail,
      displayName: cleanEmail.split('@')[0],
      isNewUser: true,
    });
    return session;
  } else {
    // Mode is 'login' — strictly require verified credentials
    if (accSnap && accSnap.exists()) {
      const data = accSnap.data();
      if (data?.passwordHash) {
        const ok = await verifyPasswordHash(cleanPassword, data.passwordHash);
        if (!ok) {
          throw new Error('Invalid email or password. Please verify your credentials.');
        }
        const session = saveActiveUserSession({
          uid: data.uid || generatedUid,
          email: cleanEmail,
          isNewUser: false,
        });
        return session;
      }

      if (data?.password) {
        if (data.password !== cleanPassword) {
          throw new Error('Invalid email or password. Please verify your credentials.');
        }
        const session = saveActiveUserSession({
          uid: data.uid || generatedUid,
          email: cleanEmail,
          isNewUser: false,
        });
        return session;
      }

      // Account exists in Firebase Auth without a local passwordHash, meaning Firebase Auth rejected the credentials
      throw new Error('Invalid email or password. Please verify your credentials.');
    }

    throw new Error('No account found for this email. Switch to the Sign up tab to register!');
  }
}

/**
 * Validate connection to Firestore on initial boot
 */
export async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch {
    // Graceful offline fallback
  }
}

/**
 * Purge mock/fake gigs or profiles from Firestore collection
 */
export async function purgeFakeDataFromFirestore() {
  try {
    const gigsCol = collection(db, 'gigs');
    const snapshot = await getDocs(gigsCol);
    if (!snapshot.empty) {
      const deletePromises: Promise<void>[] = [];
      snapshot.forEach((docSnap) => {
        const docId = docSnap.id;
        // Check if doc matches any mock id or format
        if (
          docId.startsWith('job-') ||
          docId.startsWith('cand-') ||
          docSnap.data().isMock ||
          docSnap.data().isFake
        ) {
          deletePromises.push(deleteDoc(doc(db, 'gigs', docId)));
        }
      });
      await Promise.all(deletePromises);
    }
  } catch (err) {
    // Ignore cleanup warnings
  }
}

/**
 * Seed initial data if required (no mock data seeded)
 */
export async function seedInitialFirestoreData() {
  // Purge any residual mock/fake profiles so database strictly has real users
  await purgeFakeDataFromFirestore();
}

/**
 * Convert a real UserProfile into a GigItem for the swipe deck
 */
export function convertProfileToGigItem(user: UserProfile, uid?: string): GigItem {
  const isFreelancer = (user.role || '').toLowerCase() === 'freelancer';
  const effectiveId = user.userId || uid || (user.email ? `user-${encodeEmailKey(user.email)}` : `user-${Date.now()}`);
  return {
    id: effectiveId,
    userId: user.userId || uid || effectiveId,
    rate: user.rateOrBudget || (isFreelancer ? '$60 / hr' : '$1,500 project'),
    unit: '',
    title: user.roleTitle || (isFreelancer ? 'Freelancer' : 'Hiring Project'),
    client: user.name || 'Member',
    category: (user.category as any) || 'Others',
    tags: Array.isArray(user.skills) && user.skills.length > 0 ? user.skills : [user.category || 'Specialist'],
    desc: user.bio || (isFreelancer ? 'Looking for exciting gigs and client partnerships.' : 'Looking for talented freelancers to collaborate with.'),
    posted: 'Active account',
    proposals: isFreelancer ? 'Available now' : 'Hiring now',
    hot: Boolean(user.verified),
    avatarBg: '#FFC629',
    type: isFreelancer ? 'candidate' : 'job',
  };
}

/**
 * Real-time listener for authentic people who have made an account from Firestore & local storage
 * - If current user is a freelancer: shows real businesses who made an account & are hiring
 * - If current user is a business: shows real freelancers who made an account & are looking for gigs
 */
export function subscribeToGigs(
  role: 'freelancer' | 'business',
  arg2: any,
  arg3?: any,
  arg4?: any
): () => void {
  let onUpdate: (items: GigItem[]) => void;
  let currentUserId: string | undefined;
  let currentUserEmail: string | undefined;

  if (typeof arg2 === 'function') {
    onUpdate = arg2;
    currentUserId = arg3;
    currentUserEmail = arg4;
  } else {
    currentUserId = arg2;
    currentUserEmail = arg3;
    onUpdate = arg4;
  }

  const targetRole = role === 'freelancer' ? 'business' : 'freelancer';
  const targetGigType = role === 'freelancer' ? 'job' : 'candidate';

  let usersList: GigItem[] = [];
  let gigsList: GigItem[] = [];
  let localList: GigItem[] = [];
  let usersLoaded = false;
  let activeUserIds = new Set<string>();
  let localInactiveIds = new Set<string>();
  let firestoreInactiveIds = new Set<string>();

  const recordInactiveId = (set: Set<string>, id?: string | null) => {
    if (!id) return;
    set.add(id);
    if (!id.startsWith('gig-user-')) {
      set.add(`gig-user-${id}`);
    } else {
      set.add(id.replace('gig-user-', ''));
    }
  };

  const emitCombined = () => {
    const map = new Map<string, GigItem>();

    // Helper to check if item belongs to current user
    const isSelf = (item: GigItem, email?: string) => {
      if (currentUserId && (item.id === currentUserId || item.id === `gig-user-${currentUserId}`)) {
        return true;
      }
      if (currentUserEmail && email && email.toLowerCase() === currentUserEmail.toLowerCase()) {
        return true;
      }
      return false;
    };

    const isInactiveOrDeleted = (item: GigItem) => {
      if (
        firestoreInactiveIds.has(item.id) ||
        (item.userId ? firestoreInactiveIds.has(item.userId) : false) ||
        localInactiveIds.has(item.id) ||
        (item.userId ? localInactiveIds.has(item.userId) : false)
      ) {
        return true;
      }
      if (usersLoaded) {
        const ownerId = item.id.startsWith('gig-user-')
          ? item.id.replace('gig-user-', '')
          : item.userId || item.id;
        if (
          ownerId &&
          !ownerId.startsWith('job-') &&
          !ownerId.startsWith('cand-') &&
          !activeUserIds.has(ownerId)
        ) {
          return true;
        }
      }
      return false;
    };

    // 1. Add real users who registered as target role
    usersList.forEach((item) => {
      if (!isSelf(item) && !isInactiveOrDeleted(item)) {
        map.set(item.id, item);
      }
    });

    // 2. Add gigs created for this target role
    gigsList.forEach((item) => {
      if (!isSelf(item) && !isInactiveOrDeleted(item) && !map.has(item.id)) {
        map.set(item.id, item);
      }
    });

    // 3. Add local real profiles from other accounts (useful for preview/testing)
    localList.forEach((item) => {
      if (!isSelf(item) && !isInactiveOrDeleted(item) && !map.has(item.id)) {
        map.set(item.id, item);
      }
    });

    const combined = Array.from(map.values());
    onUpdate(combined);
  };

  // 1. Load real profiles from localStorage
  try {
    const foundLocal: GigItem[] = [];
    const nextLocalInactive = new Set<string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('gigly_profile_')) {
        const raw = localStorage.getItem(k);
        if (raw) {
          const p = JSON.parse(raw);
          if (p && p.isActive === false) {
            recordInactiveId(nextLocalInactive, p.userId);
            continue;
          }
          if (
            p &&
            p.isActive !== false &&
            (p.role || '').toLowerCase() === targetRole &&
            (p.name || p.roleTitle) &&
            p.userId !== currentUserId &&
            p.email?.toLowerCase() !== currentUserEmail?.toLowerCase()
          ) {
            foundLocal.push(convertProfileToGigItem(p, p.userId));
          }
        }
      }
    }
    localInactiveIds = nextLocalInactive;
    localList = foundLocal;
    emitCombined();
  } catch {}

  // Instant fetch from Firestore users to populate immediately
  getDocs(collection(db, 'users'))
    .then((snap) => {
      const list: GigItem[] = [];
      const nextInactive = new Set<string>();
      const nextActiveUsers = new Set<string>();
      snap.forEach((docSnap) => {
        const data = docSnap.data() as UserProfile;
        const userRole = (data?.role || '').toLowerCase();
        const docId = docSnap.id;
        nextActiveUsers.add(docId);
        if (data?.userId) nextActiveUsers.add(data.userId);
        if (data && data.isActive === false) {
          recordInactiveId(nextInactive, docId);
          recordInactiveId(nextInactive, data.userId);
          return;
        }
        if (
          data &&
          data.isActive !== false &&
          userRole === targetRole &&
          (data.name || data.roleTitle || data.profileCompleted) &&
          docId !== currentUserId &&
          data.userId !== currentUserId &&
          data.email?.toLowerCase() !== currentUserEmail?.toLowerCase()
        ) {
          list.push(convertProfileToGigItem(data, docId));
        }
      });
      if (!snap.metadata.fromCache || !snap.empty) {
        usersLoaded = true;
        activeUserIds = nextActiveUsers;
      }
      firestoreInactiveIds = nextInactive;
      usersList = list;
      emitCombined();
    })
    .catch(() => {});

  // 2. Subscribe to real users collection in Firestore with live listener
  let unsubUsers = () => {};
  try {
    unsubUsers = onSnapshot(
      collection(db, 'users'),
      (snapshot) => {
        const list: GigItem[] = [];
        const nextInactive = new Set<string>();
        const nextActiveUsers = new Set<string>();
        snapshot.forEach((docSnap) => {
          const data = docSnap.data() as UserProfile;
          const userRole = (data?.role || '').toLowerCase();
          const docId = docSnap.id;
          nextActiveUsers.add(docId);
          if (data?.userId) nextActiveUsers.add(data.userId);
          if (data && data.isActive === false) {
            recordInactiveId(nextInactive, docId);
            recordInactiveId(nextInactive, data.userId);
            return;
          }
          if (
            data &&
            data.isActive !== false &&
            userRole === targetRole &&
            (data.name || data.roleTitle || data.profileCompleted) &&
            docId !== currentUserId &&
            data.userId !== currentUserId &&
            data.email?.toLowerCase() !== currentUserEmail?.toLowerCase()
          ) {
            list.push(convertProfileToGigItem(data, docId));
          }
        });
        if (!snapshot.metadata.fromCache || !snapshot.empty) {
          usersLoaded = true;
          activeUserIds = nextActiveUsers;
        }
        firestoreInactiveIds = nextInactive;
        usersList = list;
        emitCombined();
      },
      () => {
        // Fallback gracefully without throwing
      }
    );
  } catch {}

  // Instant fetch from Firestore gigs to populate immediately
  getDocs(collection(db, 'gigs'))
    .then((snap) => {
      if (!snap.empty) {
        const list: GigItem[] = [];
        snap.forEach((docSnap) => {
          const data = docSnap.data();
          if (docSnap.id.startsWith('job-') || docSnap.id.startsWith('cand-')) {
            return;
          }
          if (data.isActive === false) {
            return;
          }
          if (
            data.type === targetGigType &&
            data.userId !== currentUserId &&
            docSnap.id !== `gig-user-${currentUserId}`
          ) {
            list.push({
              id: docSnap.id,
              userId: data.userId || (docSnap.id.startsWith('gig-user-') ? docSnap.id.replace('gig-user-', '') : docSnap.id),
              rate: data.rate || '$50',
              unit: data.unit || '',
              title: data.title || '',
              client: data.client || '',
              category: data.category || 'Others',
              tags: data.tags || [],
              desc: data.desc || '',
              posted: data.posted || 'recently',
              proposals: data.proposals || 'open',
              hot: Boolean(data.hot),
              avatarBg: data.avatarBg || '#FFC629',
              type: targetGigType,
            });
          }
        });
        gigsList = list;
        emitCombined();
      }
    })
    .catch(() => {});

  // 3. Subscribe to gigs collection in Firestore with live listener
  let unsubGigs = () => {};
  try {
    unsubGigs = onSnapshot(
      collection(db, 'gigs'),
      (snapshot) => {
        const list: GigItem[] = [];
        snapshot.forEach((docSnap) => {
          const data = docSnap.data();
          if (docSnap.id.startsWith('job-') || docSnap.id.startsWith('cand-')) {
            return;
          }
          if (data.isActive === false) {
            return;
          }
          if (
            data.type === targetGigType &&
            data.userId !== currentUserId &&
            docSnap.id !== `gig-user-${currentUserId}`
          ) {
            list.push({
              id: docSnap.id,
              userId: data.userId || (docSnap.id.startsWith('gig-user-') ? docSnap.id.replace('gig-user-', '') : docSnap.id),
              rate: data.rate || '$50',
              unit: data.unit || '',
              title: data.title || '',
              client: data.client || '',
              category: data.category || 'Others',
              tags: data.tags || [],
              desc: data.desc || '',
              posted: data.posted || 'recently',
              proposals: data.proposals || 'open',
              hot: Boolean(data.hot),
              avatarBg: data.avatarBg || '#FFC629',
              type: targetGigType,
            });
          }
        });
        gigsList = list;
        emitCombined();
      },
      () => {
        // Fallback gracefully without throwing
      }
    );
  } catch {}

  return () => {
    unsubUsers();
    unsubGigs();
  };
}

/**
 * Helper to extract target user's UID from a GigItem
 */
export function getTargetUserIdFromGig(item: GigItem): string {
  if (item.userId && item.userId !== 'anonymous') return item.userId;
  if (item.id.startsWith('gig-user-')) return item.id.replace('gig-user-', '');
  if (item.id.startsWith('usr_')) return item.id;
  if (item.id.startsWith('user-')) return item.id;
  return item.id;
}

/**
 * Record a swipe action to Firestore and localStorage
 */
export async function recordSwipeToFirestore(
  userId: string,
  itemId: string,
  direction: 'left' | 'right' | 'up',
  targetUserId?: string
) {
  const effectiveTargetId =
    targetUserId || (itemId.startsWith('gig-user-') ? itemId.replace('gig-user-', '') : itemId);

  // 1. Record to Firestore
  try {
    await addDoc(collection(db, 'swipes'), {
      userId: userId || 'anonymous',
      targetUserId: effectiveTargetId,
      itemId,
      direction,
      timestamp: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'swipes');
  }

  // 2. Cache in localStorage for instant offline access and cross-profile testing
  try {
    const localKey = `gigly_swipes_${userId}`;
    const raw = localStorage.getItem(localKey);
    const swipes: any[] = raw ? JSON.parse(raw) : [];
    swipes.push({
      userId,
      targetUserId: effectiveTargetId,
      itemId,
      direction,
      timestamp: Date.now(),
    });
    localStorage.setItem(localKey, JSON.stringify(swipes));
  } catch {}
}

/**
 * Get all profile/item IDs a user has already swiped on to prevent duplicates
 */
export async function getUserSwipedIds(userId: string): Promise<string[]> {
  if (!userId || userId === 'guest-user') return [];
  const set = new Set<string>();

  // 1. Instant check from local cache
  try {
    const local = localStorage.getItem(`gigly_swiped_items_${userId}`);
    if (local) {
      const arr = JSON.parse(local);
      if (Array.isArray(arr)) {
        arr.forEach((id: string) => set.add(id));
      }
    }
  } catch {}

  // Also read recorded swipes list
  try {
    const raw = localStorage.getItem(`gigly_swipes_${userId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        parsed.forEach((s: any) => {
          if (s.itemId) set.add(s.itemId);
          if (s.targetUserId) {
            set.add(s.targetUserId);
            set.add(`gig-user-${s.targetUserId}`);
          }
        });
      }
    }
  } catch {}

  // 2. Query Firestore swipes collection
  try {
    const q = query(collection(db, 'swipes'), where('userId', '==', userId));
    const snap = await getDocs(q);
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      if (data.itemId) set.add(data.itemId);
      if (data.targetUserId) {
        set.add(data.targetUserId);
        set.add(`gig-user-${data.targetUserId}`);
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'swipes');
  }

  const result = Array.from(set);
  try {
    localStorage.setItem(`gigly_swiped_items_${userId}`, JSON.stringify(result));
  } catch {}
  return result;
}

export interface MutualMatchResult {
  isMutual: boolean;
  match?: MatchRecord;
  targetUserHasLikedMe?: boolean;
}

/**
 * Check if the other user has ALSO liked the current user (true mutual match)
 * If mutual: persists match for BOTH users and returns { isMutual: true, match }
 * If one-way: records like and returns { isMutual: false }
 */
export async function checkMutualLikeAndMatch(
  currentUserId: string,
  currentUserProfile: UserProfile,
  targetItem: GigItem,
  direction: 'left' | 'right' | 'up'
): Promise<MutualMatchResult> {
  const targetUserId = getTargetUserIdFromGig(targetItem);

  // 1. Always record current user's swipe first
  await recordSwipeToFirestore(currentUserId, targetItem.id, direction, targetUserId);

  // If swiped left (pass), it's never a match
  if (direction === 'left') {
    return { isMutual: false, targetUserHasLikedMe: false };
  }

  // 2. Check if the target user has ALREADY swiped right or up on the current user
  let targetHasLikedMe = false;

  // Check Firestore swipes collection
  try {
    const q = query(
      collection(db, 'swipes'),
      where('userId', '==', targetUserId)
    );
    const snap = await getDocs(q);
    snap.forEach((docSnap) => {
      const data = docSnap.data();
      const dir = data.direction;
      if (dir === 'right' || dir === 'up') {
        const matchesCurrent =
          data.targetUserId === currentUserId ||
          data.itemId === currentUserId ||
          data.itemId === `gig-user-${currentUserId}` ||
          (currentUserProfile.userId && data.targetUserId === currentUserProfile.userId) ||
          (currentUserProfile.userId && data.itemId === currentUserProfile.userId) ||
          (currentUserProfile.email && data.itemId === `usr_${encodeEmailKey(currentUserProfile.email)}`);

        if (matchesCurrent) {
          targetHasLikedMe = true;
        }
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'swipes');
  }

  // Also check local storage (supports testing between multiple users on same browser/device)
  if (!targetHasLikedMe) {
    try {
      const localSwipesRaw = localStorage.getItem(`gigly_swipes_${targetUserId}`);
      if (localSwipesRaw) {
        const localSwipes = JSON.parse(localSwipesRaw);
        if (Array.isArray(localSwipes)) {
          for (const s of localSwipes) {
            if (s.direction === 'right' || s.direction === 'up') {
              if (
                s.targetUserId === currentUserId ||
                s.itemId === currentUserId ||
                s.itemId === `gig-user-${currentUserId}` ||
                (currentUserProfile.userId && s.targetUserId === currentUserProfile.userId)
              ) {
                targetHasLikedMe = true;
                break;
              }
            }
          }
        }
      }
    } catch {}
  }

  // 🌟 CASE 1: MUTUAL MATCH! Both people liked each other!
  if (targetHasLikedMe) {
    const matchId = Date.now();

    // Match record for current user viewing target user's card
    const matchForCurrentUser: MatchRecord = {
      id: matchId,
      job: targetItem,
      partnerUserId: targetUserId,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      messages: [],
      matchedAt: 'Just now',
    };
    await saveMatchToFirestore(matchForCurrentUser, currentUserId);

    // Reciprocal match record for target user viewing current user's card
    const myGigCard = convertProfileToGigItem(currentUserProfile, currentUserId);
    const matchForTargetUser: MatchRecord = {
      id: matchId,
      job: myGigCard,
      partnerUserId: currentUserId,
      expiresAt: Date.now() + 24 * 60 * 60 * 1000,
      messages: [],
      matchedAt: 'Just now',
    };
    await saveMatchToFirestore(matchForTargetUser, targetUserId);

    // Update local storage caches for instant UI update
    try {
      const myMatchesRaw = localStorage.getItem(`gigly_matches_${currentUserId}`);
      const myMatches = myMatchesRaw ? JSON.parse(myMatchesRaw) : [];
      localStorage.setItem(
        `gigly_matches_${currentUserId}`,
        JSON.stringify([matchForCurrentUser, ...myMatches.filter((m: any) => m.id !== matchId)])
      );

      const targetMatchesRaw = localStorage.getItem(`gigly_matches_${targetUserId}`);
      const targetMatches = targetMatchesRaw ? JSON.parse(targetMatchesRaw) : [];
      localStorage.setItem(
        `gigly_matches_${targetUserId}`,
        JSON.stringify([matchForTargetUser, ...targetMatches.filter((m: any) => m.id !== matchId)])
      );
    } catch {}

    return {
      isMutual: true,
      match: matchForCurrentUser,
      targetUserHasLikedMe: true,
    };
  }

  // 🌟 CASE 2: ONE-WAY LIKE (Interest registered, awaiting other party to swipe right back)
  return {
    isMutual: false,
    targetUserHasLikedMe: false,
  };
}

/**
 * Save a match to Firestore under user-specific document key
 */
export async function saveMatchToFirestore(match: MatchRecord, userId: string) {
  const docKey = `${match.id}_${userId}`;
  const matchPath = `matches/${docKey}`;
  try {
    const matchRef = doc(db, 'matches', docKey);
    await setDoc(matchRef, {
      ...match,
      userId: userId || 'guest',
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, matchPath);
  }
}

/**
 * Update messages for a match across both participants in Firestore
 */
export async function syncMatchMessagesToFirestore(matchId: number, messages: any[], userId?: string) {
  try {
    const q = query(collection(db, 'matches'), where('id', '==', matchId));
    const snap = await getDocs(q);
    if (!snap.empty) {
      const updatePromises: Promise<void>[] = [];
      snap.forEach((docSnap) => {
        updatePromises.push(
          updateDoc(doc(db, 'matches', docSnap.id), {
            messages,
            updatedAt: serverTimestamp(),
          })
        );
      });
      await Promise.all(updatePromises);
      return;
    }
  } catch {}

  // Fallback to direct key
  try {
    const docKey = userId ? `${matchId}_${userId}` : String(matchId);
    const matchRef = doc(db, 'matches', docKey);
    await updateDoc(matchRef, {
      messages,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `matches/${matchId}`);
  }
}

/**
 * Fetch a user profile from Firestore with local storage caching fallback
 */
export async function getUserProfileFromFirestore(userId: string): Promise<UserProfile | null> {
  if (!userId || userId === 'guest-user') return null;
  const userPath = `users/${userId}`;
  try {
    const userRef = doc(db, 'users', userId);
    const snap = await getDoc(userRef);
    if (snap && snap.exists()) {
      const data = snap.data() as UserProfile;
      try {
        localStorage.setItem(`gigly_profile_${userId}`, JSON.stringify(data));
      } catch {}
      return data;
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  // Fallback to local storage
  try {
    const cached = localStorage.getItem(`gigly_profile_${userId}`);
    if (cached) {
      return JSON.parse(cached);
    }
  } catch {}

  return null;
}

export function buildDeletedAccountJob(existingJob?: Partial<GigItem>): GigItem {
  return {
    id: existingJob?.id || 'deleted-account',
    userId: existingJob?.userId,
    rate: '—',
    unit: '',
    title: 'Account Deleted',
    client: 'Account Deleted',
    category: existingJob?.category || 'Others',
    tags: [],
    desc: 'This account has been deleted.',
    posted: 'Deleted',
    proposals: 'Deleted',
    hot: false,
    avatarBg: '#E5E7EB',
    type: existingJob?.type || 'job',
  };
}

/**
 * Subscribe to user-specific matches in Firestore in real-time.
 * Also monitors the `users` collection so if a matched user is deleted
 * directly through Firebase Console (or via Delete Account), their info is
 * scrubbed and shown as "Account Deleted" in Matches and Chat.
 */
export function subscribeToUserMatches(
  userId: string,
  onUpdate: (matches: MatchRecord[]) => void
): () => void {
  if (!userId) return () => {};

  let rawDocs: Array<{ docId: string; data: any }> = [];
  let existingUserIds = new Set<string>();
  let usersLoaded = false;
  const scrubbedMatchDocIds = new Set<string>();

  const emitMatches = () => {
    const list: MatchRecord[] = rawDocs.map(({ docId, data }) => {
      const rawPartnerId =
        data.partnerUserId ||
        (data.job?.userId &&
        !String(data.job.userId).startsWith('job-') &&
        !String(data.job.userId).startsWith('cand-')
          ? String(data.job.userId)
          : data.job?.id && String(data.job.id).startsWith('gig-user-')
          ? String(data.job.id).replace('gig-user-', '')
          : undefined);

      const isDeleted =
        Boolean(data.partnerDeleted) ||
        data.job?.client === 'Account Deleted' ||
        (usersLoaded && Boolean(rawPartnerId) && !existingUserIds.has(rawPartnerId!));

      if (isDeleted) {
        const scrubbedJob = buildDeletedAccountJob(data.job);
        if (!data.partnerDeleted && !scrubbedMatchDocIds.has(docId)) {
          scrubbedMatchDocIds.add(docId);
          updateDoc(doc(db, 'matches', docId), {
            partnerDeleted: true,
            job: scrubbedJob,
            updatedAt: serverTimestamp(),
          }).catch(() => {});
        }
        return {
          id: data.id,
          job: scrubbedJob,
          partnerUserId: rawPartnerId,
          partnerDeleted: true,
          expiresAt: data.expiresAt,
          messages: data.messages || [],
          matchedAt: data.matchedAt || 'Just now',
        };
      }

      return {
        id: data.id,
        job: data.job,
        partnerUserId: rawPartnerId,
        partnerDeleted: false,
        expiresAt: data.expiresAt,
        messages: data.messages || [],
        matchedAt: data.matchedAt || 'Just now',
      };
    });

    // Sort newest matches first
    list.sort((a, b) => b.id - a.id);
    onUpdate(list);
  };

  let unsubMatches = () => {};
  let unsubUsers = () => {};

  try {
    const q = query(collection(db, 'matches'), where('userId', '==', userId));
    unsubMatches = onSnapshot(
      q,
      (snapshot) => {
        const nextDocs: Array<{ docId: string; data: any }> = [];
        snapshot.forEach((docSnap) => {
          nextDocs.push({ docId: docSnap.id, data: docSnap.data() });
        });
        rawDocs = nextDocs;
        emitMatches();
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, 'matches');
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'matches');
  }

  try {
    unsubUsers = onSnapshot(
      collection(db, 'users'),
      (snapshot) => {
        const nextIds = new Set<string>();
        snapshot.forEach((docSnap) => {
          nextIds.add(docSnap.id);
          const data = docSnap.data();
          if (data?.userId) nextIds.add(String(data.userId));
        });
        if (!snapshot.metadata.fromCache || !snapshot.empty) {
          usersLoaded = true;
          existingUserIds = nextIds;
          emitMatches();
        }
      },
      () => {}
    );
  } catch {}

  return () => {
    unsubMatches();
    unsubUsers();
  };
}

/**
 * Sync user profile to Firestore and create real discoverable gig card
 */
export async function saveUserProfileToFirestore(userId: string, profile: UserProfile) {
  let effectiveId = userId;
  if (!effectiveId || effectiveId === 'guest-user') {
    effectiveId = profile.userId || (profile.email ? `usr_${encodeEmailKey(profile.email)}` : `usr_${Date.now()}`);
  }

  const isProfileActive = profile.isActive !== false;

  const cleanProfile: UserProfile = {
    ...profile,
    userId: effectiveId,
    profileCompleted: true,
    isActive: isProfileActive,
  };

  // 1. Immediately cache locally
  try {
    localStorage.setItem(`gigly_profile_${effectiveId}`, JSON.stringify(cleanProfile));
    if (cleanProfile.email) {
      localStorage.setItem(`gigly_profile_${encodeEmailKey(cleanProfile.email)}`, JSON.stringify(cleanProfile));
    }
  } catch {}

  const userPath = `users/${effectiveId}`;

  // 2. Persist to Firestore users collection
  try {
    await setDoc(
      doc(db, 'users', effectiveId),
      {
        ...cleanProfile,
        userId: effectiveId,
        isActive: isProfileActive,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, userPath);
  }

  // 3. Persist or hide discoverable talent/gig card for the opposite role
  try {
    const gigDocRef = doc(db, 'gigs', `gig-user-${effectiveId}`);
    if (!isProfileActive) {
      try {
        await deleteDoc(gigDocRef);
      } catch {
        await setDoc(gigDocRef, { isActive: false, updatedAt: serverTimestamp() }, { merge: true });
      }
      return;
    }

    const isFreelancer = (cleanProfile.role || '').toLowerCase() === 'freelancer';
    const gigData: any = {
      id: `gig-user-${effectiveId}`,
      userId: effectiveId,
      isRealUser: true,
      isActive: true,
      type: isFreelancer ? 'candidate' : 'job',
      rate: cleanProfile.rateOrBudget || (isFreelancer ? '$60 / hr' : '$1,500 project'),
      unit: '',
      title: cleanProfile.roleTitle || (isFreelancer ? 'Freelancer' : 'Hiring Project'),
      client: cleanProfile.name || 'Member',
      category: cleanProfile.category || 'Others',
      tags: Array.isArray(cleanProfile.skills) && cleanProfile.skills.length > 0
        ? cleanProfile.skills
        : [cleanProfile.category || 'Specialist'],
      desc: cleanProfile.bio || (isFreelancer ? 'Looking for exciting gigs and client partnerships.' : 'Looking for talented freelancers to collaborate with.'),
      posted: 'Active account',
      proposals: isFreelancer ? 'Available now' : 'Hiring now',
      hot: Boolean(cleanProfile.verified),
      avatarBg: '#FFC629',
      updatedAt: serverTimestamp(),
    };
    await setDoc(gigDocRef, gigData, { merge: true });
  } catch (err) {
    console.warn('Failed saving gig card:', err);
  }
}

export function createDefaultSwipeQuota(userId: string): SwipeQuota {
  return {
    userId,
    remainingSwipes: DAILY_SWIPE_LIMIT,
    windowStartedAt: null,
    windowResetAt: null,
    adUnlocksInWindow: 0,
    totalAdUnlocks: 0,
    lastAdWatchedAt: null,
  };
}

/**
 * Normalizes a quota record and resets it back to 5 swipes if the rolling 24-hour window elapsed.
 */
export function normalizeSwipeQuota(
  quota: Partial<SwipeQuota> | null | undefined,
  userId: string,
  now = Date.now()
): { quota: SwipeQuota; didReset: boolean } {
  if (!quota) {
    return { quota: createDefaultSwipeQuota(userId), didReset: false };
  }

  const windowResetAt = typeof quota.windowResetAt === 'number' ? quota.windowResetAt : null;
  if (windowResetAt !== null && now >= windowResetAt) {
    return {
      quota: {
        userId,
        remainingSwipes: DAILY_SWIPE_LIMIT,
        windowStartedAt: null,
        windowResetAt: null,
        adUnlocksInWindow: 0,
        totalAdUnlocks: typeof quota.totalAdUnlocks === 'number' ? quota.totalAdUnlocks : 0,
        lastAdWatchedAt: typeof quota.lastAdWatchedAt === 'number' ? quota.lastAdWatchedAt : null,
      },
      didReset: true,
    };
  }

  return {
    quota: {
      userId,
      remainingSwipes:
        typeof quota.remainingSwipes === 'number' && quota.remainingSwipes >= 0
          ? quota.remainingSwipes
          : DAILY_SWIPE_LIMIT,
      windowStartedAt: typeof quota.windowStartedAt === 'number' ? quota.windowStartedAt : null,
      windowResetAt,
      adUnlocksInWindow: typeof quota.adUnlocksInWindow === 'number' ? quota.adUnlocksInWindow : 0,
      totalAdUnlocks: typeof quota.totalAdUnlocks === 'number' ? quota.totalAdUnlocks : 0,
      lastAdWatchedAt: typeof quota.lastAdWatchedAt === 'number' ? quota.lastAdWatchedAt : null,
    },
    didReset: false,
  };
}

export function applyPositiveSwipeToQuota(current: SwipeQuota, now = Date.now()): SwipeQuota {
  const { quota } = normalizeSwipeQuota(current, current.userId, now);
  const windowStartedAt = quota.windowStartedAt ?? now;
  const windowResetAt = quota.windowResetAt ?? now + SWIPE_WINDOW_MS;
  return {
    ...quota,
    remainingSwipes: Math.max(0, quota.remainingSwipes - 1),
    windowStartedAt,
    windowResetAt,
  };
}

export function applyAdRewardToQuota(current: SwipeQuota, now = Date.now()): SwipeQuota {
  const { quota } = normalizeSwipeQuota(current, current.userId, now);
  const windowStartedAt = quota.windowStartedAt ?? now;
  const windowResetAt = quota.windowResetAt ?? now + SWIPE_WINDOW_MS;
  return {
    ...quota,
    remainingSwipes: quota.remainingSwipes + SWIPES_PER_AD_UNLOCK,
    windowStartedAt,
    windowResetAt,
    adUnlocksInWindow: quota.adUnlocksInWindow + 1,
    totalAdUnlocks: quota.totalAdUnlocks + 1,
    lastAdWatchedAt: now,
  };
}

export function getCachedSwipeQuota(userId: string): SwipeQuota {
  if (!userId || userId === 'guest-user') {
    return createDefaultSwipeQuota('guest-user');
  }
  try {
    const raw = localStorage.getItem(`gigly_swipe_quota_${userId}`);
    if (raw) {
      const parsed = JSON.parse(raw);
      const { quota } = normalizeSwipeQuota(parsed, userId);
      return quota;
    }
  } catch {}
  return createDefaultSwipeQuota(userId);
}

export async function saveSwipeQuotaToFirestore(userId: string, quota: SwipeQuota) {
  if (!userId || userId === 'guest-user') return;
  const cleanQuota: SwipeQuota = {
    ...quota,
    userId,
  };

  try {
    localStorage.setItem(`gigly_swipe_quota_${userId}`, JSON.stringify(cleanQuota));
  } catch {}

  const quotaPath = `swipeQuotas/${userId}`;
  try {
    await setDoc(
      doc(db, 'swipeQuotas', userId),
      {
        ...cleanQuota,
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, quotaPath);
  }
}

export function subscribeToSwipeQuota(
  userId: string,
  onUpdate: (quota: SwipeQuota) => void
): () => void {
  if (!userId || userId === 'guest-user') {
    onUpdate(createDefaultSwipeQuota('guest-user'));
    return () => {};
  }

  // Emit cached immediately for 0ms UI state
  const cached = getCachedSwipeQuota(userId);
  onUpdate(cached);

  const quotaPath = `swipeQuotas/${userId}`;
  try {
    return onSnapshot(
      doc(db, 'swipeQuotas', userId),
      (snapshot) => {
        if (snapshot.exists()) {
          const { quota, didReset } = normalizeSwipeQuota(snapshot.data() as SwipeQuota, userId);
          try {
            localStorage.setItem(`gigly_swipe_quota_${userId}`, JSON.stringify(quota));
          } catch {}
          onUpdate(quota);
          if (didReset) {
            saveSwipeQuotaToFirestore(userId, quota);
          }
        } else {
          // Persist initial quota if local cache has activity or keep default
          const initial = getCachedSwipeQuota(userId);
          onUpdate(initial);
        }
      },
      (err) => {
        handleFirestoreError(err, OperationType.GET, quotaPath);
      }
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, quotaPath);
    return () => {};
  }
}

export function clearUserLocalCaches(userId: string, email?: string) {
  const ids = new Set<string>();
  if (userId && userId !== 'guest-user') ids.add(userId);
  if (email) {
    const key = encodeEmailKey(email);
    ids.add(`usr_${key}`);
    ids.add(key);
  }

  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem(SESSION_EXPIRES_AT_KEY);
    sessionStorage.removeItem('gigly_admin_session');

    ids.forEach((id) => {
      localStorage.removeItem(`gigly_profile_${id}`);
      localStorage.removeItem(`gigly_matches_${id}`);
      localStorage.removeItem(`gigly_swiped_items_${id}`);
      localStorage.removeItem(`gigly_read_messages_${id}`);
      localStorage.removeItem(`gigly_swipe_quota_${id}`);
    });

    // Scrub deleted user info from any cached match lists on the same browser
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('gigly_matches_')) {
        const raw = localStorage.getItem(k);
        if (!raw) continue;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            let changed = false;
            const updated = parsed.map((m: MatchRecord) => {
              const partnerId = m.partnerUserId || m.job?.userId;
              if (
                (partnerId && ids.has(partnerId)) ||
                (m.job?.id && ids.has(m.job.id.replace('gig-user-', '')))
              ) {
                changed = true;
                return {
                  ...m,
                  partnerDeleted: true,
                  job: buildDeletedAccountJob(m.job),
                };
              }
              return m;
            });
            if (changed) {
              localStorage.setItem(k, JSON.stringify(updated));
            }
          }
        } catch {}
      }
    }
  } catch {}
}

/**
 * Permanently delete a user's account info across Firestore, Auth, and local caches,
 * and mark all partner match/chat records as "Account Deleted".
 */
export async function deleteUserAccount(userId: string, email?: string): Promise<void> {
  const cleanEmail = (email || auth.currentUser?.email || '').trim().toLowerCase();
  if (isAdminEmail(cleanEmail)) {
    throw new Error('Administrator account cannot be deleted.');
  }

  const idSet = new Set<string>();
  if (userId && userId !== 'guest-user') idSet.add(userId);
  if (auth.currentUser?.uid) idSet.add(auth.currentUser.uid);

  const accountKey = cleanEmail ? encodeEmailKey(cleanEmail) : '';
  if (accountKey) {
    idSet.add(`usr_${accountKey}`);
  }

  const allIds = Array.from(idSet);

  // 1. Delete user profile, discoverable gig card, and swipe quota docs
  await Promise.allSettled(
    allIds.flatMap((id) => [
      deleteDoc(doc(db, 'users', id)),
      deleteDoc(doc(db, 'gigs', `gig-user-${id}`)),
      deleteDoc(doc(db, 'swipeQuotas', id)),
    ])
  );

  // 2. Delete fallback account doc(s)
  if (accountKey) {
    await deleteDoc(doc(db, 'accounts', accountKey)).catch(() => {});
  }
  for (const id of allIds) {
    try {
      const accSnap = await getDocs(query(collection(db, 'accounts'), where('uid', '==', id)));
      await Promise.allSettled(accSnap.docs.map((d) => deleteDoc(doc(db, 'accounts', d.id))));
    } catch {}
  }

  // 3. Delete swipes made by or targeting this user
  for (const id of allIds) {
    try {
      const [byUserSnap, targetSnap] = await Promise.all([
        getDocs(query(collection(db, 'swipes'), where('userId', '==', id))),
        getDocs(query(collection(db, 'swipes'), where('targetUserId', '==', id))),
      ]);
      await Promise.allSettled([
        ...byUserSnap.docs.map((d) => deleteDoc(doc(db, 'swipes', d.id))),
        ...targetSnap.docs.map((d) => deleteDoc(doc(db, 'swipes', d.id))),
      ]);
    } catch {}
  }

  // 4. Delete this user's matches and scrub partner matches so they display "Account Deleted"
  const scrubbedMatchIds = new Set<string>();
  for (const id of allIds) {
    try {
      const ownMatchesSnap = await getDocs(query(collection(db, 'matches'), where('userId', '==', id)));
      await Promise.allSettled(ownMatchesSnap.docs.map((d) => deleteDoc(doc(db, 'matches', d.id))));
    } catch {}

    try {
      const [partnerMatchesSnap, jobUserMatchesSnap] = await Promise.all([
        getDocs(query(collection(db, 'matches'), where('partnerUserId', '==', id))),
        getDocs(query(collection(db, 'matches'), where('job.userId', '==', id))),
      ]);
      const docsToScrub = [...partnerMatchesSnap.docs, ...jobUserMatchesSnap.docs];
      await Promise.allSettled(
        docsToScrub.map((d) => {
          if (scrubbedMatchIds.has(d.id)) return Promise.resolve();
          scrubbedMatchIds.add(d.id);
          const data = d.data();
          return updateDoc(doc(db, 'matches', d.id), {
            partnerDeleted: true,
            job: buildDeletedAccountJob(data.job),
            updatedAt: serverTimestamp(),
          });
        })
      );
    } catch {}
  }

  // 5. Delete Firebase Auth record if available
  if (auth.currentUser) {
    try {
      await deleteUser(auth.currentUser);
    } catch (err: any) {
      // If Firebase requires recent login, profile/account data is already deleted; sign out cleanly
      console.warn('Firebase Auth deleteUser notice:', err?.code || err);
    }
  }

  // 6. Sign out and wipe all local caches
  await logoutUser();
  clearUserLocalCaches(userId, cleanEmail);
}

/**
 * Watches the active user's Firestore profile document so if their account is
 * deleted directly through Firebase Console while signed in, the app logs them out cleanly.
 */
export function subscribeToOwnProfileDeletion(
  userId: string,
  profileCompleted: boolean,
  onDeletedExternally: () => void
): () => void {
  if (!userId || userId === 'guest-user') return () => {};

  let sawExistingProfile = false;
  let triggered = false;
  let verifyTimer: ReturnType<typeof setTimeout> | null = null;

  const fireDeleted = () => {
    if (triggered) return;
    triggered = true;
    onDeletedExternally();
  };

  let unsub = () => {};
  try {
    unsub = onSnapshot(
      doc(db, 'users', userId),
      (snap) => {
        const isFromCache = snap.metadata.fromCache;
        if (snap.exists()) {
          sawExistingProfile = true;
          if (verifyTimer) {
            clearTimeout(verifyTimer);
            verifyTimer = null;
          }
          return;
        }
        if (isFromCache || triggered) return;

        if (sawExistingProfile) {
          fireDeleted();
        } else if (profileCompleted && !verifyTimer) {
          // Verify against server after a short grace period so in-flight onboarding saves aren't interrupted
          verifyTimer = setTimeout(async () => {
            verifyTimer = null;
            if (triggered || sawExistingProfile) return;
            try {
              const fresh = await getDocFromServer(doc(db, 'users', userId));
              if (!fresh.exists()) {
                fireDeleted();
              }
            } catch {}
          }, 3000);
        }
      },
      () => {}
    );
  } catch {
    return () => {};
  }

  return () => {
    if (verifyTimer) clearTimeout(verifyTimer);
    unsub();
  };
}

export interface AdminUserRecord extends UserProfile {
  docId: string;
  isActive: boolean;
  joinedLabel: string;
  updatedAtMs: number;
}

export interface AdminSnapshotData {
  date: string;
  totalUsers: number;
  activeUsers: number;
  inactiveUsers: number;
  freelancers: number;
  businesses: number;
  matchesMade: number;
  totalAdUnlocks: number;
  totalVisits: number;
  syncedAtMs: number;
}

export interface AdminPortalData {
  users: AdminUserRecord[];
  standaloneGigs: GigItem[];
  matchesMade: number;
  totalAdUnlocks: number;
  totalVisits: number;
  syncedAtMs: number;
  dateKey: string;
  recentSnapshots: AdminSnapshotData[];
}

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getMsUntilNextMidnight(now: Date = new Date()): number {
  const nextMidnight = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + 1,
    0,
    0,
    1,
    0
  );
  return Math.max(1000, nextMidnight.getTime() - now.getTime());
}

function parseTimestampMs(ts: any): number {
  if (!ts) return 0;
  if (typeof ts === 'number') return ts;
  if (typeof ts?.toMillis === 'function') return ts.toMillis();
  if (typeof ts?.seconds === 'number') return ts.seconds * 1000;
  return 0;
}

function formatShortDate(ms: number): string {
  if (!ms) return 'Registered';
  try {
    return new Date(ms).toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return 'Registered';
  }
}

export async function recordPlatformVisit(): Promise<void> {
  try {
    if (sessionStorage.getItem('gigly_visit_recorded') === 'true') {
      return;
    }
    sessionStorage.setItem('gigly_visit_recorded', 'true');
  } catch {}

  try {
    await setDoc(
      doc(db, 'metrics', 'platform'),
      {
        totalVisits: increment(1),
        updatedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch {}
}

/**
 * Fetches 100% live & accurate account, match, ad unlock, and snapshot data directly from Firestore.
 * Uses server fetches first (falling back to cache only if offline) so deleted or updated accounts are always exact.
 */
export async function fetchAccurateAdminData(forceServer = true): Promise<AdminPortalData> {
  const readCollection = async (colName: string) => {
    const colRef = collection(db, colName);
    if (forceServer) {
      try {
        return await getDocsFromServer(colRef);
      } catch {
        return await getDocs(colRef);
      }
    }
    return await getDocs(colRef);
  };

  const readDocSafe = async (colName: string, docId: string) => {
    const ref = doc(db, colName, docId);
    if (forceServer) {
      try {
        return await getDocFromServer(ref);
      } catch {
        return await getDoc(ref);
      }
    }
    return await getDoc(ref);
  };

  const [usersSnap, gigsSnap, matchesSnap, quotasSnap, snapshotsSnap, metricsSnap] =
    await Promise.all([
      readCollection('users'),
      readCollection('gigs'),
      readCollection('matches'),
      readCollection('swipeQuotas'),
      readCollection('adminSnapshots'),
      readDocSafe('metrics', 'platform'),
    ]);

  // 1. Deduplicate and normalize real current accounts from Firestore `users`
  const userByKey = new Map<string, AdminUserRecord>();
  usersSnap.forEach((docSnap) => {
    const data = docSnap.data() as UserProfile & { createdAt?: any; updatedAt?: any };
    if (!data) return;

    const cleanEmail = (data.email || '').trim().toLowerCase();
    const isPortalOnlyAdmin =
      cleanEmail === 'giglycompany@gmail.com' && !data.profileCompleted && !data.roleTitle;
    if (isPortalOnlyAdmin) return;
    if (!cleanEmail && !data.name) return;

    const updatedAtMs = parseTimestampMs(data.updatedAt) || parseTimestampMs(data.createdAt);
    const createdAtMs = parseTimestampMs(data.createdAt) || updatedAtMs;

    const record: AdminUserRecord = {
      ...data,
      docId: docSnap.id,
      userId: data.userId || docSnap.id,
      name: data.name || (cleanEmail ? cleanEmail.split('@')[0] : 'Member'),
      email: data.email || 'No email',
      role: data.role === 'business' ? 'business' : 'freelancer',
      roleTitle: data.roleTitle || '',
      rateOrBudget: data.rateOrBudget || 'Standard',
      skills: Array.isArray(data.skills) ? data.skills : [],
      verified: Boolean(data.verified),
      isActive: data.isActive !== false,
      joinedLabel: formatShortDate(createdAtMs),
      updatedAtMs,
    };

    const dedupeKey = cleanEmail || docSnap.id;
    const existing = userByKey.get(dedupeKey);
    if (!existing) {
      userByKey.set(dedupeKey, record);
    } else {
      // Prefer non-usr_ UID or newer/more complete record
      const existingIsFallbackId = existing.docId.startsWith('usr_');
      const currentIsFallbackId = record.docId.startsWith('usr_');
      if (
        (existingIsFallbackId && !currentIsFallbackId) ||
        record.updatedAtMs > existing.updatedAtMs
      ) {
        userByKey.set(dedupeKey, record);
      }
    }
  });

  const users = Array.from(userByKey.values()).sort((a, b) => b.updatedAtMs - a.updatedAtMs);

  // 2. Standalone non-user gigs only (never double-count gig-user-* cards)
  const standaloneGigs: GigItem[] = [];
  gigsSnap.forEach((docSnap) => {
    const d = docSnap.data();
    if (
      docSnap.id.startsWith('job-') ||
      docSnap.id.startsWith('cand-') ||
      docSnap.id.startsWith('gig-user-') ||
      d.isRealUser
    ) {
      return;
    }
    standaloneGigs.push({
      id: docSnap.id,
      rate: d.rate || '$50',
      unit: d.unit || '/hr',
      title: d.title || '',
      client: d.client || '',
      category: d.category || 'Others',
      tags: Array.isArray(d.tags) ? d.tags : [],
      desc: d.desc || '',
      posted: d.posted || 'recently',
      proposals: d.proposals || 'open',
      hot: Boolean(d.hot),
      type: d.type,
    });
  });

  // 3. Accurate platform-wide unique matches (deduplicated across reciprocal docs)
  const uniqueMatchIds = new Set<string | number>();
  matchesSnap.forEach((docSnap) => {
    const d = docSnap.data();
    const matchKey = d?.id !== undefined ? d.id : docSnap.id;
    uniqueMatchIds.add(matchKey);
  });

  // 4. Total rewarded ad unlocks across swipeQuotas
  let totalAdUnlocks = 0;
  quotasSnap.forEach((docSnap) => {
    const d = docSnap.data();
    if (typeof d?.totalAdUnlocks === 'number') {
      totalAdUnlocks += d.totalAdUnlocks;
    }
  });

  // 5. Real platform visits count
  const metricsData = metricsSnap.exists() ? metricsSnap.data() : null;
  const recordedVisits = typeof metricsData?.totalVisits === 'number' ? metricsData.totalVisits : 0;
  const totalVisits = Math.max(recordedVisits, users.length);

  // 6. Recent daily snapshots
  const recentSnapshots: AdminSnapshotData[] = [];
  snapshotsSnap.forEach((docSnap) => {
    const d = docSnap.data() as AdminSnapshotData;
    if (d && d.date) {
      recentSnapshots.push(d);
    }
  });
  recentSnapshots.sort((a, b) => (a.date < b.date ? 1 : -1));

  return {
    users,
    standaloneGigs,
    matchesMade: uniqueMatchIds.size,
    totalAdUnlocks,
    totalVisits,
    syncedAtMs: Date.now(),
    dateKey: getLocalDateKey(),
    recentSnapshots,
  };
}

/**
 * Computes fresh account metrics from Firestore and writes/updates today's 12:00 AM daily snapshot.
 */
export async function syncAdminDailySnapshot(forceServer = true): Promise<AdminPortalData> {
  const data = await fetchAccurateAdminData(forceServer);
  const activeUsers = data.users.filter((u) => u.isActive).length;
  const inactiveUsers = data.users.length - activeUsers;
  const freelancers = data.users.filter((u) => u.role === 'freelancer').length;
  const businesses = data.users.filter((u) => u.role === 'business').length;

  const snapshotPayload: AdminSnapshotData = {
    date: data.dateKey,
    totalUsers: data.users.length,
    activeUsers,
    inactiveUsers,
    freelancers,
    businesses,
    matchesMade: data.matchesMade,
    totalAdUnlocks: data.totalAdUnlocks,
    totalVisits: data.totalVisits,
    syncedAtMs: data.syncedAtMs,
  };

  try {
    await setDoc(
      doc(db, 'adminSnapshots', data.dateKey),
      {
        ...snapshotPayload,
        syncedAt: serverTimestamp(),
      },
      { merge: true }
    );
  } catch (err) {
    console.warn('Admin daily snapshot write notice:', err);
  }

  const updatedSnapshots = [
    snapshotPayload,
    ...data.recentSnapshots.filter((s) => s.date !== data.dateKey),
  ];

  return {
    ...data,
    recentSnapshots: updatedSnapshots.slice(0, 7),
  };
}

/**
 * Ensures today's daily snapshot exists after 12:00 AM even if the Admin Portal wasn't open at midnight.
 */
export async function ensureDailyMidnightAdminSnapshot(): Promise<void> {
  const todayKey = getLocalDateKey();
  try {
    if (localStorage.getItem('gigly_last_admin_snapshot_date') === todayKey) {
      return;
    }
  } catch {}

  try {
    const existing = await getDoc(doc(db, 'adminSnapshots', todayKey));
    if (!existing.exists()) {
      await syncAdminDailySnapshot(false);
    }
    try {
      localStorage.setItem('gigly_last_admin_snapshot_date', todayKey);
    } catch {}
  } catch {}
}

export default app;


