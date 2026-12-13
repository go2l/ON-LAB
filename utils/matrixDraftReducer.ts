import {
  PlannedMatrixColumn,
  ResistanceCategory,
  Sample,
  SensitivityTest,
} from '../types';
import { stripInvisibleBidiMarks } from './labs';
import { MatrixSaveOperation } from './labPersistenceService';
import {
  makeMatrixColumnKey,
  normalizeDosageString,
  normalizeUnit,
  parseResistanceCategory,
} from './matrixEngine';

export interface DraftNewTestItem {
  testId: string;
  sampleId: string;
  sampleInternalId: string;
  isolateId: string | null;
  isolateLabel: string;
  material: string;
  dosage: string;
  unit: string;
  rawCategoryInput: string;
  category: ResistanceCategory | null;
  date: string;
  performer: string;
  notes: string;
  roundId: string | null;
  replicateNumber: number | null;
  source: 'MATRIX' | 'EXCEL_PASTE';
}

export interface DraftUpdateTestItem {
  testId: string;
  sampleId: string;
  sampleInternalId: string;
  isolateId: string | null;
  isolateLabel: string;
  originalTest: SensitivityTest;
  material: string;
  dosage: string;
  unit: string;
  rawCategoryInput: string;
  category: ResistanceCategory | null;
  date: string;
  performer: string;
  notes: string;
  published: boolean;
  roundId: string | null;
  replicateNumber: number | null;
  reason: string;
  source: 'MATRIX' | 'EXCEL_PASTE';
}

export interface DraftCancelTestItem {
  testId: string;
  sampleId: string;
  sampleInternalId: string;
  isolateId: string | null;
  isolateLabel: string;
  originalTest: SensitivityTest;
  reason: string;
}

export interface MatrixDraftSnapshot {
  newTests: Record<string, DraftNewTestItem>;
  updates: Record<string, DraftUpdateTestItem>;
  cancellations: Record<string, DraftCancelTestItem>;
  extraColumns: PlannedMatrixColumn[];
}

export interface MatrixDraftHistoryState {
  past: MatrixDraftSnapshot[];
  present: MatrixDraftSnapshot;
  future: MatrixDraftSnapshot[];
  baselineSampleRevisions: Record<string, number>;
  lastAutoSavedAtIso: string | null;
}

export function createEmptyDraftSnapshot(): MatrixDraftSnapshot {
  return {
    newTests: {},
    updates: {},
    cancellations: {},
    extraColumns: [],
  };
}

export function createInitialDraftHistory(samples: Sample[] = []): MatrixDraftHistoryState {
  const revs: Record<string, number> = {};
  for (const s of samples) {
    revs[s.id] = s.resultsRevision ?? 0;
  }
  return {
    past: [],
    present: createEmptyDraftSnapshot(),
    future: [],
    baselineSampleRevisions: revs,
    lastAutoSavedAtIso: null,
  };
}

export function isDraftDirty(snapshot: MatrixDraftSnapshot): boolean {
  return (
    Object.keys(snapshot.newTests).length > 0 ||
    Object.keys(snapshot.updates).length > 0 ||
    Object.keys(snapshot.cancellations).length > 0
  );
}

export type MatrixDraftAction =
  | { type: 'UPSERT_NEW_TEST'; item: DraftNewTestItem }
  | { type: 'REMOVE_NEW_TEST'; testId: string }
  | { type: 'UPSERT_UPDATE_TEST'; item: DraftUpdateTestItem }
  | { type: 'REVERT_UPDATE_TEST'; testId: string }
  | { type: 'MARK_TEST_FOR_CANCEL'; item: DraftCancelTestItem }
  | { type: 'UNMARK_TEST_FOR_CANCEL'; testId: string }
  | {
      type: 'APPLY_BATCH_MUTATIONS';
      newTests?: DraftNewTestItem[];
      updates?: DraftUpdateTestItem[];
      cancellations?: DraftCancelTestItem[];
      extraColumns?: PlannedMatrixColumn[];
    }
  | { type: 'ADD_EXTRA_COLUMN'; column: PlannedMatrixColumn }
  | { type: 'REMOVE_EXTRA_COLUMN'; colKey: string }
  | { type: 'APPLY_SHARED_REASON'; reason: string; targetTestIds?: string[] }
  | { type: 'UNDO' }
  | { type: 'REDO' }
  | {
      type: 'RESET_AFTER_SAVE';
      samples: Sample[];
      keepExcludedTestIds?: Set<string>;
    }
  | {
      type: 'HYDRATE_SAVED_DRAFT';
      snapshot: MatrixDraftSnapshot;
      baselineSampleRevisions: Record<string, number>;
      savedAtIso: string | null;
    }
  | { type: 'REFRESH_BASELINES'; samples: Sample[] };

