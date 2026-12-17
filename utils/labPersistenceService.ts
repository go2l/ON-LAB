import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { db } from '../firebaseConfig';
import {
  AuditSourceType,
  LabAuditActionType,
  LabAuditEvent,
  LabDocKey,
  LabEditLock,
  LabSaveBatch,
  LabTestRound,
  PlannedMatrixColumn,
  ResistanceCategory,
  Sample,
  SampleLabInternalDoc,
  SampleEvent,
  SampleStatus,
  SavedTestDelta,
  SensitivityTest,
} from '../types';
import { getLabDocKey, isSameLab, normalizeLabName, stripInvisibleBidiMarks } from './labs';
import {
  LockActor,
  WINDOW_SESSION_ID,
  formatActiveLockMessage,
  isLockActive,
} from './labLockService';
import { getActiveSensitivityTests, normalizeDosageString, normalizeUnit } from './matrixEngine';
import { logActivity } from './logging';
import { IS_LOCAL_TEST_SANDBOX } from './devTestSandbox';
import { IS_EMERGENCY_SINGLE_DOC_MODE } from './emergencyRollbackMode';
import { syncPublicMapSampleInTx } from './publicMapSync';
import {
  SAMPLE_LAB_INTERNAL_COLLECTION,
  buildSampleLabInternalPayload,
  buildSamplerVisibleResults,
  mergeSampleWithInternalDoc,
  syncSampleLabInternalInTx,
} from './sampleLabInternalSync';

export interface MatrixSaveOperation {
  sampleId: string;
  sampleInternalId: string;
  isolateId: string | null;
  isolateLabel: string;
  operation: 'CREATE' | 'UPDATE' | 'CANCEL';
  testId: string;
  material: string;
  dosage: string;
  unit: string;
  category: ResistanceCategory;
  date: string;
  performer: string; // "מבצע הבדיקה"
  notes?: string;
  published?: boolean;
  roundId?: string | null;
  replicateNumber?: number | null;
  reason?: string | null; // Mandatory for UPDATE and CANCEL
  expectedVersionBefore?: number;
}

