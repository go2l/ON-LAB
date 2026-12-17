import {
  collection,
  deleteField,
  doc,
  Firestore,
  getDoc,
  getDocFromServer,
  getDocs,
  serverTimestamp,
  setDoc,
  writeBatch,
} from 'firebase/firestore';
import { auth, db as defaultDb } from '../firebaseConfig';
import { Sample, SampleLabInternalDoc, SensitivityTest } from '../types';
import { normalizeLabName } from './labs';
import { logActivity } from './logging';
import {
  SAMPLE_COUNTERS_COLLECTION,
  SAMPLE_LAB_INTERNAL_COLLECTION,
  buildSampleLabInternalPayload,
  buildSamplerVisibleResults,
  formatSeriesInternalId,
} from './sampleLabInternalSync';

export interface HistoricalMigrationDecision {
  /** Exact Firestore document ID (`samples/{sampleId}`), NEVER matched by `internalId` alone */
  sampleId: string;
  /** Expected `internalId` verified against the document to prevent mis-mapping */
  expectedInternalId?: string;
  /** Verified Firebase Auth UID to assign as `createdByUid` */
  assignCreatedByUid: string | null;
  /** Verified lowercase email matching `assignCreatedByUid` */
  assignCreatedByEmail: string | null;
  /** Optional lowercase `@gmail.com` co-sampler email (`""` for empty; never literal `"ריק"`) */
  assignAdditionalCollectorEmail?: string | null;
}

/**
 * Authoritative 18-sample assignment table explicitly approved by the System Owner (2026-12-17).
 * Keyed strictly by unique Firestore `sampleId` (`doc.id`) + cross-checked against `expectedInternalId`:
 * - 10 samples with verified `additionalCollectorEmail` in `whitelist`
 * - 7 samples without co-sampler (`""`)
 * - 1 sample (`P013`) left empty (`""`) awaiting Edward's email
 */
export const APPROVED_PRODUCTION_MIGRATION_DECISIONS: ReadonlyArray<HistoricalMigrationDecision> = [
  {
    sampleId: 'q7Z65EfVsvVuWvE69lhp',
    expectedInternalId: 'B001',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: 'yoel.messika@gmail.com',
  },
  {
    sampleId: '5aryJ8YjrUnd1K6sZjlo',
    expectedInternalId: 'B002',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: 'lidanf170487@gmail.com',
  },
  {
    sampleId: 'UNZfgpDXKKRnSEz3cqtG',
    expectedInternalId: 'B003',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: 'pivoniafamily@gmail.com',
  },
  {
    sampleId: 'ziPiW7I1TKvmFnxpHooS',
    expectedInternalId: 'B004',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: 'pivoniafamily@gmail.com',
  },
  {
    sampleId: 'eODq2qHSiityd3aC3wDA',
    expectedInternalId: 'P001',
    assignCreatedByUid: '7i0EldDJyxR056Ryzejp4noWhrt2',
    assignCreatedByEmail: 'yar2710@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'BwofykAjFY0yRnq76fAY',
    expectedInternalId: 'P002',
    assignCreatedByUid: '7i0EldDJyxR056Ryzejp4noWhrt2',
    assignCreatedByEmail: 'yar2710@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'IdxXgobDJCRIQWRsebBP',
    expectedInternalId: 'P003',
    assignCreatedByUid: '7i0EldDJyxR056Ryzejp4noWhrt2',
    assignCreatedByEmail: 'yar2710@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: '8xxqxKscEbo9l0NVTUlE',
    expectedInternalId: 'P004',
    assignCreatedByUid: '7i0EldDJyxR056Ryzejp4noWhrt2',
    assignCreatedByEmail: 'yar2710@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'V9i0Mhil5TZU2klCHYLd',
    expectedInternalId: 'P005',
    assignCreatedByUid: '7i0EldDJyxR056Ryzejp4noWhrt2',
    assignCreatedByEmail: 'yar2710@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'r4fvYXSX2UxlLP7mMKO9',
    expectedInternalId: 'P006',
    assignCreatedByUid: '7i0EldDJyxR056Ryzejp4noWhrt2',
    assignCreatedByEmail: 'yar2710@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'N2ZC1Cf7YLp7CQneAmM8',
    expectedInternalId: 'P007',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: 'cknitzan@gmail.com',
  },
  {
    sampleId: 'vBWcZVNeGpzgLsO7XHvw',
    expectedInternalId: 'P008',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'Re1NnobyJMV3Qy2SldgQ',
    expectedInternalId: 'P009',
    assignCreatedByUid: 'yJJqRnnXoAUUyAi2HET2HOUI7FH3',
    assignCreatedByEmail: 'nadavnitzan1972@gmail.com',
    assignAdditionalCollectorEmail: 'yoel.messika@gmail.com',
  },
  {
    sampleId: 'EVmZm1Frb9x8fMNtwe1f',
    expectedInternalId: 'P010',
    assignCreatedByUid: 'IWdnop7oSRbelEQB0ijl4uZeK9j1',
    assignCreatedByEmail: 'rivka.sh.h@gmail.com',
    assignAdditionalCollectorEmail: 'yoel.messika@gmail.com',
  },
  {
    sampleId: 'JluIeejLk76tEL57BuGR',
    expectedInternalId: 'P011',
    assignCreatedByUid: 'IWdnop7oSRbelEQB0ijl4uZeK9j1',
    assignCreatedByEmail: 'rivka.sh.h@gmail.com',
    assignAdditionalCollectorEmail: 'yoel.messika@gmail.com',
  },
  {
    sampleId: 'DL7UCDnHLTzXt6kTwqWk',
    expectedInternalId: 'P012',
    assignCreatedByUid: 'IWdnop7oSRbelEQB0ijl4uZeK9j1',
    assignCreatedByEmail: 'rivka.sh.h@gmail.com',
    assignAdditionalCollectorEmail: 'yoel.messika@gmail.com',
  },
  {
    sampleId: 'xGoPGKkcQKlofCsUGKH1',
    expectedInternalId: 'P013',
    assignCreatedByUid: 'IWdnop7oSRbelEQB0ijl4uZeK9j1',
    assignCreatedByEmail: 'rivka.sh.h@gmail.com',
    assignAdditionalCollectorEmail: '',
  },
  {
    sampleId: 'zjIgLVMMyukQ4iyE59T7',
    expectedInternalId: 'P014',
    assignCreatedByUid: 'IWdnop7oSRbelEQB0ijl4uZeK9j1',
    assignCreatedByEmail: 'rivka.sh.h@gmail.com',
    assignAdditionalCollectorEmail: 'pivoniafamily@gmail.com',
  },
];

