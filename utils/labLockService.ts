import {
  collection,
  doc,
  onSnapshot,
  runTransaction,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { LabAuditEvent, LabDocKey, LabEditLock } from '../types';
import { getLabDocKey, normalizeLabName } from './labs';
import { formatIsraelTimeOnly } from './matrixEngine';
import { IS_LOCAL_TEST_SANDBOX } from './devTestSandbox';

export const LOCK_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const LOCK_WARNING_MS = 2 * 60 * 1000; // Warn 2 minutes before inactivity expiry
export const LOCK_HEARTBEAT_INTERVAL_MS = 45 * 1000; // Renew every 45 seconds while active

// Unique per browser window/tab JavaScript runtime (never persisted in storage, so even "Duplicate Tab" gets a distinct ID)
export const WINDOW_SESSION_ID: string =
  typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `win-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

export interface LockActor {
  uid: string;
  email: string;
  name: string;
  isSystemAdmin: boolean;
}

export function extractTimestampMs(ts: any): number | null {
  if (!ts) return null;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (typeof ts.seconds === 'number') {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  }
  if (typeof ts === 'number') return ts;
  if (typeof ts === 'string') {
    const p = Date.parse(ts);
    return isNaN(p) ? null : p;
  }
  return null;
}

export function isLockActive(lock?: LabEditLock | null, nowMs = Date.now()): boolean {
  if (!lock || !lock.isActive) return false;
  const hbMs = extractTimestampMs(lock.heartbeatAt);
  // If heartbeatAt is a pending local serverTimestamp write (null briefly), treat as active
  if (hbMs === null) return true;
  return nowMs - hbMs < LOCK_TTL_MS;
}

export function isLockHeldByThisWindow(
  lock: LabEditLock | null | undefined,
  uid?: string | null,
  activeLockToken?: string | null,
  nowMs = Date.now()
): boolean {
  if (!isLockActive(lock, nowMs)) return false;
  if (!lock || !uid) return false;
  if (lock.holderUid !== uid || lock.sessionId !== WINDOW_SESSION_ID) return false;
  if (activeLockToken && lock.lockToken !== activeLockToken) return false;
  return true;
}

export function formatActiveLockMessage(lock: LabEditLock): string {
  const holderDisplay = (lock.holderName && lock.holderName.trim()) || lock.holderEmail;
  const sinceTime = formatIsraelTimeOnly(lock.acquiredAt) || 'כעת';
  return `הטבלה נמצאת בעריכה על ידי ${holderDisplay}, החל מהשעה ${sinceTime}.`;
}

function generateId(prefix: string): string {
  const rnd =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rnd}`;
}

export function subscribeToLabLock(
  lab: string,
  onUpdate: (lock: LabEditLock | null) => void,
  onError?: (err: Error) => void
): () => void {
  if (IS_LOCAL_TEST_SANDBOX) {
    onUpdate(null);
    return () => {};
  }
  const labKey = getLabDocKey(lab);
  if (!labKey) {
    onUpdate(null);
    return () => {};
  }
  const lockRef = doc(db, 'lab_locks', labKey);
  return onSnapshot(
    lockRef,
    (snap) => {
      if (!snap.exists()) {
        onUpdate(null);
        return;
      }
      onUpdate(snap.data() as LabEditLock);
    },
    (err) => {
      console.error('Error listening to lab_locks:', err);
      onError?.(err);
    }
  );
}

/**
 * Atomically acquires an exclusive edit lock for the specified lab.
 * Fails with a descriptive message if another user — or another window of the SAME user — holds an active lock.
 */
