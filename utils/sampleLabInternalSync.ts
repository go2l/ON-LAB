import {
  doc,
  Transaction,
  WriteBatch,
  serverTimestamp,
} from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { IS_EMERGENCY_SINGLE_DOC_MODE } from './emergencyRollbackMode';
import {
  FieldTrialTest,
  Sample,
  SampleEvent,
  SampleIsolate,
  SampleLabInternalDoc,
  SensitivityTest,
  TestServerTimestampMeta,
} from '../types';

export const SAMPLE_LAB_INTERNAL_COLLECTION = 'sample_lab_internal';
export const SAMPLE_COUNTERS_COLLECTION = 'sample_counters';

/**
 * Strips researcher PII and audit fields from active tests before storing them
 * on the sampler-visible `samples/{sampleId}` document, while preserving
 * material, dosage, unit, category, date, published flag, and notes.
 * Full test objects (with researcher emails/UIDs, versions, batch IDs, and cancelled tests)
 * live in `sample_lab_internal/{sampleId}`.
 */
export function buildSamplerVisibleResults(
  allResults?: SensitivityTest[] | null
): SensitivityTest[] {
  if (!allResults || !Array.isArray(allResults)) return [];
  return allResults
    .filter((t) => t && !t.isCancelled)
    .map((t) => ({
      id: String(t.id || ''),
      material: String(t.material || ''),
      dosage: String(t.dosage || ''),
      unit: String(t.unit || 'PPM'),
      category: t.category,
      date: String(t.date || ''),
      user: '',
      notes: t.notes ? String(t.notes) : '',
      published: Boolean(t.published),
      isolateId: t.isolateId ?? null,
      isolateLabel: t.isolateLabel ?? null,
      roundId: t.roundId ?? null,
      replicateNumber: t.replicateNumber ?? null,
    }));
}

/**
 * Splits a merged full `Sample` into:
 * 1. The clean `samples/{sampleId}` fields (safe for the sample creator / shared co-sampler to read).
 * 2. The protected `sample_lab_internal/{sampleId}` document (readable ONLY by System Admin & assigned Lab Manager).
 */
export function buildSampleLabInternalPayload(params: {
  sampleId: string;
  internalId: string;
  lab: string;
  allResults: SensitivityTest[];
  history: SampleEvent[];
  fieldTrials?: FieldTrialTest[];
  isolates?: SampleIsolate[];
  resultsRevision: number;
  testServerMeta?: Record<string, TestServerTimestampMeta>;
  lastLockToken?: string | null;
  editSource?: 'MATRIX' | 'MANUAL_FORM' | null;
}): SampleLabInternalDoc & { fullActiveResults: SensitivityTest[] } {
  const activeFull = (params.allResults || []).filter((t) => t && !t.isCancelled);
  const cancelled = (params.allResults || []).filter((t) => t && !!t.isCancelled);

  return {
    sampleId: params.sampleId,
    internalId: params.internalId,
    lab: params.lab,
    history: params.history || [],
    fieldTrials: params.fieldTrials || [],
    cancelledResults: cancelled,
    fullActiveResults: activeFull,
    isolates: params.isolates || [],
    resultsRevision: params.resultsRevision ?? 0,
    testServerMeta: params.testServerMeta || {},
    lastLockToken: params.lastLockToken ?? null,
    editSource: params.editSource ?? null,
    updatedAt: serverTimestamp(),
  };
}

/**
 * Merges a base `samples/{sampleId}` document with its optional protected
 * `sample_lab_internal/{sampleId}` companion document in memory for authorized
 * Lab Managers and System Admins, while remaining 100% backward-compatible
 * with legacy un-migrated documents that still carry fields directly on `samples`.
 */
export function mergeSampleWithInternalDoc(
  baseSample: Sample,
  internalDoc?: (SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }) | null
): Sample {
  if (!internalDoc) {
    return baseSample;
  }

  // Merge active results (enriching with researcher audit metadata from internalDoc if present)
  // plus soft-cancelled results from internalDoc so Matrix / Rollback / Audit work seamlessly.
  const baseActive = (baseSample.results || []).filter((t) => !t.isCancelled);
  const fullActiveMap = new Map<string, SensitivityTest>(
    (internalDoc.fullActiveResults || []).map((t) => [t.id, t])
  );

  const enrichedActive: SensitivityTest[] = baseActive.map((bt) => {
    const rich = fullActiveMap.get(String(bt.id));
    return rich ? { ...rich } : bt;
  });

  // If internalDoc has cancelledResults, append them (avoiding duplicates)
  const seenIds = new Set(enrichedActive.map((t) => t.id));
  const cancelledList = (internalDoc.cancelledResults || []).filter((ct) => {
    if (!ct || seenIds.has(ct.id)) return false;
    seenIds.add(ct.id);
    return true;
  });

  const legacyCancelled = (baseSample.results || []).filter(
    (ct) => ct.isCancelled && !seenIds.has(ct.id)
  );

  return {
    ...baseSample,
    results: [...enrichedActive, ...cancelledList, ...legacyCancelled],
    history:
      internalDoc.history && internalDoc.history.length > 0
        ? internalDoc.history
        : baseSample.history || [],
    fieldTrials:
      internalDoc.fieldTrials !== undefined
        ? internalDoc.fieldTrials
        : baseSample.fieldTrials || [],
    isolates:
      internalDoc.isolates !== undefined
        ? internalDoc.isolates
        : baseSample.isolates || [],
    resultsRevision:
      typeof internalDoc.resultsRevision === 'number'
        ? internalDoc.resultsRevision
        : baseSample.resultsRevision ?? 0,
    testServerMeta:
      internalDoc.testServerMeta && Object.keys(internalDoc.testServerMeta).length > 0
        ? internalDoc.testServerMeta
        : baseSample.testServerMeta || {},
    lastLockToken:
      internalDoc.lastLockToken !== undefined
        ? internalDoc.lastLockToken
        : baseSample.lastLockToken ?? null,
    editSource:
      internalDoc.editSource !== undefined
        ? internalDoc.editSource
        : baseSample.editSource ?? null,
  };
}