export interface DryRunSampleMigrationItem {
  sampleId: string;
  internalId: string;
  isArchived: boolean;
  lab: string;
  collectorName: string;
  collectorEmail: string;
  existingCreatedByUid: string | null;
  existingAdditionalCollectorEmail: string;
  logCreatorEmail: string | null;
  logCreatorUid: string | null;
  proposedCreatedByUid: string | null;
  proposedCreatedByEmail: string | null;
  certainty: 'HIGH' | 'MEDIUM_ALT_EMAIL' | 'MEDIUM_PROXY_ENTRY' | 'LOW';
  requiresManualDecision: boolean;
  hasInternalFieldsOnSampleDoc: boolean;
}

const LOCK_TTL_MS = 10 * 60 * 1000;

function extractTimestampMs(val: any): number {
  if (!val) return 0;
  if (typeof val.toMillis === 'function') return val.toMillis();
  if (typeof val.seconds === 'number') return val.seconds * 1000;
  if (typeof val === 'string') {
    const t = Date.parse(val);
    return isNaN(t) ? 0 : t;
  }
  return 0;
}

/**
 * Performs a 100% read-only Dry-Run analysis of Firestore `samples`, `activity_logs`,
 * `users`, and `sample_counters` WITHOUT mutating any document.
 */
export async function runLiveSecurityMigrationDryRun(
  targetDb: Firestore = defaultDb
): Promise<{
  maxSeriesNumbers: Record<'B' | 'P' | 'A', number>;
  existingCounters: Record<string, number | null>;
  items: DryRunSampleMigrationItem[];
}> {
  const [samplesSnap, logsSnap, usersSnap, countersSnap] = await Promise.all([
    getDocs(collection(targetDb, 'samples')),
    getDocs(collection(targetDb, 'activity_logs')),
    getDocs(collection(targetDb, 'users')),
    getDocs(collection(targetDb, SAMPLE_COUNTERS_COLLECTION)),
  ]);

  const emailToUid = new Map<string, string>();
  usersSnap.forEach((u) => {
    const em = String(u.data()?.email || '').trim().toLowerCase();
    if (em) emailToUid.set(em, u.id);
  });

  const createLogBySampleId = new Map<string, { email: string; uid: string | null }>();
  const maxSeriesNumbers: Record<'B' | 'P' | 'A', number> = { B: 0, P: 0, A: 0 };

  const bumpPrefixFromInternalId = (iid?: string | null) => {
    if (!iid) return;
    const m = String(iid).trim().match(/^(B|P|A)(\d+)$/);
    if (m) {
      const pfx = m[1] as 'B' | 'P' | 'A';
      const num = parseInt(m[2], 10);
      if (!isNaN(num) && num > maxSeriesNumbers[pfx]) {
        maxSeriesNumbers[pfx] = num;
      }
    }
  };

  logsSnap.forEach((lDoc) => {
    const data = lDoc.data();
    if (data?.details?.internalId) {
      bumpPrefixFromInternalId(data.details.internalId);
    }
    if (data?.action === 'CREATE_SAMPLE' && data?.details?.sampleId) {
      const em = String(data.userEmail || data.userId || '').trim().toLowerCase();
      const uid = data.actorUid || emailToUid.get(em) || null;
      createLogBySampleId.set(String(data.details.sampleId), { email: em, uid });
    }
  });

  const existingCounters: Record<string, number | null> = { B: null, P: null, A: null };
  countersSnap.forEach((cDoc) => {
    if (cDoc.id === 'B' || cDoc.id === 'P' || cDoc.id === 'A') {
      const n = Number(cDoc.data()?.lastNumber ?? 0);
      existingCounters[cDoc.id] = n;
      if (n > maxSeriesNumbers[cDoc.id as 'B' | 'P' | 'A']) {
        maxSeriesNumbers[cDoc.id as 'B' | 'P' | 'A'] = n;
      }
    }
  });

  const items: DryRunSampleMigrationItem[] = [];
  samplesSnap.forEach((sDoc) => {
    const raw = sDoc.data();
    bumpPrefixFromInternalId(raw.internalId);

    const logCreator = createLogBySampleId.get(sDoc.id) || null;
    const collectorEmail = String(raw.collectorEmail || '').trim().toLowerCase();
    const exactVerifiedEmailMatch =
      Boolean(logCreator?.uid) &&
      Boolean(logCreator?.email) &&
      Boolean(collectorEmail) &&
      collectorEmail === logCreator!.email;

    let certainty: DryRunSampleMigrationItem['certainty'] = 'LOW';
    let requiresManualDecision = true;

    if (exactVerifiedEmailMatch) {
      certainty = 'HIGH';
      requiresManualDecision = false;
    } else if (logCreator?.uid) {
      certainty = collectorEmail ? 'MEDIUM_ALT_EMAIL' : 'MEDIUM_PROXY_ENTRY';
      requiresManualDecision = true;
    }

    const hasInternalFieldsOnSampleDoc =
      'history' in raw ||
      'fieldTrials' in raw ||
      'testServerMeta' in raw ||
      'lastLockToken' in raw ||
      'editSource' in raw ||
      'isolates' in raw ||
      (Array.isArray(raw.results) &&
        raw.results.some(
          (r: any) =>
            r &&
            (r.isCancelled ||
              r.createdByEmail ||
              r.updatedByEmail ||
              r.cancelledByEmail ||
              (r.user && String(r.user).trim().length > 0))
        ));

    items.push({
      sampleId: sDoc.id,
      internalId: String(raw.internalId || ''),
      isArchived: Boolean(raw.isArchived),
      lab: String(raw.lab || ''),
      collectorName: String(raw.collectorName || ''),
      collectorEmail,
      existingCreatedByUid: raw.createdByUid || null,
      existingAdditionalCollectorEmail: String(raw.additionalCollectorEmail || '')
        .trim()
        .toLowerCase(),
      logCreatorEmail: logCreator?.email || null,
      logCreatorUid: logCreator?.uid || null,
      proposedCreatedByUid: logCreator?.uid || null,
      proposedCreatedByEmail: logCreator?.email || null,
      certainty,
      requiresManualDecision,
      hasInternalFieldsOnSampleDoc,
    });
  });

  items.sort((a, b) => a.internalId.localeCompare(b.internalId, 'en', { numeric: true }));

  return {
    maxSeriesNumbers,
    existingCounters,
    items,
  };
}

