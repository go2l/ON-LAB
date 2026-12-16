import React, { useState, useMemo } from 'react';
import {
  X,
  CheckCircle2,
  AlertTriangle,
  Globe,
  ShieldCheck,
  ArrowLeft,
} from 'lucide-react';
import {
  DraftValidationSummary,
  ReviewedDraftItem,
} from '../../utils/matrixDraftReducer';
import { MatrixSaveOperation } from '../../utils/labPersistenceService';
import { getShortCategoryCode } from '../../utils/matrixEngine';
import { FracBadge } from '../FracBadge';

interface MatrixReviewModalProps {
  validation: DraftValidationSummary;
  isSubmitting: boolean;
  onClose: () => void;
  onApplySharedReason: (reason: string) => void;
  onConfirmSave: (params: {
    operations: MatrixSaveOperation[];
    excludedErrorTestIds: Set<string>;
    batchId: string;
    idempotencyKey: string;
  }) => Promise<void>;
}

export const MatrixReviewModal: React.FC<MatrixReviewModalProps> = ({
  validation,
  isSubmitting,
  onClose,
  onApplySharedReason,
  onConfirmSave,
}) => {
  const [sharedReasonInput, setSharedReasonInput] = useState('');
  const [excludeErroredRows, setExcludeErroredRows] = useState(false);

  // Stable idempotency key for this exact review modal instance (prevents double-click duplicates!)
  const [reviewSessionKeys] = useState(() => {
    const uid =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    return {
      batchId: `bat-${uid}`,
      idempotencyKey: `idem-${uid}`,
    };
  });

  const validItems = useMemo(
    () => validation.items.filter((i) => i.saveOperation !== null),
    [validation.items]
  );
  const erroredItems = useMemo(
    () => validation.items.filter((i) => i.saveOperation === null),
    [validation.items]
  );

  const canProceedWithSave =
    !isSubmitting &&
    validItems.length > 0 &&
    (erroredItems.length === 0 || excludeErroredRows);

  const handleConfirm = async () => {
    if (!canProceedWithSave) return;
    const ops = validItems.map((i) => i.saveOperation!);
    const excludedSet = new Set(erroredItems.map((i) => i.testId));
    await onConfirmSave({
      operations: ops,
      excludedErrorTestIds: excludedSet,
      batchId: reviewSessionKeys.batchId,
      idempotencyKey: reviewSessionKeys.idempotencyKey,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl max-w-5xl w-full max-h-[92vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 bg-slate-50/70 flex items-start justify-between gap-3">
          <div>
            <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
              <ShieldCheck className="w-6 h-6 text-blue-600" />
              סקירת שינויים ובדיקת תקינות לפני שמירה לאתר
            </h3>
            <p className="text-xs font-bold text-slate-600 mt-1" data-testid="review-summary-strip">
              {validation.newCount} בדיקות חדשות · {validation.updatedCount} בדיקות שתוקנו ·{' '}
              {validation.cancelledCount} בדיקות לביטול · {validation.errorCount} שגיאות
            </p>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {/* Public Map Impact Highlight (Section 17) */}
          {validation.publicMapImpactCount > 0 && (
            <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-4 flex items-start gap-3 text-amber-950">
              <Globe className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-black block">
                  השפעה על המפה הציבורית ({validation.publicMapImpactCount} בדיקות):
                </span>
                <span>
                  שמירה זו כוללת תיקון או ביטול של תוצאות שכבר מפורסמות במפה הציבורית. השינוי ישתקף מיד בתצוגה הציבורית לאחר האישור. (תוצאות חדשות נשמרות כלא-מפורסמות כברירת מחדל).
                </span>
              </div>
            </div>
          )}

          {/* Shared Reason Bulk Applier */}
          {(validation.updatedCount > 0 || validation.cancelledCount > 0) && (
            <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center gap-3">
              <span className="font-bold text-slate-700 shrink-0">
                סיבה משותפת לתיקונים/ביטולים חסרי סיבה:
              </span>
              <input
                type="text"
                value={sharedReasonInput}
                onChange={(e) => setSharedReasonInput(e.target.value)}
                placeholder="הקלד נימוק משותף..."
                className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
              />
              <button
                type="button"
                disabled={!sharedReasonInput.trim()}
                onClick={() => {
                  onApplySharedReason(sharedReasonInput);
                  setSharedReasonInput('');
                }}
                className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-bold shrink-0"
              >
                החל סיבה משותפת
              </button>
            </div>
          )}

          {/* Errored Rows Exclusion Option (Section 17) */}
          {erroredItems.length > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center gap-2 font-black text-red-800">
                <AlertTriangle className="w-5 h-5 text-red-600 shrink-0" />
                <span>
                  נמצאו {erroredItems.length} שורות עם שגיאות או התנגשויות — שורות אלו לא יישמרו באתר.
                </span>
              </div>
              {validItems.length > 0 && (
                <label className="flex items-center gap-2 font-bold text-red-900 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={excludeErroredRows}
                    onChange={(e) => setExcludeErroredRows(e.target.checked)}
                    className="w-4 h-4 accent-red-600"
                  />
                  <span>
                    הוצא את {erroredItems.length} השורות השגויות מהשמירה הנוכחית (השאר אותן בטיוטה לתיקון) ושמור כעת את {validItems.length} השורות התקינות בלבד
                  </span>
                </label>
              )}
            </div>
          )}

          {/* Detailed Operations Table */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden">
            <table className="w-full text-right text-xs">
              <thead className="bg-slate-50 text-slate-500 font-bold border-b border-slate-200">
                <tr>
                  <th className="px-3.5 py-3">סוג פעולה</th>
                  <th className="px-3.5 py-3">תבדיד / דגימה</th>
                  <th className="px-3.5 py-3">חומר וריכוז</th>
                  <th className="px-3.5 py-3">לפני ← אחרי</th>
                  <th className="px-3.5 py-3">תאריך ומבצע</th>
                  <th className="px-3.5 py-3">סיבה / תקינות</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {validation.items.map((item: ReviewedDraftItem) => {
                  const hasErr = item.errors.length > 0 || !!item.conflictError;
                  return (
                    <tr
                      key={item.testId}
                      className={hasErr ? 'bg-red-50/60' : 'hover:bg-slate-50/70'}
                    >
                      <td className="px-3.5 py-3 whitespace-nowrap">
                        {item.operation === 'CREATE' && (
                          <span className="px-2 py-0.5 rounded-md bg-emerald-100 text-emerald-800 font-black">
                            חדשה
                          </span>
                        )}
                        {item.operation === 'UPDATE' && (
                          <span className="px-2 py-0.5 rounded-md bg-amber-100 text-amber-900 font-black">
                            תיקון
                          </span>
                        )}
                        {item.operation === 'CANCEL' && (
                          <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800 font-black">
                            ביטול
                          </span>
                        )}
                        {item.affectsPublicMap && (
                          <span className="mr-1 px-1.5 py-0.5 rounded bg-amber-200 text-amber-950 text-[10px] font-bold">
                            מפורסם במפה
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 font-black text-slate-800">
                        {item.isolateLabel}
                      </td>
                      <td className="px-3.5 py-3 font-bold text-slate-700" dir="ltr">
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span>
                            {item.material} — {item.dosage} {item.unit}
                          </span>
                          <FracBadge material={item.material} size="xs" />
                        </span>
                      </td>
                      <td className="px-3.5 py-3 font-bold">
                        {item.operation === 'CREATE' ? (
                          <span className="text-emerald-700 font-black">
                            {item.parsedCategory || item.rawCategoryInput}
                          </span>
                        ) : item.operation === 'CANCEL' ? (
                          <span className="text-rose-700 line-through">
                            {item.before ? getShortCategoryCode(item.before.category) : ''} → מבוטלת
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5">
                            <span className="text-slate-500">
                              {item.before ? getShortCategoryCode(item.before.category) : '-'}
                            </span>
                            <ArrowLeft className="w-3 h-3 text-slate-400" />
                            <span className="text-blue-700 font-black">
                              {item.parsedCategory
                                ? getShortCategoryCode(item.parsedCategory)
                                : item.rawCategoryInput}
                            </span>
                          </span>
                        )}
                      </td>
                      <td className="px-3.5 py-3 text-slate-600">
                        <div>{item.date?.slice(0, 10)}</div>
                        <div className="text-[11px] text-slate-400">{item.performer}</div>
                      </td>
                      <td className="px-3.5 py-3">
                        {item.reason && (
                          <div className="text-slate-700 font-medium mb-1">
                            סיבה: {item.reason}
                          </div>
                        )}
                        {item.suspectedDuplicateWarning && (
                          <div className="text-amber-700 font-bold">
                            ⚠ {item.suspectedDuplicateWarning}
                          </div>
                        )}
                        {item.conflictError && (
                          <div className="text-red-700 font-black">
                            ⚡ {item.conflictError}
                          </div>
                        )}
                        {item.errors.map((er, i) => (
                          <div key={i} className="text-red-600 font-bold">
                            ✕ {er}
                          </div>
                        ))}
                        {!hasErr && !item.suspectedDuplicateWarning && (
                          <span className="text-emerald-600 font-bold">תקין לשמירה ✓</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Footer */}
        <div className="p-4 border-t border-slate-100 bg-slate-50 flex items-center justify-between gap-3">
          <span className="text-[11px] text-slate-500 font-medium">
            השמירה מתבצעת באופן אטומי ומבוקר ומתועדת ביומן הביקורת עם חותמת זמן מהשרת. נעילת העריכה תישמר עד ליציאה ממצב עריכה.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-200/70 text-xs font-bold"
            >
              חזרה לטיוטה
            </button>
            <button
              type="button"
              disabled={!canProceedWithSave}
              onClick={handleConfirm}
              data-testid="confirm-matrix-save-btn"
              className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-black shadow-md shadow-blue-200"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>
                {isSubmitting
                  ? 'שומר נתונים בשרת...'
                  : `אשר ושמור (${validItems.length} שינויים)`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