function cloneSnapshot(s: MatrixDraftSnapshot): MatrixDraftSnapshot {
  return {
    newTests: { ...s.newTests },
    updates: { ...s.updates },
    cancellations: { ...s.cancellations },
    extraColumns: [...s.extraColumns],
  };
}

function pushPresent(
  state: MatrixDraftHistoryState,
  nextPresent: MatrixDraftSnapshot
): MatrixDraftHistoryState {
  const nextPast = [...state.past, state.present].slice(-60);
  return {
    ...state,
    past: nextPast,
    present: nextPresent,
    future: [], // New action after Undo discards previous Redo branch (Section 15)
    lastAutoSavedAtIso: new Date().toISOString(),
  };
}

export function matrixDraftReducer(
  state: MatrixDraftHistoryState,
  action: MatrixDraftAction
): MatrixDraftHistoryState {
  switch (action.type) {
    case 'UNDO': {
      if (state.past.length === 0) return state;
      const previous = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      return {
        ...state,
        past: nextPast,
        present: previous,
        future: [state.present, ...state.future],
        lastAutoSavedAtIso: new Date().toISOString(),
      };
    }

    case 'REDO': {
      if (state.future.length === 0) return state;
      const next = state.future[0];
      const nextFuture = state.future.slice(1);
      return {
        ...state,
        past: [...state.past, state.present],
        present: next,
        future: nextFuture,
        lastAutoSavedAtIso: new Date().toISOString(),
      };
    }

    case 'UPSERT_NEW_TEST': {
      const next = cloneSnapshot(state.present);
      next.newTests[action.item.testId] = action.item;
      return pushPresent(state, next);
    }

    case 'REMOVE_NEW_TEST': {
      if (!(action.testId in state.present.newTests)) return state;
      const next = cloneSnapshot(state.present);
      delete next.newTests[action.testId];
      return pushPresent(state, next);
    }

    case 'UPSERT_UPDATE_TEST': {
      const next = cloneSnapshot(state.present);
      // If previously marked for cancel, remove cancellation when editing
      delete next.cancellations[action.item.testId];
      next.updates[action.item.testId] = action.item;
      return pushPresent(state, next);
    }

    case 'REVERT_UPDATE_TEST': {
      if (!(action.testId in state.present.updates)) return state;
      const next = cloneSnapshot(state.present);
      delete next.updates[action.testId];
      return pushPresent(state, next);
    }

    case 'MARK_TEST_FOR_CANCEL': {
      const next = cloneSnapshot(state.present);
      delete next.updates[action.item.testId];
      next.cancellations[action.item.testId] = action.item;
      return pushPresent(state, next);
    }

    case 'UNMARK_TEST_FOR_CANCEL': {
      if (!(action.testId in state.present.cancellations)) return state;
      const next = cloneSnapshot(state.present);
      delete next.cancellations[action.testId];
      return pushPresent(state, next);
    }

    case 'APPLY_BATCH_MUTATIONS': {
      // Single atomic Undo/Redo step for Excel Paste or Bulk Multi-Cell Fill!
      const next = cloneSnapshot(state.present);
      for (const nt of action.newTests || []) {
        next.newTests[nt.testId] = nt;
      }
      for (const up of action.updates || []) {
        delete next.cancellations[up.testId];
        next.updates[up.testId] = up;
      }
      for (const cn of action.cancellations || []) {
        delete next.updates[cn.testId];
        next.cancellations[cn.testId] = cn;
      }
      if (action.extraColumns && action.extraColumns.length > 0) {
        const existingKeys = new Set(
          next.extraColumns.map((c) => makeMatrixColumnKey(c.material, c.dosage, c.unit))
        );
        for (const col of action.extraColumns) {
          const k = makeMatrixColumnKey(col.material, col.dosage, col.unit);
          if (!existingKeys.has(k)) {
            existingKeys.add(k);
            next.extraColumns.push(col);
          }
        }
      }
      return pushPresent(state, next);
    }

    case 'ADD_EXTRA_COLUMN': {
      const next = cloneSnapshot(state.present);
      const k = makeMatrixColumnKey(
        action.column.material,
        action.column.dosage,
        action.column.unit
      );
      const exists = next.extraColumns.some(
        (c) => makeMatrixColumnKey(c.material, c.dosage, c.unit) === k
      );
      if (exists) return state;
      next.extraColumns.push(action.column);
      return pushPresent(state, next);
    }

    case 'REMOVE_EXTRA_COLUMN': {
      const next = cloneSnapshot(state.present);
      const filtered = next.extraColumns.filter(
        (c) => makeMatrixColumnKey(c.material, c.dosage, c.unit) !== action.colKey
      );
      if (filtered.length === next.extraColumns.length) return state;
      next.extraColumns = filtered;
      return pushPresent(state, next);
    }

    case 'APPLY_SHARED_REASON': {
      const trimmed = action.reason.trim();
      if (!trimmed) return state;
      const next = cloneSnapshot(state.present);
      const filterSet = action.targetTestIds ? new Set(action.targetTestIds) : null;

      for (const [tid, upd] of Object.entries(next.updates)) {
        if (!filterSet || filterSet.has(tid)) {
          if (!upd.reason.trim()) {
            next.updates[tid] = { ...upd, reason: trimmed };
          }
        }
      }
      for (const [tid, can] of Object.entries(next.cancellations)) {
        if (!filterSet || filterSet.has(tid)) {
          if (!can.reason.trim()) {
            next.cancellations[tid] = { ...can, reason: trimmed };
          }
        }
      }
      return {
        ...state,
        present: next,
        lastAutoSavedAtIso: new Date().toISOString(),
      };
    }

    case 'RESET_AFTER_SAVE': {
      const revs: Record<string, number> = {};
      for (const s of action.samples) {
        revs[s.id] = s.resultsRevision ?? 0;
      }

      // Prune extraColumns whose tests were just cancelled in this save so cancelled columns disappear cleanly
      const cancelledColKeys = new Set(
        Object.values(state.present.cancellations).map((c) =>
          makeMatrixColumnKey(
            c.originalTest.material,
            c.originalTest.dosage,
            c.originalTest.unit
          )
        )
      );
      const survivingExtraColumns = state.present.extraColumns.filter(
        (ec) => !cancelledColKeys.has(makeMatrixColumnKey(ec.material, ec.dosage, ec.unit))
      );

      const keep = action.keepExcludedTestIds;
      if (!keep || keep.size === 0) {
        return {
          past: [],
          present: {
            newTests: {},
            updates: {},
            cancellations: {},
            extraColumns: survivingExtraColumns,
          },
          future: [],
          baselineSampleRevisions: revs,
          lastAutoSavedAtIso: null,
        };
      }

      // Preserve excluded errored items in the new clean draft baseline
      const remainingNew: Record<string, DraftNewTestItem> = {};
      const remainingUpd: Record<string, DraftUpdateTestItem> = {};
      const remainingCan: Record<string, DraftCancelTestItem> = {};

      for (const [tid, item] of Object.entries(state.present.newTests)) {
        if (keep.has(tid)) remainingNew[tid] = item;
      }
      for (const [tid, item] of Object.entries(state.present.updates)) {
        if (keep.has(tid)) remainingUpd[tid] = item;
      }
      for (const [tid, item] of Object.entries(state.present.cancellations)) {
        if (keep.has(tid)) remainingCan[tid] = item;
      }

      return {
        past: [],
        present: {
          newTests: remainingNew,
          updates: remainingUpd,
          cancellations: remainingCan,
          extraColumns: state.present.extraColumns,
        },
        future: [],
        baselineSampleRevisions: revs,
        lastAutoSavedAtIso: new Date().toISOString(),
      };
    }

    case 'HYDRATE_SAVED_DRAFT': {
      return {
        past: [],
        present: action.snapshot,
        future: [],
        baselineSampleRevisions: action.baselineSampleRevisions,
        lastAutoSavedAtIso: action.savedAtIso,
      };
    }

    case 'REFRESH_BASELINES': {
      const revs: Record<string, number> = {};
      for (const s of action.samples) {
        revs[s.id] = s.resultsRevision ?? 0;
      }
      return {
        ...state,
        baselineSampleRevisions: revs,
      };
    }

    default:
      return state;
  }
}