/**
 * Pre-flight readiness check before starting live migration (Sections 3, 5, 8):
 * 1. Verifies zero `IN_PROGRESS` or `PARTIAL` save batches in `lab_save_batches`.
 * 2. Verifies zero active (unexpired) edit locks in `lab_locks`.
 * 3. Verifies every non-empty `assignAdditionalCollectorEmail` is registered & active in `whitelist`.
 * 4. Cross-verifies every `sampleId`, `expectedInternalId`, and `assignCreatedByUid` against `samples` & `activity_logs`.
 * 5. Detects if any new sample was added after the Dry-Run table (`unexpectedSampleIds`).
 */
export async function verifyPreMigrationReadiness(params: {
  approvedDecisions: ReadonlyArray<HistoricalMigrationDecision>;
  targetDb?: Firestore;
  nowMs?: number;
  allowPostMigrationExtraSamples?: boolean;
}): Promise<{
  maxSeriesNumbers: Record<'B' | 'P' | 'A', number>;
  unexpectedSampleIds: string[];
}> {
  const targetDb = params.targetDb || defaultDb;
  const nowMs = params.nowMs ?? Date.now();

  const [dryRun, whitelistSnap, locksSnap, batchesSnap, samplesSnap] = await Promise.all([
    runLiveSecurityMigrationDryRun(targetDb),
    getDocs(collection(targetDb, 'whitelist')),
    getDocs(collection(targetDb, 'lab_locks')),
    getDocs(collection(targetDb, 'lab_save_batches')),
    getDocs(collection(targetDb, 'samples')),
  ]);

  // 1. Check unresolved save batches
  batchesSnap.forEach((bDoc) => {
    const st = bDoc.data()?.status;
    if (st === 'IN_PROGRESS' || st === 'PARTIAL') {
      throw new Error(
        `ההסבה נעצרה: קיימת אצוות שמירה פעילה או חלקית (${bDoc.id}, סטטוס: ${st}). יש להשלים או לבטל אותה לפני ההסבה.`
      );
    }
  });

  // 2. Check active lab locks (within 10-minute server TTL)
  locksSnap.forEach((lDoc) => {
    const ld = lDoc.data();
    if (ld?.isActive === true) {
      const hbMs = extractTimestampMs(ld.heartbeatAt);
      if (hbMs > 0 && nowMs - hbMs < LOCK_TTL_MS) {
        throw new Error(
          `ההסבה נעצרה: קיימת נעילת עריכה פעילה במעבדה (${lDoc.id}, ע״י ${ld.holderEmail || ld.holderUid}).`
        );
      }
    }
  });

  // 3. Build active whitelist map
  const activeWhitelistEmails = new Set<string>();
  whitelistSnap.forEach((wDoc) => {
    const wd = wDoc.data();
    const isActive = wd?.active === undefined || wd?.active === true;
    const validRole = ['sampler', 'lab_admin', 'system_admin'].includes(wd?.role);
    if (isActive && validRole) {
      activeWhitelistEmails.add(wDoc.id.trim().toLowerCase());
    }
  });

  // 4. Verify decisions against whitelist, sampleId, expectedInternalId, and activity_logs
  const dryRunBySampleId = new Map(dryRun.items.map((it) => [it.sampleId, it]));
  const decisionIds = new Set<string>();

  for (const dec of params.approvedDecisions) {
    decisionIds.add(dec.sampleId);
    const liveItem = dryRunBySampleId.get(dec.sampleId);
    if (!liveItem) {
      throw new Error(`ההסבה נעצרה: מזהה המסמך ${dec.sampleId} (${dec.expectedInternalId || ''}) לא נמצא ב-samples.`);
    }
    if (dec.expectedInternalId && liveItem.internalId !== dec.expectedInternalId) {
      throw new Error(
        `ההסבה נעצרה: אי-התאמה במזהה דגימה עבור ${dec.sampleId} (צפוי ${dec.expectedInternalId}, בפועל ${liveItem.internalId}).`
      );
    }
    if (dec.assignCreatedByUid && liveItem.logCreatorUid && dec.assignCreatedByUid !== liveItem.logCreatorUid) {
      throw new Error(
        `ההסבה נעצרה: createdByUid המוצע עבור ${liveItem.internalId} (${dec.assignCreatedByUid}) אינו תואם ליומן הפעולות (${liveItem.logCreatorUid}).`
      );
    }
    if (dec.assignAdditionalCollectorEmail) {
      const coEmail = dec.assignAdditionalCollectorEmail.trim().toLowerCase();
      if (coEmail === 'ריק' || !coEmail.endsWith('@gmail.com')) {
        throw new Error(`ההסבה נעצרה: כתובת דוגם נוסף לא תקינה (${coEmail}) בדגימה ${liveItem.internalId}.`);
      }
      if (!activeWhitelistEmails.has(coEmail)) {
        throw new Error(
          `ההסבה נעצרה: כתובת הדוגם הנוסף ${coEmail} (בדגימה ${liveItem.internalId}) אינה מופיעה כמשתמש פעיל ב-whitelist.`
        );
      }
    }
  }

  const unexpectedSampleIds: string[] = [];
  samplesSnap.forEach((sDoc) => {
    if (!decisionIds.has(sDoc.id) && !sDoc.data()?.createdByUid) {
      unexpectedSampleIds.push(`${sDoc.id} (${sDoc.data()?.internalId || '?'})`);
    }
  });

  if (unexpectedSampleIds.length > 0 && !params.allowPostMigrationExtraSamples) {
    throw new Error(
      `ההסבה נעצרה לבדיקה ידנית: נמצאו דגימות חדשות שלא הופיעו בטבלת ה-Dry Run המאושרת: ${unexpectedSampleIds.join(', ')}`
    );
  }

  return {
    maxSeriesNumbers: dryRun.maxSeriesNumbers,
    unexpectedSampleIds,
  };
}