export async function acquireLabEditLock(
  lab: string,
  actor: LockActor
): Promise<{ lockToken: string; labKey: LabDocKey }> {
  const canonicalLab = normalizeLabName(lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) {
    throw new Error('לא ניתן לנעול מעבדה שאינה מוגדרת כראוי.');
  }

  const lockRef = doc(db, 'lab_locks', labKey);
  const newToken = generateId('lck');

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(lockRef);
    const nowMs = Date.now();

    if (snap.exists()) {
      const existing = snap.data() as LabEditLock;
      const active = isLockActive(existing, nowMs);

      if (active) {
        const sameWindow =
          existing.holderUid === actor.uid && existing.sessionId === WINDOW_SESSION_ID;
        if (!sameWindow) {
          const err = new Error(formatActiveLockMessage(existing));
          err.name = 'LabLockConflictError';
          throw err;
        }
      } else if (existing.isActive) {
        // Previous lock expired due to inactivity — record LOCK_EXPIRED audit event atomically
        const expiredEvtId = generateId('aud');
        const expiredEvt: LabAuditEvent = {
          id: expiredEvtId,
          saveBatchId: null,
          actionType: 'LOCK_EXPIRED',
          serverTimestamp: serverTimestamp(),
          actorUid: actor.uid,
          actorEmail: actor.email,
          actorName: actor.name,
          lab: canonicalLab,
          labKey,
          source: 'LOCK_MANAGER',
          before: {
            holderEmail: existing.holderEmail,
            holderName: existing.holderName,
            lockToken: existing.lockToken,
          },
          after: { isActive: false },
          executionStatus: 'SUCCESS',
          description: `נעילת העריכה של ${existing.holderName || existing.holderEmail} פגה עקב חוסר פעילות`,
        };
        tx.set(doc(collection(db, 'lab_audit_events'), expiredEvtId), expiredEvt);
      }
    }

    const nextLock: LabEditLock = {
      labKey,
      lab: canonicalLab,
      isActive: true,
      holderUid: actor.uid,
      holderEmail: actor.email.toLowerCase(),
      holderName: actor.name || actor.email,
      sessionId: WINDOW_SESSION_ID,
      lockToken: newToken,
      acquiredAt: serverTimestamp(),
      heartbeatAt: serverTimestamp(),
      expiresAt: null,
      releasedReason: null,
      releasedByEmail: null,
    };

    tx.set(lockRef, nextLock);

    const auditId = generateId('aud');
    const auditEvent: LabAuditEvent = {
      id: auditId,
      saveBatchId: null,
      actionType: 'LOCK_ACQUIRED',
      serverTimestamp: serverTimestamp(),
      actorUid: actor.uid,
      actorEmail: actor.email.toLowerCase(),
      actorName: actor.name || actor.email,
      lab: canonicalLab,
      labKey,
      source: 'LOCK_MANAGER',
      before: null,
      after: {
        holderEmail: actor.email.toLowerCase(),
        holderName: actor.name || actor.email,
        sessionId: WINDOW_SESSION_ID,
        lockToken: newToken,
      },
      executionStatus: 'SUCCESS',
      description: `נרכשה נעילת עריכה למטריצת המעבדה על ידי ${actor.name || actor.email}`,
    };
    tx.set(doc(collection(db, 'lab_audit_events'), auditId), auditEvent);
  });

  return { lockToken: newToken, labKey };
}

/**
 * Transfers an active lock held by the SAME authenticated user (e.g. after F5 browser refresh or closed tab)
 * to the current window, rotating `lockToken` and `sessionId` so the previous window is immediately invalidated.
 */
