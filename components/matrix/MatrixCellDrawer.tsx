import React, { useState, useEffect, useMemo } from 'react';
import {
  X,
  Plus,
  Edit3,
  Ban,
  RotateCcw,
  History,
  FlaskConical,
  Globe,
  AlertTriangle,
  CheckCircle2,
  Sprout,
  GitBranch,
} from 'lucide-react';
import {
  LabAuditEvent,
  LabTestRound,
  ResistanceCategory,
  SensitivityTest,
} from '../../types';
import {
  BAR_ILAN_ACTIVE_INGREDIENTS,
  LAB_BAR_ILAN,
  formatLabDisplayName,
  getBarIlanDefaultDosage,
  isBarIlanPresetMaterial,
  isSameLab,
  resolveBarIlanPresetMaterial,
} from '../../utils/labs';
import { getFracLabelForMaterial } from '../../utils/frac';
import { FracBadge } from '../FracBadge';
import { FracSourceFootnote } from '../FracSourceFootnote';
import {
  MatrixColumnDef,
  MatrixIsolateRow,
  formatIsraelDateTime,
  getShortCategoryCode,
  normalizeDosageString,
  normalizeUnit,
} from '../../utils/matrixEngine';
import {
  DraftCancelTestItem,
  DraftNewTestItem,
  DraftUpdateTestItem,
  MatrixDraftSnapshot,
} from '../../utils/matrixDraftReducer';
import { formatDate } from '../../utils/dateFormatter';

interface MatrixCellDrawerProps {
  mode: 'CELL' | 'ISOLATE';
  lab: string;
  row: MatrixIsolateRow;
  col?: MatrixColumnDef | null;
  cellTests: SensitivityTest[];
  draft: MatrixDraftSnapshot;
  rounds: LabTestRound[];
  activeRoundId: string | null;
  defaultDate: string;
  defaultPerformer: string;
  isEditMode: boolean;
  auditEvents: LabAuditEvent[];
  onClose: () => void;
  onAddOrUpdateNewDraftTest: (item: DraftNewTestItem) => void;
  onRemoveNewDraftTest: (testId: string) => void;
  onUpsertUpdateDraftTest: (item: DraftUpdateTestItem) => void;
  onRevertUpdateDraftTest: (testId: string) => void;
  onMarkCancelDraftTest: (item: DraftCancelTestItem) => void;
  onUnmarkCancelDraftTest: (testId: string) => void;
  onRegisterSubIsolate: (sampleId: string, label: string, notes: string) => Promise<void>;
}

