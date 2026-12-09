import React, { useState, useMemo } from 'react';
import { X, History, Search } from 'lucide-react';
import { LabAuditActionType, LabAuditEvent, LabTestRound } from '../../types';
import { formatIsraelDateTime } from '../../utils/matrixEngine';
import { formatLabDisplayName } from '../../utils/labs';

interface MatrixAuditHistoryModalProps {
  events: LabAuditEvent[];
  rounds: LabTestRound[];
  isSystemAdmin: boolean;
  onClose: () => void;
}

const ACTION_LABELS: Record<LabAuditActionType, string> = {
  TEST_CREATED: 'יצירת בדיקה',
  TEST_UPDATED: 'תיקון בדיקה',
  TEST_CANCELLED: 'ביטול בדיקה',
  TEST_RESTORED: 'שחזור בדיקה שבוטלה',
  TEST_PUBLISHED: 'פרסום למפה',
  TEST_UNPUBLISHED: 'הסרת פרסום ממפה',
  BATCH_SAVED: 'שמירה מרוכזת',
  BATCH_ROLLBACK: 'שחזור שמירה אחרונה',
  SAVE_BLOCKED_OR_FAILED: 'ניסיון שמירה שנחסם/נכשל',
  ROUND_CREATED: 'יצירת סבב בדיקה',
  ROUND_UPDATED: 'עדכון סבב בדיקה',
  ISOLATE_ADDED: 'הוספת תבדיד',
  LOCK_ACQUIRED: 'רכישת נעילת עריכה',
  LOCK_RELEASED: 'שחרור נעילת עריכה',
  LOCK_EXPIRED: 'פקיעת נעילת עריכה',
  LOCK_FORCE_RELEASED: 'שחרור/העברת נעילה מנהלית',
  MATRIX_EXPORTED: 'ייצוא נתונים לאקסל',
};