export async function transferOwnLabEditLock(
  lab: string,
  actor: LockActor
): Promise<{ lockToken: string; labKey: LabDocKey }> {
  const canonicalLab = normalizeLabName(lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) {
    throw new Error('לא ניתן לנעול מעבדה שאינה מוגדרת כראוי.');
  }

  const lockRef = doc(db, 'lab_locks', labKey);
  const newToken = generateId('lck');

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(lockRef);
    const nowMs = Date.now();

    if (snap.exists()) {
      const existing = snap.data() as LabEditLock;
      if (isLockActive(existing, nowMs) && existing.holderUid !== actor.uid) {
        const err = new Error(formatActiveLockMessage(existing));
        err.name = 'LabLockConflictError';
        throw err;
      }
    }

    const nextLock: LabEditLock = {
      labKey,
      lab: canonicalLab,
      isActive: true,
      holderUid: actor.uid,
      holderEmail: actor.email.toLowerCase(),
      holderName: actor.name || actor.email,
      sessionId: WINDOW_SESSION_ID,
      lockToken: newToken,
      acquiredAt: serverTimestamp(),
      heartbeatAt: serverTimestamp(),
      expiresAt: null,
      releasedReason: 'העברת נעילת עריכה עצמית לחלון הנוכחי',
      releasedByEmail: actor.email.toLowerCase(),
    };

    tx.set(lockRef, nextLock);

    const auditId = generateId('aud');
    const auditEvent: LabAuditEvent = {
      id: auditId,
      saveBatchId: null,
      actionType: 'LOCK_ACQUIRED',
      serverTimestamp: serverTimestamp(),
      actorUid: actor.uid,
      actorEmail: actor.email.toLowerCase(),
      actorName: actor.name || actor.email,
      lab: canonicalLab,
      labKey,
      source: 'LOCK_MANAGER',
      before: null,
      after: {
        holderEmail: actor.email.toLowerCase(),
        holderName: actor.name || actor.email,
        sessionId: WINDOW_SESSION_ID,
        lockToken: newToken,
      },
      reason: 'העברת נעילת עריכה עצמית לחלון הנוכחי',
      executionStatus: 'SUCCESS',
      description: `הועברה נעילת העריכה של ${actor.name || actor.email} לחלון הנוכחי`,
    };
    tx.set(doc(collection(db, 'lab_audit_events'), auditId), auditEvent);
  });

  return { lockToken: newToken, labKey };
}

/**
 * Renews the heartbeat timestamp on an active lock held by this exact window and token.
 */
export async function renewLabEditLockHeartbeat(
  lab: string,
  lockToken: string,
  actor: LockActor
): Promise<{ ok: boolean; lostReason?: string }> {
  const labKey = getLabDocKey(lab);
  if (!labKey || !lockToken) return { ok: false, lostReason: 'מזהה נעילה חסר' };

  const lockRef = doc(db, 'lab_locks', labKey);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(lockRef);
      if (!snap.exists()) {
        throw new Error('הנעילה אינה קיימת עוד בשרת.');
      }
      const current = snap.data() as LabEditLock;
      if (
        !current.isActive ||
        current.lockToken !== lockToken ||
        current.holderUid !== actor.uid ||
        current.sessionId !== WINDOW_SESSION_ID
      ) {
        throw new Error('הנעילה שוחררה או הועברה לחלון אחר.');
      }
      if (!isLockActive(current, Date.now())) {
        throw new Error('תוקף הנעילה פג עקב חוסר פעילות.');
      }

      tx.update(lockRef, {
        heartbeatAt: serverTimestamp(),
      });
    });
    return { ok: true };
  } catch (err: any) {
    return { ok: false, lostReason: err?.message || 'הנעילה אינה תקפה עוד' };
  }
}

/**
 * Releases the edit lock held by this window upon exiting or cancelling edit mode.
 */
export async function releaseLabEditLock(
  lab: string,
  lockToken: string,
  actor: LockActor,
  reason = 'יציאה ממצב עריכה'
): Promise<void> {
  const canonicalLab = normalizeLabName(lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey || !lockToken) return;

  const lockRef = doc(db, 'lab_locks', labKey);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(lockRef);
    if (!snap.exists()) return;
    const current = snap.data() as LabEditLock;
    if (!current.isActive || current.lockToken !== lockToken) return;

    tx.update(lockRef, {
      isActive: false,
      heartbeatAt: serverTimestamp(),
      releasedReason: reason,
      releasedByEmail: actor.email.toLowerCase(),
    });

    const auditId = generateId('aud');
    const evt: LabAuditEvent = {
      id: auditId,
      saveBatchId: null,
      actionType: 'LOCK_RELEASED',
      serverTimestamp: serverTimestamp(),
      actorUid: actor.uid,
      actorEmail: actor.email.toLowerCase(),
      actorName: actor.name || actor.email,
      lab: canonicalLab,
      labKey,
      source: 'LOCK_MANAGER',
      before: { lockToken, holderEmail: current.holderEmail },
      after: { isActive: false },
      reason,
      executionStatus: 'SUCCESS',
      description: `שוחררה נעילת עריכה על ידי ${actor.name || actor.email} (${reason})`,
    };
    tx.set(doc(collection(db, 'lab_audit_events'), auditId), evt);
  });
}