// ============================================================================
// MERGED VIEW PROJECTION (Live Samples + Draft Overlay)
// ============================================================================

export interface DraftTestMetadata {
  isDraftNew?: boolean;
  isDraftUpdated?: boolean;
  isDraftCancelled?: boolean;
  previousValue?: SensitivityTest | null;
  validationErrors: string[];
  hasConflict: boolean;
  conflictMessage?: string;
}

/**
 * Overlays the current draft onto a sample's `results` array for immediate visual rendering in the Matrix.
 */
export function getMergedSampleResultsWithDraft(
  sample: Sample,
  draft: MatrixDraftSnapshot
): SensitivityTest[] {
  const baseResults = sample.results || [];
  const merged: SensitivityTest[] = baseResults.map((t) => {
    const upd = draft.updates[t.id];
    if (upd) {
      return {
        ...t,
        material: upd.material,
        dosage: upd.dosage,
        unit: upd.unit,
        category: upd.category || t.category,
        date: upd.date,
        user: upd.performer,
        notes: upd.notes,
        published: upd.published,
        roundId: upd.roundId,
        replicateNumber: upd.replicateNumber,
      };
    }
    return t;
  });

  for (const nt of Object.values(draft.newTests)) {
    if (nt.sampleId === sample.id) {
      merged.push({
        id: nt.testId,
        material: nt.material,
        dosage: nt.dosage,
        unit: nt.unit,
        category: nt.category || ResistanceCategory.S,
        date: nt.date,
        user: nt.performer,
        notes: nt.notes,
        published: false,
        isolateId: nt.isolateId,
        isolateLabel: nt.isolateLabel,
        roundId: nt.roundId,
        replicateNumber: nt.replicateNumber,
        version: 1,
        isCancelled: false,
      });
    }
  }

  return merged;
}