export const MatrixAuditHistoryModal: React.FC<MatrixAuditHistoryModalProps> = ({
  events,
  rounds,
  isSystemAdmin,
  onClose,
}) => {
  const [searchQ, setSearchQ] = useState('');
  const [actionFilter, setActionFilter] = useState<string>('ALL');
  const [roundFilter, setRoundFilter] = useState<string>('ALL');
  const [batchIdFilter, setBatchIdFilter] = useState<string>('');
  const [dateStart, setDateStart] = useState('');
  const [dateEnd, setDateEnd] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const roundMap = useMemo(() => new Map(rounds.map((r) => [r.id, r.name])), [rounds]);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (actionFilter !== 'ALL' && ev.actionType !== actionFilter) return false;
      if (roundFilter !== 'ALL' && ev.roundId !== roundFilter) return false;
      if (batchIdFilter.trim() && !(ev.saveBatchId || '').includes(batchIdFilter.trim())) {
        return false;
      }

      if (dateStart || dateEnd) {
        const ms =
          typeof ev.serverTimestamp?.toMillis === 'function'
            ? ev.serverTimestamp.toMillis()
            : ev.serverTimestamp?.seconds
            ? ev.serverTimestamp.seconds * 1000
            : 0;
        if (ms > 0) {
          const day = new Date(ms).toISOString().slice(0, 10);
          if (dateStart && day < dateStart) return false;
          if (dateEnd && day > dateEnd) return false;
        }
      }

      const q = searchQ.trim().toLowerCase();
      if (q) {
        const hay = `${ev.description} ${ev.actorName} ${ev.actorEmail} ${ev.sampleInternalId || ''} ${ev.isolateLabel || ''} ${ev.testId || ''} ${ev.saveBatchId || ''} ${ev.reason || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, actionFilter, roundFilter, batchIdFilter, dateStart, dateEnd, searchQ]);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 animate-fade-in"
      dir="rtl"
    >
      <div className="bg-white rounded-3xl max-w-5xl w-full max-h-[92vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden">
        <div className="p-5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <History className="w-6 h-6 text-blue-600" />
            <div>
              <h3 className="text-lg font-black text-slate-800">
                יומן ביקורת והיסטוריית שינויים במעבדה ({filteredEvents.length})
              </h3>
              <p className="text-xs text-slate-500">
                חותמות הזמן נקבעות בשרת ומוצגות לפי שעון ישראל. הרשומות חסינות מפני עריכה או מחיקה.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Filters */}
        <div className="p-4 border-b border-slate-100 bg-slate-50/40 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-5 gap-2.5 text-xs">
          <div className="relative md:col-span-2">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-2.5" />
            <input
              type="text"
              value={searchQ}
              onChange={(e) => setSearchQ(e.target.value)}
              placeholder="חפש לפי תבדיד, דגימה, בדיקה, משתמש או תיאור..."
              className="w-full pr-9 pl-3 py-2 rounded-xl border border-slate-200 bg-white"
            />
          </div>

          <select
            value={actionFilter}
            onChange={(e) => setActionFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
          >
            <option value="ALL">כל סוגי הפעולות</option>
            {Object.entries(ACTION_LABELS).map(([k, lbl]) => (
              <option key={k} value={k}>
                {lbl}
              </option>
            ))}
          </select>

          <select
            value={roundFilter}
            onChange={(e) => setRoundFilter(e.target.value)}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
          >
            <option value="ALL">כל הסבבים</option>
            {rounds.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>

          <div className="flex gap-1.5">
            <input
              type="date"
              value={dateStart}
              onChange={(e) => setDateStart(e.target.value)}
              className="w-1/2 px-2 py-2 rounded-xl border border-slate-200 bg-white"
              title="מתאריך"
            />
            <input
              type="date"
              value={dateEnd}
              onChange={(e) => setDateEnd(e.target.value)}
              className="w-1/2 px-2 py-2 rounded-xl border border-slate-200 bg-white"
              title="עד תאריך"
            />
          </div>
        </div>

        {/* Events List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-2.5 text-xs">
          {filteredEvents.length === 0 ? (
            <div className="py-16 text-center text-slate-400 font-bold">
              לא נמצאו אירועי ביקורת התואמים לסינון.
            </div>
          ) : (
            filteredEvents.map((ev) => {
              const isExpanded = expandedId === ev.id;
              return (
                <div
                  key={ev.id}
                  className="border border-slate-200 rounded-2xl p-3.5 bg-white hover:border-blue-200 transition-colors"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2.5 py-0.5 rounded-lg font-black ${
                          ev.executionStatus !== 'SUCCESS'
                            ? 'bg-red-100 text-red-800'
                            : ev.actionType.includes('CANCEL') || ev.actionType === 'BATCH_ROLLBACK'
                            ? 'bg-rose-50 text-rose-800 border border-rose-200'
                            : 'bg-blue-50 text-blue-800 border border-blue-100'
                        }`}
                      >
                        {ACTION_LABELS[ev.actionType] || ev.actionType}
                      </span>
                      <span className="font-black text-slate-800">{ev.actorName}</span>
                      <span className="text-slate-400 font-mono" dir="ltr">
                        ({ev.actorEmail})
                      </span>
                      {isSystemAdmin && (
                        <span className="px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 font-bold">
                          {formatLabDisplayName(ev.lab)}
                        </span>
                      )}
                      {ev.roundId && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-600 font-bold">
                          סבב: {roundMap.get(ev.roundId) || ev.roundId}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="font-mono text-slate-500 font-bold" dir="ltr">
                        {formatIsraelDateTime(ev.serverTimestamp)}
                      </span>
                      {(ev.before || ev.after) && (
                        <button
                          type="button"
                          onClick={() => setExpandedId(isExpanded ? null : ev.id)}
                          className="text-blue-600 hover:text-blue-800 font-bold underline"
                        >
                          {isExpanded ? 'הסתר השוואה' : 'לפני ואחרי'}
                        </button>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 font-bold text-slate-700">{ev.description}</p>
                  {ev.reason && (
                    <p className="mt-1 text-amber-800 font-bold">סיבה: {ev.reason}</p>
                  )}
                  <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-400">
                    <span>מקור: {ev.source}</span>
                    {ev.sampleInternalId && <span>דגימה: {ev.sampleInternalId}</span>}
                    {ev.testId && <span dir="ltr">בדיקה: {ev.testId}</span>}
                    {ev.saveBatchId && <span dir="ltr">פעולת שמירה: {ev.saveBatchId}</span>}
                    {ev.versionAfter && (
                      <span>
                        גרסה: {ev.versionBefore ?? 0} → {ev.versionAfter}
                      </span>
                    )}
                  </div>

                  {isExpanded && (
                    <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3 pt-3 border-t border-slate-100">
                      <div className="bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                        <span className="font-black text-slate-500 block mb-1">לפני:</span>
                        <pre
                          dir="ltr"
                          className="text-[11px] font-mono text-left whitespace-pre-wrap overflow-x-auto text-slate-700"
                        >
                          {ev.before ? JSON.stringify(ev.before, null, 2) : 'ללא (רשומה חדשה)'}
                        </pre>
                      </div>
                      <div className="bg-blue-50/40 p-2.5 rounded-xl border border-blue-100">
                        <span className="font-black text-blue-700 block mb-1">אחרי:</span>
                        <pre
                          dir="ltr"
                          className="text-[11px] font-mono text-left whitespace-pre-wrap overflow-x-auto text-slate-800"
                        >
                          {ev.after ? JSON.stringify(ev.after, null, 2) : 'ללא'}
                        </pre>
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
};