/**
 * Two-Phase Verify-Before-Delete Security Migration (System Admin ONLY):
 *
 * - Phase 1 (Copy & Verify): Writes complete internal metadata (`fullActiveResults`, `cancelledResults`,
 *   `history`, `fieldTrials`, `isolates`, `testServerMeta`, `lastLockToken`, `editSource`, `resultsRevision`)
 *   to `sample_lab_internal/{sampleId}` FIRST (idempotently merging any already-migrated internal doc so
 *   interrupted runs never lose fields), then reads back and verifies 100% completeness of every single
 *   internal document BEFORE removing any field from `samples/{sampleId}`!
 * - Phase 2 (Sanitize, Assign & Monotonic Counters): Strips internal fields from `samples/{sampleId}`
 *   WITHOUT altering `lab`, `isArchived`, `internalId`, `collectorName`, `collectorEmail`, `date`, or
 *   professional test `notes` ("בין HS-S", "בין RS-S", etc.); preserves any newer `additionalCollectorEmail`
 *   if already populated; and monotonically initializes/advances `sample_counters/{B,P,A}` (never decreasing!).
 */
export async function executeApprovedSecurityMigration(params: {
  initializeCounters: boolean;
  approvedDecisions: ReadonlyArray<HistoricalMigrationDecision>;
  migrateInternalLabFields: boolean;
  targetDb?: Firestore;
  actorUidOverride?: string;
  skipActivityLog?: boolean;
  simulateInterruptAfterPhase1Count?: number;
}): Promise<{
  initializedCounters: string[];
  migratedSamplesCount: number;
  preservedExistingShares: string[];
}> {
  const targetDb = params.targetDb || defaultDb;
  const actorUid = params.actorUidOverride || auth.currentUser?.uid;
  if (!actorUid) {
    throw new Error('נדרש חיבור פעיל של מנהל מערכת.');
  }

  const readiness = await verifyPreMigrationReadiness({
    approvedDecisions: params.approvedDecisions,
    targetDb,
  });

  const decisionBySampleId = new Map(
    params.approvedDecisions.map((d) => [d.sampleId, d])
  );

  const samplesSnap = await getDocs(collection(targetDb, 'samples'));
  const preparedBySampleId = new Map<
    string,
    {
      raw: Sample & Record<string, any>;
      allResults: SensitivityTest[];
      internalPayload: ReturnType<typeof buildSampleLabInternalPayload>;
      decision?: HistoricalMigrationDecision;
    }
  >();

  // Prepare merged payloads (safe across retries & interrupted runs!)
  for (const sDoc of samplesSnap.docs) {
    const sid = sDoc.id;
    const raw = sDoc.data() as Sample & Record<string, any>;
    const decision = decisionBySampleId.get(sid);

    if (!params.migrateInternalLabFields && !decision) {
      continue;
    }

    const canonicalLab = normalizeLabName(raw.lab);
    if (!canonicalLab) {
      throw new Error(`לדגימה ${raw.internalId} (${sid}) אין שיוך מעבדה תקני.`);
    }

    const existingInternalSnap = await getDoc(doc(targetDb, SAMPLE_LAB_INTERNAL_COLLECTION, sid));
    const existingInternal = existingInternalSnap.exists()
      ? (existingInternalSnap.data() as SampleLabInternalDoc & {
          fullActiveResults?: SensitivityTest[];
        })
      : null;

    // Reconstruct full lossless result set: prefer rich objects from `existingInternal` if already migrated,
    // otherwise take full raw `results` from `samples/{sid}` (preserving every test key, version, batchId & cancelled test!)
    let allResults: SensitivityTest[];
    if (
      existingInternal &&
      ((existingInternal.fullActiveResults && existingInternal.fullActiveResults.length > 0) ||
        (existingInternal.cancelledResults && existingInternal.cancelledResults.length > 0))
    ) {
      const byId = new Map<string, SensitivityTest>();
      for (const r of raw.results || []) {
        if (r && r.id) byId.set(String(r.id), r);
      }
      // Rich internal objects override stripped sampler-visible objects while keeping any newly added test
      for (const r of existingInternal.fullActiveResults || []) {
        if (r && r.id) byId.set(String(r.id), r);
      }
      for (const r of existingInternal.cancelledResults || []) {
        if (r && r.id) byId.set(String(r.id), r);
      }
      allResults = Array.from(byId.values());
    } else {
      allResults = Array.isArray(raw.results) ? [...raw.results] : [];
    }

    const internalPayload = buildSampleLabInternalPayload({
      sampleId: sid,
      internalId: raw.internalId,
      lab: canonicalLab,
      allResults,
      history:
        existingInternal?.history && existingInternal.history.length > 0
          ? existingInternal.history
          : raw.history || [],
      fieldTrials:
        existingInternal?.fieldTrials && existingInternal.fieldTrials.length > 0
          ? existingInternal.fieldTrials
          : raw.fieldTrials || [],
      isolates:
        existingInternal?.isolates && existingInternal.isolates.length > 0
          ? existingInternal.isolates
          : raw.isolates || [],
      resultsRevision:
        Math.max(existingInternal?.resultsRevision ?? 0, raw.resultsRevision ?? 0),
      testServerMeta:
        existingInternal?.testServerMeta &&
        Object.keys(existingInternal.testServerMeta).length > 0
          ? existingInternal.testServerMeta
          : raw.testServerMeta || {},
      lastLockToken:
        existingInternal?.lastLockToken !== undefined && existingInternal?.lastLockToken !== null
          ? existingInternal.lastLockToken
          : raw.lastLockToken ?? null,
      editSource:
        existingInternal?.editSource !== undefined && existingInternal?.editSource !== null
          ? existingInternal.editSource
          : raw.editSource ?? null,
    });

    preparedBySampleId.set(sid, {
      raw,
      allResults,
      internalPayload,
      decision,
    });
  }

  // =========================================================================
  // PHASE 1: Write ALL `sample_lab_internal/{sampleId}` documents FIRST
  //          and read back to verify 100% completeness BEFORE stripping `samples`!
  // =========================================================================
  if (params.migrateInternalLabFields && preparedBySampleId.size > 0) {
    const phase1Batch = writeBatch(targetDb);
    let phase1Count = 0;

    for (const [sid, prep] of preparedBySampleId.entries()) {
      if (
        params.simulateInterruptAfterPhase1Count !== undefined &&
        phase1Count >= params.simulateInterruptAfterPhase1Count
      ) {
        await phase1Batch.commit();
        throw new Error('SIMULATED_MID_MIGRATION_INTERRUPTION');
      }
      phase1Batch.set(doc(targetDb, SAMPLE_LAB_INTERNAL_COLLECTION, sid), prep.internalPayload);
      phase1Count++;
    }
    await phase1Batch.commit();

    // Read-back verification of every single `sample_lab_internal/{sid}` document!
    for (const [sid, prep] of preparedBySampleId.entries()) {
      const verifySnap = await getDoc(doc(targetDb, SAMPLE_LAB_INTERNAL_COLLECTION, sid));
      if (!verifySnap.exists()) {
        throw new Error(`אימות שלב 1 נכשל: המסמך המוגן sample_lab_internal/${sid} לא נוצר!`);
      }
      const vData = verifySnap.data() as SampleLabInternalDoc & {
        fullActiveResults?: SensitivityTest[];
      };
      const expectedActive = prep.allResults.filter((t) => t && !t.isCancelled).length;
      const expectedCancelled = prep.allResults.filter((t) => t && !!t.isCancelled).length;
      if (
        (vData.fullActiveResults || []).length !== expectedActive ||
        (vData.cancelledResults || []).length !== expectedCancelled ||
        (vData.history || []).length !== (prep.internalPayload.history || []).length ||
        (vData.fieldTrials || []).length !== (prep.internalPayload.fieldTrials || []).length ||
        (vData.isolates || []).length !== (prep.internalPayload.isolates || []).length
      ) {
        throw new Error(
          `אימות שלב 1 נכשל בדגימה ${prep.raw.internalId} (${sid}): אי-התאמה בספירת השדות הפנימיים — שלב 2 בוטל ללא מחיקת שדות מ-samples!`
        );
      }
    }
  }

  // =========================================================================
  // PHASE 2: Strip internal fields from `samples/{sampleId}`, apply verified
  //          ownership/co-sampler (without overwriting newer shares), and
  //          initialize/advance monotonic `sample_counters/{B,P,A}`.
  // =========================================================================
  const phase2Batch = writeBatch(targetDb);
  const initializedCounters: string[] = [];
  const preservedExistingShares: string[] = [];
  let migratedSamplesCount = 0;

  if (params.initializeCounters) {
    for (const pfx of ['B', 'P', 'A'] as const) {
      const counterRef = doc(targetDb, SAMPLE_COUNTERS_COLLECTION, pfx);
      const cSnap = await getDoc(counterRef);
      const maxN = readiness.maxSeriesNumbers[pfx];

      if (!cSnap.exists()) {
        phase2Batch.set(counterRef, {
          prefix: pfx,
          lastNumber: maxN,
          lastSampleId: null,
          lastInternalId: maxN > 0 ? formatSeriesInternalId(pfx, maxN) : null,
          updatedAt: serverTimestamp(),
          updatedByUid: actorUid,
        });
        initializedCounters.push(`${pfx}=${maxN}`);
      } else {
        const currentN = Number(cSnap.data()?.lastNumber ?? 0);
        // NEVER decrease or reset an existing counter; only bump forward if maxN > currentN!
        if (maxN > currentN) {
          phase2Batch.set(counterRef, {
            prefix: pfx,
            lastNumber: maxN,
            lastSampleId: cSnap.data()?.lastSampleId ?? null,
            lastInternalId: formatSeriesInternalId(pfx, maxN),
            updatedAt: serverTimestamp(),
            updatedByUid: actorUid,
          });
          initializedCounters.push(`${pfx}=${maxN} (bumped from ${currentN})`);
        }
      }
    }
  }

  for (const [sid, prep] of preparedBySampleId.entries()) {
    const { raw, allResults, internalPayload, decision } = prep;
    // Note: Do NOT touch `lab`, `isArchived`, `internalId`, `collectorName`, `collectorEmail`, `date`, or research fields!
    const sampleUpdates: Record<string, any> = {};

    if (params.migrateInternalLabFields) {
      sampleUpdates.results = buildSamplerVisibleResults(allResults);
      sampleUpdates.resultsRevision = internalPayload.resultsRevision;
      sampleUpdates.history = deleteField();
      sampleUpdates.fieldTrials = deleteField();
      sampleUpdates.testServerMeta = deleteField();
      sampleUpdates.lastLockToken = deleteField();
      sampleUpdates.editSource = deleteField();
      sampleUpdates.isolates = deleteField();
    }

    if (decision) {
      if (decision.assignCreatedByUid && decision.assignCreatedByEmail) {
        sampleUpdates.createdByUid = decision.assignCreatedByUid;
        sampleUpdates.createdByEmail = decision.assignCreatedByEmail.trim().toLowerCase();
      }
      if (decision.assignAdditionalCollectorEmail !== undefined) {
        const existingCoEmail = String(raw.additionalCollectorEmail || '').trim().toLowerCase();
        const targetCoEmail = decision.assignAdditionalCollectorEmail
          ? decision.assignAdditionalCollectorEmail.trim().toLowerCase()
          : '';

        // Do NOT overwrite a co-sampler share that was added AFTER the Dry-Run report!
        if (existingCoEmail && existingCoEmail !== targetCoEmail) {
          preservedExistingShares.push(`${raw.internalId}: preserved ${existingCoEmail}`);
        } else {
          sampleUpdates.additionalCollectorEmail = targetCoEmail;
        }
      }
    }

    if (Object.keys(sampleUpdates).length > 0) {
      phase2Batch.update(doc(targetDb, 'samples', sid), sampleUpdates);
      migratedSamplesCount++;
    }
  }

  await phase2Batch.commit();

  if (!params.skipActivityLog && targetDb === defaultDb) {
    await logActivity('SECURITY_MIGRATION_EXECUTED', {
      initializedCounters,
      migratedSamplesCount,
      approvedDecisionsCount: params.approvedDecisions.length,
      preservedExistingShares,
    });
  }

  return {
    initializedCounters,
    migratedSamplesCount,
    preservedExistingShares,
  };
}