// ============================================================================
// PRE-SAVE VALIDATION & CONFLICT REVIEW ENGINE (Section 17)
// ============================================================================

export interface ReviewedDraftItem {
  testId: string;
  operation: 'CREATE' | 'UPDATE' | 'CANCEL';
  sampleId: string;
  sampleInternalId: string;
  isolateId: string | null;
  isolateLabel: string;
  material: string;
  dosage: string;
  unit: string;
  rawCategoryInput: string;
  parsedCategory: ResistanceCategory | null;
  date: string;
  performer: string;
  notes: string;
  published: boolean;
  roundId: string | null;
  replicateNumber: number | null;
  reason: string;
  source: 'MATRIX' | 'EXCEL_PASTE';
  before: SensitivityTest | null;
  affectsPublicMap: boolean;
  suspectedDuplicateWarning: string | null;
  errors: string[];
  conflictError: string | null;
  saveOperation: MatrixSaveOperation | null;
}

export interface DraftValidationSummary {
  items: ReviewedDraftItem[];
  newCount: number;
  updatedCount: number;
  cancelledCount: number;
  errorCount: number;
  conflictCount: number;
  publicMapImpactCount: number;
  errorsByTestId: Record<string, string[]>;
  conflictsByTestId: Record<string, string>;
}

export function validateDraftForReview(options: {
  draft: MatrixDraftSnapshot;
  liveSamples: Sample[];
  baselineSampleRevisions: Record<string, number>;
}): DraftValidationSummary {
  const { draft, liveSamples, baselineSampleRevisions } = options;
  const sampleMap = new Map<string, Sample>(liveSamples.map((s) => [s.id, s]));

  const items: ReviewedDraftItem[] = [];
  const errorsByTestId: Record<string, string[]> = {};
  const conflictsByTestId: Record<string, string> = {};

  // Track exact duplicate newly-created entries within the SAME draft (same isolate + material + dosage + round + replicate)
  const newComboCounts = new Map<string, number>();
  for (const nt of Object.values(draft.newTests)) {
    const sig = `${nt.sampleId}|${nt.isolateId || ''}|${makeMatrixColumnKey(
      nt.material,
      nt.dosage,
      nt.unit
    )}|${nt.roundId || ''}|${nt.replicateNumber ?? ''}`;
    newComboCounts.set(sig, (newComboCounts.get(sig) || 0) + 1);
  }

  const validateCommonFields = (
    material: string,
    dosage: string,
    unit: string,
    rawCategory: string,
    dateStr: string,
    performer: string
  ): { errs: string[]; parsedCat: ResistanceCategory | null } => {
    const errs: string[] = [];
    if (!stripInvisibleBidiMarks(material).trim()) {
      errs.push('חובה להזין שם חומר פעיל');
    }
    const cleanDosage = normalizeDosageString(dosage);
    if (!cleanDosage) {
      errs.push('חובה להזין ריכוז/מינון');
    } else if (isNaN(Number(cleanDosage)) || Number(cleanDosage) < 0) {
      errs.push(`ריכוז לא תקין („${dosage}”)`);
    }
    if (!normalizeUnit(unit)) {
      errs.push('חובה לציין יחידת ריכוז');
    }
    const parsedCat = parseResistanceCategory(rawCategory);
    if (!parsedCat) {
      errs.push(
        rawCategory.trim()
          ? `ערך תוצאה לא חוקי („${rawCategory}”) — מותר: HS, S, RS, T, R`
          : 'חובה לבחור תוצאת בדיקה (שדה חובה)'
      );
    }
    if (!dateStr || isNaN(Date.parse(dateStr))) {
      errs.push('תאריך ביצוע הבדיקה אינו תקין');
    }
    if (!performer || !performer.trim()) {
      errs.push('חובה לציין את מבצע הבדיקה');
    }
    return { errs, parsedCat };
  };

  // 1. Validate NEW tests
  for (const nt of Object.values(draft.newTests)) {
    const liveSample = sampleMap.get(nt.sampleId);
    const { errs, parsedCat } = validateCommonFields(
      nt.material,
      nt.dosage,
      nt.unit,
      nt.rawCategoryInput,
      nt.date,
      nt.performer
    );

    let conflictError: string | null = null;
    if (!liveSample) {
      errs.push('דגימת המקור אינה קיימת במעבדה זו');
    } else if (
      nt.isolateId &&
      !(liveSample.isolates || []).some((iso) => iso.id === nt.isolateId)
    ) {
      errs.push('שיוך התבדיד אינו קיים בדגימת המקור');
    } else {
      const baseRev = baselineSampleRevisions[nt.sampleId];
      const liveRev = liveSample.resultsRevision ?? 0;
      if (baseRev !== undefined && liveRev !== baseRev) {
        // Non-blocking notice or conflict check: for new test, warn if sample changed concurrently
        conflictError = `נתוני הדגימה ${liveSample.internalId} עודכנו באתר מאז פתיחת העריכה — מומלץ ללחוץ „רענן מהאתר”.`;
      }
    }

    const sig = `${nt.sampleId}|${nt.isolateId || ''}|${makeMatrixColumnKey(
      nt.material,
      nt.dosage,
      nt.unit
    )}|${nt.roundId || ''}|${nt.replicateNumber ?? ''}`;
    const suspectedDuplicateWarning =
      (newComboCounts.get(sig) || 0) > 1
        ? 'זוהתה כפילות חשודה בטיוטה (שתי בדיקות חדשות זהות באותו סבב ללא מספר חזרה שונה)'
        : null;

    if (errs.length > 0) errorsByTestId[nt.testId] = errs;
    if (conflictError) conflictsByTestId[nt.testId] = conflictError;

    const saveOperation: MatrixSaveOperation | null =
      errs.length === 0 && !conflictError && parsedCat
        ? {
            sampleId: nt.sampleId,
            sampleInternalId: nt.sampleInternalId,
            isolateId: nt.isolateId,
            isolateLabel: nt.isolateLabel,
            operation: 'CREATE',
            testId: nt.testId,
            material: stripInvisibleBidiMarks(nt.material).trim(),
            dosage: normalizeDosageString(nt.dosage),
            unit: normalizeUnit(nt.unit),
            category: parsedCat,
            date: nt.date,
            performer: nt.performer.trim(),
            notes: nt.notes.trim(),
            published: false,
            roundId: nt.roundId,
            replicateNumber: nt.replicateNumber,
          }
        : null;

    items.push({
      testId: nt.testId,
      operation: 'CREATE',
      sampleId: nt.sampleId,
      sampleInternalId: nt.sampleInternalId,
      isolateId: nt.isolateId,
      isolateLabel: nt.isolateLabel,
      material: nt.material,
      dosage: nt.dosage,
      unit: nt.unit,
      rawCategoryInput: nt.rawCategoryInput,
      parsedCategory: parsedCat,
      date: nt.date,
      performer: nt.performer,
      notes: nt.notes,
      published: false,
      roundId: nt.roundId,
      replicateNumber: nt.replicateNumber,
      reason: '',
      source: nt.source,
      before: null,
      affectsPublicMap: false,
      suspectedDuplicateWarning,
      errors: errs,
      conflictError,
      saveOperation,
    });
  }

  // 2. Validate UPDATED tests
  for (const upd of Object.values(draft.updates)) {
    const liveSample = sampleMap.get(upd.sampleId);
    const { errs, parsedCat } = validateCommonFields(
      upd.material,
      upd.dosage,
      upd.unit,
      upd.rawCategoryInput,
      upd.date,
      upd.performer
    );

    if (!upd.reason || !upd.reason.trim()) {
      errs.push('חובה להזין סיבת תיקון לבדיקה קיימת');
    }

    let conflictError: string | null = null;
    const liveTest = liveSample?.results?.find((t) => t.id === upd.testId);
    if (!liveSample || !liveTest) {
      conflictError = 'הבדיקה המקורית לא נמצאה עוד באתר.';
    } else if (liveTest.isCancelled) {
      conflictError = 'הבדיקה בוטלה באתר לאחר פתיחת הטיוטה.';
    } else if ((liveTest.version ?? 1) !== (upd.originalTest.version ?? 1)) {
      conflictError = 'הבדיקה עודכנה במקביל באתר מאז פתיחת העריכה.';
    }

    if (errs.length > 0) errorsByTestId[upd.testId] = errs;
    if (conflictError) conflictsByTestId[upd.testId] = conflictError;

    const affectsPublicMap = !!upd.originalTest.published || !!upd.published;

    const saveOperation: MatrixSaveOperation | null =
      errs.length === 0 && !conflictError && parsedCat
        ? {
            sampleId: upd.sampleId,
            sampleInternalId: upd.sampleInternalId,
            isolateId: upd.isolateId,
            isolateLabel: upd.isolateLabel,
            operation: 'UPDATE',
            testId: upd.testId,
            material: stripInvisibleBidiMarks(upd.material).trim(),
            dosage: normalizeDosageString(upd.dosage),
            unit: normalizeUnit(upd.unit),
            category: parsedCat,
            date: upd.date,
            performer: upd.performer.trim(),
            notes: upd.notes.trim(),
            published: upd.published,
            roundId: upd.roundId,
            replicateNumber: upd.replicateNumber,
            reason: upd.reason.trim(),
            expectedVersionBefore: upd.originalTest.version ?? 1,
          }
        : null;

    items.push({
      testId: upd.testId,
      operation: 'UPDATE',
      sampleId: upd.sampleId,
      sampleInternalId: upd.sampleInternalId,
      isolateId: upd.isolateId,
      isolateLabel: upd.isolateLabel,
      material: upd.material,
      dosage: upd.dosage,
      unit: upd.unit,
      rawCategoryInput: upd.rawCategoryInput,
      parsedCategory: parsedCat,
      date: upd.date,
      performer: upd.performer,
      notes: upd.notes,
      published: upd.published,
      roundId: upd.roundId,
      replicateNumber: upd.replicateNumber,
      reason: upd.reason,
      source: upd.source,
      before: upd.originalTest,
      affectsPublicMap,
      suspectedDuplicateWarning: null,
      errors: errs,
      conflictError,
      saveOperation,
    });
  }

  // 3. Validate CANCELLED tests
  for (const can of Object.values(draft.cancellations)) {
    const liveSample = sampleMap.get(can.sampleId);
    const errs: string[] = [];
    if (!can.reason || !can.reason.trim()) {
      errs.push('חובה להזין סיבת ביטול לבדיקה קיימת');
    }

    let conflictError: string | null = null;
    const liveTest = liveSample?.results?.find((t) => t.id === can.testId);
    if (!liveSample || !liveTest) {
      conflictError = 'הבדיקה אינה קיימת עוד באתר.';
    } else if (liveTest.isCancelled) {
      conflictError = 'הבדיקה כבר סומנה כמבוטלת באתר.';
    } else if ((liveTest.version ?? 1) !== (can.originalTest.version ?? 1)) {
      conflictError = 'הבדיקה עודכנה במקביל באתר מאז פתיחת העריכה.';
    }

    if (errs.length > 0) errorsByTestId[can.testId] = errs;
    if (conflictError) conflictsByTestId[can.testId] = conflictError;

    const affectsPublicMap = !!can.originalTest.published;

    const saveOperation: MatrixSaveOperation | null =
      errs.length === 0 && !conflictError
        ? {
            sampleId: can.sampleId,
            sampleInternalId: can.sampleInternalId,
            isolateId: can.isolateId,
            isolateLabel: can.isolateLabel,
            operation: 'CANCEL',
            testId: can.testId,
            material: can.originalTest.material,
            dosage: can.originalTest.dosage,
            unit: can.originalTest.unit || 'PPM',
            category: can.originalTest.category,
            date: can.originalTest.date,
            performer: can.originalTest.user,
            reason: can.reason.trim(),
            expectedVersionBefore: can.originalTest.version ?? 1,
          }
        : null;

    items.push({
      testId: can.testId,
      operation: 'CANCEL',
      sampleId: can.sampleId,
      sampleInternalId: can.sampleInternalId,
      isolateId: can.isolateId,
      isolateLabel: can.isolateLabel,
      material: can.originalTest.material,
      dosage: can.originalTest.dosage,
      unit: can.originalTest.unit || 'PPM',
      rawCategoryInput: can.originalTest.category,
      parsedCategory: can.originalTest.category,
      date: can.originalTest.date,
      performer: can.originalTest.user,
      notes: can.originalTest.notes || '',
      published: false,
      roundId: can.originalTest.roundId || null,
      replicateNumber: can.originalTest.replicateNumber ?? null,
      reason: can.reason,
      source: 'MATRIX',
      before: can.originalTest,
      affectsPublicMap,
      suspectedDuplicateWarning: null,
      errors: errs,
      conflictError,
      saveOperation,
    });
  }

  const newCount = items.filter((i) => i.operation === 'CREATE').length;
  const updatedCount = items.filter((i) => i.operation === 'UPDATE').length;
  const cancelledCount = items.filter((i) => i.operation === 'CANCEL').length;
  const errorCount = items.filter((i) => i.errors.length > 0 || !!i.conflictError).length;
  const conflictCount = items.filter((i) => !!i.conflictError).length;
  const publicMapImpactCount = items.filter((i) => i.affectsPublicMap).length;

  return {
    items,
    newCount,
    updatedCount,
    cancelledCount,
    errorCount,
    conflictCount,
    publicMapImpactCount,
    errorsByTestId,
    conflictsByTestId,
  };
}
