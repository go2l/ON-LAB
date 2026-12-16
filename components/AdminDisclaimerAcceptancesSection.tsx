import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Eye,
  FileCheck2,
  FileText,
  History,
  Lock,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import {
  AdminDisclaimerApprovalState,
  DisclaimerVersionDefinition,
  RegisteredDisclaimerAcceptance,
} from '../types';
import { WhitelistedUser } from './UsersManagement';
import { fetchAdminDisclaimerOverview } from '../utils/disclaimerService';
import {
  formatIsraelDateTime,
  resolveDisclaimerVersion,
  timestampToMillis,
} from '../utils/disclaimerCatalog';
import { useDisclaimer } from '../context/DisclaimerContext';

interface AdminDisclaimerAcceptancesSectionProps {
  registeredUsers: WhitelistedUser[];
  parentLoading: boolean;
}

interface UserDisclaimerRow {
  email: string;
  displayName: string;
  state: AdminDisclaimerApprovalState;
  latestAcceptedVersion: string | null;
  latestAcceptedAt: any | null;
  history: RegisteredDisclaimerAcceptance[];
}

const STATE_LABELS: Record<AdminDisclaimerApprovalState, string> = {
  APPROVED_CURRENT: 'אישר את הגרסה הנוכחית',
  APPROVED_PREVIOUS: 'אישר גרסה קודמת ונדרש לאשר מחדש',
  NOT_APPROVED: 'טרם אישר',
};

export const AdminDisclaimerAcceptancesSection: React.FC<
  AdminDisclaimerAcceptancesSectionProps