/**
 * Formats an allocated series counter (`B` + `6` -> `B006`, `P` + `120` -> `P120`, `P` + `1005` -> `P1005`)
 * matching Firestore Security Rules string formatting 1-to-1.
 */
export function formatSeriesInternalId(prefix: 'B' | 'P' | 'A', num: number): string {
  if (num < 10) return `${prefix}00${num}`;
  if (num < 100) return `${prefix}0${num}`;
  return `${prefix}${num}`;
}

export function resolveSeriesPrefixForPathogen(pathogen?: string | null): 'B' | 'P' | 'A' {
  const p = String(pathogen || '');
  if (p.includes('Podosphaera')) return 'P';
  if (p.includes('Alternaria')) return 'A';
  return 'B';
}

export function syncSampleLabInternalInBatch(
  batch: WriteBatch,
  sampleId: string,
  payload: (SampleLabInternalDoc & { fullActiveResults: SensitivityTest[] }) | null,
  baseSampleUpdates?: Record<string, any>,
  options?: { isCreate?: boolean }
): void {
  const sampleRef = doc(db, 'samples', sampleId);
  if (IS_EMERGENCY_SINGLE_DOC_MODE) {
    if (!payload) {
      if (baseSampleUpdates && Object.keys(baseSampleUpdates).length > 0) {
        if (options?.isCreate) {
          batch.set(sampleRef, baseSampleUpdates);
        } else {
          batch.update(sampleRef, baseSampleUpdates);
        }
      }
      return;
    }
    const mergedInternalFields = {
      results: [...(payload.fullActiveResults || []), ...(payload.cancelledResults || [])],
      history: payload.history || [],
      fieldTrials: payload.fieldTrials || [],
      isolates: payload.isolates || [],
      resultsRevision: payload.resultsRevision ?? 0,
      testServerMeta: payload.testServerMeta || {},
      lastLockToken: payload.lastLockToken ?? null,
      editSource: payload.editSource ?? null,
    };
    const combined = baseSampleUpdates
      ? { ...baseSampleUpdates, ...mergedInternalFields }
      : mergedInternalFields;
    if (options?.isCreate) {
      batch.set(sampleRef, combined);
    } else {
      batch.update(sampleRef, combined);
    }
    return;
  }

  if (baseSampleUpdates) {
    if (options?.isCreate) {
      batch.set(sampleRef, baseSampleUpdates);
    } else if (Object.keys(baseSampleUpdates).length > 0) {
      batch.update(sampleRef, baseSampleUpdates);
    }
  }
  const ref = doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sampleId);
  if (!payload) {
    batch.delete(ref);
  } else {
    batch.set(ref, payload);
  }
}

export function syncSampleLabInternalInTx(
  tx: Transaction,
  sampleId: string,
  payload: (SampleLabInternalDoc & { fullActiveResults: SensitivityTest[] }) | null,
  baseSampleUpdates?: Record<string, any>,
  options?: { isCreate?: boolean }
): void {
  const sampleRef = doc(db, 'samples', sampleId);
  if (IS_EMERGENCY_SINGLE_DOC_MODE) {
    if (!payload) {
      if (baseSampleUpdates && Object.keys(baseSampleUpdates).length > 0) {
        if (options?.isCreate) {
          tx.set(sampleRef, baseSampleUpdates);
        } else {
          tx.update(sampleRef, baseSampleUpdates);
        }
      }
      return;
    }
    const mergedInternalFields = {
      results: [...(payload.fullActiveResults || []), ...(payload.cancelledResults || [])],
      history: payload.history || [],
      fieldTrials: payload.fieldTrials || [],
      isolates: payload.isolates || [],
      resultsRevision: payload.resultsRevision ?? 0,
      testServerMeta: payload.testServerMeta || {},
      lastLockToken: payload.lastLockToken ?? null,
      editSource: payload.editSource ?? null,
    };
    const combined = baseSampleUpdates
      ? { ...baseSampleUpdates, ...mergedInternalFields }
      : mergedInternalFields;
    if (options?.isCreate) {
      tx.set(sampleRef, combined);
    } else {
      tx.update(sampleRef, combined);
    }
    return;
  }

  if (baseSampleUpdates) {
    if (options?.isCreate) {
      tx.set(sampleRef, baseSampleUpdates);
    } else if (Object.keys(baseSampleUpdates).length > 0) {
      tx.update(sampleRef, baseSampleUpdates);
    }
  }
  const ref = doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sampleId);
  if (!payload) {
    tx.delete(ref);
  } else {
    tx.set(ref, payload);
  }
}