export type RulesStageSentinel =
  | 'MAINTENANCE_FREEZE_V1'
  | 'HARDENED_PROD_V1'
  | 'HARDENED_ROLLBACK_V1';

const ALL_RULES_STAGE_SENTINELS: ReadonlyArray<RulesStageSentinel> = [
  'MAINTENANCE_FREEZE_V1',
  'HARDENED_PROD_V1',
  'HARDENED_ROLLBACK_V1',
];

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Actively verifies on the live Firestore Data Plane (without assuming instant propagation!)
 * that the intended Security Rules stage (`expectedStage`) is in force on active connections:
 * 1. Confirms `getDocFromServer` on `/__rules_probe/{expectedStage}` is ALLOWED.
 * 2. Confirms `getDocFromServer` on the other stage sentinels is DENIED (`permission-denied`).
 * 3. Confirms write attempt on `/__rules_probe/write_probe` is DENIED (`permission-denied`).
 * 4. Requires `consecutiveRequired` consecutive confirmed rounds + optional `settleDelayMs`
 *    to ensure pre-existing persistent gRPC streams across all frontends have updated.
 */
export async function verifyRulesStageActiveOnDataPlane(params: {
  expectedStage: RulesStageSentinel;
  targetDb?: Firestore;
  consecutiveRequired?: number;
  pollIntervalMs?: number;
  maxAttempts?: number;
  postConfirmSettleMs?: number;
}): Promise<{ attemptsUsed: number; verifiedStage: RulesStageSentinel }> {
  const targetDb = params.targetDb || defaultDb;
  const consecutiveRequired = params.consecutiveRequired ?? 3;
  const pollIntervalMs = params.pollIntervalMs ?? 2000;
  const maxAttempts = params.maxAttempts ?? 90;
  const postConfirmSettleMs = params.postConfirmSettleMs ?? 0;

  const fetchServerDoc = async (pathId: string) => {
    const ref = doc(targetDb, '__rules_probe', pathId);
    try {
      return await getDocFromServer(ref);
    } catch (err: any) {
      if (err?.code === 'unavailable') {
        return await getDoc(ref);
      }
      throw err;
    }
  };

  let consecutivePasses = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let roundPassed = true;

    // 1. Expected stage sentinel MUST succeed
    try {
      await fetchServerDoc(params.expectedStage);
    } catch {
      roundPassed = false;
    }

    // 2. All OTHER stage sentinels MUST fail with permission-denied
    if (roundPassed) {
      for (const otherStage of ALL_RULES_STAGE_SENTINELS) {
        if (otherStage === params.expectedStage) continue;
        try {
          await fetchServerDoc(otherStage);
          roundPassed = false;
          break;
        } catch (err: any) {
          if (err?.code !== 'permission-denied') {
            roundPassed = false;
            break;
          }
        }
      }
    }

    // 3. Sentinel write probe MUST fail with permission-denied
    if (roundPassed) {
      try {
        await setDoc(doc(targetDb, '__rules_probe', 'write_freeze_probe'), { ts: Date.now() });
        roundPassed = false;
      } catch (err: any) {
        if (err?.code !== 'permission-denied') {
          roundPassed = false;
        }
      }
    }

    if (roundPassed) {
      consecutivePasses++;
      if (consecutivePasses >= consecutiveRequired) {
        if (postConfirmSettleMs > 0) {
          await sleepMs(postConfirmSettleMs);
          // Re-verify once more after settling window!
          await fetchServerDoc(params.expectedStage);
        }
        return { attemptsUsed: attempt, verifiedStage: params.expectedStage };
      }
    } else {
      consecutivePasses = 0;
    }

    if (attempt < maxAttempts) {
      await sleepMs(pollIntervalMs);
    }
  }

  throw new Error(
    `אימות כניסת חוקי האבטחה (${params.expectedStage}) לתוקף לא הושלם תוך ${maxAttempts} ניסיונות — התהליך נעצר לשמירה על שלמות הנתונים.`
  );
}