export const MatrixCellDrawer: React.FC<MatrixCellDrawerProps> = ({
  mode,
  lab,
  row,
  col,
  cellTests,
  draft,
  rounds,
  activeRoundId,
  defaultDate,
  defaultPerformer,
  isEditMode,
  auditEvents,
  onClose,
  onAddOrUpdateNewDraftTest,
  onRemoveNewDraftTest,
  onUpsertUpdateDraftTest,
  onRevertUpdateDraftTest,
  onMarkCancelDraftTest,
  onUnmarkCancelDraftTest,
  onRegisterSubIsolate,
}) => {
  const isBarIlan = isSameLab(lab, LAB_BAR_ILAN);
  const [selectedTestId, setSelectedTestId] = useState<string | null>(
    cellTests.find((t) => !t.isCancelled)?.id || cellTests[0]?.id || null
  );
  const [formAction, setFormAction] = useState<'VIEW' | 'ADD_NEW' | 'EDIT_EXISTING' | 'CANCEL_EXISTING'>('VIEW');

  // Form fields for ADD_NEW / EDIT_EXISTING
  const [fMaterial, setFMaterial] = useState(col?.material || '');
  const [fManualMat, setFManualMat] = useState(false);
  const [fDosage, setFDosage] = useState(col?.dosage || '');
  const [fUnit, setFUnit] = useState(col?.unit || 'PPM');
  const [fCategory, setFCategory] = useState<ResistanceCategory>(ResistanceCategory.S);
  const [fDate, setFDate] = useState(defaultDate);
  const [fPerformer, setFPerformer] = useState(defaultPerformer);
  const [fRoundId, setFRoundId] = useState<string>(
    activeRoundId && activeRoundId !== 'ALL' && activeRoundId !== '__NO_ROUND__'
      ? activeRoundId
      : ''
  );
  const [fReplicate, setFReplicate] = useState<string>('');
  const [fNotes, setFNotes] = useState('');
  const [fPublished, setFPublished] = useState(false);
  const [fReason, setFReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  // Sub-isolate creation form (when mode === 'ISOLATE')
  const [newIsoLabel, setNewIsoLabel] = useState(`${row.sampleInternalId}-A`);
  const [newIsoNotes, setNewIsoNotes] = useState('');
  const [isoSaving, setIsoSaving] = useState(false);
  const [isoMessage, setIsoMessage] = useState<string | null>(null);

  const selectedTest = useMemo(
    () => cellTests.find((t) => t.id === selectedTestId) || null,
    [cellTests, selectedTestId]
  );

  useEffect(() => {
    if (cellTests.length > 0 && (!selectedTestId || !cellTests.some((t) => t.id === selectedTestId))) {
      setSelectedTestId(cellTests.find((t) => !t.isCancelled)?.id || cellTests[0].id);
    }
  }, [cellTests, selectedTestId]);

  const startAddNewTest = () => {
    setFormAction('ADD_NEW');
    setFormError(null);
    const initMat = col?.material || '';
    setFMaterial(initMat);
    setFManualMat(isBarIlan && !!initMat ? !isBarIlanPresetMaterial(initMat) : false);
    setFDosage(col?.dosage || (isBarIlan && initMat ? getBarIlanDefaultDosage(initMat) || '' : ''));
    setFUnit(col?.unit || 'PPM');
    setFCategory(ResistanceCategory.S);
    setFDate(defaultDate);
    setFPerformer(defaultPerformer);
    setFRoundId(
      activeRoundId && activeRoundId !== 'ALL' && activeRoundId !== '__NO_ROUND__'
        ? activeRoundId
        : ''
    );
    setFReplicate('');
    setFNotes('');
    setFPublished(false);
    setFReason('');
  };

  const startEditExisting = (t: SensitivityTest) => {
    setSelectedTestId(t.id);
    setFormAction('EDIT_EXISTING');
    setFormError(null);
    const draftNew = draft.newTests[t.id];
    const draftUpd = draft.updates[t.id];

    const mat = draftNew?.material ?? draftUpd?.material ?? t.material;
    setFMaterial(mat);
    setFManualMat(isBarIlan ? !isBarIlanPresetMaterial(mat) : false);
    setFDosage(draftNew?.dosage ?? draftUpd?.dosage ?? t.dosage);
    setFUnit(draftNew?.unit ?? draftUpd?.unit ?? t.unit ?? 'PPM');
    setFCategory((draftNew?.category ?? draftUpd?.category ?? t.category) || ResistanceCategory.S);
    setFDate((draftNew?.date ?? draftUpd?.date ?? t.date)?.slice(0, 10) || defaultDate);
    setFPerformer(draftNew?.performer ?? draftUpd?.performer ?? t.user);
    setFRoundId((draftNew?.roundId ?? draftUpd?.roundId ?? t.roundId) || '');
    const rep = draftNew?.replicateNumber ?? draftUpd?.replicateNumber ?? t.replicateNumber;
    setFReplicate(rep !== null && rep !== undefined ? String(rep) : '');
    setFNotes(draftNew?.notes ?? draftUpd?.notes ?? (t.notes || ''));
    setFPublished(draftUpd ? draftUpd.published : !!t.published);
    setFReason(draftUpd?.reason || '');
  };

  const handleSaveFormToDraft = (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!fMaterial.trim()) {
      setFormError('חובה להזין חומר פעיל.');
      return;
    }
    if (!normalizeDosageString(fDosage)) {
      setFormError('חובה להזין ריכוז/מינון תקין.');
      return;
    }
    if (!fDate) {
      setFormError('חובה להזין תאריך ביצוע בדיקה.');
      return;
    }
    if (!fPerformer.trim()) {
      setFormError('חובה להזין את מבצע הבדיקה.');
      return;
    }

    const repNum = fReplicate.trim() ? Number(fReplicate.trim()) : null;

    if (formAction === 'ADD_NEW') {
      const newId = `mtx-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      onAddOrUpdateNewDraftTest({
        testId: newId,
        sampleId: row.sampleId,
        sampleInternalId: row.sampleInternalId,
        isolateId: row.isolateId,
        isolateLabel: row.displayLabel,
        material: fMaterial.trim(),
        dosage: normalizeDosageString(fDosage),
        unit: normalizeUnit(fUnit),
        rawCategoryInput: fCategory,
        category: fCategory,
        date: fDate,
        performer: fPerformer.trim(),
        notes: fNotes.trim(),
        roundId: fRoundId || null,
        replicateNumber: repNum !== null && !isNaN(repNum) ? repNum : null,
        source: 'MATRIX',
      });
      setSelectedTestId(newId);
      setFormAction('VIEW');
      return;
    }

    if (formAction === 'EDIT_EXISTING' && selectedTest) {
      // Check if this test is an unsaved draft test vs an existing saved test
      if (selectedTest.id in draft.newTests) {
        onAddOrUpdateNewDraftTest({
          ...draft.newTests[selectedTest.id],
          material: fMaterial.trim(),
          dosage: normalizeDosageString(fDosage),
          unit: normalizeUnit(fUnit),
          rawCategoryInput: fCategory,
          category: fCategory,
          date: fDate,
          performer: fPerformer.trim(),
          notes: fNotes.trim(),
          roundId: fRoundId || null,
          replicateNumber: repNum !== null && !isNaN(repNum) ? repNum : null,
        });
        setFormAction('VIEW');
        return;
      }

      if (!fReason.trim()) {
        setFormError('חובה להזין סיבת תיקון בעת עדכון בדיקה קיימת.');
        return;
      }

      const origInSample =
        row.sample.results?.find((t) => t.id === selectedTest.id) || selectedTest;

      onUpsertUpdateDraftTest({
        testId: selectedTest.id,
        sampleId: row.sampleId,
        sampleInternalId: row.sampleInternalId,
        isolateId: row.isolateId,
        isolateLabel: row.displayLabel,
        originalTest: origInSample,
        material: fMaterial.trim(),
        dosage: normalizeDosageString(fDosage),
        unit: normalizeUnit(fUnit),
        rawCategoryInput: fCategory,
        category: fCategory,
        date: fDate,
        performer: fPerformer.trim(),
        notes: fNotes.trim(),
        published: fPublished,
        roundId: fRoundId || null,
        replicateNumber: repNum !== null && !isNaN(repNum) ? repNum : null,
        reason: fReason.trim(),
        source: 'MATRIX',
      });
      setFormAction('VIEW');
    }
  };

  const handleConfirmCancelTest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTest) return;
    if (!fReason.trim()) {
      setFormError('חובה להזין סיבה לסימון בדיקה קיימת לביטול.');
      return;
    }
    const origInSample =
      row.sample.results?.find((t) => t.id === selectedTest.id) || selectedTest;
    onMarkCancelDraftTest({
      testId: selectedTest.id,
      sampleId: row.sampleId,
      sampleInternalId: row.sampleInternalId,
      isolateId: row.isolateId,
      isolateLabel: row.displayLabel,
      originalTest: origInSample,
      reason: fReason.trim(),
    });
    setFormAction('VIEW');
  };

  const selectedTestAuditHistory = useMemo(() => {
    if (!selectedTest) return [];
    return auditEvents.filter((ev) => ev.testId === selectedTest.id);
  }, [auditEvents, selectedTest]);

  const roundNameById = useMemo(
    () => new Map(rounds.map((r) => [r.id, r.name])),
    [rounds]
  );

  const serverMetaForSelected = selectedTest
    ? row.sample.testServerMeta?.[selectedTest.id]
    : undefined;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex justify-end animate-fade-in"
      dir="rtl"
    >
      <div className="bg-white w-full max-w-xl h-full shadow-2xl border-r border-slate-200 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="p-5 border-b border-slate-100 bg-slate-50/70 flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <FlaskConical className="w-5 h-5 text-blue-600" />
              <h3 className="text-lg font-black text-slate-800">
                {mode === 'ISOLATE'
                  ? `פרטי תבדיד ודגימת מקור — ${row.displayLabel}`
                  : `פרטי תא בדיקה — ${row.displayLabel}`}
              </h3>
            </div>
            {col && mode === 'CELL' && (
              <div className="flex flex-wrap items-center gap-1.5 mt-1" dir="ltr">
                <p className="text-xs font-bold text-indigo-700">
                  {col.headerLabel}
                </p>
                <FracBadge material={col.material} size="xs" />
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl text-slate-400 hover:text-slate-700 hover:bg-slate-200/60"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* ISOLATE & SOURCE SAMPLE DETAILS */}
          {mode === 'ISOLATE' ? (
            <div className="space-y-6">
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-3 text-xs">
                <h4 className="font-black text-slate-800 text-sm">דגימת מקור ופרטי שטח</h4>
                <div className="grid grid-cols-2 gap-3">
                  <InfoPair label="מזהה דגימה" value={row.sample.internalId} />
                  <InfoPair label="מזהה תבדיד" value={row.displayLabel} />
                  <InfoPair label="מעבדה" value={formatLabDisplayName(row.sample.lab)} />
                  <InfoPair label="תאריך דיגום" value={formatDate(row.sample.date)} />
                  <InfoPair label="גידול וזן" value={`${row.sample.crop} (${row.sample.variety || 'ללא זן'})`} />
                  <InfoPair label="פתוגן" value={row.sample.pathogen} />
                  <InfoPair label="אזור ויישוב" value={`${row.sample.region}${row.sample.municipality ? ` • ${row.sample.municipality}` : ''}`} />
                  <InfoPair label="סטטוס במעבדה" value={row.sample.labStatus || 'פעילה'} />
                  <InfoPair label="דוגם" value={row.sample.collectorName || '-'} />
                  <InfoPair label="חלקה" value={row.sample.plotName || '-'} />
                </div>
                {row.sample.notes && (
                  <div className="pt-2 border-t border-slate-200">
                    <span className="text-slate-400 font-bold block mb-0.5">הערות שטח:</span>
                    <p className="text-slate-700 font-medium">{row.sample.notes}</p>
                  </div>
                )}
              </div>

              {/* Separate Field Trials Summary Notice (Section 5) */}
              <div className="bg-emerald-50/60 border border-emerald-200 rounded-2xl p-4 text-xs space-y-2">
                <div className="flex items-center gap-2 font-black text-emerald-900">
                  <Sprout className="w-4 h-4 text-emerald-600" />
                  <span>ניסויי צמח שלם (מוצגים בנפרד ממטריצת הרגישות)</span>
                </div>
                {(row.sample.fieldTrials || []).length > 0 ? (
                  <ul className="space-y-1.5 pr-1">
                    {(row.sample.fieldTrials || []).map((ft) => (
                      <li
                        key={ft.id}
                        className="bg-white p-2.5 rounded-xl border border-emerald-100 flex justify-between items-center"
                      >
                        <span className="font-bold text-slate-800 inline-flex flex-wrap items-center gap-1.5">
                          <span dir="auto">{ft.treatmentMaterial} ({ft.dosage}) — יעילות {ft.efficacyRate}%</span>
                          <FracBadge material={ft.treatmentMaterial} size="xs" />
                        </span>
                        <span className="font-black text-emerald-700">{ft.conclusion}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-emerald-800/80">
                    לא הוזנו ניסויי צמח שלם לדגימה זו. ניסויי צמח שלם מנוהלים בנפרד בתצוגת תור העבודה.
                  </p>
                )}
              </div>

              {/* Explicit Sub-Isolate Registration */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3 text-xs">
                <div className="flex items-center gap-2 font-black text-slate-800 text-sm">
                  <GitBranch className="w-4 h-4 text-indigo-600" />
                  <span>תת-תבדידים המשויכים לדגימת המקור ({(row.sample.isolates || []).length})</span>
                </div>
                {(row.sample.isolates || []).length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {(row.sample.isolates || []).map((iso) => (
                      <span
                        key={iso.id}
                        className="px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-800 border border-indigo-200 font-bold"
                      >
                        {iso.label}
                      </span>
                    ))}
                  </div>
                )}
                {isEditMode ? (
                  <div className="pt-2 border-t border-slate-100 space-y-2.5">
                    <p className="text-slate-500">
                      אם הופקו מספר תבדידים נפרדים מאותה דגימה, ניתן לרשום תת-תבדיד ייעודי (מבלי לפצל או לנחש בדיקות קיימות):
                    </p>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={newIsoLabel}
                        onChange={(e) => setNewIsoLabel(e.target.value)}
                        placeholder="מזהה תבדיד (למשל P004-A)"
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold"
                      />
                      <input
                        type="text"
                        value={newIsoNotes}
                        onChange={(e) => setNewIsoNotes(e.target.value)}
                        placeholder="הערה (אופציונלי)"
                        className="flex-1 px-3 py-2 rounded-xl border border-slate-200 text-xs"
                      />
                      <button
                        type="button"
                        disabled={isoSaving || !newIsoLabel.trim()}
                        onClick={async () => {
                          setIsoSaving(true);
                          setIsoMessage(null);
                          try {
                            await onRegisterSubIsolate(row.sampleId, newIsoLabel, newIsoNotes);
                            setIsoMessage('התבדיד נוסף בהצלחה ומופיע כשורה במטריצה.');
                            setNewIsoNotes('');
                          } catch (err: any) {
                            setIsoMessage(err?.message || 'שגיאה בהוספת תבדיד');
                          } finally {
                            setIsoSaving(false);
                          }
                        }}
                        className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold disabled:opacity-50"
                      >
                        הוסף תבדיד
                      </button>
                    </div>
                    {isoMessage && (
                      <p className="text-xs font-bold text-indigo-700">{isoMessage}</p>
                    )}
                  </div>
                ) : (
                  <p className="text-slate-400">היכנס למצב עריכה כדי להוסיף תת-תבדידים לדגימה.</p>
                )}
              </div>
            </div>
          ) : (
            <>
              {/* CELL MODE: List of tests in this cell */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-black text-slate-500 uppercase tracking-wider">
                    בדיקות בתא זה ({cellTests.length})
                  </h4>
                  {isEditMode && (
                    <button
                      type="button"
                      onClick={startAddNewTest}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold shadow-xs"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>הוסף בדיקה חדשה / חוזרת</span>
                    </button>
                  )}
                </div>

                {cellTests.length === 0 ? (
                  <div className="bg-slate-50 border border-dashed border-slate-200 rounded-2xl p-6 text-center text-xs text-slate-500 font-medium">
                    ללא תוצאה בתא זה.
                    {isEditMode && (
                      <div className="mt-3">
                        <button
                          type="button"
                          onClick={startAddNewTest}
                          className="text-blue-600 font-bold underline"
                        >
                          לחץ כאן להוספת בדיקה חדשה
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {cellTests.map((t, idx) => {
                      const isNewDraft = t.id in draft.newTests;
                      const isUpdDraft = t.id in draft.updates;
                      const isCanDraft = t.id in draft.cancellations;
                      const isSelected = selectedTestId === t.id && formAction !== 'ADD_NEW';

                      return (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => {
                            setSelectedTestId(t.id);
                            setFormAction('VIEW');
                            setFormError(null);
                          }}
                          className={`px-3 py-2 rounded-xl border text-xs font-bold flex items-center gap-2 transition-all ${
                            isSelected
                              ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                              : 'bg-white text-slate-700 border-slate-200 hover:border-blue-300'
                          }`}
                        >
                          <span className={t.isCancelled || isCanDraft ? 'line-through opacity-75' : ''}>
                            #{idx + 1}: {getShortCategoryCode(t.category)}
                          </span>
                          <span className="text-[10px] opacity-80">
                            ({formatDate(t.date)})
                          </span>
                          {isNewDraft && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px]">
                              חדשה
                            </span>
                          )}
                          {isUpdDraft && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px]">
                              נערכה
                            </span>
                          )}
                          {(t.isCancelled || isCanDraft) && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[10px]">
                              {isCanDraft ? 'לביטול' : 'מבוטלת'}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* ADD / EDIT / CANCEL FORM */}
              {isEditMode && (formAction === 'ADD_NEW' || formAction === 'EDIT_EXISTING') && (
                <form
                  onSubmit={handleSaveFormToDraft}
                  className="bg-blue-50/50 border border-blue-200 rounded-2xl p-4 space-y-4 text-xs animate-fade-in"
                >
                  <div className="flex items-center justify-between border-b border-blue-100 pb-2.5">
                    <h4 className="font-black text-slate-800 text-sm">
                      {formAction === 'ADD_NEW'
                        ? 'הוספת בדיקה חדשה או חוזרת (ללא דריסת קודמות)'
                        : 'תיקון בדיקה קיימת'}
                    </h4>
                    <button
                      type="button"
                      onClick={() => setFormAction('VIEW')}
                      className="text-slate-400 hover:text-slate-600 font-bold"
                    >
                      ביטול
                    </button>
                  </div>

                  {formError && (
                    <div className="bg-red-50 border border-red-200 text-red-700 p-2.5 rounded-xl font-bold flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>{formError}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {/* Material */}
                    <div className="sm:col-span-2">
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <label className="block font-bold text-slate-600">חומר פעיל *</label>
                        <FracBadge material={fMaterial} size="xs" />
                      </div>
                      {isBarIlan && !fManualMat ? (
                        <div className="flex gap-2">
                          <select
                            value={resolveBarIlanPresetMaterial(fMaterial) || fMaterial}
                            onChange={(e) => {
                              const val = e.target.value;
                              if (val === '__MANUAL__') {
                                setFManualMat(true);
                                setFMaterial('');
                                setFDosage('');
                              } else {
                                setFMaterial(val);
                                const def = getBarIlanDefaultDosage(val);
                                if (def && formAction === 'ADD_NEW') {
                                  setFDosage(def);
                                }
                              }
                            }}
                            dir="ltr"
                            className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold text-left"
                          >
                            <option value="">בחר חומר פעיל...</option>
                            {BAR_ILAN_ACTIVE_INGREDIENTS.map((m) => {
                              const fracLbl = getFracLabelForMaterial(m);
                              return (
                                <option key={m} value={m}>
                                  {m}{fracLbl ? ` — ${fracLbl}` : ''} ({getBarIlanDefaultDosage(m)} PPM)
                                </option>
                              );
                            })}
                            <option value="__MANUAL__">+ הזנת חומר ידנית...</option>
                          </select>
                        </div>
                      ) : (
                        <div className="space-y-1">
                          <input
                            type="text"
                            value={fMaterial}
                            onChange={(e) => setFMaterial(e.target.value)}
                            dir="auto"
                            placeholder="שם החומר הפעיל..."
                            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                          />
                          {isBarIlan && (
                            <button
                              type="button"
                              onClick={() => {
                                setFManualMat(false);
                                if (!isBarIlanPresetMaterial(fMaterial)) setFMaterial('');
                              }}
                              className="text-[11px] text-blue-600 font-bold underline"
                            >
                              חזרה לבחירה מהרשימה הקבועה
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Dosage & Unit */}
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">ריכוז / מינון *</label>
                      <input
                        type="text"
                        value={fDosage}
                        onChange={(e) => setFDosage(e.target.value)}
                        dir="ltr"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold text-left"
                      />
                    </div>
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">יחידה *</label>
                      <input
                        type="text"
                        value={fUnit}
                        onChange={(e) => setFUnit(e.target.value)}
                        dir="ltr"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold text-left"
                      />
                    </div>

                    {/* Result Category */}
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">תוצאה *</label>
                      <select
                        value={fCategory}
                        onChange={(e) => setFCategory(e.target.value as ResistanceCategory)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                      >
                        {Object.values(ResistanceCategory).map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Round */}
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">סבב בדיקה</label>
                      <select
                        value={fRoundId}
                        onChange={(e) => setFRoundId(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                      >
                        <option value="">ללא סבב</option>
                        {rounds.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    {/* Execution Date */}
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">תאריך ביצוע הבדיקה *</label>
                      <input
                        type="date"
                        value={fDate}
                        onChange={(e) => setFDate(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                      />
                    </div>

                    {/* Replicate Number */}
                    <div>
                      <label className="block font-bold text-slate-600 mb-1">מספר חזרה (אופציונלי)</label>
                      <input
                        type="number"
                        min="1"
                        value={fReplicate}
                        onChange={(e) => setFReplicate(e.target.value)}
                        placeholder="לדוגמה: 1, 2..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                      />
                    </div>

                    {/* Performer */}
                    <div className="sm:col-span-2">
                      <label className="block font-bold text-slate-600 mb-1">מבצע הבדיקה *</label>
                      <input
                        type="text"
                        value={fPerformer}
                        onChange={(e) => setFPerformer(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white font-bold"
                      />
                    </div>

                    {/* Notes */}
                    <div className="sm:col-span-2">
                      <label className="block font-bold text-slate-600 mb-1">הערות</label>
                      <input
                        type="text"
                        value={fNotes}
                        onChange={(e) => setFNotes(e.target.value)}
                        placeholder="הערות לבדיקה..."
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
                      />
                    </div>

                    {/* Publish Toggle (only when editing existing saved test) */}
                    {formAction === 'EDIT_EXISTING' && selectedTest && !(selectedTest.id in draft.newTests) && (
                      <div className="sm:col-span-2 flex items-center justify-between bg-white p-2.5 rounded-xl border border-slate-200">
                        <span className="font-bold text-slate-700 flex items-center gap-1.5">
                          <Globe className="w-4 h-4 text-emerald-600" />
                          מצב פרסום במפה הציבורית
                        </span>
                        <input
                          type="checkbox"
                          checked={fPublished}
                          onChange={(e) => setFPublished(e.target.checked)}
                          className="w-4 h-4 accent-emerald-600"
                        />
                      </div>
                    )}

                    {/* Mandatory Correction Reason when updating existing saved test */}
                    {formAction === 'EDIT_EXISTING' && selectedTest && !(selectedTest.id in draft.newTests) && (
                      <div className="sm:col-span-2">
                        <label className="block font-bold text-amber-800 mb-1">
                          סיבת התיקון (חובה לתיעוד בהיסטוריה) *
                        </label>
                        <input
                          type="text"
                          required
                          value={fReason}
                          onChange={(e) => setFReason(e.target.value)}
                          placeholder="לדוגמה: תיקון קריאת צלחת לאחר 72 שעות"
                          className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/40 font-bold"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setFormAction('VIEW')}
                      className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 font-bold"
                    >
                      ביטול
                    </button>
                    <button
                      type="submit"
                      className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white font-bold shadow-sm"
                    >
                      שמור בטיוטה
                    </button>
                  </div>
                </form>
              )}

              {/* MARK FOR CANCELLATION FORM */}
              {isEditMode && formAction === 'CANCEL_EXISTING' && selectedTest && (
                <form
                  onSubmit={handleConfirmCancelTest}
                  className="bg-rose-50 border border-rose-200 rounded-2xl p-4 space-y-3 text-xs animate-fade-in"
                >
                  <h4 className="font-black text-rose-900 text-sm flex items-center gap-2">
                    <Ban className="w-4 h-4" />
                    סימון בדיקה לביטול (תישמר בהיסטוריה ותוחרג מתוצאות פעילות)
                  </h4>
                  {formError && (
                    <p className="text-red-700 font-bold">{formError}</p>
                  )}
                  <div>
                    <label className="block font-bold text-rose-900 mb-1">סיבת הביטול *</label>
                    <input
                      type="text"
                      required
                      value={fReason}
                      onChange={(e) => setFReason(e.target.value)}
                      placeholder="לדוגמה: זיהום בצלחת הביקורת / הזנה כפולה בטעות"
                      className="w-full px-3 py-2 rounded-xl border border-rose-300 bg-white font-bold"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setFormAction('VIEW')}
                      className="px-3 py-1.5 rounded-xl text-slate-600 hover:bg-white font-bold"
                    >
                      חזור
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white font-bold"
                    >
                      סמן בדיקה לביטול בטיוטה
                    </button>
                  </div>
                </form>
              )}

              {/* FULL 13-FIELD INSPECTION OF SELECTED TEST (Section 5) */}
              {selectedTest && formAction === 'VIEW' && (
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 space-y-4 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 block">
                        מזהה בדיקה קבוע
                      </span>
                      <span className="font-mono text-[11px] text-slate-600" dir="ltr">
                        {selectedTest.id}
                      </span>
                    </div>

                    {isEditMode && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {!selectedTest.isCancelled && !(selectedTest.id in draft.cancellations) && (
                          <button
                            type="button"
                            onClick={() => startEditExisting(selectedTest)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-amber-50 text-amber-800 border border-amber-200 font-bold"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>תקן בדיקה קיימת</span>
                          </button>
                        )}

                        {selectedTest.id in draft.newTests && (
                          <button
                            type="button"
                            onClick={() => {
                              onRemoveNewDraftTest(selectedTest.id);
                              setSelectedTestId(null);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-bold"
                          >
                            <Ban className="w-3.5 h-3.5" />
                            <span>הסר מהטיוטה</span>
                          </button>
                        )}

                        {selectedTest.id in draft.updates && (
                          <button
                            type="button"
                            onClick={() => onRevertUpdateDraftTest(selectedTest.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 font-bold"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>בטל תיקון בטיוטה</span>
                          </button>
                        )}

                        {!(selectedTest.id in draft.newTests) &&
                          !selectedTest.isCancelled &&
                          !(selectedTest.id in draft.cancellations) && (
                            <button
                              type="button"
                              onClick={() => {
                                setFReason('');
                                setFormError(null);
                                setFormAction('CANCEL_EXISTING');
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-rose-50 text-rose-700 border border-rose-200 font-bold"
                            >
                              <Ban className="w-3.5 h-3.5" />
                              <span>סמן בדיקה לביטול</span>
                            </button>
                          )}

                        {selectedTest.id in draft.cancellations && (
                          <button
                            type="button"
                            onClick={() => onUnmarkCancelDraftTest(selectedTest.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-200 font-bold"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>בטל סימון לביטול</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Show previous value notice when modified in draft */}
                  {selectedTest.id in draft.updates && (
                    <div className="bg-amber-50 border border-amber-200 rounded-xl p-2.5 text-amber-900 font-bold">
                      ערך קודם לפני התיקון בטיוטה:{' '}
                      <span className="underline">
                        {draft.updates[selectedTest.id].originalTest.category}
                      </span>{' '}
                      ({draft.updates[selectedTest.id].originalTest.material} —{' '}
                      {draft.updates[selectedTest.id].originalTest.dosage}{' '}
                      {draft.updates[selectedTest.id].originalTest.unit || 'PPM'})
                    </div>
                  )}

                  {(selectedTest.isCancelled || selectedTest.id in draft.cancellations) && (
                    <div className="bg-rose-50 border border-rose-200 rounded-xl p-2.5 text-rose-900 font-bold">
                      {selectedTest.id in draft.cancellations
                        ? `מסומנת לביטול בטיוטה — סיבה: ${draft.cancellations[selectedTest.id].reason}`
                        : `בדיקה מבוטלת (מוחרגת מתוצאות פעילות) — סיבה: ${selectedTest.cancelledReason || 'לא צוינה'}`}
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-3">
                    <InfoPair
                      label="דגימה ותבדיד"
                      value={`${row.sampleInternalId}${row.isSubIsolate ? ` / ${row.displayLabel}` : ''}`}
                    />
                    <div>
                      <span className="text-[10px] font-bold text-slate-400 block mb-0.5">חומר פעיל</span>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span dir="ltr" className="text-xs font-black text-slate-800 text-right">
                          {selectedTest.material}
                        </span>
                        <FracBadge material={selectedTest.material} size="xs" />
                      </div>
                    </div>
                    <InfoPair
                      label="ריכוז ויחידה"
                      value={`${selectedTest.dosage} ${selectedTest.unit || 'PPM'}`}
                      ltr
                    />
                    <InfoPair
                      label="סבב בדיקה"
                      value={
                        selectedTest.roundId
                          ? roundNameById.get(selectedTest.roundId) || selectedTest.roundId
                          : 'ללא סבב'
                      }
                    />
                    <InfoPair label="תאריך ביצוע הבדיקה" value={formatDate(selectedTest.date)} />
                    <InfoPair
                      label="מספר חזרה"
                      value={
                        selectedTest.replicateNumber !== null &&
                        selectedTest.replicateNumber !== undefined
                          ? String(selectedTest.replicateNumber)
                          : 'לא הוגדר'
                      }
                    />
                    <InfoPair label="תוצאה" value={selectedTest.category} />
                    <InfoPair label="מבצע הבדיקה" value={selectedTest.user || '-'} />
                    <InfoPair
                      label="מצב פרסום"
                      value={selectedTest.published ? 'מפורסם במפה הציבורית' : 'לא מפורסם'}
                    />
                    <InfoPair label="גרסת רשומה" value={`v${selectedTest.version ?? 1}`} />
                    <InfoPair
                      label="מועד הזנה בשרת (שעון ישראל)"
                      value={
                        selectedTest.id in draft.newTests
                          ? 'טרם נשמר בשרת (בטיוטה)'
                          : formatIsraelDateTime(serverMetaForSelected?.createdAt)
                      }
                    />
                    <InfoPair
                      label="מועד עדכון אחרון בשרת"
                      value={
                        selectedTest.id in draft.newTests
                          ? 'טרם נשמר בשרת (בטיוטה)'
                          : formatIsraelDateTime(serverMetaForSelected?.updatedAt)
                      }
                    />
                    <InfoPair
                      label="המשתמש שהזין / עדכן"
                      value={
                        selectedTest.updatedByName ||
                        selectedTest.updatedByEmail ||
                        selectedTest.createdByName ||
                        selectedTest.createdByEmail ||
                        'לא מתועד (רשומה היסטורית)'
                      }
                    />
                  </div>

                  <div className="pt-2 border-t border-slate-200">
                    <span className="text-[10px] font-bold text-slate-400 block mb-0.5">הערות:</span>
                    <p className="text-slate-700 font-medium">
                      {selectedTest.notes ? selectedTest.notes : 'ללא הערות'}
                    </p>
                  </div>

                  {/* Per-Test Change History */}
                  <div className="pt-3 border-t border-slate-200 space-y-2">
                    <h5 className="font-black text-slate-700 flex items-center gap-1.5">
                      <History className="w-3.5 h-3.5 text-blue-600" />
                      היסטוריית שינויים לבדיקה זו ({selectedTestAuditHistory.length})
                    </h5>
                    {selectedTestAuditHistory.length === 0 ? (
                      <p className="text-slate-400 text-[11px]">
                        אין אירועי שינוי מתועדים ביומן המטריצה עבור בדיקה זו.
                      </p>
                    ) : (
                      <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                        {selectedTestAuditHistory.map((ev) => (
                          <div
                            key={ev.id}
                            className="bg-white border border-slate-200 rounded-xl p-2.5 space-y-1"
                          >
                            <div className="flex justify-between items-center text-[11px]">
                              <span className="font-black text-slate-800">{ev.actorName}</span>
                              <span className="text-slate-400 font-mono" dir="ltr">
                                {formatIsraelDateTime(ev.serverTimestamp)}
                              </span>
                            </div>
                            <p className="text-slate-700 font-medium">{ev.description}</p>
                            {ev.reason && (
                              <p className="text-[11px] text-amber-800 font-bold">
                                סיבה: {ev.reason}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <FracSourceFootnote className="pt-3 border-t border-slate-200" />
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const InfoPair = ({
  label,
  value,
  ltr = false,
}: {
  label: string;
  value: string;
  ltr?: boolean;
}) => (
  <div>
    <span className="text-[10px] font-bold text-slate-400 block mb-0.5">{label}</span>
    <span
      dir={ltr ? 'ltr' : undefined}
      className={`text-xs font-black text-slate-800 block ${ltr ? 'text-right' : ''}`}
    >
      {value}
    </span>
  </div>
);
