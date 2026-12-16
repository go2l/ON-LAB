import {
  LabTestRound,
  PlannedMatrixColumn,
  ResistanceCategory,
  Sample,
  SensitivityTest,
  TestServerTimestampMeta,
} from '../types';
import {
  BAR_ILAN_ACTIVE_INGREDIENTS,
  BAR_ILAN_DEFAULT_DOSAGES_PPM,
  LAB_BAR_ILAN,
  isSameLab,
  stripInvisibleBidiMarks,
} from './labs';
import { getCanonicalMaterialMatchKey } from './frac';

export type MatrixRepeatDisplayMode = 'BY_ROUND' | 'LATEST' | 'ALL_TESTS';
export type MatrixMissingFilterMode =
  | 'NONE'
  | 'NO_RESULTS_AT_ALL'
  | 'NO_RESULTS_IN_ROUND'
  | 'NO_RESULT_FOR_COLUMN'
  | 'PARTIAL_VS_PLAN';

export const NO_ROUND_KEY = '__NO_ROUND__';

export interface MatrixIsolateRow {
  /** Unique row key across the matrix: sampleId or `${sampleId}::${isolateId}` */
  rowKey: string;
  sampleId: string;
  sampleInternalId: string;
  isolateId: string | null;
  displayLabel: string;
  isSubIsolate: boolean;
  sample: Sample;
}

export interface MatrixColumnDef {
  /** Canonical column key: `${cleanMaterialLower}||${cleanDosage}||${cleanUnitUpper}` */
  colKey: string;
  material: string;
  dosage: string;
  unit: string;
  headerLabel: string;
  isPlannedInRound?: boolean;
}

export interface MatrixCellResolution {
  activeTests: SensitivityTest[];
  cancelledTests: SensitivityTest[];
  scopedTests: SensitivityTest[];
  primaryTest: SensitivityTest | null;
  hasMultipleInScope: boolean;
  hasPriorTests: boolean;
  isAmbiguousLatest: boolean;
  totalActiveCount: number;
}

export interface MatrixFiltersState {
  searchQuery: string;
  isolateQuery: string;
  sampleIdQuery: string;
  materials: string[];
  dosages: string[];
  pathogens: string[];
  crops: string[];
  roundFilter: string; // 'ALL' | NO_ROUND_KEY | roundId
  dateStart: string;
  dateEnd: string;
  categories: ResistanceCategory[];
  publishState: 'ALL' | 'PUBLISHED' | 'UNPUBLISHED';
  archiveState: 'ACTIVE' | 'ARCHIVED' | 'ALL';
  missingFilter: MatrixMissingFilterMode;
  missingTargetColKey: string;
}

export const DEFAULT_MATRIX_FILTERS: MatrixFiltersState = {
  searchQuery: '',
  isolateQuery: '',
  sampleIdQuery: '',
  materials: [],
  dosages: [],
  pathogens: [],
  crops: [],
  roundFilter: 'ALL',
  dateStart: '',
  dateEnd: '',
  categories: [],
  publishState: 'ALL',
  archiveState: 'ACTIVE',
  missingFilter: 'NONE',
  missingTargetColKey: '',
};

const SHORT_TO_CATEGORY: Record<string, ResistanceCategory> = {
  HS: ResistanceCategory.HS,
  S: ResistanceCategory.S,
  RS: ResistanceCategory.RS,
  T: ResistanceCategory.T,
  R: ResistanceCategory.R,
};

export function getShortCategoryCode(category?: ResistanceCategory | string | null): string {
  if (!category) return '';
  if (category === ResistanceCategory.HS || category === 'HS') return 'HS';
  if (category === ResistanceCategory.S || category === 'S') return 'S';
  if (category === ResistanceCategory.RS || category === 'RS') return 'RS';
  if (category === ResistanceCategory.T || category === 'T') return 'T';
  if (category === ResistanceCategory.R || category === 'R') return 'R';
  const prefix = String(category).trim().split(/\s+/)[0]?.toUpperCase();
  if (prefix && prefix in SHORT_TO_CATEGORY) return prefix;
  return String(category);
}