function generateId(prefix: string): string {
  const rnd =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}-${rnd}`;
}

function sanitizeForFirestore<T>(obj: T): T {
  if (obj === null || obj === undefined || typeof obj !== 'object') return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => sanitizeForFirestore(item)) as unknown as T;
  }
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj as Record<string, any>)) {
    out[k] = v === undefined ? null : sanitizeForFirestore(v);
  }
  return out as T;
}

/**
 * Records a standalone lab audit event (e.g. export, blocked save attempt) with serverTimestamp().
 */
export async function recordStandaloneLabAuditEvent(params: {
  actionType: LabAuditActionType;
  actor: LockActor;
  lab: string;
  source: AuditSourceType;
  executionStatus: 'SUCCESS' | 'FAILED' | 'CONFLICT' | 'PARTIAL';
  description: string;
  reason?: string | null;
  sampleId?: string | null;
  sampleInternalId?: string | null;
  testId?: string | null;
  roundId?: string | null;
  saveBatchId?: string | null;
  before?: Record<string, any> | null;
  after?: Record<string, any> | null;
}): Promise<void> {
  const canonicalLab = normalizeLabName(params.lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) return;

  const id = generateId('aud');
  const evt: LabAuditEvent = sanitizeForFirestore({
    id,
    saveBatchId: params.saveBatchId ?? null,
    actionType: params.actionType,
    serverTimestamp: serverTimestamp(),
    actorUid: params.actor.uid,
    actorEmail: params.actor.email.toLowerCase(),
    actorName: params.actor.name || params.actor.email,
    lab: canonicalLab,
    labKey,
    sampleId: params.sampleId ?? null,
    sampleInternalId: params.sampleInternalId ?? null,
    isolateId: null,
    isolateLabel: null,
    testId: params.testId ?? null,
    roundId: params.roundId ?? null,
    source: params.source,
    before: params.before ?? null,
    after: params.after ?? null,
    versionBefore: null,
    versionAfter: null,
    reason: params.reason ?? null,
    executionStatus: params.executionStatus,
    description: params.description,
  });

  try {
    await setDoc(doc(db, 'lab_audit_events', id), {
      ...evt,
      serverTimestamp: serverTimestamp(),
    });
  } catch (err) {
    console.warn('Non-fatal standalone audit write error:', err);
  }
}

// ============================================================================
// TEST ROUNDS (Section 6)
// ============================================================================

export function subscribeToLabRounds(
  lab: string,
  onUpdate: (rounds: LabTestRound[]) => void
): () => void {
  if (IS_LOCAL_TEST_SANDBOX) {
    onUpdate([]);
    return () => {};
  }
  const labKey = getLabDocKey(lab);
  if (!labKey) {
    onUpdate([]);
    return () => {};
  }

  const q = query(collection(db, 'lab_test_rounds'), where('labKey', '==', labKey));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as LabTestRound));
      list.sort((a, b) => {
        const da = a.defaultDate || '';
        const dbDate = b.defaultDate || '';
        return dbDate.localeCompare(da) || a.name.localeCompare(b.name, 'he-IL');
      });
      onUpdate(list);
    },
    (err) => {
      console.error('Error subscribing to lab_test_rounds:', err);
    }
  );
}

export async function createLabTestRound(params: {
  lab: string;
  name: string;
  defaultDate: string;
  defaultPerformer: string;
  notes?: string;
  plannedColumns?: PlannedMatrixColumn[];
  actor: LockActor;
}): Promise<LabTestRound> {
  const canonicalLab = normalizeLabName(params.lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) {
    throw new Error('מעבדה לא תקינה ליצירת סבב בדיקה.');
  }
  const trimmedName = params.name.trim();
  if (!trimmedName) {
    throw new Error('חובה להזין שם לסבב הבדיקה.');
  }

  const id = generateId('rnd');
  const roundDoc: LabTestRound = {
    id,
    lab: canonicalLab,
    labKey,
    name: trimmedName,
    defaultDate: params.defaultDate || new Date().toISOString().slice(0, 10),
    defaultPerformer: params.defaultPerformer.trim() || params.actor.name || params.actor.email,
    notes: params.notes?.trim() || '',
    plannedColumns: (params.plannedColumns || []).map((c) => ({
      material: stripInvisibleBidiMarks(c.material).trim(),
      dosage: normalizeDosageString(c.dosage),
      unit: normalizeUnit(c.unit),
    })),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdByUid: params.actor.uid,
    createdByEmail: params.actor.email.toLowerCase(),
    createdByName: params.actor.name || params.actor.email,
  };

  await runTransaction(db, async (tx) => {
    tx.set(doc(db, 'lab_test_rounds', id), roundDoc);
    const audId = generateId('aud');
    tx.set(doc(db, 'lab_audit_events', audId), {
      id: audId,
      saveBatchId: null,
      actionType: 'ROUND_CREATED',
      serverTimestamp: serverTimestamp(),
      actorUid: params.actor.uid,
      actorEmail: params.actor.email.toLowerCase(),
      actorName: params.actor.name || params.actor.email,
      lab: canonicalLab,
      labKey,
      roundId: id,
      source: 'MATRIX',
      before: null,
      after: {
        name: roundDoc.name,
        defaultDate: roundDoc.defaultDate,
        defaultPerformer: roundDoc.defaultPerformer,
        plannedColumnsCount: roundDoc.plannedColumns?.length || 0,
      },
      executionStatus: 'SUCCESS',
      description: `נוצר סבב בדיקה חדש: „${roundDoc.name}”`,
    });
  });

  return roundDoc;
}

export async function updateLabTestRound(params: {
  roundId: string;
  lab: string;
  name: string;
  defaultDate: string;
  defaultPerformer: string;
  notes?: string;
  plannedColumns?: PlannedMatrixColumn[];
  actor: LockActor;
}): Promise<void> {
  const canonicalLab = normalizeLabName(params.lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) throw new Error('מעבדה לא תקינה.');

  const roundRef = doc(db, 'lab_test_rounds', params.roundId);
  await runTransaction(db, async (tx) => {
    const snap = await tx.get(roundRef);
    if (!snap.exists()) throw new Error('סבב הבדיקה לא נמצא.');
    const prev = snap.data() as LabTestRound;
    if (prev.labKey !== labKey) throw new Error('אין הרשאה לעדכן סבב של מעבדה אחרת.');

    const updates = {
      name: params.name.trim() || prev.name,
      defaultDate: params.defaultDate || prev.defaultDate,
      defaultPerformer: params.defaultPerformer.trim() || prev.defaultPerformer,
      notes: params.notes?.trim() ?? prev.notes ?? '',
      plannedColumns: (params.plannedColumns ?? prev.plannedColumns ?? []).map((c) => ({
        material: stripInvisibleBidiMarks(c.material).trim(),
        dosage: normalizeDosageString(c.dosage),
        unit: normalizeUnit(c.unit),
      })),
      updatedAt: serverTimestamp(),
    };

    tx.update(roundRef, updates);

    const audId = generateId('aud');
    tx.set(doc(db, 'lab_audit_events', audId), {
      id: audId,
      saveBatchId: null,
      actionType: 'ROUND_UPDATED',
      serverTimestamp: serverTimestamp(),
      actorUid: params.actor.uid,
      actorEmail: params.actor.email.toLowerCase(),
      actorName: params.actor.name || params.actor.email,
      lab: canonicalLab,
      labKey,
      roundId: params.roundId,
      source: 'MATRIX',
      before: {
        name: prev.name,
        defaultDate: prev.defaultDate,
        defaultPerformer: prev.defaultPerformer,
      },
      after: {
        name: updates.name,
        defaultDate: updates.defaultDate,
        defaultPerformer: updates.defaultPerformer,
      },
      executionStatus: 'SUCCESS',
      description: `עודכן סבב בדיקה: „${updates.name}”`,
    });
  });
}

// ============================================================================
// SUB-ISOLATE REGISTRATION ON SAMPLE (Section 2)
// ============================================================================

export async function registerSampleSubIsolate(params: {
  sampleId: string;
  lab: string;
  label: string;
  notes?: string;
  lockToken: string;
  actor: LockActor;
}): Promise<void> {
  const canonicalLab = normalizeLabName(params.lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) throw new Error('מעבדה לא תקינה.');
  const trimmedLabel = params.label.trim();
  if (!trimmedLabel) throw new Error('חובה להזין שם/מזהה לתבדיד.');

  const lockRef = doc(db, 'lab_locks', labKey);
  const sampleRef = doc(db, 'samples', params.sampleId);
  const internalRef = doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, params.sampleId);

  await runTransaction(db, async (tx) => {
    const [lockSnap, sampleSnap, internalSnap] = await Promise.all([
      tx.get(lockRef),
      tx.get(sampleRef),
      IS_EMERGENCY_SINGLE_DOC_MODE ? Promise.resolve(null) : tx.get(internalRef),
    ]);
    if (!lockSnap.exists()) throw new Error('נדרשת נעילת עריכה פעילה להוספת תבדיד.');
    const lock = lockSnap.data() as LabEditLock;
    if (
      !isLockActive(lock) ||
      lock.lockToken !== params.lockToken ||
      lock.holderUid !== params.actor.uid ||
      lock.sessionId !== WINDOW_SESSION_ID
    ) {
      throw new Error('נעילת העריכה אינה תקפה עוד.');
    }

    if (!sampleSnap.exists()) throw new Error('דגימת המקור לא נמצאה.');
    const baseSample = { id: sampleSnap.id, ...sampleSnap.data() } as Sample;
    const internalDoc = internalSnap?.exists()
      ? (internalSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
      : null;
    const sample = mergeSampleWithInternalDoc(baseSample, internalDoc);

    if (!isSameLab(sample.lab, canonicalLab)) {
      throw new Error('אין הרשאה להוסיף תבדיד לדגימה של מעבדה אחרת.');
    }

    const existingIsolates = sample.isolates || [];
    if (existingIsolates.some((iso) => iso.label.toLowerCase() === trimmedLabel.toLowerCase())) {
      throw new Error(`תבדיד בשם „${trimmedLabel}” כבר קיים בדגימה זו.`);
    }

    const isoId = generateId('iso');
    const newIso = {
      id: isoId,
      sampleId: sample.id,
      label: trimmedLabel,
      notes: params.notes?.trim() || '',
      createdAt: new Date().toISOString(),
      createdBy: params.actor.name || params.actor.email,
    };

    const nextInternal = buildSampleLabInternalPayload({
      sampleId: sample.id,
      internalId: sample.internalId,
      lab: canonicalLab,
      allResults: sample.results || [],
      history: sample.history || [],
      fieldTrials: sample.fieldTrials || [],
      isolates: [...existingIsolates, newIso],
      resultsRevision: sample.resultsRevision ?? 0,
      testServerMeta: sample.testServerMeta || {},
      lastLockToken: params.lockToken,
      editSource: 'MATRIX',
    });
    syncSampleLabInternalInTx(tx, sample.id, nextInternal);

    const audId = generateId('aud');
    tx.set(doc(db, 'lab_audit_events', audId), {
      id: audId,
      saveBatchId: null,
      actionType: 'ISOLATE_ADDED',
      serverTimestamp: serverTimestamp(),
      actorUid: params.actor.uid,
      actorEmail: params.actor.email.toLowerCase(),
      actorName: params.actor.name || params.actor.email,
      lab: canonicalLab,
      labKey,
      sampleId: sample.id,
      sampleInternalId: sample.internalId,
      isolateId: isoId,
      isolateLabel: trimmedLabel,
      source: 'MATRIX',
      before: null,
      after: newIso,
      executionStatus: 'SUCCESS',
      description: `נוסף תבדיד „${trimmedLabel}” לדגימת מקור ${sample.internalId}`,
    });
  });
}

// ============================================================================
// ATOMIC / CHUNKED MATRIX SAVE ENGINE (Sections 11, 17, 18, 19, 23)
// ============================================================================

async function verifyTxUserAuthorizedForLab(
  tx: any,
  actor: LockActor,
  canonicalLab: string
): Promise<void> {
  const emailKey = actor.email.trim().toLowerCase();

  const wlSnap = await tx.get(doc(db, 'whitelist', emailKey));
  if (!wlSnap.exists() || wlSnap.data()?.active === false) {
    throw new Error('השמירה נחסמה: הרשאת המשתמש שלך הוסרה מהמערכת.');
  }
  const wl = wlSnap.data()!;
  if (wl.role === 'system_admin') return;
  if (wl.role !== 'lab_admin' || !isSameLab(wl.assignedLab, canonicalLab)) {
    throw new Error('השמירה נחסמה: אינך משויך עוד למעבדה זו.');
  }
}

function verifyTxActiveWindowLock(
  lockSnap: any,
  expectedToken: string,
  actorUid: string
): void {
  if (!lockSnap.exists()) {
    throw new Error('השמירה נחסמה: לא נמצאה נעילת עריכה פעילה בשרת.');
  }
  const lock = lockSnap.data() as LabEditLock;
  if (!lock.isActive || !isLockActive(lock)) {
    throw new Error('השמירה נחסמה: תוקף נעילת העריכה פג. יש לרכוש נעילה מחדש.');
  }
  if (
    lock.lockToken !== expectedToken ||
    lock.holderUid !== actorUid ||
    lock.sessionId !== WINDOW_SESSION_ID
  ) {
    throw new Error('השמירה נחסמה: חלון זה אינו מחזיק עוד בנעילת העריכה התקפה.');
  }
}

export async function findUnfinishedBatchForLab(lab: string): Promise<LabSaveBatch | null> {
  const labKey = getLabDocKey(lab);
  if (!labKey) return null;
  const q = query(collection(db, 'lab_save_batches'), where('labKey', '==', labKey));
  const snap = await getDocs(q);
  const unfinished = snap.docs
    .map((d) => ({ id: d.id, ...d.data() } as LabSaveBatch))
    .filter((b) => b.status === 'IN_PROGRESS' || b.status === 'PARTIAL');
  return unfinished[0] || null;
}

export async function executeMatrixSaveBatch(params: {
  batchId: string;
  idempotencyKey: string;
  lab: string;
  lockToken: string;
  actor: LockActor;
  source: 'MATRIX' | 'EXCEL_PASTE';
  roundId?: string | null;
  operations: MatrixSaveOperation[];
  baselineSampleRevisions: Record<string, number>;
}): Promise<{
  status: 'COMPLETED' | 'ALREADY_COMPLETED';
  batchId: string;
  deltasCount: number;
}> {
  const {
    batchId,
    idempotencyKey,
    lab,
    lockToken,
    actor,
    source,
    roundId,
    operations,
    baselineSampleRevisions,
  } = params;

  const canonicalLab = normalizeLabName(lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) {
    throw new Error('מעבדה לא תקינה לשמירה.');
  }
  if (operations.length === 0) {
    throw new Error('אין שינויים לשמירה בטיוטה.');
  }

  // 1. Check idempotency & unfinished partial batches first
  const existingBatchRef = doc(db, 'lab_save_batches', batchId);
  const existingBatchSnap = await getDoc(existingBatchRef);
  if (existingBatchSnap.exists()) {
    const existingData = existingBatchSnap.data() as LabSaveBatch;
    if (existingData.status === 'COMPLETED') {
      return {
        status: 'ALREADY_COMPLETED',
        batchId,
        deltasCount: existingData.deltas.length,
      };
    }
  }

  // Also check if any OTHER batch with same idempotencyKey already completed, or if an unresolved partial batch exists
  const labBatchesSnap = await getDocs(
    query(collection(db, 'lab_save_batches'), where('labKey', '==', labKey))
  );
  for (const d of labBatchesSnap.docs) {
    const b = d.data() as LabSaveBatch;
    if (b.idempotencyKey === idempotencyKey && b.status === 'COMPLETED') {
      return { status: 'ALREADY_COMPLETED', batchId: d.id, deltasCount: b.deltas.length };
    }
    if (d.id !== batchId && (b.status === 'IN_PROGRESS' || b.status === 'PARTIAL')) {
      throw new Error(
        'קיימת פעולת שמירה חלקית קודמת שטרם הוסדרה במעבדה זו. יש להשלים או לבטל אותה לפני התחלת שמירה חדשה.'
      );
    }
  }

  // Group operations by sampleId
  const opsBySample = new Map<string, MatrixSaveOperation[]>();
  for (const op of operations) {
    const arr = opsBySample.get(op.sampleId) || [];
    arr.push(op);
    opsBySample.set(op.sampleId, arr);
  }
  const sampleIds = Array.from(opsBySample.keys());

  // Firestore transaction max writes = 500, and Firestore Rules max document-access budget per transaction = 20
  // (4 cached auth/disclaimer/lock reads + 2 getAfter reads per distinct sample = max 7 distinct samples per tx).
  const MAX_SAMPLES_PER_TX = 7;
  const totalEstimatedWrites = 3 + sampleIds.length * 3 + operations.length;

  try {
    if (totalEstimatedWrites <= 420 && sampleIds.length <= MAX_SAMPLES_PER_TX) {
      // Single atomic Firestore transaction!
      const allDeltas: SavedTestDelta[] = [];

      await runTransaction(db, async (tx) => {
        // ALL READS FIRST (Firestore transaction requirement)
        await verifyTxUserAuthorizedForLab(tx, actor, canonicalLab);
        const lockRef = doc(db, 'lab_locks', labKey);
        const lockSnap = await tx.get(lockRef);
        verifyTxActiveWindowLock(lockSnap, lockToken, actor.uid);

        const batchCheckSnap = await tx.get(existingBatchRef);
        if (batchCheckSnap.exists() && (batchCheckSnap.data() as LabSaveBatch).status === 'COMPLETED') {
          return;
        }

        const sampleSnaps = new Map<string, Sample>();
        const baseRevisions = new Map<string, number>();
        for (const sid of sampleIds) {
          const [sSnap, iSnap] = await Promise.all([
            tx.get(doc(db, 'samples', sid)),
            IS_EMERGENCY_SINGLE_DOC_MODE
              ? Promise.resolve(null)
              : tx.get(doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sid)),
          ]);
          if (!sSnap.exists()) {
            throw new Error(`הדגימה (${sid}) לא נמצאה עוד במסד הנתונים.`);
          }
          const baseData = { id: sSnap.id, ...sSnap.data() } as Sample;
          const internalDoc = iSnap?.exists()
            ? (iSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
            : null;
          const sData = mergeSampleWithInternalDoc(baseData, internalDoc);
          if (!isSameLab(sData.lab, canonicalLab)) {
            throw new Error(
              `השמירה נחסמה: שיוך המעבדה של דגימה ${sData.internalId} שונה ואינו שייך עוד למעבדה זו.`
            );
          }
          const liveRev = sData.resultsRevision ?? 0;
          const expectedRev = baselineSampleRevisions[sid];
          if (expectedRev !== undefined && liveRev !== expectedRev) {
            const conflictErr = new Error(
              `התנגשות גרסאות בדגימה ${sData.internalId}: נתוני הדגימה עודכנו במקביל מאז פתיחת העריכה. לחץ על „רענן מהאתר” לסקירת ההבדלים.`
            );
            conflictErr.name = 'ConcurrencyConflictError';
            throw conflictErr;
          }
          sampleSnaps.set(sid, sData);
          baseRevisions.set(sid, baseData.resultsRevision ?? liveRev);
        }

        // NOW PREPARE ALL WRITES
        let createdCount = 0;
        let updatedCount = 0;
        let cancelledCount = 0;
        const perTestAuditDocs: Array<{ id: string; data: Record<string, any> }> = [];

        for (const sid of sampleIds) {
          const liveSample = sampleSnaps.get(sid)!;
          const sampleOps = opsBySample.get(sid)!;
          const nextResults: SensitivityTest[] = [...(liveSample.results || [])];
          const nextHistory: SampleEvent[] = [...(liveSample.history || [])];
          const nextServerMeta: Record<string, any> = { ...(liveSample.testServerMeta || {}) };

          for (const op of sampleOps) {
            if (op.operation === 'CREATE') {
              createdCount++;
              const newTest: SensitivityTest = sanitizeForFirestore({
                id: op.testId,
                material: stripInvisibleBidiMarks(op.material).trim(),
                dosage: normalizeDosageString(op.dosage),
                unit: normalizeUnit(op.unit),
                category: op.category,
                date: op.date,
                user: op.performer.trim() || actor.name || actor.email,
                notes: op.notes?.trim() || '',
                published: false, // Section 17: New results are NEVER auto-published to public map
                isolateId: op.isolateId || null,
                isolateLabel: op.isolateId ? op.isolateLabel : null,
                roundId: op.roundId || null,
                replicateNumber: op.replicateNumber ?? null,
                version: 1,
                createdByUid: actor.uid,
                createdByEmail: actor.email.toLowerCase(),
                createdByName: actor.name || actor.email,
                updatedByUid: actor.uid,
                updatedByEmail: actor.email.toLowerCase(),
                updatedByName: actor.name || actor.email,
                isCancelled: false,
                cancelledReason: null,
                lastSaveBatchId: batchId,
              });

              nextResults.push(newTest);
              nextServerMeta[op.testId] = {
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              };

              nextHistory.push({
                id: generateId('ev'),
                timestamp: new Date().toISOString(),
                type: 'RESULT_ADDED',
                user: actor.name || actor.email,
                description: `בדיקה נוספה במטריצה: ${newTest.material} (${newTest.dosage} ${newTest.unit}) — ${newTest.category}`,
              });

              const delta: SavedTestDelta = sanitizeForFirestore({
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                isolateKey: op.isolateId ? `${sid}::${op.isolateId}` : sid,
                isolateLabel: op.isolateLabel || liveSample.internalId,
                testId: op.testId,
                roundId: newTest.roundId || null,
                operation: 'CREATE',
                reason: op.reason || null,
                before: null,
                after: newTest,
                versionBefore: 0,
                versionAfter: 1,
              });
              allDeltas.push(delta);

              const audId = generateId('aud');
              perTestAuditDocs.push({
                id: audId,
                data: {
                  id: audId,
                  saveBatchId: batchId,
                  actionType: 'TEST_CREATED',
                  serverTimestamp: serverTimestamp(),
                  actorUid: actor.uid,
                  actorEmail: actor.email.toLowerCase(),
                  actorName: actor.name || actor.email,
                  lab: canonicalLab,
                  labKey,
                  sampleId: sid,
                  sampleInternalId: liveSample.internalId,
                  isolateId: op.isolateId || null,
                  isolateLabel: op.isolateLabel || liveSample.internalId,
                  testId: op.testId,
                  roundId: newTest.roundId || null,
                  source,
                  before: null,
                  after: newTest,
                  versionBefore: 0,
                  versionAfter: 1,
                  reason: op.reason || null,
                  executionStatus: 'SUCCESS',
                  description: `נוצרה בדיקה לתבדיד ${op.isolateLabel || liveSample.internalId}: ${newTest.material} (${newTest.dosage} ${newTest.unit}) → ${newTest.category}`,
                },
              });
            } else if (op.operation === 'UPDATE') {
              const idx = nextResults.findIndex((t) => t.id === op.testId);
              if (idx === -1) {
                throw new Error(`הבדיקה המבוקשת לתיקון (${op.testId}) לא נמצאה בדגימה ${liveSample.internalId}.`);
              }
              const oldTest = nextResults[idx];
              const oldVer = oldTest.version ?? 1;
              if (op.expectedVersionBefore !== undefined && oldVer !== op.expectedVersionBefore) {
                const conflictErr = new Error(
                  `התנגשות גרסה בבדיקה ${oldTest.material} בדגימה ${liveSample.internalId} (גרסה צפויה ${op.expectedVersionBefore}, בפועל ${oldVer}).`
                );
                conflictErr.name = 'ConcurrencyConflictError';
                throw conflictErr;
              }
              if (!op.reason || !op.reason.trim()) {
                throw new Error('תיקון בדיקה קיימת מחייב הזנת סיבת תיקון.');
              }

              updatedCount++;
              const nextVer = oldVer + 1;
              const updatedTest: SensitivityTest = sanitizeForFirestore({
                ...oldTest,
                material: stripInvisibleBidiMarks(op.material).trim(),
                dosage: normalizeDosageString(op.dosage),
                unit: normalizeUnit(op.unit),
                category: op.category,
                date: op.date,
                user: op.performer.trim() || oldTest.user,
                notes: op.notes !== undefined ? op.notes.trim() : (oldTest.notes || ''),
                published: op.published !== undefined ? op.published : !!oldTest.published,
                roundId: op.roundId !== undefined ? op.roundId : (oldTest.roundId ?? null),
                replicateNumber:
                  op.replicateNumber !== undefined
                    ? op.replicateNumber
                    : (oldTest.replicateNumber ?? null),
                version: nextVer,
                updatedByUid: actor.uid,
                updatedByEmail: actor.email.toLowerCase(),
                updatedByName: actor.name || actor.email,
                lastSaveBatchId: batchId,
              });

              nextResults[idx] = updatedTest;
              nextServerMeta[op.testId] = {
                ...(nextServerMeta[op.testId] || {}),
                updatedAt: serverTimestamp(),
              };

              const publishChanged = !!oldTest.published !== !!updatedTest.published;
              nextHistory.push({
                id: generateId('ev'),
                timestamp: new Date().toISOString(),
                type: publishChanged
                  ? updatedTest.published
                    ? 'PUBLISHED_TO_MAP'
                    : 'UNPUBLISHED_FROM_MAP'
                  : 'RESULT_UPDATED',
                user: actor.name || actor.email,
                description: `בדיקה תוקנה במטריצה: ${updatedTest.material} (${updatedTest.dosage} ${updatedTest.unit}) → ${updatedTest.category} (סיבה: ${op.reason.trim()})`,
              });

              const delta: SavedTestDelta = sanitizeForFirestore({
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                isolateKey: op.isolateId ? `${sid}::${op.isolateId}` : sid,
                isolateLabel: op.isolateLabel || liveSample.internalId,
                testId: op.testId,
                roundId: updatedTest.roundId || null,
                operation: 'UPDATE',
                reason: op.reason.trim(),
                before: sanitizeForFirestore(oldTest),
                after: updatedTest,
                versionBefore: oldVer,
                versionAfter: nextVer,
              });
              allDeltas.push(delta);

              const actionType: LabAuditActionType = publishChanged
                ? updatedTest.published
                  ? 'TEST_PUBLISHED'
                  : 'TEST_UNPUBLISHED'
                : 'TEST_UPDATED';

              const audId = generateId('aud');
              perTestAuditDocs.push({
                id: audId,
                data: {
                  id: audId,
                  saveBatchId: batchId,
                  actionType,
                  serverTimestamp: serverTimestamp(),
                  actorUid: actor.uid,
                  actorEmail: actor.email.toLowerCase(),
                  actorName: actor.name || actor.email,
                  lab: canonicalLab,
                  labKey,
                  sampleId: sid,
                  sampleInternalId: liveSample.internalId,
                  isolateId: op.isolateId || null,
                  isolateLabel: op.isolateLabel || liveSample.internalId,
                  testId: op.testId,
                  roundId: updatedTest.roundId || null,
                  source,
                  before: sanitizeForFirestore(oldTest),
                  after: updatedTest,
                  versionBefore: oldVer,
                  versionAfter: nextVer,
                  reason: op.reason.trim(),
                  executionStatus: 'SUCCESS',
                  description: `תוקנה בדיקה בתבדיד ${op.isolateLabel || liveSample.internalId}: ${oldTest.category} → ${updatedTest.category} (סיבה: ${op.reason.trim()})`,
                },
              });
            } else if (op.operation === 'CANCEL') {
              const idx = nextResults.findIndex((t) => t.id === op.testId);
              if (idx === -1) {
                throw new Error(`הבדיקה המבוקשת לביטול (${op.testId}) לא נמצאה.`);
              }
              const oldTest = nextResults[idx];
              const oldVer = oldTest.version ?? 1;
              if (op.expectedVersionBefore !== undefined && oldVer !== op.expectedVersionBefore) {
                const conflictErr = new Error(
                  `התנגשות גרסה בביטול בדיקה בדגימה ${liveSample.internalId}.`
                );
                conflictErr.name = 'ConcurrencyConflictError';
                throw conflictErr;
              }
              if (!op.reason || !op.reason.trim()) {
                throw new Error('סימון בדיקה לביטול מחייב הזנת סיבה.');
              }

              cancelledCount++;
              const nextVer = oldVer + 1;
              const cancelledTest: SensitivityTest = sanitizeForFirestore({
                ...oldTest,
                isCancelled: true,
                published: false, // Cancelled tests are never displayed on public map
                cancelledReason: op.reason.trim(),
                cancelledByEmail: actor.email.toLowerCase(),
                cancelledByName: actor.name || actor.email,
                version: nextVer,
                updatedByUid: actor.uid,
                updatedByEmail: actor.email.toLowerCase(),
                updatedByName: actor.name || actor.email,
                lastSaveBatchId: batchId,
              });

              nextResults[idx] = cancelledTest;
              nextServerMeta[op.testId] = {
                ...(nextServerMeta[op.testId] || {}),
                updatedAt: serverTimestamp(),
                cancelledAt: serverTimestamp(),
              };

              nextHistory.push({
                id: generateId('ev'),
                timestamp: new Date().toISOString(),
                type: 'RESULT_CANCELLED',
                user: actor.name || actor.email,
                description: `בדיקה סומנה כמבוטלת: ${oldTest.material} (${oldTest.dosage} ${oldTest.unit || 'PPM'}) — סיבה: ${op.reason.trim()}`,
              });

              const delta: SavedTestDelta = sanitizeForFirestore({
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                isolateKey: op.isolateId ? `${sid}::${op.isolateId}` : sid,
                isolateLabel: op.isolateLabel || liveSample.internalId,
                testId: op.testId,
                roundId: oldTest.roundId || null,
                operation: 'CANCEL',
                reason: op.reason.trim(),
                before: sanitizeForFirestore(oldTest),
                after: cancelledTest,
                versionBefore: oldVer,
                versionAfter: nextVer,
              });
              allDeltas.push(delta);

              const audId = generateId('aud');
              perTestAuditDocs.push({
                id: audId,
                data: {
                  id: audId,
                  saveBatchId: batchId,
                  actionType: 'TEST_CANCELLED',
                  serverTimestamp: serverTimestamp(),
                  actorUid: actor.uid,
                  actorEmail: actor.email.toLowerCase(),
                  actorName: actor.name || actor.email,
                  lab: canonicalLab,
                  labKey,
                  sampleId: sid,
                  sampleInternalId: liveSample.internalId,
                  isolateId: op.isolateId || null,
                  isolateLabel: op.isolateLabel || liveSample.internalId,
                  testId: op.testId,
                  roundId: oldTest.roundId || null,
                  source,
                  before: sanitizeForFirestore(oldTest),
                  after: cancelledTest,
                  versionBefore: oldVer,
                  versionAfter: nextVer,
                  reason: op.reason.trim(),
                  executionStatus: 'SUCCESS',
                  description: `בוטלה בדיקה בתבדיד ${op.isolateLabel || liveSample.internalId}: ${oldTest.material} (${oldTest.dosage} ${oldTest.unit || 'PPM'}) — סיבה: ${op.reason.trim()}`,
                },
              });
            }
          }

          const activeRemaining = getActiveSensitivityTests(nextResults);
          const nextSampleStatus =
            activeRemaining.length > 0 || (liveSample.fieldTrials || []).length > 0
              ? SampleStatus.RESULTS_ENTERED
              : liveSample.status === SampleStatus.PENDING_LAB_CONFIRMATION
              ? SampleStatus.RECEIVED_LAB
              : liveSample.status;

          const nextRev = (baseRevisions.get(sid) ?? liveSample.resultsRevision ?? 0) + 1;
          syncSampleLabInternalInTx(
            tx,
            sid,
            buildSampleLabInternalPayload({
              sampleId: sid,
              internalId: liveSample.internalId,
              lab: canonicalLab,
              allResults: nextResults,
              history: nextHistory,
              fieldTrials: liveSample.fieldTrials || [],
              isolates: liveSample.isolates || [],
              resultsRevision: nextRev,
              testServerMeta: nextServerMeta,
              lastLockToken: lockToken,
              editSource: 'MATRIX',
            }),
            {
              results: buildSamplerVisibleResults(nextResults),
              status: nextSampleStatus,
              resultsRevision: nextRev,
            }
          );
          syncPublicMapSampleInTx(tx, sid, {
            ...liveSample,
            results: nextResults,
            status: nextSampleStatus,
          });
        }

        // Write central save batch document
        const saveBatchDoc: LabSaveBatch = sanitizeForFirestore({
          id: batchId,
          idempotencyKey,
          lab: canonicalLab,
          labKey,
          source,
          status: 'COMPLETED',
          serverTimestamp: null,
          actorUid: actor.uid,
          actorEmail: actor.email.toLowerCase(),
          actorName: actor.name || actor.email,
          roundId: roundId ?? null,
          summary: {
            createdCount,
            updatedCount,
            cancelledCount,
            restoredCount: 0,
            affectedSamplesCount: sampleIds.length,
          },
          deltas: allDeltas,
          totalChunks: 1,
          completedChunkIndices: [0],
          isEligibleForRollback: true,
          rolledBackByBatchId: null,
          rollbackOfBatchId: null,
          rollbackReason: null,
          errorMessage: null,
        });

        tx.set(existingBatchRef, {
          ...saveBatchDoc,
          serverTimestamp: serverTimestamp(),
        });

        // Write central BATCH_SAVED audit event
        const summaryAudId = generateId('aud');
        tx.set(doc(db, 'lab_audit_events', summaryAudId), {
          id: summaryAudId,
          saveBatchId: batchId,
          actionType: 'BATCH_SAVED',
          serverTimestamp: serverTimestamp(),
          actorUid: actor.uid,
          actorEmail: actor.email.toLowerCase(),
          actorName: actor.name || actor.email,
          lab: canonicalLab,
          labKey,
          roundId: roundId ?? null,
          source,
          before: null,
          after: saveBatchDoc.summary,
          executionStatus: 'SUCCESS',
          description: `שמירת מטריצה הושלמה: ${createdCount} חדשות · ${updatedCount} תוקנו · ${cancelledCount} בוטלו (${sampleIds.length} דגימות)`,
        });

        // Write all individual per-test audit events atomically
        for (const pAud of perTestAuditDocs) {
          tx.set(doc(db, 'lab_audit_events', pAud.id), pAud.data);
        }

        // Also touch lock heartbeat on successful save (without releasing lock!)
        tx.update(lockRef, { heartbeatAt: serverTimestamp() });
      });

      await logActivity('MATRIX_SAVE_BATCH', {
        batchId,
        lab: canonicalLab,
        source,
        operationsCount: operations.length,
        samplesCount: sampleIds.length,
      });

      return {
        status: 'COMPLETED',
        batchId,
        deltasCount: allDeltas.length,
      };
    }

    // CHUNKED MODE FOR LARGE BATCHES (> 420 writes) — Section 23
    const chunks: string[][] = [];
    let currentChunkSampleIds: string[] = [];
    let currentChunkWrites = 0;

    for (const sid of sampleIds) {
      const sOps = opsBySample.get(sid)!;
      const needed = 3 + sOps.length;
      if (
        currentChunkSampleIds.length > 0 &&
        (currentChunkWrites + needed > 350 || currentChunkSampleIds.length >= MAX_SAMPLES_PER_TX)
      ) {
        chunks.push(currentChunkSampleIds);
        currentChunkSampleIds = [];
        currentChunkWrites = 0;
      }
      currentChunkSampleIds.push(sid);
      currentChunkWrites += needed;
    }
    if (currentChunkSampleIds.length > 0) chunks.push(currentChunkSampleIds);

    // Initialize IN_PROGRESS batch manifest first
    await setDoc(existingBatchRef, {
      id: batchId,
      idempotencyKey,
      lab: canonicalLab,
      labKey,
      source,
      status: 'IN_PROGRESS',
      serverTimestamp: serverTimestamp(),
      actorUid: actor.uid,
      actorEmail: actor.email.toLowerCase(),
      actorName: actor.name || actor.email,
      roundId: roundId ?? null,
      summary: {
        createdCount: 0,
        updatedCount: 0,
        cancelledCount: 0,
        restoredCount: 0,
        affectedSamplesCount: sampleIds.length,
      },
      deltas: [],
      totalChunks: chunks.length,
      completedChunkIndices: [],
      isEligibleForRollback: false,
      rolledBackByBatchId: null,
      rollbackOfBatchId: null,
      rollbackReason: null,
      errorMessage: null,
    });

    const accumulatedDeltas: SavedTestDelta[] = [];
    let accCreated = 0;
    let accUpdated = 0;
    let accCancelled = 0;

    for (let cIdx = 0; cIdx < chunks.length; cIdx++) {
      const chunkSids = chunks[cIdx];
      await runTransaction(db, async (tx) => {
        await verifyTxUserAuthorizedForLab(tx, actor, canonicalLab);
        const lockRef = doc(db, 'lab_locks', labKey);
        const lockSnap = await tx.get(lockRef);
        verifyTxActiveWindowLock(lockSnap, lockToken, actor.uid);

        const bSnap = await tx.get(existingBatchRef);
        const bData = bSnap.data() as LabSaveBatch;
        if (bData.completedChunkIndices.includes(cIdx)) return;

        const sMap = new Map<string, Sample>();
        const chunkBaseRevs = new Map<string, number>();
        for (const sid of chunkSids) {
          const [sSnap, iSnap] = await Promise.all([
            tx.get(doc(db, 'samples', sid)),
            IS_EMERGENCY_SINGLE_DOC_MODE
              ? Promise.resolve(null)
              : tx.get(doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sid)),
          ]);
          if (!sSnap.exists()) throw new Error(`הדגימה ${sid} לא נמצאה.`);
          const baseData = { id: sSnap.id, ...sSnap.data() } as Sample;
          const internalDoc = iSnap?.exists()
            ? (iSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
            : null;
          const sData = mergeSampleWithInternalDoc(baseData, internalDoc);
          if (!isSameLab(sData.lab, canonicalLab)) {
            throw new Error(`דגימה ${sData.internalId} אינה משויכת עוד למעבדה.`);
          }
          sMap.set(sid, sData);
          chunkBaseRevs.set(sid, baseData.resultsRevision ?? sData.resultsRevision ?? 0);
        }

        const chunkDeltas: SavedTestDelta[] = [];
        let cNew = 0;
        let cUpd = 0;
        let cCan = 0;

        for (const sid of chunkSids) {
          const liveSample = sMap.get(sid)!;
          const sampleOps = opsBySample.get(sid)!;
          const nextResults = [...(liveSample.results || [])];
          const nextHistory = [...(liveSample.history || [])];
          const nextServerMeta: Record<string, any> = { ...(liveSample.testServerMeta || {}) };

          for (const op of sampleOps) {
            if (op.operation === 'CREATE') {
              cNew++;
              const newTest: SensitivityTest = sanitizeForFirestore({
                id: op.testId,
                material: stripInvisibleBidiMarks(op.material).trim(),
                dosage: normalizeDosageString(op.dosage),
                unit: normalizeUnit(op.unit),
                category: op.category,
                date: op.date,
                user: op.performer.trim() || actor.name || actor.email,
                notes: op.notes?.trim() || '',
                published: false,
                isolateId: op.isolateId || null,
                isolateLabel: op.isolateId ? op.isolateLabel : null,
                roundId: op.roundId || null,
                replicateNumber: op.replicateNumber ?? null,
                version: 1,
                createdByUid: actor.uid,
                createdByEmail: actor.email.toLowerCase(),
                createdByName: actor.name || actor.email,
                updatedByUid: actor.uid,
                updatedByEmail: actor.email.toLowerCase(),
                updatedByName: actor.name || actor.email,
                isCancelled: false,
                cancelledReason: null,
                lastSaveBatchId: batchId,
              });
              nextResults.push(newTest);
              nextServerMeta[op.testId] = {
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              };
              chunkDeltas.push({
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                isolateKey: op.isolateId ? `${sid}::${op.isolateId}` : sid,
                isolateLabel: op.isolateLabel || liveSample.internalId,
                testId: op.testId,
                roundId: newTest.roundId || null,
                operation: 'CREATE',
                reason: op.reason || null,
                before: null,
                after: newTest,
                versionBefore: 0,
                versionAfter: 1,
              });
              const audId = generateId('aud');
              tx.set(doc(db, 'lab_audit_events', audId), {
                id: audId,
                saveBatchId: batchId,
                actionType: 'TEST_CREATED',
                serverTimestamp: serverTimestamp(),
                actorUid: actor.uid,
                actorEmail: actor.email.toLowerCase(),
                actorName: actor.name || actor.email,
                lab: canonicalLab,
                labKey,
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                testId: op.testId,
                roundId: newTest.roundId || null,
                source,
                before: null,
                after: newTest,
                versionBefore: 0,
                versionAfter: 1,
                executionStatus: 'SUCCESS',
                description: `נוצרה בדיקה (${newTest.material} ${newTest.dosage} ${newTest.unit})`,
              });
            } else if (op.operation === 'UPDATE') {
              const idx = nextResults.findIndex((t) => t.id === op.testId);
              if (idx === -1) throw new Error(`בדיקה ${op.testId} לא נמצאה.`);
              const oldTest = nextResults[idx];
              const oldVer = oldTest.version ?? 1;
              cUpd++;
              const nextVer = oldVer + 1;
              const updatedTest: SensitivityTest = sanitizeForFirestore({
                ...oldTest,
                material: stripInvisibleBidiMarks(op.material).trim(),
                dosage: normalizeDosageString(op.dosage),
                unit: normalizeUnit(op.unit),
                category: op.category,
                date: op.date,
                user: op.performer.trim() || oldTest.user,
                notes: op.notes !== undefined ? op.notes.trim() : (oldTest.notes || ''),
                published: op.published !== undefined ? op.published : !!oldTest.published,
                version: nextVer,
                updatedByUid: actor.uid,
                updatedByEmail: actor.email.toLowerCase(),
                updatedByName: actor.name || actor.email,
                lastSaveBatchId: batchId,
              });
              nextResults[idx] = updatedTest;
              nextServerMeta[op.testId] = {
                ...(nextServerMeta[op.testId] || {}),
                updatedAt: serverTimestamp(),
              };
              chunkDeltas.push({
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                isolateKey: op.isolateId ? `${sid}::${op.isolateId}` : sid,
                isolateLabel: op.isolateLabel || liveSample.internalId,
                testId: op.testId,
                roundId: updatedTest.roundId || null,
                operation: 'UPDATE',
                reason: op.reason || '',
                before: sanitizeForFirestore(oldTest),
                after: updatedTest,
                versionBefore: oldVer,
                versionAfter: nextVer,
              });
              const audId = generateId('aud');
              tx.set(doc(db, 'lab_audit_events', audId), {
                id: audId,
                saveBatchId: batchId,
                actionType: 'TEST_UPDATED',
                serverTimestamp: serverTimestamp(),
                actorUid: actor.uid,
                actorEmail: actor.email.toLowerCase(),
                actorName: actor.name || actor.email,
                lab: canonicalLab,
                labKey,
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                testId: op.testId,
                source,
                before: sanitizeForFirestore(oldTest),
                after: updatedTest,
                versionBefore: oldVer,
                versionAfter: nextVer,
                reason: op.reason || '',
                executionStatus: 'SUCCESS',
                description: `תוקנה בדיקה (${updatedTest.material})`,
              });
            } else if (op.operation === 'CANCEL') {
              const idx = nextResults.findIndex((t) => t.id === op.testId);
              if (idx === -1) throw new Error(`בדיקה ${op.testId} לא נמצאה.`);
              const oldTest = nextResults[idx];
              const oldVer = oldTest.version ?? 1;
              cCan++;
              const nextVer = oldVer + 1;
              const cancelledTest: SensitivityTest = sanitizeForFirestore({
                ...oldTest,
                isCancelled: true,
                published: false,
                cancelledReason: op.reason || '',
                cancelledByEmail: actor.email.toLowerCase(),
                cancelledByName: actor.name || actor.email,
                version: nextVer,
                lastSaveBatchId: batchId,
              });
              nextResults[idx] = cancelledTest;
              nextServerMeta[op.testId] = {
                ...(nextServerMeta[op.testId] || {}),
                updatedAt: serverTimestamp(),
                cancelledAt: serverTimestamp(),
              };
              chunkDeltas.push({
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                isolateKey: op.isolateId ? `${sid}::${op.isolateId}` : sid,
                isolateLabel: op.isolateLabel || liveSample.internalId,
                testId: op.testId,
                roundId: oldTest.roundId || null,
                operation: 'CANCEL',
                reason: op.reason || '',
                before: sanitizeForFirestore(oldTest),
                after: cancelledTest,
                versionBefore: oldVer,
                versionAfter: nextVer,
              });
              const audId = generateId('aud');
              tx.set(doc(db, 'lab_audit_events', audId), {
                id: audId,
                saveBatchId: batchId,
                actionType: 'TEST_CANCELLED',
                serverTimestamp: serverTimestamp(),
                actorUid: actor.uid,
                actorEmail: actor.email.toLowerCase(),
                actorName: actor.name || actor.email,
                lab: canonicalLab,
                labKey,
                sampleId: sid,
                sampleInternalId: liveSample.internalId,
                testId: op.testId,
                source,
                before: sanitizeForFirestore(oldTest),
                after: cancelledTest,
                versionBefore: oldVer,
                versionAfter: nextVer,
                reason: op.reason || '',
                executionStatus: 'SUCCESS',
                description: `בוטלה בדיקה (${oldTest.material})`,
              });
            }
          }

          const nextChunkRev = (chunkBaseRevs.get(sid) ?? liveSample.resultsRevision ?? 0) + 1;
          syncSampleLabInternalInTx(
            tx,
            sid,
            buildSampleLabInternalPayload({
              sampleId: sid,
              internalId: liveSample.internalId,
              lab: canonicalLab,
              allResults: nextResults,
              history: nextHistory,
              fieldTrials: liveSample.fieldTrials || [],
              isolates: liveSample.isolates || [],
              resultsRevision: nextChunkRev,
              testServerMeta: nextServerMeta,
              lastLockToken: lockToken,
              editSource: 'MATRIX',
            }),
            {
              results: buildSamplerVisibleResults(nextResults),
              resultsRevision: nextChunkRev,
            }
          );
          syncPublicMapSampleInTx(tx, sid, {
            ...liveSample,
            results: nextResults,
          });
        }

        accCreated += cNew;
        accUpdated += cUpd;
        accCancelled += cCan;
        accumulatedDeltas.push(...chunkDeltas);

        const nextCompleted = [...bData.completedChunkIndices, cIdx];
        const allDone = nextCompleted.length === chunks.length;

        tx.update(existingBatchRef, {
          status: allDone ? 'COMPLETED' : 'PARTIAL',
          completedChunkIndices: nextCompleted,
          deltas: [...(bData.deltas || []), ...chunkDeltas],
          summary: {
            createdCount: accCreated,
            updatedCount: accUpdated,
            cancelledCount: accCancelled,
            restoredCount: 0,
            affectedSamplesCount: sampleIds.length,
          },
          isEligibleForRollback: allDone,
          serverTimestamp: serverTimestamp(),
        });

        if (allDone) {
          const sumId = generateId('aud');
          tx.set(doc(db, 'lab_audit_events', sumId), {
            id: sumId,
            saveBatchId: batchId,
            actionType: 'BATCH_SAVED',
            serverTimestamp: serverTimestamp(),
            actorUid: actor.uid,
            actorEmail: actor.email.toLowerCase(),
            actorName: actor.name || actor.email,
            lab: canonicalLab,
            labKey,
            source,
            after: {
              createdCount: accCreated,
              updatedCount: accUpdated,
              cancelledCount: accCancelled,
            },
            executionStatus: 'SUCCESS',
            description: `שמירה מרובת-חלקים הושלמה (${accumulatedDeltas.length} בדיקות)`,
          });
        }
      });
    }

    return {
      status: 'COMPLETED',
      batchId,
      deltasCount: accumulatedDeltas.length,
    };
  } catch (err: any) {
    const execStatus =
      err?.name === 'ConcurrencyConflictError' ? 'CONFLICT' : 'FAILED';
    await recordStandaloneLabAuditEvent({
      actionType: 'SAVE_BLOCKED_OR_FAILED',
      actor,
      lab: canonicalLab,
      source,
      saveBatchId: batchId,
      executionStatus: execStatus,
      description: `ניסיון שמירה נחסם או נכשל: ${err?.message || String(err)}`,
    });
    throw err;
  }
}

// ============================================================================
// ONE-STEP ROLLBACK ENGINE (Sections 21, 22, 23)
// ============================================================================

export function subscribeToLatestLabSaveBatch(
  lab: string,
  onUpdate: (latestBatch: LabSaveBatch | null, partialBatch: LabSaveBatch | null) => void
): () => void {
  if (IS_LOCAL_TEST_SANDBOX) {
    onUpdate(null, null);
    return () => {};
  }
  const labKey = getLabDocKey(lab);
  if (!labKey) {
    onUpdate(null, null);
    return () => {};
  }

  const q = query(collection(db, 'lab_save_batches'), where('labKey', '==', labKey));
  return onSnapshot(
    q,
    (snap) => {
      const batches = snap.docs.map((d) => ({ id: d.id, ...d.data() } as LabSaveBatch));
      batches.sort((a, b) => {
        const msA =
          typeof a.serverTimestamp?.toMillis === 'function'
            ? a.serverTimestamp.toMillis()
            : a.serverTimestamp?.seconds
            ? a.serverTimestamp.seconds * 1000
            : 0;
        const msB =
          typeof b.serverTimestamp?.toMillis === 'function'
            ? b.serverTimestamp.toMillis()
            : b.serverTimestamp?.seconds
            ? b.serverTimestamp.seconds * 1000
            : 0;
        return msB - msA;
      });

      const partial =
        batches.find((b) => b.status === 'IN_PROGRESS' || b.status === 'PARTIAL') || null;
      const latestCompleted =
        batches.find((b) => b.status === 'COMPLETED' || b.status === 'ROLLED_BACK') || null;

      onUpdate(latestCompleted, partial);
    },
    (err) => {
      console.error('Error subscribing to lab_save_batches:', err);
    }
  );
}

export interface RollbackCheckResult {
  canRollback: boolean;
  blockReason?: string;
  targetBatch?: LabSaveBatch;
}

/**
 * Checks in real time against live Firestore documents whether the latest completed save batch
 * in this lab is eligible for 1-step rollback without overwriting any subsequent edits.
 */
export async function checkOneStepRollbackEligibility(params: {
  lab: string;
  latestBatch: LabSaveBatch | null;
  partialBatch: LabSaveBatch | null;
}): Promise<RollbackCheckResult> {
  const { lab, latestBatch, partialBatch } = params;
  const canonicalLab = normalizeLabName(lab);
  if (!canonicalLab) {
    return { canRollback: false, blockReason: 'מעבדה לא תקינה.' };
  }

  if (partialBatch) {
    return {
      canRollback: false,
      blockReason: 'קיימת פעולת שמירה חלקית שטרם הוסדרה במעבדה. יש להסדיר אותה תחילה.',
    };
  }

  if (!latestBatch) {
    return {
      canRollback: false,
      blockReason: 'טרם בוצעה פעולת שמירה הניתנת לשחזור במעבדה זו.',
    };
  }

  if (
    latestBatch.source === 'ROLLBACK' ||
    latestBatch.status === 'ROLLED_BACK' ||
    !latestBatch.isEligibleForRollback ||
    latestBatch.rolledBackByBatchId
  ) {
    return {
      canRollback: false,
      blockReason:
        'הפעולה האחרונה במעבדה כבר שוחזרה. ניתן לשחזר שמירה אחת אחורה בלבד; האפשרות תתחדש לאחר שמירה רגילה חדשה.',
    };
  }

  // Verify none of the affected tests changed since `latestBatch`
  const sampleIds = Array.from(new Set(latestBatch.deltas.map((d) => d.sampleId)));
  for (const sid of sampleIds) {
    const [sSnap, iSnap] = await Promise.all([
      getDoc(doc(db, 'samples', sid)),
      IS_EMERGENCY_SINGLE_DOC_MODE
        ? Promise.resolve(null)
        : getDoc(doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sid)),
    ]);
    if (!sSnap.exists()) {
      return {
        canRollback: false,
        blockReason: `אחת הדגימות שהשתתפו בשמירה האחרונה נמחקה מהמערכת — לא ניתן לבצע שחזור חלקי.`,
      };
    }
    const baseData = { id: sSnap.id, ...sSnap.data() } as Sample;
    const internalDoc = iSnap?.exists()
      ? (iSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
      : null;
    const sData = mergeSampleWithInternalDoc(baseData, internalDoc);
    if (!isSameLab(sData.lab, canonicalLab)) {
      return {
        canRollback: false,
        blockReason: `שיוך המעבדה של דגימה ${sData.internalId} שונה מאז השמירה האחרונה.`,
      };
    }
    const results = sData.results || [];
    const sDeltas = latestBatch.deltas.filter((d) => d.sampleId === sid);

    for (const delta of sDeltas) {
      const liveTest = results.find((t) => t.id === delta.testId);
      if (!liveTest) {
        return {
          canRollback: false,
          blockReason: `בדיקה בדגימה ${sData.internalId} שונתה או הוסרה דרך מסך אחר מאז השמירה האחרונה.`,
        };
      }
      const liveVer = liveTest.version ?? 1;
      if (
        liveVer !== delta.versionAfter ||
        (liveTest.lastSaveBatchId && liveTest.lastSaveBatchId !== latestBatch.id)
      ) {
        return {
          canRollback: false,
          blockReason: `בדיקה (${liveTest.material}) בדגימה ${sData.internalId} עודכנה לאחר השמירה המבוקשת — השחזור נחסם כדי לא לדרוס שינוי מאוחר.`,
        };
      }
    }
  }

  return { canRollback: true, targetBatch: latestBatch };
}

/**
 * Atomically executes a 1-step rollback of the lab's most recent completed save batch,
 * reverting ONLY that batch's deltas and blocking any chained backward rollbacks.
 */
export async function executeOneStepRollback(params: {
  lab: string;
  targetBatchId: string;
  rollbackIdempotencyKey: string;
  lockToken: string;
  actor: LockActor;
  reason: string;
}): Promise<{ rollbackBatchId: string }> {
  const { lab, targetBatchId, rollbackIdempotencyKey, lockToken, actor, reason } = params;
  const canonicalLab = normalizeLabName(lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) throw new Error('מעבדה לא תקינה.');

  const trimmedReason = reason.trim();
  if (!trimmedReason) {
    throw new Error('חובה להזין סיבת שחזור מפורשת.');
  }

  // Idempotency check
  const allBatchesSnap = await getDocs(
    query(collection(db, 'lab_save_batches'), where('labKey', '==', labKey))
  );
  const allBatches = allBatchesSnap.docs.map((d) => ({ id: d.id, ...d.data() } as LabSaveBatch));

  const existingRollback = allBatches.find((b) => b.idempotencyKey === rollbackIdempotencyKey);
  if (existingRollback && existingRollback.status === 'COMPLETED') {
    return { rollbackBatchId: existingRollback.id };
  }

  if (allBatches.some((b) => b.status === 'IN_PROGRESS' || b.status === 'PARTIAL')) {
    throw new Error('קיימת פעולת שמירה חלקית פתוחה — לא ניתן לבצע שחזור לפניה.');
  }

  // Verify targetBatchId is STILL the latest batch in this lab
  allBatches.sort((a, b) => {
    const msA = a.serverTimestamp?.seconds ? a.serverTimestamp.seconds * 1000 : 0;
    const msB = b.serverTimestamp?.seconds ? b.serverTimestamp.seconds * 1000 : 0;
    return msB - msA;
  });

  if (!allBatches[0] || allBatches[0].id !== targetBatchId) {
    throw new Error('בוצעה פעולת שמירה חדשה יותר במעבדה מאז פתיחת חלון השחזור — השחזור נחסם.');
  }

  const rollbackBatchId = generateId('rbk');
  const targetBatchRef = doc(db, 'lab_save_batches', targetBatchId);
  const rollbackBatchRef = doc(db, 'lab_save_batches', rollbackBatchId);

  await runTransaction(db, async (tx) => {
    await verifyTxUserAuthorizedForLab(tx, actor, canonicalLab);
    const lockRef = doc(db, 'lab_locks', labKey);
    const lockSnap = await tx.get(lockRef);
    verifyTxActiveWindowLock(lockSnap, lockToken, actor.uid);

    const origSnap = await tx.get(targetBatchRef);
    if (!origSnap.exists()) throw new Error('פעולת השמירה המקורית לא נמצאה.');
    const origBatch = { id: origSnap.id, ...origSnap.data() } as LabSaveBatch;

    if (
      origBatch.status !== 'COMPLETED' ||
      origBatch.source === 'ROLLBACK' ||
      !origBatch.isEligibleForRollback ||
      origBatch.rolledBackByBatchId
    ) {
      throw new Error('שמירה זו אינה ניתנת עוד לשחזור (שחזור מותר צעד אחד אחורה בלבד).');
    }

    const deltasBySample = new Map<string, SavedTestDelta[]>();
    for (const d of origBatch.deltas) {
      const list = deltasBySample.get(d.sampleId) || [];
      list.push(d);
      deltasBySample.set(d.sampleId, list);
    }
    const sampleIds = Array.from(deltasBySample.keys());

    const sampleSnaps = new Map<string, Sample>();
    const rbkBaseRevs = new Map<string, number>();
    for (const sid of sampleIds) {
      const [sSnap, iSnap] = await Promise.all([
        tx.get(doc(db, 'samples', sid)),
        IS_EMERGENCY_SINGLE_DOC_MODE
          ? Promise.resolve(null)
          : tx.get(doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sid)),
      ]);
      if (!sSnap.exists()) {
        throw new Error('דגימה שהושפעה מהשמירה אינה קיימת עוד — השחזור נחסם.');
      }
      const baseData = { id: sSnap.id, ...sSnap.data() } as Sample;
      const internalDoc = iSnap?.exists()
        ? (iSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
        : null;
      const sData = mergeSampleWithInternalDoc(baseData, internalDoc);
      if (!isSameLab(sData.lab, canonicalLab)) {
        throw new Error(`שיוך המעבדה של דגימה ${sData.internalId} שונה מאז השמירה.`);
      }
      sampleSnaps.set(sid, sData);
      rbkBaseRevs.set(sid, baseData.resultsRevision ?? sData.resultsRevision ?? 0);
    }

    const rollbackDeltas: SavedTestDelta[] = [];
    const perTestAudits: Array<{ id: string; data: Record<string, any> }> = [];
    let cancelledCreatedCount = 0;
    let revertedUpdateCount = 0;
    let restoredCancelledCount = 0;

    for (const sid of sampleIds) {
      const liveSample = sampleSnaps.get(sid)!;
      const sDeltas = deltasBySample.get(sid)!;
      const nextResults = [...(liveSample.results || [])];
      const nextHistory = [...(liveSample.history || [])];
      const nextServerMeta: Record<string, any> = { ...(liveSample.testServerMeta || {}) };

      for (const delta of sDeltas) {
        const idx = nextResults.findIndex((t) => t.id === delta.testId);
        if (idx === -1) {
          throw new Error(
            `בדיקה בדגימה ${liveSample.internalId} שונתה מחוץ למטריצה מאז השמירה האחרונה — השחזור נחסם.`
          );
        }
        const liveTest = nextResults[idx];
        const liveVer = liveTest.version ?? 1;
        if (
          liveVer !== delta.versionAfter ||
          (liveTest.lastSaveBatchId && liveTest.lastSaveBatchId !== origBatch.id)
        ) {
          throw new Error(
            `בדיקה (${liveTest.material}) בדגימה ${liveSample.internalId} שונתה לאחר השמירה — השחזור נחסם כדי לא לדרוס שינוי מאוחר.`
          );
        }

        const nextVer = liveVer + 1;

        if (delta.operation === 'CREATE') {
          // Section 21: Created test -> marked cancelled and kept in history!
          cancelledCreatedCount++;
          const revertedTest: SensitivityTest = sanitizeForFirestore({
            ...liveTest,
            isCancelled: true,
            published: false,
            cancelledReason: `שחזור שמירה אחרונה: ${trimmedReason}`,
            cancelledByEmail: actor.email.toLowerCase(),
            cancelledByName: actor.name || actor.email,
            version: nextVer,
            updatedByUid: actor.uid,
            updatedByEmail: actor.email.toLowerCase(),
            updatedByName: actor.name || actor.email,
            lastSaveBatchId: rollbackBatchId,
          });
          nextResults[idx] = revertedTest;
          nextServerMeta[delta.testId] = {
            ...(nextServerMeta[delta.testId] || {}),
            updatedAt: serverTimestamp(),
            cancelledAt: serverTimestamp(),
          };
          nextHistory.push({
            id: generateId('ev'),
            timestamp: new Date().toISOString(),
            type: 'RESULT_CANCELLED',
            user: actor.name || actor.email,
            description: `שחזור שמירה אחרונה — בדיקה שנוצרה סומנה כמבוטלת: ${liveTest.material} (${trimmedReason})`,
          });

          rollbackDeltas.push({
            ...delta,
            operation: 'CANCEL',
            reason: trimmedReason,
            before: sanitizeForFirestore(liveTest),
            after: revertedTest,
            versionBefore: liveVer,
            versionAfter: nextVer,
          });

          const audId = generateId('aud');
          perTestAudits.push({
            id: audId,
            data: {
              id: audId,
              saveBatchId: rollbackBatchId,
              actionType: 'TEST_CANCELLED',
              serverTimestamp: serverTimestamp(),
              actorUid: actor.uid,
              actorEmail: actor.email.toLowerCase(),
              actorName: actor.name || actor.email,
              lab: canonicalLab,
              labKey,
              sampleId: sid,
              sampleInternalId: liveSample.internalId,
              testId: delta.testId,
              source: 'ROLLBACK',
              before: sanitizeForFirestore(liveTest),
              after: revertedTest,
              versionBefore: liveVer,
              versionAfter: nextVer,
              reason: trimmedReason,
              executionStatus: 'SUCCESS',
              description: `שחזור שמירה: בדיקה חדשה (${liveTest.material}) סומנה כמבוטלת ונשמרה בהיסטוריה`,
            },
          });
        } else if (delta.operation === 'UPDATE' && delta.before) {
          // Section 21: Updated test -> restore values that existed before it!
          revertedUpdateCount++;
          const restoredTest: SensitivityTest = sanitizeForFirestore({
            ...delta.before,
            version: nextVer,
            updatedByUid: actor.uid,
            updatedByEmail: actor.email.toLowerCase(),
            updatedByName: actor.name || actor.email,
            lastSaveBatchId: rollbackBatchId,
          });
          nextResults[idx] = restoredTest;
          nextServerMeta[delta.testId] = {
            ...(nextServerMeta[delta.testId] || {}),
            updatedAt: serverTimestamp(),
          };
          nextHistory.push({
            id: generateId('ev'),
            timestamp: new Date().toISOString(),
            type: 'RESULT_RESTORED',
            user: actor.name || actor.email,
            description: `שחזור שמירה אחרונה — הוחזרו ערכים קודמים לבדיקה ${restoredTest.material} (${trimmedReason})`,
          });

          rollbackDeltas.push({
            ...delta,
            operation: 'UPDATE',
            reason: trimmedReason,
            before: sanitizeForFirestore(liveTest),
            after: restoredTest,
            versionBefore: liveVer,
            versionAfter: nextVer,
          });

          const audId = generateId('aud');
          perTestAudits.push({
            id: audId,
            data: {
              id: audId,
              saveBatchId: rollbackBatchId,
              actionType: 'TEST_UPDATED',
              serverTimestamp: serverTimestamp(),
              actorUid: actor.uid,
              actorEmail: actor.email.toLowerCase(),
              actorName: actor.name || actor.email,
              lab: canonicalLab,
              labKey,
              sampleId: sid,
              sampleInternalId: liveSample.internalId,
              testId: delta.testId,
              source: 'ROLLBACK',
              before: sanitizeForFirestore(liveTest),
              after: restoredTest,
              versionBefore: liveVer,
              versionAfter: nextVer,
              reason: trimmedReason,
              executionStatus: 'SUCCESS',
              description: `שחזור שמירה: הוחזרו ערכי הבדיקה הקודמים (${restoredTest.material})`,
            },
          });
        } else if (delta.operation === 'CANCEL' && delta.before) {
          // Section 21: Cancelled test -> restore pre-cancellation state!
          restoredCancelledCount++;
          const uncancelledTest: SensitivityTest = sanitizeForFirestore({
            ...delta.before,
            isCancelled: false,
            cancelledReason: null,
            version: nextVer,
            updatedByUid: actor.uid,
            updatedByEmail: actor.email.toLowerCase(),
            updatedByName: actor.name || actor.email,
            lastSaveBatchId: rollbackBatchId,
          });
          nextResults[idx] = uncancelledTest;
          nextServerMeta[delta.testId] = {
            ...(nextServerMeta[delta.testId] || {}),
            updatedAt: serverTimestamp(),
          };
          nextHistory.push({
            id: generateId('ev'),
            timestamp: new Date().toISOString(),
            type: 'RESULT_RESTORED',
            user: actor.name || actor.email,
            description: `שחזור שמירה אחרונה — בוטל ביטול הבדיקה ${uncancelledTest.material} (${trimmedReason})`,
          });

          rollbackDeltas.push({
            ...delta,
            operation: 'RESTORE',
            reason: trimmedReason,
            before: sanitizeForFirestore(liveTest),
            after: uncancelledTest,
            versionBefore: liveVer,
            versionAfter: nextVer,
          });

          const audId = generateId('aud');
          perTestAudits.push({
            id: audId,
            data: {
              id: audId,
              saveBatchId: rollbackBatchId,
              actionType: 'TEST_RESTORED',
              serverTimestamp: serverTimestamp(),
              actorUid: actor.uid,
              actorEmail: actor.email.toLowerCase(),
              actorName: actor.name || actor.email,
              lab: canonicalLab,
              labKey,
              sampleId: sid,
              sampleInternalId: liveSample.internalId,
              testId: delta.testId,
              source: 'ROLLBACK',
              before: sanitizeForFirestore(liveTest),
              after: uncancelledTest,
              versionBefore: liveVer,
              versionAfter: nextVer,
              reason: trimmedReason,
              executionStatus: 'SUCCESS',
              description: `שחזור שמירה: בדיקה שבוטלה הוחזרה למצב פעיל (${uncancelledTest.material})`,
            },
          });
        }
      }

      const activeRemaining = getActiveSensitivityTests(nextResults);
      const nextSampleStatus =
        activeRemaining.length > 0 || (liveSample.fieldTrials || []).length > 0
          ? SampleStatus.RESULTS_ENTERED
          : SampleStatus.RECEIVED_LAB;

      const nextRbkRev = (rbkBaseRevs.get(sid) ?? liveSample.resultsRevision ?? 0) + 1;
      syncSampleLabInternalInTx(
        tx,
        sid,
        buildSampleLabInternalPayload({
          sampleId: sid,
          internalId: liveSample.internalId,
          lab: canonicalLab,
          allResults: nextResults,
          history: nextHistory,
          fieldTrials: liveSample.fieldTrials || [],
          isolates: liveSample.isolates || [],
          resultsRevision: nextRbkRev,
          testServerMeta: nextServerMeta,
          lastLockToken: lockToken,
          editSource: 'MATRIX',
        }),
        {
          results: buildSamplerVisibleResults(nextResults),
          status: nextSampleStatus,
          resultsRevision: nextRbkRev,
        }
      );
      syncPublicMapSampleInTx(tx, sid, {
        ...liveSample,
        results: nextResults,
        status: nextSampleStatus,
      });
    }

    // Mark original save batch as rolled back (preserved in full in DB, never deleted!)
    tx.update(targetBatchRef, {
      status: 'ROLLED_BACK',
      isEligibleForRollback: false,
      rolledBackByBatchId: rollbackBatchId,
    });

    // Write new ROLLBACK save batch (isEligibleForRollback: false so chained rollback is impossible!)
    const rollbackDoc: LabSaveBatch = sanitizeForFirestore({
      id: rollbackBatchId,
      idempotencyKey: rollbackIdempotencyKey,
      lab: canonicalLab,
      labKey,
      source: 'ROLLBACK',
      status: 'COMPLETED',
      serverTimestamp: null,
      actorUid: actor.uid,
      actorEmail: actor.email.toLowerCase(),
      actorName: actor.name || actor.email,
      roundId: origBatch.roundId ?? null,
      summary: {
        createdCount: 0,
        updatedCount: revertedUpdateCount,
        cancelledCount: cancelledCreatedCount,
        restoredCount: restoredCancelledCount,
        affectedSamplesCount: sampleIds.length,
      },
      deltas: rollbackDeltas,
      totalChunks: 1,
      completedChunkIndices: [0],
      isEligibleForRollback: false,
      rolledBackByBatchId: null,
      rollbackOfBatchId: targetBatchId,
      rollbackReason: trimmedReason,
      errorMessage: null,
    });

    tx.set(rollbackBatchRef, {
      ...rollbackDoc,
      serverTimestamp: serverTimestamp(),
    });

    // Central BATCH_ROLLBACK audit event
    const rbkAudId = generateId('aud');
    tx.set(doc(db, 'lab_audit_events', rbkAudId), {
      id: rbkAudId,
      saveBatchId: rollbackBatchId,
      actionType: 'BATCH_ROLLBACK',
      serverTimestamp: serverTimestamp(),
      actorUid: actor.uid,
      actorEmail: actor.email.toLowerCase(),
      actorName: actor.name || actor.email,
      lab: canonicalLab,
      labKey,
      source: 'ROLLBACK',
      before: { originalBatchId: targetBatchId, originalActor: origBatch.actorEmail },
      after: rollbackDoc.summary,
      reason: trimmedReason,
      executionStatus: 'SUCCESS',
      description: `שוחזרה פעולת השמירה האחרונה (${targetBatchId}) — סיבה: ${trimmedReason}`,
    });

    for (const pAud of perTestAudits) {
      tx.set(doc(db, 'lab_audit_events', pAud.id), pAud.data);
    }

    tx.update(lockRef, { heartbeatAt: serverTimestamp() });
  });

  await logActivity('ROLLBACK_LAB_SAVE', {
    rollbackBatchId,
    originalBatchId: targetBatchId,
    lab: canonicalLab,
    reason: trimmedReason,
  });

  return { rollbackBatchId };
}

/**
 * Controlled abort/revert of an interrupted PARTIAL save batch (Section 23).
 */
export async function abortAndRevertPartialBatch(params: {
  partialBatchId: string;
  lab: string;
  lockToken: string;
  actor: LockActor;
  reason: string;
}): Promise<void> {
  const canonicalLab = normalizeLabName(params.lab);
  const labKey = getLabDocKey(canonicalLab);
  if (!canonicalLab || !labKey) throw new Error('מעבדה לא תקינה.');

  const batchRef = doc(db, 'lab_save_batches', params.partialBatchId);
  await runTransaction(db, async (tx) => {
    await verifyTxUserAuthorizedForLab(tx, params.actor, canonicalLab);
    const lockRef = doc(db, 'lab_locks', labKey);
    const lockSnap = await tx.get(lockRef);
    verifyTxActiveWindowLock(lockSnap, params.lockToken, params.actor.uid);

    const bSnap = await tx.get(batchRef);
    if (!bSnap.exists()) return;
    const bData = bSnap.data() as LabSaveBatch;
    if (bData.status !== 'PARTIAL' && bData.status !== 'IN_PROGRESS') return;

    const deltasBySample = new Map<string, SavedTestDelta[]>();
    for (const d of bData.deltas || []) {
      const arr = deltasBySample.get(d.sampleId) || [];
      arr.push(d);
      deltasBySample.set(d.sampleId, arr);
    }

    const sMap = new Map<string, Sample>();
    const abortBaseRevs = new Map<string, number>();
    for (const sid of deltasBySample.keys()) {
      const [sSnap, iSnap] = await Promise.all([
        tx.get(doc(db, 'samples', sid)),
        IS_EMERGENCY_SINGLE_DOC_MODE
          ? Promise.resolve(null)
          : tx.get(doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sid)),
      ]);
      if (sSnap.exists()) {
        const baseData = { id: sSnap.id, ...sSnap.data() } as Sample;
        const internalDoc = iSnap?.exists()
          ? (iSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
          : null;
        const merged = mergeSampleWithInternalDoc(baseData, internalDoc);
        sMap.set(sid, merged);
        abortBaseRevs.set(sid, baseData.resultsRevision ?? merged.resultsRevision ?? 0);
      }
    }

    for (const [sid, sDeltas] of deltasBySample.entries()) {
      const liveSample = sMap.get(sid);
      if (!liveSample) continue;
      let nextResults = [...(liveSample.results || [])];
      for (const delta of sDeltas) {
        const idx = nextResults.findIndex((t) => t.id === delta.testId);
        if (idx === -1) continue;
        if (delta.operation === 'CREATE') {
          nextResults[idx] = {
            ...nextResults[idx],
            isCancelled: true,
            published: false,
            cancelledReason: `ביטול שמירה חלקית: ${params.reason}`,
            version: (nextResults[idx].version ?? 1) + 1,
          };
        } else if (delta.before) {
          nextResults[idx] = {
            ...delta.before,
            version: (nextResults[idx].version ?? 1) + 1,
          };
        }
      }
      const nextAbortRev = (abortBaseRevs.get(sid) ?? liveSample.resultsRevision ?? 0) + 1;
      syncSampleLabInternalInTx(
        tx,
        sid,
        buildSampleLabInternalPayload({
          sampleId: sid,
          internalId: liveSample.internalId,
          lab: canonicalLab,
          allResults: nextResults,
          history: liveSample.history || [],
          fieldTrials: liveSample.fieldTrials || [],
          isolates: liveSample.isolates || [],
          resultsRevision: nextAbortRev,
          testServerMeta: liveSample.testServerMeta || {},
          lastLockToken: params.lockToken,
          editSource: 'MATRIX',
        }),
        {
          results: buildSamplerVisibleResults(nextResults),
          resultsRevision: nextAbortRev,
        }
      );
      syncPublicMapSampleInTx(tx, sid, {
        ...liveSample,
        results: nextResults,
      });
    }

    tx.update(batchRef, {
      status: 'FAILED',
      isEligibleForRollback: false,
      errorMessage: `שמירה חלקית בוטלה באופן מבוקר: ${params.reason}`,
      serverTimestamp: serverTimestamp(),
    });

    const audId = generateId('aud');
    tx.set(doc(db, 'lab_audit_events', audId), {
      id: audId,
      saveBatchId: params.partialBatchId,
      actionType: 'BATCH_ROLLBACK',
      serverTimestamp: serverTimestamp(),
      actorUid: params.actor.uid,
      actorEmail: params.actor.email.toLowerCase(),
      actorName: params.actor.name || params.actor.email,
      lab: canonicalLab,
      labKey,
      source: 'ROLLBACK',
      reason: params.reason,
      executionStatus: 'SUCCESS',
      description: `שמירה חלקית (${params.partialBatchId}) הוסדרה ובוטלה באופן מבוקר`,
    });
  });
}

// ============================================================================
// AUDIT HISTORY SUBSCRIPTION (Section 20)
// ============================================================================

export function subscribeToLabAuditEvents(options: {
  lab: string | 'ALL';
  isSystemAdmin: boolean;
  maxEvents?: number;
  onUpdate: (events: LabAuditEvent[]) => void;
}): () => void {
  const { lab, isSystemAdmin, maxEvents = 300, onUpdate } = options;
  if (IS_LOCAL_TEST_SANDBOX) {
    onUpdate([]);
    return () => {};
  }

  let q;
  if (lab === 'ALL' && isSystemAdmin) {
    q = query(
      collection(db, 'lab_audit_events'),
      orderBy('serverTimestamp', 'desc'),
      limit(maxEvents)
    );
  } else {
    const labKey = getLabDocKey(lab);
    if (!labKey) {
      onUpdate([]);
      return () => {};
    }
    // Single-field `where` without `orderBy` avoids needing a composite Firestore index!
    q = query(collection(db, 'lab_audit_events'), where('labKey', '==', labKey));
  }

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() } as LabAuditEvent));
      list.sort((a, b) => {
        const msA =
          typeof a.serverTimestamp?.toMillis === 'function'
            ? a.serverTimestamp.toMillis()
            : a.serverTimestamp?.seconds
            ? a.serverTimestamp.seconds * 1000
            : 0;
        const msB =
          typeof b.serverTimestamp?.toMillis === 'function'
            ? b.serverTimestamp.toMillis()
            : b.serverTimestamp?.seconds
            ? b.serverTimestamp.seconds * 1000
            : 0;
        return msB - msA;
      });
      onUpdate(list.slice(0, maxEvents));
    },
    (err) => {
      console.error('Error subscribing to lab_audit_events:', err);
    }
  );
}
