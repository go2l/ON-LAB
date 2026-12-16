import { ResistanceCategory, SensitivityTest } from '../types';
import { stripInvisibleBidiMarks } from './labs';
import { getCanonicalMaterialMatchKey } from './frac';
import {
  MatrixColumnDef,
  MatrixIsolateRow,
  MatrixRepeatDisplayMode,
  getCellTestsForSampleRow,
  normalizeDosageString,
  normalizeUnit,
  parseResistanceCategory,
  resolveCellDisplayState,
} from './matrixEngine';

export type MatrixOrientation = 'ISOLATES_ROWS' | 'MATERIALS_ROWS';
export type PasteOccupiedPolicy = 'ADD_REPEAT' | 'UPDATE_EXISTING';

export interface ParsedPasteCellPreview {
  gridRowIdx: number;
  gridColIdx: number;
  isolateRow: MatrixIsolateRow;
  materialCol: MatrixColumnDef;
  rawText: string;
  parsedCategory: ResistanceCategory | null;
  existingTestsInScope: SensitivityTest[];
  existingTargetTest: SensitivityTest | null;
  effectiveAction: 'CREATE_NEW' | 'CREATE_REPEAT' | 'UPDATE_EXISTING' | 'SKIP_EMPTY' | 'BLOCKED';
  error: string | null;
}

export interface ExcelPasteAnalysis {
  rawGrid: string[][];
  detectedHeadersMode: boolean;
  orientation: MatrixOrientation;
  occupiedPolicy: PasteOccupiedPolicy;
  totalNonEmptyCells: number;
  skippedEmptyCells: number;
  validCells: ParsedPasteCellPreview[];
  invalidCells: ParsedPasteCellPreview[];
  unmatchedRowHeaders: Array<{ index: number; headerText: string }>;
  unmatchedColHeaders: Array<{ index: number; headerText: string; isAmbiguous: boolean }>;
  boundsError: string | null;
  canApplyToDraft: boolean;
}

/**
 * Parses clipboard TSV text from Excel / Google Sheets (supporting quoted newlines and tabs).
 */
export function parseClipboardTsv(rawClipboard: string): string[][] {
  if (!rawClipboard) return [];
  const text = rawClipboard.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else {
      if (ch === '"' && currentCell.length === 0) {
        inQuotes = true;
      } else if (ch === '\t') {
        currentRow.push(currentCell.trim());
        currentCell = '';
      } else if (ch === '\n') {
        currentRow.push(currentCell.trim());
        currentCell = '';
        rows.push(currentRow);
        currentRow = [];
      } else {
        currentCell += ch;
      }
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    rows.push(currentRow);
  }

  // Drop trailing completely empty newline row that Excel appends on Ctrl+C
  while (rows.length > 1 && rows[rows.length - 1].length === 1 && rows[rows.length - 1][0] === '') {
    rows.pop();
  }

  return rows;
}

function matchIsolateHeader(
  headerRaw: string,
  visibleRows: MatrixIsolateRow[]
): { row: MatrixIsolateRow | null; isAmbiguous: boolean } {
  const cleaned = stripInvisibleBidiMarks(headerRaw).trim().toLowerCase();
  if (!cleaned) return { row: null, isAmbiguous: false };

  // Strip optional Hebrew prefix like "תבדיד P001" or "תבדיד 001"
  const strippedPrefix = cleaned.replace(/^תבדיד\s+/i, '').trim();

  const exactMatches = visibleRows.filter(
    (r) =>
      r.displayLabel.toLowerCase() === cleaned ||
      r.displayLabel.toLowerCase() === strippedPrefix ||
      (!r.isSubIsolate &&
        (r.sampleInternalId.toLowerCase() === cleaned ||
          r.sampleInternalId.toLowerCase() === strippedPrefix))
  );

  if (exactMatches.length === 1) return { row: exactMatches[0], isAmbiguous: false };
  if (exactMatches.length > 1) return { row: null, isAmbiguous: true };
  return { row: null, isAmbiguous: false };
}