/**
 * Parses either a short resistance code ("HS", "S", "RS", "T", "R") or full Hebrew category label.
 * Returns null if the input does not match an allowed category.
 */
export function parseResistanceCategory(raw?: string | null): ResistanceCategory | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = stripInvisibleBidiMarks(raw).trim();
  if (!cleaned) return null;

  // Exact match against enum values
  for (const val of Object.values(ResistanceCategory)) {
    if (cleaned.toLowerCase() === val.toLowerCase()) {
      return val;
    }
  }

  // Exact match against short code (e.g. from Excel cell "S", "RS", "HS")
  const upper = cleaned.toUpperCase();
  if (upper in SHORT_TO_CATEGORY) {
    return SHORT_TO_CATEGORY[upper];
  }

  // Match leading token before parenthesis, e.g. "HS (רגיש מאוד)" with spacing variations
  const match = upper.match(/^(HS|RS|S|T|R)\s*\(/);
  if (match && match[1] in SHORT_TO_CATEGORY) {
    return SHORT_TO_CATEGORY[match[1]];
  }

  return null;
}

export function normalizeUnit(unit?: string | null): string {
  const cleaned = stripInvisibleBidiMarks(unit).trim();
  return cleaned ? cleaned.toUpperCase() : 'PPM';
}

export function normalizeDosageString(dosage?: string | number | null): string {
  if (dosage === null || dosage === undefined) return '';
  let cleaned = stripInvisibleBidiMarks(String(dosage)).trim();
  // Strip trailing "PPM" if someone typed "500 PPM" in dosage
  cleaned = cleaned.replace(/\s*ppm$/i, '').trim();
  return cleaned;
}

export function makeMatrixColumnKey(
  material: string,
  dosage: string,
  unit?: string | null
): string {
  const cleanMat =
    getCanonicalMaterialMatchKey(material) ||
    stripInvisibleBidiMarks(material).replace(/\s+/g, ' ').trim().toLowerCase();
  const cleanDos = normalizeDosageString(dosage).toLowerCase();
  const cleanUnit = normalizeUnit(unit);
  return `${cleanMat}||${cleanDos}||${cleanUnit}`;
}

export function makeMatrixRowKey(sampleId: string, isolateId?: string | null): string {
  return isolateId ? `${sampleId}::${isolateId}` : sampleId;
}

export function getActiveSensitivityTests(tests?: SensitivityTest[] | null): SensitivityTest[] {
  if (!tests || !Array.isArray(tests)) return [];
  return tests.filter((t) => !t.isCancelled);
}

/**
 * Builds isolate rows from authorized samples while maintaining 100% backward compatibility:
 * - Samples without explicit sub-isolates appear directly under `sample.internalId`.
 * - Samples with explicit sub-isolates show each sub-isolate linked to its parent sample,
 *   plus a base sample row if any legacy test on that sample has no `isolateId`.
 */
export function buildMatrixIsolateRows(samples: Sample[]): MatrixIsolateRow[] {
  const rows: MatrixIsolateRow[] = [];

  for (const sample of samples) {
    const subIsolates = sample.isolates || [];
    const sampleTests = sample.results || [];
    const hasTestsWithoutIsolateId = sampleTests.some((t) => !t.isolateId);

    if (subIsolates.length === 0) {
      rows.push({
        rowKey: makeMatrixRowKey(sample.id, null),
        sampleId: sample.id,
        sampleInternalId: sample.internalId,
        isolateId: null,
        displayLabel: sample.internalId,
        isSubIsolate: false,
        sample,
      });
    } else {
      if (hasTestsWithoutIsolateId) {
        rows.push({
          rowKey: makeMatrixRowKey(sample.id, null),
          sampleId: sample.id,
          sampleInternalId: sample.internalId,
          isolateId: null,
          displayLabel: `${sample.internalId} (דגימת מקור)`,
          isSubIsolate: false,
          sample,
        });
      }
      for (const iso of subIsolates) {
        rows.push({
          rowKey: makeMatrixRowKey(sample.id, iso.id),
          sampleId: sample.id,
          sampleInternalId: sample.internalId,
          isolateId: iso.id,
          displayLabel: iso.label || `${sample.internalId}-${iso.id}`,
          isSubIsolate: true,
          sample,
        });
      }
    }
  }

  return rows;
}