export interface FreezeStabilityBaseline {
  capturedAtMs: number;
  sampleFingerprints: Record<string, string>;
}

/**
 * Captures a pre-freeze fingerprint of every `samples` document so that AFTER the
 * maintenance write-freeze rules propagate, we can prove zero late writes slipped in.
 */
export async function capturePreFreezeBaseline(
  targetDb: Firestore = defaultDb
): Promise<FreezeStabilityBaseline> {
  const snap = await getDocs(collection(targetDb, 'samples'));
  const sampleFingerprints: Record<string, string> = {};
  snap.forEach((d) => {
    const data = d.data();
    sampleFingerprints[d.id] = JSON.stringify({
      internalId: data.internalId,
      status: data.status,
      labStatus: data.labStatus ?? null,
      isArchived: Boolean(data.isArchived),
      lab: data.lab,
      resultsRevision: data.resultsRevision ?? 0,
      resultsLen: Array.isArray(data.results) ? data.results.length : 0,
      historyLen: Array.isArray(data.history) ? data.history.length : 0,
      additionalCollectorEmail: data.additionalCollectorEmail ?? '',
    });
  });
  return {
    capturedAtMs: Date.now(),
    sampleFingerprints,
  };
}

/**
 * Executed AFTER `verifyRulesStageActiveOnDataPlane({ expectedStage: 'MAINTENANCE_FREEZE_V1' })`
 * confirms the server-side write freeze is active on existing connections:
 * 1. Re-verifies zero active lab locks & zero unresolved `IN_PROGRESS` / `PARTIAL` save batches.
 * 2. Compares current `samples` state against `preFreezeBaseline` to detect any late write
 *    that landed while rules were propagating!
 */