function stripOptionalFracAnnotation(text: string): string {
  return text
    .replace(/\(\s*FRAC\s+[A-Z0-9]+(?:\s*\+\s*[A-Z0-9]+)*\s*\)/gi, ' ')
    .replace(/\[\s*FRAC\s+[A-Z0-9]+(?:\s*\+\s*[A-Z0-9]+)*\s*\]/gi, ' ')
    .replace(/(?:\s*[—–\-|]\s*)?\bFRAC\s+[A-Z0-9]+(?:\s*\+\s*[A-Z0-9]+)*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchMaterialColumnHeader(
  headerRaw: string,
  visibleColumns: MatrixColumnDef[]
): { col: MatrixColumnDef | null; isAmbiguous: boolean } {
  const rawCleaned = stripInvisibleBidiMarks(headerRaw).replace(/\s+/g, ' ').trim();
  if (!rawCleaned) return { col: null, isAmbiguous: false };
  const cleaned = stripOptionalFracAnnotation(rawCleaned) || rawCleaned;
  const lower = cleaned.toLowerCase();

  // 1. Exact headerLabel match (e.g. "Azoxystrobin — 500 PPM" or with '-'/'–')
  const normDash = lower.replace(/\s*[—–-]\s*/g, ' - ');
  const exactHeader = visibleColumns.filter(
    (c) => c.headerLabel.toLowerCase().replace(/\s*[—–-]\s*/g, ' - ') === normDash
  );
  if (exactHeader.length === 1) return { col: exactHeader[0], isAmbiguous: false };

  // 2. Parse "Material — Dosage Unit" or "Material (Dosage PPM)" or "Material Dosage"
  const partsMatch = cleaned.match(/^(.+?)(?:\s*[—–\-|(]\s*|\s+)(\d+(?:\.\d+)?)\s*(ppm|%|mg\/l)?\)?$/i);
  if (partsMatch) {
    const matKey = getCanonicalMaterialMatchKey(partsMatch[1]);
    const dosPart = normalizeDosageString(partsMatch[2]).toLowerCase();
    const unitPart = partsMatch[3] ? normalizeUnit(partsMatch[3]) : null;

    const matched = visibleColumns.filter((c) => {
      const sameMat = getCanonicalMaterialMatchKey(c.material) === matKey;
      const sameDos = c.dosage.toLowerCase() === dosPart;
      const sameUnit = !unitPart || c.unit.toUpperCase() === unitPart;
      return sameMat && sameDos && sameUnit;
    });

    if (matched.length === 1) return { col: matched[0], isAmbiguous: false };
    if (matched.length > 1) return { col: null, isAmbiguous: true };
  }

  // 3. Material-only header: allowed ONLY if there is a single unambiguous visible column for that material!
  const targetMatKey = getCanonicalMaterialMatchKey(cleaned);
  const byMaterialOnly = visibleColumns.filter(
    (c) => getCanonicalMaterialMatchKey(c.material) === targetMatKey
  );
  if (byMaterialOnly.length === 1) return { col: byMaterialOnly[0], isAmbiguous: false };
  if (byMaterialOnly.length > 1) return { col: null, isAmbiguous: true };

  return { col: null, isAmbiguous: false };
}

/**
 * Auto-detects whether the pasted grid includes row & column headers.
 */
export function detectPasteHasHeaders(
  rawGrid: string[][],
  orientation: MatrixOrientation,
  visibleRows: MatrixIsolateRow[],
  visibleColumns: MatrixColumnDef[]
): boolean {
  if (rawGrid.length < 2 || rawGrid[0].length < 2) return false;
  const topRow = rawGrid[0].slice(1);
  const firstCol = rawGrid.slice(1).map((r) => r[0] || '');

  // If top row cells aren't valid resistance categories and match known column/row headers, it's a header block
  const topHasNonCategory = topRow.some((cell) => cell && !parseResistanceCategory(cell));
  if (!topHasNonCategory) return false;

  if (orientation === 'ISOLATES_ROWS') {
    const colHits = topRow.filter((h) => matchMaterialColumnHeader(h, visibleColumns).col !== null).length;
    const rowHits = firstCol.filter((h) => matchIsolateHeader(h, visibleRows).row !== null).length;
    return colHits > 0 || rowHits > 0;
  } else {
    const colHits = topRow.filter((h) => matchIsolateHeader(h, visibleRows).row !== null).length;
    const rowHits = firstCol.filter((h) => matchMaterialColumnHeader(h, visibleColumns).col !== null).length;
    return colHits > 0 || rowHits > 0;
  }
}

/**
 * Analyzes an Excel clipboard grid against the CURRENTLY VISIBLE (filtered & sorted) rows and columns,
 * in either orientation, without touching hidden rows/columns or silently truncating oversized ranges.
 */
export function analyzeExcelPaste(options: {
  rawGrid: string[][];
  orientation: MatrixOrientation;
  hasHeaders: boolean;
  anchorVisualRowIdx: number;
  anchorVisualColIdx: number;
  visibleRows: MatrixIsolateRow[];
  visibleColumns: MatrixColumnDef[];
  occupiedPolicy: PasteOccupiedPolicy;
  displayMode: MatrixRepeatDisplayMode;
  selectedRoundId: string | null;
  getMergedSampleResults: (sampleId: string) => SensitivityTest[];
  /** Optional explicit user overrides mapping pasted header index -> rowKey or colKey */
  visualRowOverrides?: Record<number, string>;
  visualColOverrides?: Record<number, string>;
}): ExcelPasteAnalysis {
  const {
    rawGrid,
    orientation,
    hasHeaders,
    anchorVisualRowIdx,
    anchorVisualColIdx,
    visibleRows,
    visibleColumns,
    occupiedPolicy,
    displayMode,
    selectedRoundId,
    getMergedSampleResults,
    visualRowOverrides = {},
    visualColOverrides = {},
  } = options;

  const visualRowsCount =
    orientation === 'ISOLATES_ROWS' ? visibleRows.length : visibleColumns.length;
  const visualColsCount =
    orientation === 'ISOLATES_ROWS' ? visibleColumns.length : visibleRows.length;

  const validCells: ParsedPasteCellPreview[] = [];
  const invalidCells: ParsedPasteCellPreview[] = [];
  const unmatchedRowHeaders: Array<{ index: number; headerText: string }> = [];
  const unmatchedColHeaders: Array<{ index: number; headerText: string; isAmbiguous: boolean }> = [];
  let boundsError: string | null = null;
  let totalNonEmptyCells = 0;
  let skippedEmptyCells = 0;

  if (rawGrid.length === 0) {
    return {
      rawGrid,
      detectedHeadersMode: hasHeaders,
      orientation,
      occupiedPolicy,
      totalNonEmptyCells: 0,
      skippedEmptyCells: 0,
      validCells,
      invalidCells,
      unmatchedRowHeaders,
      unmatchedColHeaders,
      boundsError: 'לוח ההעתקה ריק.',
      canApplyToDraft: false,
    };
  }

  const maxGridCols = Math.max(...rawGrid.map((r) => r.length));

  // Resolve target isolateRow & materialCol for each data cell
  const dataStartRow = hasHeaders ? 1 : 0;
  const dataStartCol = hasHeaders ? 1 : 0;
  const dataRowCount = rawGrid.length - dataStartRow;
  const dataColCount = maxGridCols - dataStartCol;

  if (dataRowCount <= 0 || dataColCount <= 0) {
    return {
      rawGrid,
      detectedHeadersMode: hasHeaders,
      orientation,
      occupiedPolicy,
      totalNonEmptyCells: 0,
      skippedEmptyCells: 0,
      validCells,
      invalidCells,
      unmatchedRowHeaders,
      unmatchedColHeaders,
      boundsError: 'בהדבקה עם כותרות נדרשות לפחות שורת נתונים אחת ועמודת נתונים אחת.',
      canApplyToDraft: false,
    };
  }

  // Positional mode: enforce strict bounds check against visible table (never truncate or spill into hidden rows!)
  if (!hasHeaders) {
    if (
      anchorVisualRowIdx < 0 ||
      anchorVisualColIdx < 0 ||
      anchorVisualRowIdx + dataRowCount > visualRowsCount ||
      anchorVisualColIdx + dataColCount > visualColsCount
    ) {
      boundsError = `הטווח שהודבק (${dataRowCount} שורות × ${dataColCount} עמודות) חורג מגבולות התאים הגלויים החל מתא היעד שנבחר (${visualRowsCount - anchorVisualRowIdx} שורות × ${visualColsCount - anchorVisualColIdx} עמודות פנויות בתצוגה). לא בוצע חיתוך אוטומטי כדי למנוע שיוך שגוי.`;
    }
  }

  const rowByKey = new Map(visibleRows.map((r) => [r.rowKey, r]));
  const colByKey = new Map(visibleColumns.map((c) => [c.colKey, c]));

  // Resolve header mappings when hasHeaders === true
  const resolvedVisualRows: Array<MatrixIsolateRow | MatrixColumnDef | null> = [];
  const resolvedVisualCols: Array<MatrixColumnDef | MatrixIsolateRow | null> = [];

  if (hasHeaders) {
    // Visual columns come from rawGrid[0][1..]
    for (let c = 1; c < maxGridCols; c++) {
      const hdr = rawGrid[0][c] || '';
      const overrideKey = visualColOverrides[c];
      if (orientation === 'ISOLATES_ROWS') {
        if (overrideKey && colByKey.has(overrideKey)) {
          resolvedVisualCols[c] = colByKey.get(overrideKey)!;
        } else {
          const m = matchMaterialColumnHeader(hdr, visibleColumns);
          resolvedVisualCols[c] = m.col;
          if (!m.col) {
            unmatchedColHeaders.push({ index: c, headerText: hdr || `(עמודה ${c})`, isAmbiguous: m.isAmbiguous });
          }
        }
      } else {
        if (overrideKey && rowByKey.has(overrideKey)) {
          resolvedVisualCols[c] = rowByKey.get(overrideKey)!;
        } else {
          const m = matchIsolateHeader(hdr, visibleRows);
          resolvedVisualCols[c] = m.row;
          if (!m.row) {
            unmatchedColHeaders.push({ index: c, headerText: hdr || `(עמודה ${c})`, isAmbiguous: m.isAmbiguous });
          }
        }
      }
    }

    // Visual rows come from rawGrid[1..][0]
    for (let r = 1; r < rawGrid.length; r++) {
      const hdr = rawGrid[r][0] || '';
      const overrideKey = visualRowOverrides[r];
      if (orientation === 'ISOLATES_ROWS') {
        if (overrideKey && rowByKey.has(overrideKey)) {
          resolvedVisualRows[r] = rowByKey.get(overrideKey)!;
        } else {
          const m = matchIsolateHeader(hdr, visibleRows);
          resolvedVisualRows[r] = m.row;
          if (!m.row) {
            unmatchedRowHeaders.push({ index: r, headerText: hdr || `(שורה ${r})` });
          }
        }
      } else {
        if (overrideKey && colByKey.has(overrideKey)) {
          resolvedVisualRows[r] = colByKey.get(overrideKey)!;
        } else {
          const m = matchMaterialColumnHeader(hdr, visibleColumns);
          resolvedVisualRows[r] = m.col;
          if (!m.col) {
            unmatchedRowHeaders.push({ index: r, headerText: hdr || `(שורה ${r})` });
          }
        }
      }
    }
  }

  // Analyze every data cell
  for (let r = dataStartRow; r < rawGrid.length; r++) {
    for (let c = dataStartCol; c < maxGridCols; c++) {
      const rawCellText = stripInvisibleBidiMarks(rawGrid[r]?.[c] ?? '').trim();

      if (!rawCellText) {
        skippedEmptyCells++;
        continue;
      }

      totalNonEmptyCells++;

      let isolateRow: MatrixIsolateRow | null = null;
      let materialCol: MatrixColumnDef | null = null;

      if (hasHeaders) {
        if (orientation === 'ISOLATES_ROWS') {
          isolateRow = (resolvedVisualRows[r] as MatrixIsolateRow) || null;
          materialCol = (resolvedVisualCols[c] as MatrixColumnDef) || null;
        } else {
          materialCol = (resolvedVisualRows[r] as MatrixColumnDef) || null;
          isolateRow = (resolvedVisualCols[c] as MatrixIsolateRow) || null;
        }
      } else {
        const vRowIdx = anchorVisualRowIdx + (r - dataStartRow);
        const vColIdx = anchorVisualColIdx + (c - dataStartCol);
        if (orientation === 'ISOLATES_ROWS') {
          isolateRow = visibleRows[vRowIdx] || null;
          materialCol = visibleColumns[vColIdx] || null;
        } else {
          materialCol = visibleColumns[vRowIdx] || null;
          isolateRow = visibleRows[vColIdx] || null;
        }
      }

      if (!isolateRow || !materialCol) {
        continue;
      }

      const parsedCat = parseResistanceCategory(rawCellText);
      const mergedTests = getMergedSampleResults(isolateRow.sampleId);
      const cellTests = getCellTestsForSampleRow(isolateRow, materialCol, mergedTests);
      const resolved = resolveCellDisplayState({
        allCellTests: cellTests,
        displayMode,
        selectedRoundId,
        serverMeta: isolateRow.sample.testServerMeta,
      });

      let effectiveAction: ParsedPasteCellPreview['effectiveAction'] = 'CREATE_NEW';
      let existingTargetTest: SensitivityTest | null = null;
      let cellError: string | null = null;

      if (!parsedCat) {
        effectiveAction = 'BLOCKED';
        cellError = `ערך לא מזוהה („${rawCellText}”) — מותר: HS, S, RS, T, R`;
      } else if (resolved.scopedTests.length === 0) {
        effectiveAction = resolved.totalActiveCount > 0 ? 'CREATE_REPEAT' : 'CREATE_NEW';
      } else if (occupiedPolicy === 'ADD_REPEAT') {
        effectiveAction = 'CREATE_REPEAT';
      } else {
        // UPDATE_EXISTING requested
        if (resolved.scopedTests.length > 1 || resolved.isAmbiguousLatest) {
          effectiveAction = 'BLOCKED';
          cellError = `בתא זה קיימות ${resolved.scopedTests.length} בדיקות פעילות — לא ניתן לדרוס ללא בחירת סבב ספציפי או בחירת „הוסף כבדיקה חוזרת”.`;
        } else {
          effectiveAction = 'UPDATE_EXISTING';
          existingTargetTest = resolved.scopedTests[0];
        }
      }

      const previewItem: ParsedPasteCellPreview = {
        gridRowIdx: r,
        gridColIdx: c,
        isolateRow,
        materialCol,
        rawText: rawCellText,
        parsedCategory: parsedCat,
        existingTestsInScope: resolved.scopedTests,
        existingTargetTest,
        effectiveAction,
        error: cellError,
      };

      if (cellError) {
        invalidCells.push(previewItem);
      } else {
        validCells.push(previewItem);
      }
    }
  }

  const canApplyToDraft =
    !boundsError &&
    unmatchedRowHeaders.length === 0 &&
    unmatchedColHeaders.length === 0 &&
    invalidCells.length === 0 &&
    validCells.length > 0;

  return {
    rawGrid,
    detectedHeadersMode: hasHeaders,
    orientation,
    occupiedPolicy,
    totalNonEmptyCells,
    skippedEmptyCells,
    validCells,
    invalidCells,
    unmatchedRowHeaders,
    unmatchedColHeaders,
    boundsError,
    canApplyToDraft,
  };
}