/**
 * Builds all distinct Material + Concentration + Unit columns for the given lab,
 * preserving Bar-Ilan presets for Bar-Ilan only and never mutating Nadav's lab settings.
 */
export function buildMatrixColumns(options: {
  lab: string;
  samples: Sample[];
  extraColumns?: PlannedMatrixColumn[];
  activeRound?: LabTestRound | null;
}): MatrixColumnDef[] {
  const { lab, samples, extraColumns = [], activeRound } = options;
  const colMap = new Map<string, MatrixColumnDef>();
  const plannedSet = new Set<string>();

  if (activeRound?.plannedColumns) {
    for (const pc of activeRound.plannedColumns) {
      const k = makeMatrixColumnKey(pc.material, pc.dosage, pc.unit);
      plannedSet.add(k);
    }
  }

  const registerCol = (materialRaw: string, dosageRaw: string, unitRaw?: string | null) => {
    const cleanMaterial = stripInvisibleBidiMarks(materialRaw).replace(/\s+/g, ' ').trim();
    const cleanDosage = normalizeDosageString(dosageRaw);
    const cleanUnit = normalizeUnit(unitRaw);
    if (!cleanMaterial || !cleanDosage) return;

    const colKey = makeMatrixColumnKey(cleanMaterial, cleanDosage, cleanUnit);
    if (!colMap.has(colKey)) {
      colMap.set(colKey, {
        colKey,
        material: cleanMaterial,
        dosage: cleanDosage,
        unit: cleanUnit,
        headerLabel: `${cleanMaterial} — ${cleanDosage} ${cleanUnit}`,
        isPlannedInRound: plannedSet.has(colKey),
      });
    } else if (plannedSet.has(colKey)) {
      colMap.get(colKey)!.isPlannedInRound = true;
    }
  };

  // 1. If Bar-Ilan lab, seed the 9 default preset columns first
  if (isSameLab(lab, LAB_BAR_ILAN)) {
    for (const mat of BAR_ILAN_ACTIVE_INGREDIENTS) {
      registerCol(mat, BAR_ILAN_DEFAULT_DOSAGES_PPM[mat], 'PPM');
    }
  }

  // 2. Include planned columns from active round (if any)
  if (activeRound?.plannedColumns) {
    for (const pc of activeRound.plannedColumns) {
      registerCol(pc.material, pc.dosage, pc.unit);
    }
  }

  // 3. Include any user-added custom columns in current session/draft
  for (const ec of extraColumns) {
    registerCol(ec.material, ec.dosage, ec.unit);
  }

  // 4. Include all columns present in ACTIVE (non-cancelled) tests on this lab's samples
  for (const sample of samples) {
    for (const test of sample.results || []) {
      if (test.isCancelled) continue;
      registerCol(test.material, test.dosage, test.unit);
    }
  }

  return Array.from(colMap.values());
}

/**
 * Extracts all tests matching a specific (row, column) cell.
 */
export function getCellTestsForSampleRow(
  row: MatrixIsolateRow,
  col: MatrixColumnDef,
  testsOverride?: SensitivityTest[]
): SensitivityTest[] {
  const allSampleTests = testsOverride ?? (row.sample.results || []);
  return allSampleTests.filter((t) => {
    const rowMatches = row.isolateId ? t.isolateId === row.isolateId : !t.isolateId;
    if (!rowMatches) return false;
    const tColKey = makeMatrixColumnKey(t.material, t.dosage, t.unit);
    return tColKey === col.colKey;
  });
}

function normalizeTestDateToDayOrMs(dateStr?: string | null): { dayKey: string; exactMs: number } {
  if (!dateStr) return { dayKey: '0000-00-00', exactMs: 0 };
  const trimmed = dateStr.trim();
  // YYYY-MM-DD (no time component)
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const ms = Date.parse(`${trimmed}T00:00:00Z`);
    return { dayKey: trimmed, exactMs: isNaN(ms) ? 0 : ms };
  }
  const ms = Date.parse(trimmed);
  if (isNaN(ms)) return { dayKey: '0000-00-00', exactMs: 0 };
  const isoDay = new Date(ms).toISOString().slice(0, 10);
  return { dayKey: isoDay, exactMs: ms };
}