> = ({ registeredUsers, parentLoading }) => {
  const { openDisclaimerModal } = useDisclaimer();

  const [acceptances, setAcceptances] = useState<RegisteredDisclaimerAcceptance[]>([]);
  const [uidToEmailMap, setUidToEmailMap] = useState<Record<string, string>>({});
  const [versionsCatalog, setVersionsCatalog] = useState<
    Record<string, DisclaimerVersionDefinition>
  >({});
  const [activeVersion, setActiveVersion] = useState<string>('1.0');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Filters (Section 15: search by user name, filter by approval state, filter by version)
  const [nameQuery, setNameQuery] = useState<string>('');
  const [stateFilter, setStateFilter] = useState<'ALL' | AdminDisclaimerApprovalState>('ALL');
  const [versionFilter, setVersionFilter] = useState<string>('ALL');

  // Selected user row for read-only history + exact approved text modal
  const [selectedRow, setSelectedRow] = useState<UserDisclaimerRow | null>(null);
  const [expandedVersionInHistory, setExpandedVersionInHistory] = useState<string | null>(null);

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const overview = await fetchAdminDisclaimerOverview();
      setAcceptances(overview.acceptances);
      setUidToEmailMap(overview.uidToEmailMap);
      setVersionsCatalog(overview.versionsCatalog);
      setActiveVersion(overview.activeVersion);
    } catch (err: any) {
      console.error('[AdminDisclaimer] Failed loading acceptances:', err);
      setLoadError('שגיאה בטעינת נתוני אישורי ההבהרה: ' + (err?.message || 'נסה שנית'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [registeredUsers.length]);

  // Join registered users ONLY (from whitelist — guests are strictly excluded) with their Firestore acceptances
  const rows = useMemo<UserDisclaimerRow[]>(() => {
    const byEmail = new Map<string, RegisteredDisclaimerAcceptance[]>();

    acceptances.forEach((acc) => {
      const resolvedEmail = (
        acc.userEmail ||
        uidToEmailMap[acc.userId] ||
        ''
      )
        .trim()
        .toLowerCase();
      if (!resolvedEmail) return;

      const list = byEmail.get(resolvedEmail) || [];
      list.push(acc);
      byEmail.set(resolvedEmail, list);
    });

    return registeredUsers.map((u) => {
      const emailKey = u.email.trim().toLowerCase();
      const userHistory = [...(byEmail.get(emailKey) || [])].sort(
        (a, b) => timestampToMillis(b.acceptedAt) - timestampToMillis(a.acceptedAt)
      );

      const currentVersionRecord = userHistory.find(
        (rec) => rec.accepted === true && rec.disclaimerVersion === activeVersion
      );
      const latestRecord = userHistory[0] || null;

      let state: AdminDisclaimerApprovalState = 'NOT_APPROVED';
      if (currentVersionRecord) {
        state = 'APPROVED_CURRENT';
      } else if (userHistory.length > 0) {
        state = 'APPROVED_PREVIOUS';
      }

      const displayRecord = currentVersionRecord || latestRecord;
      const displayName =
        (u.fullName && u.fullName.trim()) ||
        (displayRecord?.userName && displayRecord.userName.trim()) ||
        u.email.split('@')[0];

      return {
        email: u.email,
        displayName,
        state,
        latestAcceptedVersion: displayRecord ? displayRecord.disclaimerVersion : null,
        latestAcceptedAt: displayRecord ? displayRecord.acceptedAt : null,
        history: userHistory,
      };
    });
  }, [registeredUsers, acceptances, uidToEmailMap, activeVersion]);

  const availableVersions = useMemo<string[]>(() => {
    const set = new Set<string>([activeVersion]);
    Object.keys(versionsCatalog).forEach((v) => set.add(v));
    acceptances.forEach((a) => {
      if (a.disclaimerVersion) set.add(a.disclaimerVersion);
    });
    return Array.from(set).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  }, [activeVersion, versionsCatalog, acceptances]);

  const filteredRows = useMemo(() => {
    const q = nameQuery.trim().toLowerCase();
    return rows.filter((row) => {
      const matchesName =
        !q ||
        row.displayName.toLowerCase().includes(q) ||
        row.email.toLowerCase().includes(q);

      const matchesState = stateFilter === 'ALL' || row.state === stateFilter;

      const matchesVersion =
        versionFilter === 'ALL' ||
        row.latestAcceptedVersion === versionFilter ||
        row.history.some((h) => h.disclaimerVersion === versionFilter);

      return matchesName && matchesState && matchesVersion;
    });
  }, [rows, nameQuery, stateFilter, versionFilter]);

  const counts = useMemo(
    () => ({
      current: rows.filter((r) => r.state === 'APPROVED_CURRENT').length,
      previous: rows.filter((r) => r.state === 'APPROVED_PREVIOUS').length,
      none: rows.filter((r) => r.state === 'NOT_APPROVED').length,
    }),
    [rows]
  );

  const renderStateBadge = (state: AdminDisclaimerApprovalState) => {
    if (state === 'APPROVED_CURRENT') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>{STATE_LABELS.APPROVED_CURRENT}</span>
        </span>
      );
    }
    if (state === 'APPROVED_PREVIOUS') {
      return (
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-800 border border-amber-200">
          <History className="w-3.5 h-3.5 text-amber-600 shrink-0" />
          <span>{STATE_LABELS.APPROVED_PREVIOUS}</span>
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
        <Clock className="w-3.5 h-3.5 text-slate-500 shrink-0" />
        <span>{STATE_LABELS.NOT_APPROVED}</span>
      </span>
    );
  };

  return (
    <section
      aria-label="מצב אישורי הבהרה למשתמשים רשומים"
      dir="rtl"
      data-testid="admin-disclaimer-section"
      className="bg-white border border-slate-200 rounded-[32px] p-6 md:p-8 shadow-sm space-y-6"
    >
      {/* Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4">
        <div>
          <h3 className="text-xl md:text-2xl font-black text-slate-800 flex items-center gap-2.5">
            <FileCheck2 className="w-6 h-6 text-blue-600 shrink-0" />
            <span>מצב אישור ההבהרה — משתמשים רשומים</span>
          </h3>
          <p className="text-slate-500 text-xs md:text-sm mt-1">
            מעקב לקריאה בלבד אחר אישורי ההבהרה של משתמשים רשומים במערכת (גרסה פעילה נוכחית:{' '}
            <span className="font-bold text-slate-700">{activeVersion}</span> • שעון ישראל)
          </p>
        </div>

        <button
          type="button"
          onClick={loadData}
          disabled={loading}
          className="flex items-center gap-2 px-4 py-2 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-600 transition-colors border border-slate-200 text-xs md:text-sm font-bold"
        >
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-blue-600' : ''}`} />
          <span>רענן אישורים</span>
        </button>
      </div>

      {/* Read-only integrity notice */}
      <div className="bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3 flex items-center gap-3 text-xs text-slate-600">
        <Lock className="w-4 h-4 text-blue-600 shrink-0" />
        <span>
          <strong className="text-slate-800">תצוגה לקריאה בלבד:</strong> אישורי המשתמשים נחתמים בשרת בעת אישור אישי של כל משתמש מחובר. לא ניתן לאשר בשם משתמש אחר, לשנות מועדי אישור או למחוק אישורים היסטוריים. אורחים שאינם רשומים אינם מוצגים ברשימה זו.
        </span>
      </div>

      {/* Summary KPI Pills */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-emerald-50/60 border border-emerald-200 rounded-2xl p-4 flex items-center justify-between">
          <span className="text-xs font-bold text-emerald-900">אישרו גרסה נוכחית ({activeVersion})</span>
          <span className="text-2xl font-black text-emerald-700">{counts.current}</span>
        </div>
        <div className="bg-amber-50/60 border border-amber-200 rounded-2xl p-4 flex items-center justify-between">
          <span className="text-xs font-bold text-amber-900">אישרו גרסה קודמת</span>
          <span className="text-2xl font-black text-amber-700">{counts.previous}</span>
        </div>
        <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-center justify-between">
          <span className="text-xs font-bold text-slate-700">טרם אישרו</span>
          <span className="text-2xl font-black text-slate-700">{counts.none}</span>
        </div>
      </div>

      {loadError && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-2xl text-xs font-bold">
          {loadError}
        </div>
      )}

      {/* Search & Filters (by user name, approval status, and version) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
          <input
            type="text"
            value={nameQuery}
            onChange={(e) => setNameQuery(e.target.value)}
            placeholder="חיפוש לפי שם משתמש או כתובת מייל..."
            data-testid="admin-disclaimer-search"
            className="w-full pr-10 pl-8 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none text-sm bg-white"
          />
          {nameQuery && (
            <button
              type="button"
              onClick={() => setNameQuery('')}
              className="absolute left-3 top-2.5 text-slate-400 hover:text-slate-600"
              aria-label="נקה חיפוש"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <select
          value={stateFilter}
          onChange={(e) => setStateFilter(e.target.value as 'ALL' | AdminDisclaimerApprovalState)}
          data-testid="admin-disclaimer-status-filter"
          className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none text-sm bg-white font-medium text-slate-700"
        >
          <option value="ALL">כל מצבי האישור ({rows.length})</option>
          <option value="APPROVED_CURRENT">אישר את הגרסה הנוכחית ({counts.current})</option>
          <option value="APPROVED_PREVIOUS">
            אישר גרסה קודמת ונדרש לאשר מחדש ({counts.previous})
          </option>
          <option value="NOT_APPROVED">טרם אישר ({counts.none})</option>
        </select>

        <select
          value={versionFilter}
          onChange={(e) => setVersionFilter(e.target.value)}
          data-testid="admin-disclaimer-version-filter"
          className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none text-sm bg-white font-medium text-slate-700"
        >
          <option value="ALL">כל הגרסאות</option>
          {availableVersions.map((ver) => (
            <option key={ver} value={ver}>
              גרסה {ver} {ver === activeVersion ? '(פעילה)' : '(היסטורית)'}
            </option>
          ))}
        </select>
      </div>

      {/* Acceptances Table (Exact columns per Section 15) */}
      <div className="overflow-x-auto rounded-2xl border border-slate-200">
        <table className="w-full text-sm text-right" data-testid="admin-disclaimer-table">
          <thead className="bg-slate-50 text-slate-500 font-bold text-xs">
            <tr>
              <th className="px-6 py-4">שם המשתמש</th>
              <th className="px-6 py-4">כתובת מייל</th>
              <th className="px-6 py-4">מצב אישור</th>
              <th className="px-6 py-4">גרסה אחרונה שאושרה</th>
              <th className="px-6 py-4">תאריך ושעת אישור</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 bg-white">
            {loading || parentLoading ? (
              <tr>
                <td colSpan={5} className="px-6 py-10 text-center text-slate-400">
                  <div className="inline-block w-6 h-6 border-2 border-blue-600 border-t-transparent rounded-full animate-spin mb-2" />
                  <div className="text-xs font-bold">טוען מצב אישורים...</div>
                </td>
              </tr>
            ) : filteredRows.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-6 py-10 text-center text-slate-400 font-medium">
                  לא נמצאו משתמשים רשומים התואמים את הסינון
                </td>
              </tr>
            ) : (
              filteredRows.map((row) => (
                <tr
                  key={row.email}
                  onClick={() => {
                    setSelectedRow(row);
                    setExpandedVersionInHistory(
                      row.history[0]?.disclaimerVersion || null
                    );
                  }}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedRow(row);
                      setExpandedVersionInHistory(
                        row.history[0]?.disclaimerVersion || null
                      );
                    }
                  }}
                  data-testid={`admin-disclaimer-row-${row.email}`}
                  className="hover:bg-blue-50/40 cursor-pointer transition-colors focus:outline-none focus-visible:bg-blue-50/60"
                  title="לחץ לצפייה בהיסטוריית האישורים ובנוסח המדויק שאושר"
                >
                  <td className="px-6 py-4 font-bold text-slate-800">
                    <div className="flex items-center gap-2">
                      <span>{row.displayName}</span>
                      <Eye className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                    </div>
                  </td>
                  <td className="px-6 py-4 text-xs font-mono text-slate-600" dir="ltr">
                    {row.email}
                  </td>
                  <td className="px-6 py-4">{renderStateBadge(row.state)}</td>
                  <td className="px-6 py-4 font-bold text-slate-700">
                    {row.latestAcceptedVersion ? (
                      <span className="px-2.5 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-xs font-extrabold">
                        {row.latestAcceptedVersion}
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-6 py-4 text-slate-600 font-medium" dir="ltr">
                    {row.latestAcceptedAt
                      ? formatIsraelDateTime(row.latestAcceptedAt)
                      : '—'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* Read-Only User Acceptance History & Exact Verbatim Approved Text Modal */}
      {selectedRow && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in"
          dir="rtl"
          onClick={(e) => {
            if (e.target === e.currentTarget) setSelectedRow(null);
          }}
          data-testid="admin-user-acceptance-history-modal"
        >
          <div className="bg-white rounded-3xl max-w-2xl w-full max-h-[85vh] shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-right">
            {/* Modal Header */}
            <div className="px-6 py-5 border-b border-slate-200 flex items-start justify-between gap-4 shrink-0">
              <div>
                <h4 className="text-lg font-extrabold text-slate-800 flex items-center gap-2">
                  <History className="w-5 h-5 text-blue-600" />
                  <span>היסטוריית אישורי הבהרה — {selectedRow.displayName}</span>
                </h4>
                <p className="text-xs text-slate-500 font-mono mt-0.5" dir="ltr">
                  {selectedRow.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                aria-label="סגירת חלונית היסטוריית אישורים"
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-xl transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
                <span className="text-xs font-bold text-slate-600">מצב נוכחי:</span>
                {renderStateBadge(selectedRow.state)}
              </div>

              {selectedRow.history.length === 0 ? (
                <div className="py-12 text-center text-slate-400 text-sm font-bold border border-dashed border-slate-200 rounded-2xl">
                  משתמש זה טרם אישר אף גרסה של ההבהרה במערכת.
                </div>
              ) : (
                <div className="space-y-4">
                  {selectedRow.history.map((rec) => {
                    const verDef = resolveDisclaimerVersion(
                      rec.disclaimerVersion,
                      versionsCatalog
                    );
                    const isExpanded = expandedVersionInHistory === rec.disclaimerVersion;

                    return (
                      <div
                        key={rec.acceptanceId}
                        className="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-sm"
                      >
                        <div className="px-5 py-4 bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-black text-slate-800">
                                גרסה {rec.disclaimerVersion}
                              </span>
                              {rec.disclaimerVersion === activeVersion ? (
                                <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 border border-emerald-200">
                                  גרסה נוכחית
                                </span>
                              ) : (
                                <span className="text-[11px] font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600 border border-slate-200">
                                  גרסה קודמת
                                </span>
                              )}
                            </div>
                            <div className="text-xs text-slate-500 flex flex-wrap gap-x-4 gap-y-1">
                              <span>
                                תאריך ושעה (שעון ישראל):{' '}
                                <strong className="text-slate-700" dir="ltr">
                                  {formatIsraelDateTime(rec.acceptedAt, {
                                    includeSeconds: true,
                                  })}
                                </strong>
                              </span>
                              <span>
                                שם בעת האישור:{' '}
                                <strong className="text-slate-700">{rec.userName}</strong>
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono" dir="ltr">
                              ID: {rec.acceptanceId}
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedVersionInHistory(
                                  isExpanded ? null : rec.disclaimerVersion
                                )
                              }
                              className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 transition-colors"
                            >
                              {isExpanded ? 'הסתר נוסח' : 'הצג נוסח שאושר'}
                            </button>
                            {verDef && (
                              <button
                                type="button"
                                onClick={() => openDisclaimerModal(verDef)}
                                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-50 border border-blue-200 hover:bg-blue-100 text-blue-700 transition-colors inline-flex items-center gap-1"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>פתח בחלונית מלאה</span>
                              </button>
                            )}
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="px-5 py-4 border-t border-slate-200 bg-white space-y-3 text-sm text-slate-700 leading-relaxed">
                            {verDef ? (
                              <>
                                <p className="font-extrabold text-slate-800">
                                  {verDef.title}
                                </p>
                                {verDef.paragraphs.map((p, idx) => (
                                  <p key={idx}>{p}</p>
                                ))}
                              </>
                            ) : (
                              <p className="text-xs text-slate-400 italic">
                                נוסח גרסה {rec.disclaimerVersion} אינו זמין בקטלוג המקומי.
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex justify-between items-center shrink-0">
              <span className="text-[11px] text-slate-500 font-medium">
                תצוגה לקריאה בלבד • חותמות הזמן המקוריות שמורות ב-Firebase
              </span>
              <button
                type="button"
                onClick={() => setSelectedRow(null)}
                className="px-5 py-2 bg-slate-800 hover:bg-slate-900 text-white text-xs font-bold rounded-xl transition-colors"
              >
                סגירה
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
