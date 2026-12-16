import React, { useState, useMemo } from 'react';
import { X, ClipboardPaste, AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { LabTestRound, SensitivityTest } from '../../types';
import {
  MatrixColumnDef,
  MatrixIsolateRow,
  MatrixRepeatDisplayMode,
  getShortCategoryCode,
} from '../../utils/matrixEngine';
import {
  MatrixOrientation,
  PasteOccupiedPolicy,
  analyzeExcelPaste,
  detectPasteHasHeaders,
  parseClipboardTsv,
} from '../../utils/excelPasteParser';
import {
  DraftNewTestItem,
  DraftUpdateTestItem,
} from '../../utils/matrixDraftReducer';
import { getFracLabelForMaterial } from '../../utils/frac';
import { FracBadge } from '../FracBadge';

interface MatrixPasteModalProps {
  initialClipboardText: string;
  orientation: MatrixOrientation;
  anchorVisualRowIdx: number;
  anchorVisualColIdx: number;
  visibleRows: MatrixIsolateRow[];
  visibleColumns: MatrixColumnDef[];
  displayMode: MatrixRepeatDisplayMode;
  selectedRoundId: string | null;
  rounds: LabTestRound[];
  defaultDate: string;
  defaultPerformer: string;
  getMergedSampleResults: (sampleId: string) => SensitivityTest[];
  onClose: () => void;
  onCommitPasteToDraft: (payload: {
    newTests: DraftNewTestItem[];
    updates: DraftUpdateTestItem[];
  }) => void;
}

export const MatrixPasteModal: React.FC<MatrixPasteModalProps> = ({
  initialClipboardText,
  orientation,
  anchorVisualRowIdx,
  anchorVisualColIdx,
  visibleRows,
  visibleColumns,
  displayMode,
  selectedRoundId,
  rounds,
  defaultDate,
  defaultPerformer,
  getMergedSampleResults,
  onClose,
  onCommitPasteToDraft,
}) => {
  const [rawText, setRawText] = useState(initialClipboardText);
  const rawGrid = useMemo(() => parseClipboardTsv(rawText), [rawText]);

  const [hasHeaders, setHasHeaders] = useState<boolean>(() =>
    detectPasteHasHeaders(rawGrid, orientation, visibleRows, visibleColumns)
  );
  const [occupiedPolicy, setOccupiedPolicy] = useState<PasteOccupiedPolicy>('ADD_REPEAT');
  const [pasteRoundId, setPasteRoundId] = useState<string>(
    selectedRoundId && selectedRoundId !== 'ALL' && selectedRoundId !== '__NO_ROUND__'
      ? selectedRoundId
      : ''
  );
  const [pasteDate, setPasteDate] = useState(defaultDate);
  const [pastePerformer, setPastePerformer] = useState(defaultPerformer);
  const [updateReason, setUpdateReason] = useState('');
  const [visualRowOverrides, setVisualRowOverrides] = useState<Record<number, string>>({});
  const [visualColOverrides, setVisualColOverrides] = useState<Record<number, string>>({});

  const analysis = useMemo(
    () =>
      analyzeExcelPaste({
        rawGrid,
        orientation,
        hasHeaders,
        anchorVisualRowIdx: Math.max(0, anchorVisualRowIdx),
        anchorVisualColIdx: Math.max(0, anchorVisualColIdx),
        visibleRows,
        visibleColumns,
        occupiedPolicy,
        displayMode,
        selectedRoundId: pasteRoundId || selectedRoundId,
        getMergedSampleResults,
        visualRowOverrides,
        visualColOverrides,
      }),
    [
      rawGrid,
      orientation,
      hasHeaders,
      anchorVisualRowIdx,
      anchorVisualColIdx,
      visibleRows,
      visibleColumns,
      occupiedPolicy,
      displayMode,
      pasteRoundId,
      selectedRoundId,
      getMergedSampleResults,
      visualRowOverrides,
      visualColOverrides,
    ]
  );

  const updatesCount = analysis.validCells.filter(
    (c) => c.effectiveAction === 'UPDATE_EXISTING'
  ).length;
  const createsCount = analysis.validCells.filter(
    (c) => c.effectiveAction === 'CREATE_NEW' || c.effectiveAction === 'CREATE_REPEAT'
  ).length;

  const missingUpdateReason = updatesCount > 0 && !updateReason.trim();

  const handleApply = () => {
    if (!analysis.canApplyToDraft || missingUpdateReason) return;

    const newTests: DraftNewTestItem[] = [];
    const updates: DraftUpdateTestItem[] = [];

    for (const cell of analysis.validCells) {
      if (!cell.parsedCategory) continue;

      if (
        cell.effectiveAction === 'CREATE_NEW' ||
        cell.effectiveAction === 'CREATE_REPEAT'
      ) {
        const testId = `pst-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        newTests.push({
          testId,
          sampleId: cell.isolateRow.sampleId,
          sampleInternalId: cell.isolateRow.sampleInternalId,
          isolateId: cell.isolateRow.isolateId,
          isolateLabel: cell.isolateRow.displayLabel,
          material: cell.materialCol.material,
          dosage: cell.materialCol.dosage,
          unit: cell.materialCol.unit,
          rawCategoryInput: cell.parsedCategory,
          category: cell.parsedCategory,
          date: pasteDate,
          performer: pastePerformer.trim() || 'חוקר מעבדה',
          notes: '',
          roundId: pasteRoundId || null,
          replicateNumber: null,
          source: 'EXCEL_PASTE',
        });
      } else if (
        cell.effectiveAction === 'UPDATE_EXISTING' &&
        cell.existingTargetTest
      ) {
        const orig =
          cell.isolateRow.sample.results?.find(
            (t) => t.id === cell.existingTargetTest!.id
          ) || cell.existingTargetTest;

        updates.push({
          testId: orig.id,
          sampleId: cell.isolateRow.sampleId,
          sampleInternalId: cell.isolateRow.sampleInternalId,
          isolateId: cell.isolateRow.isolateId,
          isolateLabel: cell.isolateRow.displayLabel,
          originalTest: orig,
          material: cell.materialCol.material,
          dosage: cell.materialCol.dosage,
          unit: cell.materialCol.unit,
          rawCategoryInput: cell.parsedCategory,
          category: cell.parsedCategory,
          date: pasteDate || orig.date,
          performer: pastePerformer.trim() || orig.user,
          notes: orig.notes || '',
          published: !!orig.published,
          roundId: pasteRoundId || orig.roundId || null,
          replicateNumber: orig.replicateNumber ?? null,
          reason: updateReason.trim(),
          source: 'EXCEL_PASTE',
        });
      }
    }

    onCommitPasteToDraft({ newTests, updates });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl max-w-4xl w-full max-h-[92vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="p-5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-2.5">
            <ClipboardPaste className="w-6 h-6 text-blue-600" />
            <div>
              <h3 className="text-lg font-black text-slate-800">
                תצוגה מקדימה ובדיקת הדבקה מאקסל
              </h3>
              <p className="text-xs text-slate-500">
                הדבקה פועלת על השורות והעמודות הגלויות בלבד ואינה מוחקת ערכים בתאים ריקים
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Paste input box (allows pasting right here if opened via button) */}
          <div>
            <label className="block font-bold text-slate-600 mb-1">
              נתונים שהודבקו מאקסל (מופרדי טאבים — ניתן להדביק כאן עם Ctrl+V):
            </label>
            <textarea
              rows={3}
              value={rawText}
              onChange={(e) => {
                const txt = e.target.value;
                setRawText(txt);
                const g = parseClipboardTsv(txt);
                setHasHeaders(detectPasteHasHeaders(g, orientation, visibleRows, visibleColumns));
                setVisualRowOverrides({});
                setVisualColOverrides({});
              }}
              dir="ltr"
              placeholder="הדבק כאן טווח תאים מאקסל (Ctrl+V)..."
              className="w-full p-3 rounded-xl border border-slate-200 bg-slate-50 font-mono text-xs text-left"
            />
          </div>

          {/* Configuration Controls */}
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3 bg-slate-50 p-4 rounded-2xl border border-slate-200">
            <div className="flex items-center gap-2">
              <input
                id="paste-has-headers"
                type="checkbox"
                checked={hasHeaders}
                onChange={(e) => setHasHeaders(e.target.checked)}
                className="w-4 h-4 accent-blue-600"
              />
              <label htmlFor="paste-has-headers" className="font-bold text-slate-700 cursor-pointer">
                הטווח כולל שורת ועמודת כותרות
              </label>
            </div>

            <div>
              <label className="block font-bold text-slate-600 mb-1">סבב יעד לבדיקות חדשות</label>
              <select
                value={pasteRoundId}
                onChange={(e) => setPasteRoundId(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white font-bold"
              >
                <option value="">ללא סבב</option>
                {rounds.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-bold text-slate-600 mb-1">תאריך ביצוע משותף</label>
              <input
                type="date"
                value={pasteDate}
                onChange={(e) => setPasteDate(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white font-bold"
              />
            </div>

            <div>
              <label className="block font-bold text-slate-600 mb-1">מבצע הבדיקה</label>
              <input
                type="text"
                value={pastePerformer}
                onChange={(e) => setPastePerformer(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white font-bold"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block font-bold text-slate-700 mb-1">
                כאשר כבר קיימת בדיקה בתא היעד:
              </label>
              <select
                value={occupiedPolicy}
                onChange={(e) => setOccupiedPolicy(e.target.value as PasteOccupiedPolicy)}
                className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-white font-bold text-indigo-900"
              >
                <option value="ADD_REPEAT">
                  הוסף כבדיקה חוזרת (שומר את הבדיקות הקודמות ללא דריסה)
                </option>
                <option value="UPDATE_EXISTING">
                  תקן את הבדיקה הקיימת בתא (דורש סיבת תיקון)
                </option>
              </select>
            </div>

            {occupiedPolicy === 'UPDATE_EXISTING' && updatesCount > 0 && (
              <div className="md:col-span-2">
                <label className="block font-bold text-amber-800 mb-1">
                  סיבת תיקון משותפת ({updatesCount} בדיקות קיימות יתוקנו) *
                </label>
                <input
                  type="text"
                  value={updateReason}
                  onChange={(e) => setUpdateReason(e.target.value)}
                  placeholder="הזן סיבה לתיקון הבדיקות הקיימות..."
                  className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/40 font-bold"
                />
              </div>
            )}
          </div>

          {/* Summary Badges */}
          <div className="flex flex-wrap items-center gap-2 font-bold">
            <span className="px-3 py-1.5 rounded-xl bg-blue-50 text-blue-800 border border-blue-200">
              סה״כ תאים עם ערך: {analysis.totalNonEmptyCells}
            </span>
            <span className="px-3 py-1.5 rounded-xl bg-emerald-50 text-emerald-800 border border-emerald-200">
              בדיקות חדשות/חוזרות: {createsCount}
            </span>
            <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-900 border border-amber-200">
              תיקוני בדיקות קיימות: {updatesCount}
            </span>
            <span className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-600 border border-slate-200">
              תאים ריקים שדולגו (ללא מחיקה): {analysis.skippedEmptyCells}
            </span>
          </div>

          {/* Bounds Error */}
          {analysis.boundsError && (
            <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-2xl font-bold flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <span>{analysis.boundsError}</span>
            </div>
          )}

          {/* Header Mismatch / Ambiguity Mapping UI */}
          {(analysis.unmatchedColHeaders.length > 0 ||
            analysis.unmatchedRowHeaders.length > 0) && (
            <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 space-y-3">
              <div className="flex items-center gap-2 font-black text-amber-900 text-sm">
                <AlertTriangle className="w-4 h-4 text-amber-600" />
                <span>נדרשת התאמת כותרות לפני החלת ההדבקה (שיוכים דו־משמעיים או חסרים נחסמו):</span>
              </div>

              {analysis.unmatchedColHeaders.map((uh) => (
                <div key={`col-${uh.index}`} className="flex items-center gap-3">
                  <span className="font-bold text-amber-900 min-w-[180px]">
                    כותרת עמודה „{uh.headerText}” {uh.isAmbiguous ? '(דו־משמעית)' : '(לא זוהתה)'}:
                  </span>
                  <select
                    value={visualColOverrides[uh.index] || ''}
                    onChange={(e) =>
                      setVisualColOverrides((prev) => ({
                        ...prev,
                        [uh.index]: e.target.value,
                      }))
                    }
                    className="flex-1 px-3 py-1.5 rounded-xl border border-amber-300 bg-white font-bold"
                  >
                    <option value="">בחר התאמה מהתצוגה הגלויה...</option>
                    {orientation === 'ISOLATES_ROWS'
                      ? visibleColumns.map((c) => {
                          const fracLbl = getFracLabelForMaterial(c.material);
                          return (
                            <option key={c.colKey} value={c.colKey}>
                              {c.headerLabel}{fracLbl ? ` (${fracLbl})` : ''}
                            </option>
                          );
                        })
                      : visibleRows.map((r) => (
                          <option key={r.rowKey} value={r.rowKey}>
                            {r.displayLabel}
                          </option>
                        ))}
                  </select>
                </div>
              ))}

              {analysis.unmatchedRowHeaders.map((uh) => (
                <div key={`row-${uh.index}`} className="flex items-center gap-3">
                  <span className="font-bold text-amber-900 min-w-[180px]">
                    כותרת שורה „{uh.headerText}”:
                  </span>
                  <select
                    value={visualRowOverrides[uh.index] || ''}
                    onChange={(e) =>
                      setVisualRowOverrides((prev) => ({
                        ...prev,
                        [uh.index]: e.target.value,
                      }))
                    }
                    className="flex-1 px-3 py-1.5 rounded-xl border border-amber-300 bg-white font-bold"
                  >
                    <option value="">בחר התאמה מהתצוגה הגלויה...</option>
                    {orientation === 'ISOLATES_ROWS'
                      ? visibleRows.map((r) => (
                          <option key={r.rowKey} value={r.rowKey}>
                            {r.displayLabel}
                          </option>
                        ))
                      : visibleColumns.map((c) => {
                          const fracLbl = getFracLabelForMaterial(c.material);
                          return (
                            <option key={c.colKey} value={c.colKey}>
                              {c.headerLabel}{fracLbl ? ` (${fracLbl})` : ''}
                            </option>
                          );
                        })}
                  </select>
                </div>
              ))}
            </div>
          )}

          {/* Invalid Cells List */}
          {analysis.invalidCells.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-4 space-y-2">
              <div className="font-black text-red-800 flex items-center gap-2">
                <AlertTriangle className="w-4 h-4" />
                <span>נמצאו {analysis.invalidCells.length} תאים עם שגיאות או חוסר חד־משמעות:</span>
              </div>
              <ul className="space-y-1 max-h-32 overflow-y-auto pr-2">
                {analysis.invalidCells.map((ic, idx) => (
                  <li key={idx} className="text-red-700 font-medium">
                    • תבדיד <strong>{ic.isolateRow.displayLabel}</strong> /{' '}
                    <span dir="ltr" className="inline-flex flex-wrap items-center gap-1">
                      <span>{ic.materialCol.headerLabel}</span>
                      <FracBadge material={ic.materialCol.material} size="xs" />
                    </span>
                    : {ic.error}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Target Range Preview Table */}
          {analysis.validCells.length > 0 && (
            <div className="border border-slate-200 rounded-2xl overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 font-bold text-slate-700 flex items-center gap-2">
                <Info className="w-4 h-4 text-blue-600" />
                <span>תצוגה מקדימה של התאים שיוחלו בטיוטה ({analysis.validCells.length})</span>
              </div>
              <div className="max-h-56 overflow-y-auto">
                <table className="w-full text-right text-xs">
                  <thead className="bg-slate-50 text-slate-500 sticky top-0">
                    <tr>
                      <th className="px-4 py-2">תבדיד / דגימה</th>
                      <th className="px-4 py-2">חומר וריכוז</th>
                      <th className="px-4 py-2">פעולה</th>
                      <th className="px-4 py-2">ערך קודם</th>
                      <th className="px-4 py-2">ערך חדש</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {analysis.validCells.slice(0, 100).map((vc, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2 font-black text-slate-800">
                          {vc.isolateRow.displayLabel}
                        </td>
                        <td className="px-4 py-2 font-bold text-slate-700" dir="ltr">
                          <span className="inline-flex flex-wrap items-center gap-1.5">
                            <span>{vc.materialCol.headerLabel}</span>
                            <FracBadge material={vc.materialCol.material} size="xs" />
                          </span>
                        </td>
                        <td className="px-4 py-2">
                          {vc.effectiveAction === 'CREATE_NEW' && (
                            <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-bold">
                              בדיקה חדשה
                            </span>
                          )}
                          {vc.effectiveAction === 'CREATE_REPEAT' && (
                            <span className="px-2 py-0.5 rounded bg-blue-50 text-blue-700 font-bold">
                              בדיקה חוזרת (+1)
                            </span>
                          )}
                          {vc.effectiveAction === 'UPDATE_EXISTING' && (
                            <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-800 font-bold">
                              תיקון בדיקה קיימת
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-2 text-slate-500 font-bold">
                          {vc.existingTargetTest
                            ? getShortCategoryCode(vc.existingTargetTest.category)
                            : 'ללא'}
                        </td>
                        <td className="px-4 py-2 font-black text-blue-700">
                          {vc.parsedCategory}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500 font-medium">
            ההדבקה כולה תיחשב לפעולה אחת הניתנת לביטול מלא ב-Ctrl+Z (Undo).
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-200/70 text-xs font-bold"
            >
              ביטול
            </button>
            <button
              type="button"
              disabled={!analysis.canApplyToDraft || missingUpdateReason}
              onClick={handleApply}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-black shadow-md shadow-blue-200"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>החל {analysis.validCells.length} תאים לטיוטה</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