function extractServerCreatedMs(
  testId: string,
  serverMeta?: Record<string, TestServerTimestampMeta>
): number | null {
  const meta = serverMeta?.[testId]?.createdAt;
  if (!meta) return null;
  if (typeof meta.toMillis === 'function') return meta.toMillis();
  if (typeof meta.seconds === 'number') return meta.seconds * 1000 + Math.floor((meta.nanoseconds || 0) / 1e6);
  if (typeof meta === 'string') {
    const parsed = Date.parse(meta);
    return isNaN(parsed) ? null : parsed;
  }
  return null;
}

/**
 * Resolves how a cell should be displayed under the 3 repeat-test display modes:
 * - BY_ROUND: filters strictly to the selected round (or NO_ROUND_KEY for historical unrounded tests).
 * - LATEST: picks the latest test by execution date; if 2+ tests share the exact latest date and cannot
 *           be disambiguated unambiguously, marks `isAmbiguousLatest = true` instead of guessing/averaging.
 * - ALL_TESTS: exposes all active tests in the cell without merging or hiding any test.
 */
export function resolveCellDisplayState(options: {
  allCellTests: SensitivityTest[];
  displayMode: MatrixRepeatDisplayMode;
  selectedRoundId: string | null; // null / 'ALL' | NO_ROUND_KEY | roundId
  serverMeta?: Record<string, TestServerTimestampMeta>;
}): MatrixCellResolution {
  const { allCellTests, displayMode, selectedRoundId, serverMeta } = options;

  const activeTests = allCellTests.filter((t) => !t.isCancelled);
  const cancelledTests = allCellTests.filter((t) => !!t.isCancelled);
  const totalActiveCount = activeTests.length;

  if (displayMode === 'BY_ROUND') {
    const roundMatched = activeTests.filter((t) => {
      if (!selectedRoundId || selectedRoundId === 'ALL') return true;
      if (selectedRoundId === NO_ROUND_KEY) return !t.roundId;
      return t.roundId === selectedRoundId;
    });

    return {
      activeTests,
      cancelledTests,
      scopedTests: roundMatched,
      primaryTest: roundMatched.length === 1 ? roundMatched[0] : null,
      hasMultipleInScope: roundMatched.length > 1,
      hasPriorTests: totalActiveCount > roundMatched.length,
      isAmbiguousLatest: false,
      totalActiveCount,
    };
  }

  if (displayMode === 'LATEST') {
    if (activeTests.length === 0) {
      return {
        activeTests,
        cancelledTests,
        scopedTests: [],
        primaryTest: null,
        hasMultipleInScope: false,
        hasPriorTests: false,
        isAmbiguousLatest: false,
        totalActiveCount: 0,
      };
    }

    if (activeTests.length === 1) {
      return {
        activeTests,
        cancelledTests,
        scopedTests: activeTests,
        primaryTest: activeTests[0],
        hasMultipleInScope: false,
        hasPriorTests: false,
        isAmbiguousLatest: false,
        totalActiveCount: 1,
      };
    }

    // Compare by calendar day first, then exact execution timestamp, then server creation timestamp
    const enriched = activeTests.map((t) => {
      const d = normalizeTestDateToDayOrMs(t.date);
      const srvMs = extractServerCreatedMs(t.id, serverMeta);
      return { test: t, dayKey: d.dayKey, exactMs: d.exactMs, srvMs };
    });

    enriched.sort((a, b) => {
      if (a.dayKey !== b.dayKey) return b.dayKey.localeCompare(a.dayKey);
      if (a.exactMs !== b.exactMs) return b.exactMs - a.exactMs;
      if (a.srvMs !== null && b.srvMs !== null && a.srvMs !== b.srvMs) {
        return b.srvMs - a.srvMs;
      }
      return 0;
    });

    const top = enriched[0];
    const tiedTop = enriched.filter(
      (item) =>
        item.dayKey === top.dayKey &&
        item.exactMs === top.exactMs &&
        (top.srvMs === null || item.srvMs === null || item.srvMs === top.srvMs)
    );

    if (tiedTop.length > 1) {
      return {
        activeTests,
        cancelledTests,
        scopedTests: activeTests,
        primaryTest: null,
        hasMultipleInScope: true,
        hasPriorTests: true,
        isAmbiguousLatest: true,
        totalActiveCount,
      };
    }

    return {
      activeTests,
      cancelledTests,
      scopedTests: [top.test],
      primaryTest: top.test,
      hasMultipleInScope: false,
      hasPriorTests: activeTests.length > 1,
      isAmbiguousLatest: false,
      totalActiveCount,
    };
  }

  // ALL_TESTS mode
  return {
    activeTests,
    cancelledTests,
    scopedTests: activeTests,
    primaryTest: activeTests.length === 1 ? activeTests[0] : null,
    hasMultipleInScope: activeTests.length > 1,
    hasPriorTests: activeTests.length > 1,
    isAmbiguousLatest: false,
    totalActiveCount,
  };
}

