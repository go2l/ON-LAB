import * as XLSX from 'xlsx';
import { DisclaimerVersionDefinition } from '../types';
import {
  DISCLAIMER_EXCEL_SHEET_NAME,
  DISCLAIMER_SYSTEM_NAME,
  formatIsraelDateTime,
  getBuiltInActiveDisclaimer,
} from './disclaimerCatalog';

/**
 * Builds the dedicated 'משמעות הנתונים' worksheet (Section 18) with:
 * - System name: ON-LAB-IL
 * - Disclaimer title
 * - Verbatim full disclaimer text (all paragraphs, unchanged)
 * - Active disclaimer version at export time
 * - Export date & time (Israel timezone)
 * - Hebrew RTL layout, wide column with wrapText, and comfortable paragraph spacing.
 *
 * Existing data worksheets are NEVER modified by this helper.
 */
export function buildDisclaimerWorksheet(
  activeDisclaimer: DisclaimerVersionDefinition = getBuiltInActiveDisclaimer(),
  exportedAt: Date = new Date()
): XLSX.WorkSheet {
  const formattedExportTime = formatIsraelDateTime(exportedAt);

  const rows: string[][] = [
    [`שם המערכת: ${DISCLAIMER_SYSTEM_NAME}`],
    [`גרסת ההבהרה: ${activeDisclaimer.version}`],
    [`תאריך ושעת הפקת הקובץ: ${formattedExportTime}`],
    [''],
    [activeDisclaimer.title],
    [''],
  ];

  activeDisclaimer.paragraphs.forEach((paragraph, idx) => {
    rows.push([paragraph]);
    if (idx < activeDisclaimer.paragraphs.length - 1) {
      rows.push(['']);
    }
  });

  const ws = XLSX.utils.aoa_to_sheet(rows);

  // Set RTL direction on the worksheet
  ws['!views'] = [{ rightToLeft: true }];

  // Wide column for comfortable reading in Hebrew with text wrapping
  ws['!cols'] = [{ wch: 115 }];

  // Compute comfortable row heights for wrapped paragraphs & spacers
  ws['!rows'] = rows.map((row, rowIdx) => {
    const text = row[0] || '';
    if (!text) {
      return { hpt: 12 };
    }
    if (rowIdx === 4) {
      // Title row
      return { hpt: 28 };
    }
    if (rowIdx <= 2) {
      // Metadata rows
      return { hpt: 22 };
    }
    const estimatedLines = Math.max(2, Math.ceil(text.length / 95));
    return { hpt: estimatedLines * 18 + 10 };
  });

  // Apply cell alignment metadata (wrapText + RTL reading order) for viewers supporting cell `.s`
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:A1');
  for (let r = range.s.r; r <= range.e.r; r++) {
    const addr = XLSX.utils.encode_cell({ r, c: 0 });
    const cell = ws[addr];
    if (cell) {
      const isTitle = r === 4;
      const isMeta = r <= 2;
      (cell as any).s = {
        font: {
          name: 'Arial',
          sz: isTitle ? 14 : 11,
          bold: isTitle || isMeta,
        },
        alignment: {
          wrapText: true,
          horizontal: 'right',
          vertical: 'top',
          readingOrder: 2, // RTL in OOXML
        },
      };
    }
  }

  return ws;
}

/**
 * Appends the separate 'משמעות הנתונים' worksheet to an Excel workbook
 * without altering any existing data worksheets or table structures.
 */
export function appendDisclaimerSheetToWorkbook(
  wb: XLSX.WorkBook,
  activeDisclaimer: DisclaimerVersionDefinition = getBuiltInActiveDisclaimer(),
  exportedAt: Date = new Date()
): void {
  if (!wb.Workbook) {
    wb.Workbook = { Views: [{ RTL: true }] };
  } else if (!wb.Workbook.Views || wb.Workbook.Views.length === 0) {
    wb.Workbook.Views = [{ RTL: true }];
  }

  const ws = buildDisclaimerWorksheet(activeDisclaimer, exportedAt);

  let targetName = DISCLAIMER_EXCEL_SHEET_NAME;
  if (wb.SheetNames.includes(targetName)) {
    let suffix = 2;
    while (wb.SheetNames.includes(`${DISCLAIMER_EXCEL_SHEET_NAME} (${suffix})`)) {
      suffix++;
    }
    targetName = `${DISCLAIMER_EXCEL_SHEET_NAME} (${suffix})`;
  }

  XLSX.utils.book_append_sheet(wb, ws, targetName);
}