/**
 * System Admin ONLY: Explicitly force-releases or takes over a stuck/active lock with a mandatory reason and audit trail.
 * Immediately invalidates the previous window's `lockToken` so it can no longer save.
 */
export async function adminForceReleaseOrTakeoverLock(options: {
  lab: string;
  adminActor: LockActor;
  reason: string;
  takeoverForEdit: boolean;
}): Promise<{ newLockToken: string | null }> {
  const { lab, adminActor, reason, takeoverForEdit } = options;
  if (!adminActor.isSystemAdmin) {
    throw new Error('רק מנהל מערכת מורשה לשחרר או להעביר נעילה של משתמש אחר.');
  }
  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new Error('חובה להזין סיבה מפורשת לשחרור או העברת נעילת העריכה.');
  }

  const canonicalLab = normalizeLabName(lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) {
    throw new Error('מעבדה לא תקינה.');
  }

  const lockRef = doc(db, 'lab_locks', labKey);
  const nextToken = takeoverForEdit ? generateId('lck') : null;

  await runTransaction(db, async (tx) => {
    const snap = await tx.get(lockRef);
    const prevData = snap.exists() ? (snap.data() as LabEditLock) : null;

    if (takeoverForEdit && nextToken) {
      const nextLock: LabEditLock = {
        labKey,
        lab: canonicalLab,
        isActive: true,
        holderUid: adminActor.uid,
        holderEmail: adminActor.email.toLowerCase(),
        holderName: adminActor.name || adminActor.email,
        sessionId: WINDOW_SESSION_ID,
        lockToken: nextToken,
        acquiredAt: serverTimestamp(),
        heartbeatAt: serverTimestamp(),
        expiresAt: null,
        releasedReason: trimmedReason,
        releasedByEmail: adminActor.email.toLowerCase(),
      };
      tx.set(lockRef, nextLock);
    } else if (snap.exists()) {
      tx.update(lockRef, {
        isActive: false,
        heartbeatAt: serverTimestamp(),
        releasedReason: trimmedReason,
        releasedByEmail: adminActor.email.toLowerCase(),
      });
    }

    const auditId = generateId('aud');
    const evt: LabAuditEvent = {
      id: auditId,
      saveBatchId: null,
      actionType: 'LOCK_FORCE_RELEASED',
      serverTimestamp: serverTimestamp(),
      actorUid: adminActor.uid,
      actorEmail: adminActor.email.toLowerCase(),
      actorName: adminActor.name || adminActor.email,
      lab: canonicalLab,
      labKey,
      source: 'LOCK_MANAGER',
      before: prevData
        ? {
            holderEmail: prevData.holderEmail,
            holderName: prevData.holderName,
            lockToken: prevData.lockToken,
          }
        : null,
      after: takeoverForEdit
        ? {
            isActive: true,
            holderEmail: adminActor.email.toLowerCase(),
            lockToken: nextToken,
          }
        : { isActive: false },
      reason: trimmedReason,
      executionStatus: 'SUCCESS',
      description: takeoverForEdit
        ? `מנהל המערכת העביר אליו את נעילת העריכה מ-${prevData?.holderName || prevData?.holderEmail || 'ללא'} (סיבה: ${trimmedReason})`
        : `מנהל המערכת שחרר נעילת עריכה של ${prevData?.holderName || prevData?.holderEmail || 'ללא'} (סיבה: ${trimmedReason})`,
    };
    tx.set(doc(collection(db, 'lab_audit_events'), auditId), evt);
  });

  return { newLockToken: nextToken };
}