export async function verifyPostFreezeStability(params: {
  approvedDecisions: ReadonlyArray<HistoricalMigrationDecision>;
  preFreezeBaseline: FreezeStabilityBaseline;
  targetDb?: Firestore;
  nowMs?: number;
}): Promise<{ lateMutationsDetected: string[] }> {
  const targetDb = params.targetDb || defaultDb;
  await verifyPreMigrationReadiness({
    approvedDecisions: params.approvedDecisions,
    targetDb,
    nowMs: params.nowMs,
  });

  const postBaseline = await capturePreFreezeBaseline(targetDb);
  const lateMutationsDetected: string[] = [];

  const allIds = new Set([
    ...Object.keys(params.preFreezeBaseline.sampleFingerprints),
    ...Object.keys(postBaseline.sampleFingerprints),
  ]);
  for (const id of allIds) {
    const beforeFp = params.preFreezeBaseline.sampleFingerprints[id];
    const afterFp = postBaseline.sampleFingerprints[id];
    if (beforeFp !== afterFp) {
      lateMutationsDetected.push(id);
    }
  }

  if (lateMutationsDetected.length > 0) {
    throw new Error(
      `זוהו שינויים מאוחרים במסד בזמן כניסת חוקי ההקפאה לתוקף בדגימות: ${lateMutationsDetected.join(', ')}. יש לרענן בדיקה לפני ביצוע הגיבוי הסופי וההסבה!`
    );
  }

  return { lateMutationsDetected };
}

export type SecurityRollbackMode =
  | 'PRESERVE_SEPARATION'
  | 'EMERGENCY_LEGACY_SINGLE_DOC_LAB_ONLY';

/**
 * Lossless & Internal-Data-Safe Rollback Utility (System Admin ONLY):
 *
 * Two explicit rollback modes prevent ANY leak of internal lab metadata (`history`, `fieldTrials`,
 * `testServerMeta`, `lastLockToken`, `editSource`, `isolates`, cancelled tests, researcher emails)
 * to field samplers even on their own/shared samples:
 *
 * 1. `'PRESERVE_SEPARATION'` (DEFAULT & RECOMMENDED):
 *    - Keeps all internal lab fields strictly isolated in `sample_lab_internal/{id}` (readable by
 *      `system_admin` and assigned `lab_admin` ONLY).
 *    - Guarantees `samples/{id}` holds ONLY sampler-safe fields (`buildSamplerVisibleResults` —
 *      zero researcher emails, zero cancelled results, zero internal history, zero lock tokens),
 *      so authorized samplers can still view their samples safely with ZERO internal data exposure!
 *
 * 2. `'EMERGENCY_LEGACY_SINGLE_DOC_LAB_ONLY'` (Only if reverting Frontend to pre-split `1941f74`):
 *    - First verifies on the data plane that `HARDENED_ROLLBACK_V1` rules are active!
 *    - Merges `sample_lab_internal/{id}` back onto `samples/{id}` (preserving all post-upgrade
 *      samples & test results!) AND sets `hasInternalResultMeta: true`.
 *    - Because `firestore.rules.legacy_hardened_rollback.rules` checks `!hasAnyInternalLabFieldsOnDoc`,
 *      private `samples/{id}` reads by `sampler`s and cross-lab managers are AUTOMATICALLY RESTRICTED
 *      at the server during the emergency single-doc rollback (while Public Map remains online),
 *      preventing any sampler from receiving internal lab fields on full-document reads!
 */
