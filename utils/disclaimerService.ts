import {
  collection,
  doc,
  getDoc,
  getDocs,
  runTransaction,
  serverTimestamp,
  setDoc,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { db } from '../firebaseConfig';
import {
  DisclaimerVersionDefinition,
  RegisteredDisclaimerAcceptance,
} from '../types';
import {
  BUILTIN_DISCLAIMER_VERSIONS,
  getBuiltInActiveDisclaimer,
} from './disclaimerCatalog';
import {
  IS_LOCAL_TEST_SANDBOX,
  getSandboxState,
  sandboxRecordAcceptance,
} from './devTestSandbox';

export const DISCLAIMER_ACCEPTANCES_COLLECTION = 'disclaimer_acceptances';
export const DISCLAIMER_VERSIONS_COLLECTION = 'disclaimer_versions';
export const DISCLAIMER_CONFIG_COLLECTION = 'disclaimer_config';
export const DISCLAIMER_CURRENT_CONFIG_DOC = 'current';
export const ACTIVITY_LOGS_COLLECTION = 'activity_logs';

export class DisclaimerVersionChangedError extends Error {
  public readonly latestDisclaimer: DisclaimerVersionDefinition;

  constructor(latestDisclaimer: DisclaimerVersionDefinition) {
    super(
      `גרסת ההבהרה התעדכנה לגרסה ${latestDisclaimer.version} בזמן שהחלונית הייתה פתוחה. נא לקרוא את הנוסח המעודכן ולאשר מחדש.`
    );
    this.name = 'DisclaimerVersionChangedError';
    this.latestDisclaimer = latestDisclaimer;
  }
}

export function buildDisclaimerAcceptanceId(uid: string, version: string): string {
  return `${uid}_${version}`;
}

export function buildDisclaimerSuccessLogId(acceptanceId: string): string {
  return `disclaimer_accept_${acceptanceId}`;
}

function parseRemoteVersionDoc(
  versionKey: string,
  data: Record<string, any>
): DisclaimerVersionDefinition | null {
  if (
    !data ||
    typeof data.title !== 'string' ||
    !Array.isArray(data.paragraphs) ||
    data.paragraphs.length === 0
  ) {
    return null;
  }
  const paragraphs = Object.freeze(data.paragraphs.map((p: any) => String(p)));
  return Object.freeze({
    versionId: typeof data.versionId === 'string' ? data.versionId : `v${versionKey}`,
    version: typeof data.version === 'string' ? data.version : versionKey,
    title: data.title,
    paragraphs,
    fullText:
      typeof data.fullText === 'string' && data.fullText.length > 0
        ? data.fullText
        : paragraphs.join('\n\n'),
    createdAt:
      typeof data.createdAt === 'string'
        ? data.createdAt
        : typeof data.createdAt?.toDate === 'function'
        ? data.createdAt.toDate().toISOString()
        : new Date().toISOString(),
    effectiveFrom:
      typeof data.effectiveFrom === 'string'
        ? data.effectiveFrom
        : typeof data.effectiveFrom?.toDate === 'function'
        ? data.effectiveFrom.toDate().toISOString()
        : new Date().toISOString(),
    status: data.status === 'historical' ? 'historical' : 'active',
  });
}

/**
 * Resolves the currently active disclaimer version once at visit start / refresh.
 * Falls back cleanly to the built-in catalog (`1.0`) when Firestore has no custom version override
 * or if the client is temporarily offline.
 */
export async function fetchActiveDisclaimerVersion(): Promise<DisclaimerVersionDefinition> {
  if (IS_LOCAL_TEST_SANDBOX) {
    const s = getSandboxState();
    return s.versions[s.activeDisclaimerVersion] || getBuiltInActiveDisclaimer();
  }

  const builtIn = getBuiltInActiveDisclaimer();
  try {
    const cfgSnap = await getDoc(
      doc(db, DISCLAIMER_CONFIG_COLLECTION, DISCLAIMER_CURRENT_CONFIG_DOC)
    );
    if (!cfgSnap.exists()) {
      return builtIn;
    }

    const activeVer = cfgSnap.data()?.activeVersion;
    if (typeof activeVer !== 'string' || !activeVer.trim()) {
      return builtIn;
    }

    if (BUILTIN_DISCLAIMER_VERSIONS[activeVer]) {
      return BUILTIN_DISCLAIMER_VERSIONS[activeVer];
    }

    const verSnap = await getDoc(doc(db, DISCLAIMER_VERSIONS_COLLECTION, activeVer));
    if (verSnap.exists()) {
      const parsed = parseRemoteVersionDoc(activeVer, verSnap.data());
      if (parsed) return parsed;
    }

    return builtIn;
  } catch (err) {
    console.warn('[Disclaimer] Using built-in active disclaimer version 1.0:', err);
    return builtIn;
  }
}

/**
 * Checks whether an authenticated user has an authoritative acceptance record
 * in Firestore for the specified disclaimer version.
 * Never consults LocalStorage.
 */
export async function fetchRegisteredUserAcceptance(
  uid: string,
  version: string
): Promise<RegisteredDisclaimerAcceptance | null> {
  if (!uid || !version) return null;

  if (IS_LOCAL_TEST_SANDBOX) {
    const s = getSandboxState();
    const id = buildDisclaimerAcceptanceId(uid, version);
    return s.acceptances[id] || null;
  }

  const acceptanceId = buildDisclaimerAcceptanceId(uid, version);
  const snap = await getDoc(doc(db, DISCLAIMER_ACCEPTANCES_COLLECTION, acceptanceId));
  if (!snap.exists()) {
    return null;
  }

  const data = snap.data() as RegisteredDisclaimerAcceptance;
  if (
    data &&
    data.accepted === true &&
    data.userId === uid &&
    data.disclaimerVersion === version
  ) {
    return data;
  }
  return null;
}

/**
 * Resolves a trusted display name for the user from authoritative sources:
 * 1. Admin-verified `whitelist/{email}.fullName`
 * 2. Firebase Auth Google token `displayName`
 * 3. Verified lowercase `email`
 */
export function resolveTrustedUserName(
  user: Pick<User, 'email' | 'displayName'>,
  whitelistFullName?: string | null
): string {
  if (whitelistFullName && whitelistFullName.trim().length > 0) {
    return whitelistFullName.trim();
  }
  if (user.displayName && user.displayName.trim().length > 0) {
    return user.displayName.trim();
  }
  return (user.email || '').trim().toLowerCase();
}

// Concurrency guard preventing duplicate transactions on rapid double-clicks
const inFlightAcceptances = new Map<
  string,
  Promise<{ status: 'accepted' | 'already_accepted'; record: RegisteredDisclaimerAcceptance }>
>();

/**
 * Atomically records a registered user's disclaimer acceptance AND its corresponding
 * system activity log event (`DISCLAIMER_ACCEPTED`) inside a single Firestore transaction.
 *
 * Guarantees:
 * - Double-clicks or retries never create duplicate acceptances or duplicate success logs.
 * - Verifies inside the transaction that the active disclaimer version did not change while
 *   the modal was open; if it changed, aborts and returns the new version for re-approval.
 * - Uses `serverTimestamp()` enforced by Firestore Security Rules.
 * - Records failed attempts distinctly as `DISCLAIMER_ACCEPT_FAILED` when server-reachable.
 */
export async function acceptDisclaimerForRegisteredUser(params: {
  user: Pick<User, 'uid' | 'email' | 'displayName'>;
  whitelistFullName?: string | null;
  displayedVersion: string;
}): Promise<{
  status: 'accepted' | 'already_accepted';
  record: RegisteredDisclaimerAcceptance;
}> {
  const { user, whitelistFullName, displayedVersion } = params;

  if (!user?.uid || !user?.email) {
    throw new Error('לא ניתן לשמור אישור ללא משתמש מחובר ומאומת.');
  }

  const emailKey = user.email.trim().toLowerCase();
  const acceptanceId = buildDisclaimerAcceptanceId(user.uid, displayedVersion);

  const existingInFlight = inFlightAcceptances.get(acceptanceId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const task = (async () => {
    const fallbackTrustedName = resolveTrustedUserName(user, whitelistFullName);

    if (IS_LOCAL_TEST_SANDBOX) {
      try {
        return sandboxRecordAcceptance({
          uid: user.uid,
          email: emailKey,
          userName: fallbackTrustedName,
          displayedVersion,
        });
      } catch (err: any) {
        if (err?.code === 'DISCLAIMER_VERSION_CHANGED' && err.latestVersion) {
          throw new DisclaimerVersionChangedError(err.latestVersion);
        }
        throw err;
      }
    }

    try {
      const txResult = await runTransaction(db, async (tx) => {
        const cfgRef = doc(db, DISCLAIMER_CONFIG_COLLECTION, DISCLAIMER_CURRENT_CONFIG_DOC);
        const wlRef = doc(db, 'whitelist', emailKey);
        const acceptanceRef = doc(db, DISCLAIMER_ACCEPTANCES_COLLECTION, acceptanceId);
        const logId = buildDisclaimerSuccessLogId(acceptanceId);
        const logRef = doc(db, ACTIVITY_LOGS_COLLECTION, logId);

        const [cfgSnap, wlSnap, existingAccSnap] = await Promise.all([
          tx.get(cfgRef),
          tx.get(wlRef),
          tx.get(acceptanceRef),
        ]);

        const liveActiveVersion = cfgSnap.exists()
          ? String(cfgSnap.data()?.activeVersion || '1.0')
          : '1.0';

        if (liveActiveVersion !== displayedVersion) {
          let latestDef: DisclaimerVersionDefinition | null =
            BUILTIN_DISCLAIMER_VERSIONS[liveActiveVersion] || null;
          if (!latestDef) {
            const latestVerSnap = await tx.get(
              doc(db, DISCLAIMER_VERSIONS_COLLECTION, liveActiveVersion)
            );
            if (latestVerSnap.exists()) {
              latestDef = parseRemoteVersionDoc(liveActiveVersion, latestVerSnap.data());
            }
          }
          throw new DisclaimerVersionChangedError(latestDef || getBuiltInActiveDisclaimer());
        }

        // Idempotent guard: if already accepted (e.g. from another open tab), do NOT write duplicates
        if (existingAccSnap.exists()) {
          return {
            status: 'already_accepted' as const,
            record: existingAccSnap.data() as RegisteredDisclaimerAcceptance,
          };
        }

        const liveWhitelistFullName = wlSnap.exists()
          ? (wlSnap.data()?.fullName as string | undefined)
          : whitelistFullName || undefined;
        const trustedUserName = resolveTrustedUserName(user, liveWhitelistFullName);

        const acceptancePayload: RegisteredDisclaimerAcceptance = {
          acceptanceId,
          userId: user.uid,
          userEmail: emailKey,
          userName: trustedUserName,
          disclaimerVersion: displayedVersion,
          acceptedAt: serverTimestamp(),
          accepted: true,
          acceptanceSource: 'registered_user',
        };

        const nowIso = new Date().toISOString();
        const logPayload = {
          eventId: logId,
          timestamp: nowIso,
          serverTimestamp: serverTimestamp(),
          userId: user.uid,
          userEmail: emailKey,
          userName: trustedUserName,
          action: 'DISCLAIMER_ACCEPTED',
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'web',
          details: {
            eventId: logId,
            acceptanceId,
            userId: user.uid,
            userEmail: emailKey,
            userName: trustedUserName,
            disclaimerVersion: displayedVersion,
            source: 'registered_user_modal',
            executionStatus: 'SUCCESS',
          },
        };

        tx.set(acceptanceRef, acceptancePayload);
        tx.set(logRef, logPayload);

        return {
          status: 'accepted' as const,
          record: {
            ...acceptancePayload,
            acceptedAt: new Date(),
          },
        };
      });

      return txResult;
    } catch (err: any) {
      if (err instanceof DisclaimerVersionChangedError) {
        throw err;
      }

      // Record failed attempt distinctly in activity_logs (best-effort server write)
      try {
        const failId = `disclaimer_fail_${user.uid}_${Date.now()}_${Math.random()
          .toString(36)
          .slice(2, 7)}`;
        await setDoc(doc(db, ACTIVITY_LOGS_COLLECTION, failId), {
          eventId: failId,
          timestamp: new Date().toISOString(),
          serverTimestamp: serverTimestamp(),
          userId: user.uid,
          userEmail: emailKey,
          userName: fallbackTrustedName,
          action: 'DISCLAIMER_ACCEPT_FAILED',
          userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'web',
          details: {
            eventId: failId,
            acceptanceId: null,
            userId: user.uid,
            userEmail: emailKey,
            userName: fallbackTrustedName,
            disclaimerVersion: displayedVersion,
            source: 'registered_user_modal',
            executionStatus: 'FAILED',
            reason: err?.code || err?.message || 'Unknown error',
          },
        });
      } catch (logErr) {
        console.warn('[Disclaimer] Could not record failed acceptance attempt log:', logErr);
      }

      throw new Error(
        'שמירת האישור בשרת נכשלה. נא לבדוק את החיבור לאינטרנט ולנסות שנית.'
      );
    }
  })();

  inFlightAcceptances.set(acceptanceId, task);
  try {
    return await task;
  } finally {
    inFlightAcceptances.delete(acceptanceId);
  }
}

/**
 * Fetches all registered user disclaimer acceptances, users UID->email mapping,
 * and remote version definitions for the System Admin read-only dashboard (Section 15).
 */
export async function fetchAdminDisclaimerOverview(): Promise<{
  acceptances: RegisteredDisclaimerAcceptance[];
  uidToEmailMap: Record<string, string>;
  versionsCatalog: Record<string, DisclaimerVersionDefinition>;
  activeVersion: string;
}> {
  if (IS_LOCAL_TEST_SANDBOX) {
    const s = getSandboxState();
    const uidToEmailMap: Record<string, string> = {};
    Object.values(s.users).forEach((u) => {
      uidToEmailMap[u.uid] = u.email.toLowerCase();
    });
    return {
      acceptances: Object.values(s.acceptances),
      uidToEmailMap,
      versionsCatalog: { ...BUILTIN_DISCLAIMER_VERSIONS, ...s.versions },
      activeVersion: s.activeDisclaimerVersion,
    };
  }

  const [accSnap, usersSnap, verSnap, activeDef] = await Promise.all([
    getDocs(collection(db, DISCLAIMER_ACCEPTANCES_COLLECTION)),
    getDocs(collection(db, 'users')),
    getDocs(collection(db, DISCLAIMER_VERSIONS_COLLECTION)),
    fetchActiveDisclaimerVersion(),
  ]);

  const uidToEmailMap: Record<string, string> = {};
  usersSnap.forEach((uDoc) => {
    const email = uDoc.data()?.email;
    if (typeof email === 'string' && email.trim()) {
      uidToEmailMap[uDoc.id] = email.trim().toLowerCase();
    }
  });

  const acceptances: RegisteredDisclaimerAcceptance[] = [];
  accSnap.forEach((aDoc) => {
    const data = aDoc.data() as RegisteredDisclaimerAcceptance;
    if (data && data.accepted === true) {
      acceptances.push({
        ...data,
        acceptanceId: data.acceptanceId || aDoc.id,
      });
    }
  });

  const versionsCatalog: Record<string, DisclaimerVersionDefinition> = {
    ...BUILTIN_DISCLAIMER_VERSIONS,
  };
  verSnap.forEach((vDoc) => {
    const parsed = parseRemoteVersionDoc(vDoc.id, vDoc.data());
    if (parsed) {
      versionsCatalog[parsed.version] = parsed;
    }
  });

  return {
    acceptances,
    uidToEmailMap,
    versionsCatalog,
    activeVersion: activeDef.version,
  };
}
