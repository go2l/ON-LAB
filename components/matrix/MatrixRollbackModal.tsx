import React, { useState, useEffect } from 'react';
import { X, RotateCcw, AlertTriangle, CheckCircle2, Lock } from 'lucide-react';
import { LabSaveBatch } from '../../types';
import {
  RollbackCheckResult,
  checkOneStepRollbackEligibility,
} from '../../utils/labPersistenceService';
import { formatIsraelDateTime, getShortCategoryCode } from '../../utils/matrixEngine';
import { FracBadge } from '../FracBadge';

interface MatrixRollbackModalProps {
  lab: string;
  latestBatch: LabSaveBatch | null;
  partialBatch: LabSaveBatch | null;
  hasActiveWindowLock: boolean;
  hasOpenDirtyDraft: boolean;
  onDiscardDraft: () => void;
  onClose: () => void;
  onExecuteRollback: (params: {
    targetBatchId: string;
    reason: string;
    rollbackIdempotencyKey: string;
  }) => Promise<void>;
}

export const MatrixRollbackModal: React.FC<MatrixRollbackModalProps> = ({
  lab,
  latestBatch,
  partialBatch,
  hasActiveWindowLock,
  hasOpenDirtyDraft,
  onDiscardDraft,
  onClose,
  onExecuteRollback,
}) => {
  const [checking, setChecking] = useState(true);
  const [eligibility, setEligibility] = useState<RollbackCheckResult | null>(null);
  const [reason, setReason] = useState('');
  const [confirmedCheck, setConfirmedCheck] = useState(false);
  const [draftSettled, setDraftSettled] = useState(!hasOpenDirtyDraft);
  const [isExecuting, setIsExecuting] = useState(false);
  const [execError, setExecError] = useState<string | null>(null);

  const [rollbackIdempotencyKey] = useState(() =>
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? `rbk-idem-${crypto.randomUUID()}`
      : `rbk-idem-${Date.now()}`
  );

  useEffect(() => {
    let mounted = true;
    setChecking(true);
    checkOneStepRollbackEligibility({ lab, latestBatch, partialBatch })
      .then((res) => {
        if (mounted) {
          setEligibility(res);
          setChecking(false);
        }
      })
      .catch((err) => {
        if (mounted) {
          setEligibility({ canRollback: false, blockReason: err?.message || String(err) });
          setChecking(false);
        }
      });
    return () => {
      mounted = false;
    };
  }, [lab, latestBatch, partialBatch]);

  const canSubmit =
    !checking &&
    !isExecuting &&
    hasActiveWindowLock &&
    draftSettled &&
    eligibility?.canRollback === true &&
    Boolean(reason.trim()) &&
    confirmedCheck;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit || !eligibility?.targetBatch) return;
    setIsExecuting(true);
    setExecError(null);
    try {
      await onExecuteRollback({
        targetBatchId: eligibility.targetBatch.id,
        reason: reason.trim(),
        rollbackIdempotencyKey,
      });
      onClose();
    } catch (err: any) {
      setExecError(err?.message || 'שגיאה בביצוע השחזור.');
    } finally {
      setIsExecuting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl max-w-3xl w-full max-h-[92vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="p-5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <RotateCcw className="w-6 h-6 text-indigo-600" />
            <div>
              <h3 className="text-lg font-black text-slate-800">
                שחזור למצב שלפני השמירה האחרונה במעבדה
              </h3>
              <p className="text-xs text-slate-500">
                מאפשר חזרה שמירה אחת אחורה בלבד (מהמטריצה או מההזנה הידנית) ללא דריסת נתונים אחרים
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isExecuting}
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {!hasActiveWindowLock && (
            <div className="bg-amber-50 border border-amber-300 text-amber-900 p-4 rounded-2xl font-bold flex items-center gap-2.5">
              <Lock className="w-5 h-5 text-amber-600 shrink-0" />
              <span>
                נדרשת נעילת עריכה תקפה לפני ביצוע שחזור. לחץ על „התחל עריכה” תחילה לרכישת נעילה.
              </span>
            </div>
          )}

          {hasOpenDirtyDraft && !draftSettled && (
            <div className="bg-amber-50 border border-amber-300 text-amber-950 p-4 rounded-2xl space-y-2.5">
              <p className="font-bold">
                קיימת כעת טיוטה פתוחה עם שינויים שטרם נשמרו. יש להסדיר את הטיוטה לפני ביצוע שחזור:
              </p>
              <button
                type="button"
                onClick={() => {
                  onDiscardDraft();
                  setDraftSettled(true);
                }}
                className="px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold"
              >
                נקה את הטיוטה הפתוחה והמשך לשחזור
              </button>
            </div>
          )}

          {checking ? (
            <div className="py-12 text-center text-slate-500 font-bold">
              בודק תקינות וזכאות לשחזור מול הנתונים העדכניים בשרת...
            </div>
          ) : !eligibility?.canRollback ? (
            <div className="bg-red-50 border border-red-200 text-red-800 p-4 rounded-2xl font-bold flex items-start gap-2.5">
              <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
              <span>{eligibility?.blockReason || 'השמירה האחרונה אינה ניתנת לשחזור.'}</span>
            </div>
          ) : (
            eligibility.targetBatch && (
              <>
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-2">
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <div>
                      <span className="text-slate-400 font-bold block">מבצע השמירה האחרונה</span>
                      <span className="font-black text-slate-800">
                        {eligibility.targetBatch.actorName} ({eligibility.targetBatch.actorEmail})
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 font-bold block">מועד השמירה (שעון ישראל)</span>
                      <span className="font-black text-slate-800" dir="ltr">
                        {formatIsraelDateTime(eligibility.targetBatch.serverTimestamp)}
                      </span>
                    </div>
                    <div>
                      <span className="text-slate-400 font-bold block">מקור השמירה</span>
                      <span className="font-black text-indigo-700">
                        {eligibility.targetBatch.source === 'EXCEL_PASTE'
                          ? 'הדבקה מאקסל במטריצה'
                          : eligibility.targetBatch.source === 'MANUAL_FORM'
                          ? 'ממשק ההזנה הידני'
                          : 'מטריצת תוצאות מעבדה'}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Exact preview of what will be reverted */}
                <div className="border border-slate-200 rounded-2xl overflow-hidden">
                  <div className="bg-slate-50 px-4 py-2.5 border-b border-slate-200 font-bold text-slate-700">
                    פירוט השינויים שיוחזרו בשחזור ({eligibility.targetBatch.deltas.length} בדיקות):
                  </div>
                  <div className="max-h-52 overflow-y-auto">
                    <table className="w-full text-right text-xs">
                      <thead className="bg-slate-50 text-slate-500 sticky top-0">
                        <tr>
                          <th className="px-3.5 py-2">תבדיד</th>
                          <th className="px-3.5 py-2">חומר וריכוז</th>
                          <th className="px-3.5 py-2">מה נעשה בשמירה</th>
                          <th className="px-3.5 py-2">מה יקרה בשחזור</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {eligibility.targetBatch.deltas.map((d, i) => (
                          <tr key={i}>
                            <td className="px-3.5 py-2 font-black">{d.isolateLabel}</td>
                            <td className="px-3.5 py-2 font-bold" dir="ltr">
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span>
                                  {d.after.material} — {d.after.dosage} {d.after.unit || 'PPM'}
                                </span>
                                <FracBadge material={d.after.material} size="xs" />
                              </span>
                            </td>
                            <td className="px-3.5 py-2">
                              {d.operation === 'CREATE' &&
                                `נוצרה בדיקה (${getShortCategoryCode(d.after.category)})`}
                              {d.operation === 'UPDATE' &&
                                `עודכנה מ-${getShortCategoryCode(d.before?.category)} ל-${getShortCategoryCode(d.after.category)}`}
                              {d.operation === 'CANCEL' &&
                                `בוטלה בדיקה (${getShortCategoryCode(d.before?.category)})`}
                            </td>
                            <td className="px-3.5 py-2 font-bold text-indigo-700">
                              {d.operation === 'CREATE' && 'תסומן כמבוטלת ותישמר בהיסטוריה'}
                              {d.operation === 'UPDATE' &&
                                `יוחזר הערך הקודם (${getShortCategoryCode(d.before?.category)})`}
                              {d.operation === 'CANCEL' &&
                                `תוחזר למצב פעיל (${getShortCategoryCode(d.before?.category)})`}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    סיבת השחזור (חובה לתיעוד ביומן הביקורת) *
                  </label>
                  <input
                    type="text"
                    required
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="לדוגמה: הדבקת עמודה שגויה בסבב הבדיקה..."
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 font-bold"
                  />
                </div>

                <label className="flex items-center gap-2 font-bold text-slate-800 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={confirmedCheck}
                    onChange={(e) => setConfirmedCheck(e.target.checked)}
                    className="w-4 h-4 accent-indigo-600"
                  />
                  <span>
                    אני מאשר את שחזור השמירה האחרונה. ידוע לי שלא תתאפשר שרשרת שחזורים נוספת אחורה עד לשמירה רגילה חדשה.
                  </span>
                </label>
              </>
            )
          )}

          {execError && (
            <div className="bg-red-50 border border-red-200 text-red-800 p-3 rounded-xl font-bold">
              {execError}
            </div>
          )}

          <div className="pt-3 border-t border-slate-100 flex justify-end gap-2">
            <button
              type="button"
              disabled={isExecuting}
              onClick={onClose}
              className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
            >
              סגור
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 text-white font-black shadow-md shadow-indigo-200"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{isExecuting ? 'מבצע שחזור...' : 'אשר ובצע שחזור'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