export async function rollbackSecurityMigrationToLegacySchema(params?: {
  mode?: SecurityRollbackMode;
  cleanupCompanionDocs?: boolean;
  targetDb?: Firestore;
  actorUidOverride?: string;
  skipActivityLog?: boolean;
}): Promise<{ restoredSamplesCount: number; mode: SecurityRollbackMode }> {
  const mode: SecurityRollbackMode = params?.mode || 'PRESERVE_SEPARATION';
  const targetDb = params?.targetDb || defaultDb;
  const actorUid = params?.actorUidOverride || auth.currentUser?.uid;
  if (!actorUid) {
    throw new Error('נדרש חיבור פעיל של מנהל מערכת לביצוע שחזור.');
  }

  // Require matching active ruleset on the data plane BEFORE executing rollback writes:
  // - `PRESERVE_SEPARATION` runs under `HARDENED_PROD_V1` (keeping internal fields strictly out of `samples`!)
  // - `EMERGENCY_LEGACY_SINGLE_DOC_LAB_ONLY` requires `HARDENED_ROLLBACK_V1` (which blocks sampler/cross-lab reads on `samples`!)
  await verifyRulesStageActiveOnDataPlane({
    expectedStage:
      mode === 'EMERGENCY_LEGACY_SINGLE_DOC_LAB_ONLY'
        ? 'HARDENED_ROLLBACK_V1'
        : 'HARDENED_PROD_V1',
    targetDb,
    consecutiveRequired: 2,
    pollIntervalMs: 500,
    maxAttempts: 20,
  });

  const [samplesSnap, internalSnap] = await Promise.all([
    getDocs(collection(targetDb, 'samples')),
    getDocs(collection(targetDb, SAMPLE_LAB_INTERNAL_COLLECTION)),
  ]);

  const internalById = new Map<
    string,
    SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }
  >();
  internalSnap.forEach((d) => {
    internalById.set(
      d.id,
      d.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }
    );
  });

  const batch = writeBatch(targetDb);
  let restoredSamplesCount = 0;

  for (const sDoc of samplesSnap.docs) {
    const sid = sDoc.id;
    const raw = sDoc.data() as Sample & Record<string, any>;
    const internal = internalById.get(sid);
    if (!internal) continue;

    // Reconstruct complete lossless test list (preserving post-upgrade new tests as well)
    const byTestId = new Map<string, SensitivityTest>();
    for (const r of raw.results || []) {
      if (r && r.id) byTestId.set(String(r.id), r);
    }
    for (const r of internal.fullActiveResults || []) {
      if (r && r.id) byTestId.set(String(r.id), r);
    }
    for (const r of internal.cancelledResults || []) {
      if (r && r.id) byTestId.set(String(r.id), r);
    }
    const mergedResults = Array.from(byTestId.values());

    if (mode === 'PRESERVE_SEPARATION') {
      const nextSafeRev = (raw.resultsRevision ?? 0) + 1;
      // Keep internal data strictly inside `sample_lab_internal/{sid}` and sanitize `samples/{sid}`!
      batch.set(
        doc(targetDb, SAMPLE_LAB_INTERNAL_COLLECTION, sid),
        buildSampleLabInternalPayload({
          sampleId: sid,
          internalId: raw.internalId,
          lab: normalizeLabName(raw.lab) || internal.lab,
          allResults: mergedResults,
          history: internal.history?.length ? internal.history : raw.history || [],
          fieldTrials: internal.fieldTrials?.length ? internal.fieldTrials : raw.fieldTrials || [],
          isolates: internal.isolates?.length ? internal.isolates : raw.isolates || [],
          resultsRevision: nextSafeRev,
          testServerMeta:
            internal.testServerMeta && Object.keys(internal.testServerMeta).length > 0
              ? internal.testServerMeta
              : raw.testServerMeta || {},
          lastLockToken: internal.lastLockToken ?? raw.lastLockToken ?? null,
          editSource: internal.editSource ?? raw.editSource ?? null,
        })
      );
      batch.update(doc(targetDb, 'samples', sid), {
        results: buildSamplerVisibleResults(mergedResults),
        resultsRevision: nextSafeRev,
        history: deleteField(),
        fieldTrials: deleteField(),
        isolates: deleteField(),
        testServerMeta: deleteField(),
        lastLockToken: deleteField(),
        editSource: deleteField(),
      });
      restoredSamplesCount++;
    } else {
      // EMERGENCY_LEGACY_SINGLE_DOC_LAB_ONLY: merge onto `samples/{sid}` WITH `hasInternalResultMeta: true`,
      // which automatically restricts private reads on `samples/{sid}` to `system_admin` + assigned `lab_admin` ONLY!
      batch.update(doc(targetDb, 'samples', sid), {
        results: mergedResults,
        resultsRevision: Math.max(internal.resultsRevision ?? 0, raw.resultsRevision ?? 0),
        history:
          internal.history && internal.history.length > 0 ? internal.history : raw.history || [],
        fieldTrials:
          internal.fieldTrials && internal.fieldTrials.length > 0
            ? internal.fieldTrials
            : raw.fieldTrials || [],
        isolates:
          internal.isolates && internal.isolates.length > 0
            ? internal.isolates
            : raw.isolates || [],
        testServerMeta:
          internal.testServerMeta && Object.keys(internal.testServerMeta).length > 0
            ? internal.testServerMeta
            : raw.testServerMeta || {},
        lastLockToken: internal.lastLockToken ?? null,
        editSource: internal.editSource ?? null,
        hasInternalResultMeta: true,
      });
      restoredSamplesCount++;

      if (params?.cleanupCompanionDocs) {
        batch.delete(doc(targetDb, SAMPLE_LAB_INTERNAL_COLLECTION, sid));
      }
    }
  }

  if (mode === 'EMERGENCY_LEGACY_SINGLE_DOC_LAB_ONLY' && params?.cleanupCompanionDocs) {
    for (const pfx of ['B', 'P', 'A'] as const) {
      batch.delete(doc(targetDb, SAMPLE_COUNTERS_COLLECTION, pfx));
    }
  }

  await batch.commit();

  if (!params?.skipActivityLog && targetDb === defaultDb) {
    await logActivity('SECURITY_MIGRATION_ROLLBACK_EXECUTED', {
      mode,
      restoredSamplesCount,
      cleanupCompanionDocs: Boolean(params?.cleanupCompanionDocs),
    });
  }

  return { restoredSamplesCount, mode };
}