/**
 * Filters rows and columns according to all Section 8 criteria without mutating underlying records.
 */
export function filterMatrixRowsAndColumns(options: {
  rows: MatrixIsolateRow[];
  columns: MatrixColumnDef[];
  filters: MatrixFiltersState;
  activeRound?: LabTestRound | null;
  getRowTests?: (row: MatrixIsolateRow) => SensitivityTest[];
}): {
  visibleRows: MatrixIsolateRow[];
  visibleColumns: MatrixColumnDef[];
} {
  const { rows, columns, filters, activeRound, getRowTests } = options;

  // 1. Filter columns by selected materials & dosages
  const visibleColumns = columns.filter((col) => {
    if (filters.materials.length > 0 && !filters.materials.includes(col.material)) {
      return false;
    }
    if (filters.dosages.length > 0 && !filters.dosages.includes(col.dosage)) {
      return false;
    }
    return true;
  });

  const plannedColKeys = (activeRound?.plannedColumns || []).map((pc) =>
    makeMatrixColumnKey(pc.material, pc.dosage, pc.unit)
  );

  // 2. Filter rows
  const visibleRows = rows.filter((row) => {
    const s = row.sample;

    // Archive filter
    if (filters.archiveState === 'ACTIVE' && s.isArchived) return false;
    if (filters.archiveState === 'ARCHIVED' && !s.isArchived) return false;

    // Pathogen & Crop multi-select
    if (filters.pathogens.length > 0 && !filters.pathogens.includes(s.pathogen)) return false;
    if (filters.crops.length > 0 && !filters.crops.includes(s.crop)) return false;

    // Text queries
    const q = filters.searchQuery.trim().toLowerCase();
    if (q) {
      const hay = `${row.displayLabel} ${s.internalId} ${s.crop} ${s.region} ${s.variety || ''} ${s.municipality || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }

    const isoQ = filters.isolateQuery.trim().toLowerCase();
    if (isoQ && !row.displayLabel.toLowerCase().includes(isoQ)) return false;

    const smpQ = filters.sampleIdQuery.trim().toLowerCase();
    if (smpQ && !s.internalId.toLowerCase().includes(smpQ)) return false;

    const allRowSampleTests = getRowTests ? getRowTests(row) : (s.results || []);
    const activeRowTests = allRowSampleTests.filter((t) => {
      if (t.isCancelled) return false;
      return row.isolateId ? t.isolateId === row.isolateId : !t.isolateId;
    });

    // Test-level attribute filters (round, date range, category, publish state)
    const hasTestLevelFilter =
      filters.roundFilter !== 'ALL' ||
      Boolean(filters.dateStart) ||
      Boolean(filters.dateEnd) ||
      filters.categories.length > 0 ||
      filters.publishState !== 'ALL';

    if (hasTestLevelFilter && filters.missingFilter === 'NONE') {
      const matchingTests = activeRowTests.filter((t) => {
        if (filters.roundFilter !== 'ALL') {
          if (filters.roundFilter === NO_ROUND_KEY && t.roundId) return false;
          if (filters.roundFilter !== NO_ROUND_KEY && t.roundId !== filters.roundFilter) return false;
        }
        if (filters.dateStart) {
          const day = normalizeTestDateToDayOrMs(t.date).dayKey;
          if (day < filters.dateStart) return false;
        }
        if (filters.dateEnd) {
          const day = normalizeTestDateToDayOrMs(t.date).dayKey;
          if (day > filters.dateEnd) return false;
        }
        if (filters.categories.length > 0 && !filters.categories.includes(t.category)) {
          return false;
        }
        if (filters.publishState === 'PUBLISHED' && !t.published) return false;
        if (filters.publishState === 'UNPUBLISHED' && t.published) return false;
        return true;
      });
      if (matchingTests.length === 0) return false;
    }

    // 4 Missing-results filters (Section 8)
    if (filters.missingFilter === 'NO_RESULTS_AT_ALL') {
      return activeRowTests.length === 0;
    }
    if (filters.missingFilter === 'NO_RESULTS_IN_ROUND') {
      if (!filters.roundFilter || filters.roundFilter === 'ALL') {
        return activeRowTests.length === 0;
      }
      const inRound = activeRowTests.filter((t) =>
        filters.roundFilter === NO_ROUND_KEY ? !t.roundId : t.roundId === filters.roundFilter
      );
      return inRound.length === 0;
    }
    if (filters.missingFilter === 'NO_RESULT_FOR_COLUMN') {
      if (!filters.missingTargetColKey) return true;
      const hasInCol = activeRowTests.some(
        (t) => makeMatrixColumnKey(t.material, t.dosage, t.unit) === filters.missingTargetColKey
      );
      return !hasInCol;
    }
    if (filters.missingFilter === 'PARTIAL_VS_PLAN') {
      if (plannedColKeys.length === 0) return false;
      const coveredPlanned = new Set<string>();
      for (const t of activeRowTests) {
        if (activeRound && t.roundId && t.roundId !== activeRound.id) continue;
        const ck = makeMatrixColumnKey(t.material, t.dosage, t.unit);
        if (plannedColKeys.includes(ck)) coveredPlanned.add(ck);
      }
      return coveredPlanned.size > 0 && coveredPlanned.size < plannedColKeys.length;
    }

    return true;
  });

  return { visibleRows, visibleColumns };
}

/**
 * Formats any Firestore Timestamp, epoch ms, or ISO string in Israel clock ('Asia/Jerusalem')
 * with accurate date and time (dd/mm/yyyy, HH:mm:ss). Never invents timestamps when absent.
 */
export function formatIsraelDateTime(val: any, fallback = 'לא מתועד (רשומה היסטורית)'): string {
  if (!val) return fallback;
  let dateObj: Date | null = null;

  if (typeof val?.toDate === 'function') {
    dateObj = val.toDate();
  } else if (typeof val === 'object' && typeof val.seconds === 'number') {
    dateObj = new Date(val.seconds * 1000 + Math.floor((val.nanoseconds || 0) / 1e6));
  } else if (val instanceof Date) {
    dateObj = val;
  } else if (typeof val === 'string' || typeof val === 'number') {
    const parsed = new Date(val);
    if (!isNaN(parsed.getTime())) dateObj = parsed;
  }

  if (!dateObj || isNaN(dateObj.getTime())) return fallback;

  return new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(dateObj);
}

export function formatIsraelTimeOnly(val: any): string {
  if (!val) return '';
  let dateObj: Date | null = null;
  if (typeof val?.toDate === 'function') {
    dateObj = val.toDate();
  } else if (typeof val === 'object' && typeof val.seconds === 'number') {
    dateObj = new Date(val.seconds * 1000);
  } else {
    const parsed = new Date(val);
    if (!isNaN(parsed.getTime())) dateObj = parsed;
  }
  if (!dateObj || isNaN(dateObj.getTime())) return '';

  return new Intl.DateTimeFormat('he-IL', {
    timeZone: 'Asia/Jerusalem',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dateObj);
}
