import React, { useState, useEffect, useMemo, useReducer, useRef, useCallback } from 'react';
import * as XLSX from 'xlsx';
import {
  ArrowLeftRight,
  Lock,
  Unlock,
  Edit3,
  Eye,
  RotateCcw,
  Undo2,
  Redo2,
  ClipboardPaste,
  Download,
  Copy,
  RefreshCw,
  Filter,
  ChevronDown,
  ChevronUp,
  Plus,
  History,
  Maximize2,
  Minimize2,
  AlertTriangle,
  CheckCircle2,
  Ban,
  ShieldAlert,
  Calendar,
  User as UserIcon,
  Layers,
  CheckSquare,
  Square,
  Info,
  X,
  Globe,
} from 'lucide-react';
import {
  LabAuditEvent,
  LabEditLock,
  LabSaveBatch,
  LabTestRound,
  PlannedMatrixColumn,
  ResistanceCategory,
  Sample,
  SensitivityTest,
} from '../../types';
import { useDisclaimer } from '../../context/DisclaimerContext';
import { appendDisclaimerSheetToWorkbook } from '../../utils/disclaimerExcel';
import { LabConcentrationNotice } from '../LabConcentrationNotice';
import { useAuth } from '../../context/AuthContext';
import {
  BAR_ILAN_ACTIVE_INGREDIENTS,
  LAB_BAR_ILAN,
  LAB_EDEN,
  LAB_OPTIONS_LIST,
  LabIdentifier,
  formatLabDisplayName,
  getBarIlanDefaultDosage,
  getLabDocKey,
  isBarIlanPresetMaterial,
  isKnownLab,
  isSameLab,
  normalizeLabName,
  stripInvisibleBidiMarks,
} from '../../utils/labs';
import {
  DEFAULT_MATRIX_FILTERS,
  MatrixColumnDef,
  MatrixFiltersState,
  MatrixIsolateRow,
  MatrixMissingFilterMode,
  MatrixRepeatDisplayMode,
  NO_ROUND_KEY,
  buildMatrixColumns,
  buildMatrixIsolateRows,
  filterMatrixRowsAndColumns,
  formatIsraelTimeOnly,
  getCellTestsForSampleRow,
  getShortCategoryCode,
  makeMatrixColumnKey,
  normalizeDosageString,
  normalizeUnit,
  parseResistanceCategory,
  resolveCellDisplayState,
} from '../../utils/matrixEngine';
import {
  LOCK_HEARTBEAT_INTERVAL_MS,
  LOCK_TTL_MS,
  LOCK_WARNING_MS,
  LockActor,
  WINDOW_SESSION_ID,
  acquireLabEditLock,
  adminForceReleaseOrTakeoverLock,
  extractTimestampMs,
  formatActiveLockMessage,
  isLockActive,
  isLockHeldByThisWindow,
  releaseLabEditLock,
  renewLabEditLockHeartbeat,
  subscribeToLabLock,
  transferOwnLabEditLock,
} from '../../utils/labLockService';
import {
  MatrixSaveOperation,
  abortAndRevertPartialBatch,
  createLabTestRound,
  executeMatrixSaveBatch,
  executeOneStepRollback,
  recordStandaloneLabAuditEvent,
  registerSampleSubIsolate,
  subscribeToLabAuditEvents,
  subscribeToLabRounds,
  subscribeToLatestLabSaveBatch,
  updateLabTestRound,
} from '../../utils/labPersistenceService';
import {
  DraftCancelTestItem,
  DraftNewTestItem,
  DraftUpdateTestItem,
  MatrixDraftSnapshot,
  createInitialDraftHistory,
  getMergedSampleResultsWithDraft,
  isDraftDirty,
  matrixDraftReducer,
  validateDraftForReview,
} from '../../utils/matrixDraftReducer';
import { MatrixOrientation } from '../../utils/excelPasteParser';
import { BarIlanMaterialSelect } from '../BarIlanMaterialSelect';
import { FracBadge } from '../FracBadge';
import { FracSourceFootnote } from '../FracSourceFootnote';
import {
  enforceExcelTextOnFracColumns,
  getFracCode,
  getFracLabelForMaterial,
} from '../../utils/frac';
import { MatrixCellDrawer } from './MatrixCellDrawer';
import { MatrixPasteModal } from './MatrixPasteModal';
import { MatrixReviewModal } from './MatrixReviewModal';
import { MatrixRollbackModal } from './MatrixRollbackModal';
import { MatrixAuditHistoryModal } from './MatrixAuditHistoryModal';

interface LabMatrixViewProps {
  /** Authorized samples passed from LabDashboard */
  samples: Sample[];
  /** Optional callback for System Admin to inspect unassigned legacy samples in Manual Queue */
  onInspectUnassignedInManual?: () => void;
}

type RowSortField = 'isolate' | 'date' | 'pathogen' | 'crop';
type SortDirection = 'asc' | 'desc';

const CATEGORY_BADGE_STYLES: Record<ResistanceCategory, string> = {
  [ResistanceCategory.HS]: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  [ResistanceCategory.S]: 'bg-green-50 text-green-800 border-green-300',
  [ResistanceCategory.RS]: 'bg-amber-50 text-amber-900 border-amber-300',
  [ResistanceCategory.T]: 'bg-orange-50 text-orange-900 border-orange-300',
  [ResistanceCategory.R]: 'bg-red-50 text-red-800 border-red-300',
};

const QUICK_CATEGORIES: Array<{ code: string; cat: ResistanceCategory }> = [
  { code: 'HS', cat: ResistanceCategory.HS },
  { code: 'S', cat: ResistanceCategory.S },
  { code: 'RS', cat: ResistanceCategory.RS },
  { code: 'T', cat: ResistanceCategory.T },
  { code: 'R', cat: ResistanceCategory.R },
];

function makeId(prefix: string): string {
  const uid =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  return `${prefix}-${uid}`;
}

export const LabMatrixView: React.FC<LabMatrixViewProps> = ({
  samples,
  onInspectUnassignedInManual,
}) => {
  const {
    user,
    fullName,
    isSystemAdmin,
    isLabManager,
    assignedLab,
    canAccessLabMonitor,
    canAccessLabMatrix,
  } = useAuth();
  const { activeDisclaimer } = useDisclaimer();

  const isExposedToMatrix = canAccessLabMatrix;

  const actorDisplayName = (fullName && fullName.trim()) || user?.email || 'חוקר מעבדה';

  const lockActor = useMemo<LockActor | null>(() => {
    if (!user || !user.email) return null;
    return {
      uid: user.uid,
      email: user.email.toLowerCase(),
      name: actorDisplayName,
      isSystemAdmin,
    };
  }, [user, actorDisplayName, isSystemAdmin]);

  // ---------------------------------------------------------------------------
  // 1. ACTIVE LAB SELECTION & SEPARATION (Section 3 & 6)
  // ---------------------------------------------------------------------------
  const [adminSelectedLab, setAdminSelectedLab] = useState<LabIdentifier>(LAB_BAR_ILAN);

  const activeLab: LabIdentifier | null = useMemo(() => {
    if (isSystemAdmin) return adminSelectedLab;
    if (isLabManager && assignedLab) return normalizeLabName(assignedLab);
    return null;
  }, [isSystemAdmin, adminSelectedLab, isLabManager, assignedLab]);

  const activeLabKey = useMemo(() => getLabDocKey(activeLab), [activeLab]);

  // Strictly scope samples to `activeLab` (separate table per lab!)
  const labSamples = useMemo<Sample[]>(() => {
    if (!activeLab) return [];
    return samples.filter((s) => isSameLab(s.lab, activeLab));
  }, [samples, activeLab]);

  const unassignedCountForAdmin = useMemo(() => {
    if (!isSystemAdmin) return 0;
    return samples.filter((s) => !isKnownLab(s.lab)).length;
  }, [isSystemAdmin, samples]);

  // ---------------------------------------------------------------------------
  // 2. PERSONAL VIEW PREFERENCES (Section 24)
  // ---------------------------------------------------------------------------
  const prefsStorageKey = useMemo(
    () => `onlab_matrix_prefs_v1_${(user?.email || 'anon').toLowerCase()}`,
    [user?.email]
  );

  const [orientation, setOrientation] = useState<MatrixOrientation>(() => {
    try {
      const raw = localStorage.getItem(prefsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.orientation === 'MATERIALS_ROWS') return 'MATERIALS_ROWS';
      }
    } catch {}
    return 'ISOLATES_ROWS';
  });

  const [displayMode, setDisplayMode] = useState<MatrixRepeatDisplayMode>(() => {
    try {
      const raw = localStorage.getItem(prefsStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed.displayMode === 'BY_ROUND' ||
          parsed.displayMode === 'LATEST' ||
          parsed.displayMode === 'ALL_TESTS'
        ) {
          return parsed.displayMode;
        }
      }
    } catch {}
    return 'LATEST';
  });

  const [isFiltersOpen, setIsFiltersOpen] = useState<boolean>(false);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        prefsStorageKey,
        JSON.stringify({ orientation, displayMode })
      );
    } catch {}
  }, [prefsStorageKey, orientation, displayMode]);

  // ---------------------------------------------------------------------------
  // 3. REAL-TIME SUBSCRIPTIONS: LOCK, ROUNDS, SAVE BATCHES, AUDIT EVENTS
  // ---------------------------------------------------------------------------
  const [labLock, setLabLock] = useState<LabEditLock | null>(null);
  const [activeLockToken, setActiveLockToken] = useState<string | null>(null);
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [lockLostMessage, setLockLostMessage] = useState<string | null>(null);
  const [inactivitySecondsLeft, setInactivitySecondsLeft] = useState<number | null>(null);

  const [rounds, setRounds] = useState<LabTestRound[]>([]);
  const [selectedRoundId, setSelectedRoundId] = useState<string>('ALL');
  const [defaultDate, setDefaultDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [defaultPerformer, setDefaultPerformer] = useState<string>(actorDisplayName);

  const [latestSaveBatch, setLatestSaveBatch] = useState<LabSaveBatch | null>(null);
  const [partialSaveBatch, setPartialSaveBatch] = useState<LabSaveBatch | null>(null);
  const [auditEvents, setAuditEvents] = useState<LabAuditEvent[]>([]);

  // Update defaultPerformer once fullName loads if still at fallback
  useEffect(() => {
    if (actorDisplayName && (!defaultPerformer || defaultPerformer === 'חוקר מעבדה')) {
      setDefaultPerformer(actorDisplayName);
    }
  }, [actorDisplayName]);

  useEffect(() => {
    if (!activeLab || !isExposedToMatrix) {
      setLabLock(null);
      setRounds([]);
      setLatestSaveBatch(null);
      setPartialSaveBatch(null);
      setAuditEvents([]);
      return;
    }

    const unsubLock = subscribeToLabLock(activeLab, (lck) => setLabLock(lck));
    const unsubRounds = subscribeToLabRounds(activeLab, (rList) => setRounds(rList));
    const unsubBatch = subscribeToLatestLabSaveBatch(activeLab, (latest, partial) => {
      setLatestSaveBatch(latest);
      setPartialSaveBatch(partial);
    });
    const unsubAudit = subscribeToLabAuditEvents({
      lab: activeLab,
      isSystemAdmin,
      maxEvents: 350,
      onUpdate: (evts) => setAuditEvents(evts),
    });

    return () => {
      unsubLock();
      unsubRounds();
      unsubBatch();
      unsubAudit();
    };
  }, [activeLab, isSystemAdmin, isExposedToMatrix]);

  const activeRoundObj = useMemo(
    () =>
      selectedRoundId && selectedRoundId !== 'ALL' && selectedRoundId !== NO_ROUND_KEY
        ? rounds.find((r) => r.id === selectedRoundId) || null
        : null,
    [rounds, selectedRoundId]
  );

  // When switching to an actual round, sync defaultDate & defaultPerformer from that round
  useEffect(() => {
    if (activeRoundObj) {
      if (activeRoundObj.defaultDate) setDefaultDate(activeRoundObj.defaultDate);
      if (activeRoundObj.defaultPerformer) setDefaultPerformer(activeRoundObj.defaultPerformer);
    }
  }, [activeRoundObj?.id]);

  // ---------------------------------------------------------------------------
  // 4. DRAFT REDUCER, LOCAL AUTO-SAVE & HYDRATION (Sections 12, 15, 17)
  // ---------------------------------------------------------------------------
  const [draftState, dispatchDraft] = useReducer(
    matrixDraftReducer,
    labSamples,
    createInitialDraftHistory
  );

  const draftStorageKey = useMemo(() => {
    if (!user?.email || !activeLabKey) return null;
    return `onlab_matrix_draft_v1_${user.email.toLowerCase()}_${activeLabKey}`;
  }, [user?.email, activeLabKey]);

  const [storedDraftCandidate, setStoredDraftCandidate] = useState<{
    snapshot: MatrixDraftSnapshot;
    baselineSampleRevisions: Record<string, number>;
    savedAtIso: string | null;
  } | null>(null);

  // Check for saved local draft whenever lab changes
  useEffect(() => {
    dispatchDraft({ type: 'RESET_AFTER_SAVE', samples: labSamples });
    setStoredDraftCandidate(null);
    if (!draftStorageKey) return;
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        const hasSavedChanges =
          parsed?.snapshot &&
          (isDraftDirty(parsed.snapshot) ||
            (Array.isArray(parsed.snapshot.extraColumns) &&
              parsed.snapshot.extraColumns.length > 0));
        if (hasSavedChanges) {
          // Always restore previously added extraColumns immediately so empty-lab columns stay visible,
          // excluding columns whose tests were already cancelled in Firestore and have 0 active tests
          if (
            Array.isArray(parsed.snapshot.extraColumns) &&
            parsed.snapshot.extraColumns.length > 0 &&
            !isDraftDirty(parsed.snapshot)
          ) {
            const activeKeys = new Set<string>();
            const cancelledKeys = new Set<string>();
            for (const s of labSamples) {
              for (const t of s.results || []) {
                const ck = makeMatrixColumnKey(t.material, t.dosage, t.unit);
                if (t.isCancelled) cancelledKeys.add(ck);
                else activeKeys.add(ck);
              }
            }
            const cleanExtra = parsed.snapshot.extraColumns.filter((ec: PlannedMatrixColumn) => {
              const ck = makeMatrixColumnKey(ec.material, ec.dosage, ec.unit);
              return !(cancelledKeys.has(ck) && !activeKeys.has(ck));
            });
            if (cleanExtra.length > 0) {
              dispatchDraft({
                type: 'HYDRATE_SAVED_DRAFT',
                snapshot: { ...parsed.snapshot, extraColumns: cleanExtra },
                baselineSampleRevisions: parsed.baselineSampleRevisions || {},
                savedAtIso: parsed.savedAtIso || null,
              });
            } else {
              localStorage.removeItem(draftStorageKey);
            }
          } else {
            setStoredDraftCandidate({
              snapshot: parsed.snapshot,
              baselineSampleRevisions: parsed.baselineSampleRevisions || {},
              savedAtIso: parsed.savedAtIso || null,
            });
          }
        }
      }
    } catch (e) {
      console.warn('Could not read saved matrix draft:', e);
    }
  }, [draftStorageKey]);

  // Auto-save dirty draft or custom extraColumns to localStorage
  const dirtyDraft = isDraftDirty(draftState.present);
  const hasPersistableDraft =
    dirtyDraft || draftState.present.extraColumns.length > 0;
  useEffect(() => {
    if (!draftStorageKey) return;
    try {
      if (hasPersistableDraft) {
        localStorage.setItem(
          draftStorageKey,
          JSON.stringify({
            snapshot: draftState.present,
            baselineSampleRevisions: draftState.baselineSampleRevisions,
            savedAtIso: draftState.lastAutoSavedAtIso || new Date().toISOString(),
          })
        );
      } else if (!storedDraftCandidate) {
        localStorage.removeItem(draftStorageKey);
      }
    } catch (e) {
      console.warn('Draft auto-save warning:', e);
    }
  }, [
    draftStorageKey,
    hasPersistableDraft,
    storedDraftCandidate,
    draftState.present,
    draftState.baselineSampleRevisions,
    draftState.lastAutoSavedAtIso,
  ]);

  const clearSavedLocalDraft = useCallback(() => {
    if (!draftStorageKey) return;
    try {
      localStorage.removeItem(draftStorageKey);
    } catch {}
    setStoredDraftCandidate(null);
  }, [draftStorageKey]);

  // ---------------------------------------------------------------------------
  // 5. LOCK LIFECYCLE, INACTIVITY HEARTBEAT & EXPIRY (Sections 9 & 10)
  // ---------------------------------------------------------------------------
  const [nowClockMs, setNowClockMs] = useState(() => Date.now());
  const lastActivityMsRef = useRef<number>(Date.now());
  const lastHeartbeatSentMsRef = useRef<number>(Date.now());

  // Tick every 5s while in edit mode or viewing an active lock so TTL / countdown stays accurate
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNowClockMs(Date.now());
    }, 5000);
    return () => window.clearInterval(timer);
  }, []);

  const windowHoldsValidLock = useMemo(
    () => isLockHeldByThisWindow(labLock, user?.uid, activeLockToken, nowClockMs),
    [labLock, user?.uid, activeLockToken, nowClockMs]
  );

  const otherHolderActiveLock = useMemo(() => {
    if (!labLock) return null;
    if (!isLockActive(labLock, nowClockMs)) return null;
    if (isLockHeldByThisWindow(labLock, user?.uid, activeLockToken, nowClockMs)) return null;
    return labLock;
  }, [labLock, user?.uid, activeLockToken, nowClockMs]);

  const isOwnOtherWindowLock = useMemo(
    () => Boolean(otherHolderActiveLock && user?.uid && otherHolderActiveLock.holderUid === user.uid),
    [otherHolderActiveLock, user?.uid]
  );

  // Auto-resume edit mode if this exact JS window session already holds the active lock (e.g. after tab switch inside app)
  useEffect(() => {
    if (
      !isEditMode &&
      labLock &&
      user?.uid &&
      isLockActive(labLock, nowClockMs) &&
      labLock.holderUid === user.uid &&
      labLock.sessionId === WINDOW_SESSION_ID
    ) {
      setActiveLockToken(labLock.lockToken);
      setIsEditMode(true);
      setLockLostMessage(null);
    }
  }, [isEditMode, labLock, user?.uid, nowClockMs]);

  // Record user activity events while in Edit Mode
  useEffect(() => {
    if (!isEditMode) return;
    const bump = () => {
      lastActivityMsRef.current = Date.now();
    };
    window.addEventListener('mousemove', bump, { passive: true });
    window.addEventListener('keydown', bump, { passive: true });
    window.addEventListener('mousedown', bump, { passive: true });
    window.addEventListener('touchstart', bump, { passive: true });
    return () => {
      window.removeEventListener('mousemove', bump);
      window.removeEventListener('keydown', bump);
      window.removeEventListener('mousedown', bump);
      window.removeEventListener('touchstart', bump);
    };
  }, [isEditMode]);

  // Heartbeat & Inactivity Warning loop
  useEffect(() => {
    if (!isEditMode || !activeLab || !activeLockToken || !lockActor) {
      setInactivitySecondsLeft(null);
      return;
    }

    // Detect if server lock was lost, expired, or taken over by System Admin
    if (labLock && !windowHoldsValidLock) {
      setInactivitySecondsLeft(null);
      setLockLostMessage(
        'נעילת העריכה של חלון זה פגה או שוחררה. הטיוטה שלך שמורה במלואה — כדי להמשיך ולשמור לאתר יש לרכוש את הנעילה מחדש ולבדוק אם הנתונים השתנו.'
      );
      return;
    }

    const hbBaseMs =
      extractTimestampMs(labLock?.heartbeatAt) || lastHeartbeatSentMsRef.current;
    const elapsedSinceHeartbeat = nowClockMs - hbBaseMs;
    const remainingMs = LOCK_TTL_MS - elapsedSinceHeartbeat;

    if (remainingMs <= 0) {
      setInactivitySecondsLeft(0);
      setLockLostMessage(
        'תוקף נעילת העריכה פג עקב חוסר פעילות. הטיוטה שלך שמורה במלואה — רכוש נעילה מחדש כדי להמשיך.'
      );
      return;
    }

    if (remainingMs <= LOCK_WARNING_MS) {
      setInactivitySecondsLeft(Math.max(1, Math.ceil(remainingMs / 1000)));
    } else {
      setInactivitySecondsLeft(null);
    }

    // Renew heartbeat if user has been active since the last heartbeat and >= 45s passed
    const hadRecentActivity = lastActivityMsRef.current > lastHeartbeatSentMsRef.current - 5000;
    if (hadRecentActivity && nowClockMs - lastHeartbeatSentMsRef.current >= LOCK_HEARTBEAT_INTERVAL_MS) {
      lastHeartbeatSentMsRef.current = nowClockMs;
      renewLabEditLockHeartbeat(activeLab, activeLockToken, lockActor).then((res) => {
        if (!res.ok) {
          setLockLostMessage(
            `נעילת העריכה אינה תקפה עוד (${res.lostReason || 'פגה'}). הטיוטה נשמרה מקומית.`
          );
        }
      });
    }
  }, [
    isEditMode,
    activeLab,
    activeLockToken,
    lockActor,
    labLock,
    windowHoldsValidLock,
    nowClockMs,
  ]);

  // Warn before closing browser tab with unsaved dirty draft
  useEffect(() => {
    if (!dirtyDraft && !isEditMode) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (dirtyDraft) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirtyDraft, isEditMode]);

  // Automatically release this window's Matrix edit lock when leaving LabMatrixView (e.g. switching to Manual Queue tab!)
  const latestLockCleanupRef = useRef<{
    isEditMode: boolean;
    activeLab: LabIdentifier | null;
    activeLockToken: string | null;
    lockActor: LockActor | null;
  }>({
    isEditMode: false,
    activeLab: null,
    activeLockToken: null,
    lockActor: null,
  });

  useEffect(() => {
    latestLockCleanupRef.current = {
      isEditMode,
      activeLab,
      activeLockToken,
      lockActor,
    };
  }, [isEditMode, activeLab, activeLockToken, lockActor]);

  useEffect(() => {
    return () => {
      const {
        isEditMode: wasEditing,
        activeLab: labToRelease,
        activeLockToken: tokenToRelease,
        lockActor: actorToRelease,
      } = latestLockCleanupRef.current;
      if (wasEditing && labToRelease && tokenToRelease && actorToRelease) {
        releaseLabEditLock(
          labToRelease,
          tokenToRelease,
          actorToRelease,
          'מעבר מסך / יציאה מתצוגת המטריצה'
        ).catch((err) => console.warn('Auto lock release on unmount warning:', err));
      }
    };
  }, []);

  // ---------------------------------------------------------------------------
  // 6. UI BANNERS & MODALS STATE
  // ---------------------------------------------------------------------------
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);
  const [isAcquiringLock, setIsAcquiringLock] = useState(false);
  const [isSavingBatch, setIsSavingBatch] = useState(false);

  const [drawerState, setDrawerState] = useState<{
    mode: 'CELL' | 'ISOLATE';
    rowKey: string;
    colKey?: string | null;
  } | null>(null);

  const [pasteModalClipboard, setPasteModalClipboard] = useState<string | null>(null);
  const [isReviewModalOpen, setIsReviewModalOpen] = useState(false);
  const [isRollbackModalOpen, setIsRollbackModalOpen] = useState(false);
  const [isAuditModalOpen, setIsAuditModalOpen] = useState(false);

  // Add Extra Column Modal
  const [isAddColModalOpen, setIsAddColModalOpen] = useState(false);
  const [newColMaterial, setNewColMaterial] = useState('');
  const [newColIsManualMat, setNewColIsManualMat] = useState(false);
  const [newColDosage, setNewColDosage] = useState('');
  const [newColDosageSource, setNewColDosageSource] = useState<'empty' | 'auto' | 'manual'>('empty');
  const [newColPendingConflict, setNewColPendingConflict] = useState<{
    targetMaterial: string;
    currentDosage: string;
    newDefaultDosage: string | null;
  } | null>(null);
  const [newColUnit, setNewColUnit] = useState('PPM');

  // Round Create/Edit Modal
  const [roundModalMode, setRoundModalMode] = useState<'CREATE' | 'EDIT' | null>(null);
  const [roundFormName, setRoundFormName] = useState('');
  const [roundFormDate, setRoundFormDate] = useState(defaultDate);
  const [roundFormPerformer, setRoundFormPerformer] = useState(defaultPerformer);
  const [roundFormNotes, setRoundFormNotes] = useState('');
  const [roundFormPlannedKeys, setRoundFormPlannedKeys] = useState<string[]>([]);
  const [isSavingRound, setIsSavingRound] = useState(false);

  // System Admin Force-Release / Takeover Lock Modal
  const [isAdminLockModalOpen, setIsAdminLockModalOpen] = useState(false);
  const [adminLockReason, setAdminLockReason] = useState('');
  const [adminLockTakeover, setAdminLockTakeover] = useState(false);
  const [isAdminReleasingLock, setIsAdminReleasingLock] = useState(false);

  // Exit Edit Mode Confirmation Modal when draft is dirty
  const [isExitConfirmOpen, setIsExitConfirmOpen] = useState(false);

  // Active cell & multi-cell selection for Excel Paste & Bulk Fill
  const [activeAnchor, setActiveAnchor] = useState<{ vRow: number; vCol: number }>({
    vRow: 0,
    vCol: 0,
  });
  const [selectedCellKeys, setSelectedCellKeys] = useState<Set<string>>(new Set());
  const [bulkCategory, setBulkCategory] = useState<ResistanceCategory>(ResistanceCategory.S);
  const [bulkNotes, setBulkNotes] = useState('');
  const [bulkPolicy, setBulkPolicy] = useState<'ADD_REPEAT' | 'UPDATE_EXISTING'>('ADD_REPEAT');
  const [bulkReason, setBulkReason] = useState('');

  // Inline correction reason prompt when editing an existing single test inline
  const [inlineEditTarget, setInlineEditTarget] = useState<{
    row: MatrixIsolateRow;
    col: MatrixColumnDef;
    existingTest: SensitivityTest | null;
    isExistingSaved: boolean;
  } | null>(null);
  const [inlineReasonInput, setInlineReasonInput] = useState('');
  const [inlinePopoverError, setInlinePopoverError] = useState<string | null>(null);

  const showSuccess = (msg: string) => {
    setBannerError(null);
    setBannerSuccess(msg);
    window.setTimeout(() => {
      setBannerSuccess((curr) => (curr === msg ? null : curr));
    }, 6000);
  };

  // ---------------------------------------------------------------------------
  // 7. MERGED SAMPLES, ROWS, COLUMNS, FILTERS, SORTING & VALIDATION
  // ---------------------------------------------------------------------------
  const [filters, setFilters] = useState<MatrixFiltersState>(DEFAULT_MATRIX_FILTERS);
  const [sortField, setSortField] = useState<RowSortField>('isolate');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');

  // Keep roundFilter aligned when displayMode === 'BY_ROUND' and a specific round is chosen
  const effectiveRoundForDisplay = useMemo(() => {
    if (selectedRoundId && selectedRoundId !== 'ALL') return selectedRoundId;
    if (filters.roundFilter !== 'ALL') return filters.roundFilter;
    return 'ALL';
  }, [selectedRoundId, filters.roundFilter]);

  const mergedResultsBySampleId = useMemo(() => {
    const map = new Map<string, SensitivityTest[]>();
    for (const s of labSamples) {
      map.set(s.id, getMergedSampleResultsWithDraft(s, draftState.present));
    }
    return map;
  }, [labSamples, draftState.present]);

  const getMergedResultsForSample = useCallback(
    (sampleId: string): SensitivityTest[] => mergedResultsBySampleId.get(sampleId) || [],
    [mergedResultsBySampleId]
  );

  // Overlay merged results on samples so newly drafted columns/isolates render immediately
  const projectedSamples = useMemo<Sample[]>(
    () =>
      labSamples.map((s) => ({
        ...s,
        results: mergedResultsBySampleId.get(s.id) || s.results || [],
      })),
    [labSamples, mergedResultsBySampleId]
  );

  const allIsolateRows = useMemo(
    () => buildMatrixIsolateRows(projectedSamples),
    [projectedSamples]
  );

  const allColumns = useMemo(
    () =>
      activeLab
        ? buildMatrixColumns({
            lab: activeLab,
            samples: projectedSamples,
            extraColumns: draftState.present.extraColumns,
            activeRound: activeRoundObj,
          })
        : [],
    [activeLab, projectedSamples, draftState.present.extraColumns, activeRoundObj]
  );

  const { visibleRows: filteredRows, visibleColumns } = useMemo(
    () =>
      filterMatrixRowsAndColumns({
        rows: allIsolateRows,
        columns: allColumns,
        filters,
        activeRound: activeRoundObj,
        getRowTests: (r) => getMergedResultsForSample(r.sampleId),
      }),
    [allIsolateRows, allColumns, filters, activeRoundObj, getMergedResultsForSample]
  );

  const visibleRows = useMemo(() => {
    const sorted = [...filteredRows];
    sorted.sort((a, b) => {
      let cmp = 0;
      if (sortField === 'isolate') {
        cmp = a.displayLabel.localeCompare(b.displayLabel, 'he-IL', { numeric: true });
      } else if (sortField === 'date') {
        cmp = (a.sample.date || '').localeCompare(b.sample.date || '');
      } else if (sortField === 'pathogen') {
        cmp = (a.sample.pathogen || '').localeCompare(b.sample.pathogen || '', 'he-IL');
      } else if (sortField === 'crop') {
        cmp = (a.sample.crop || '').localeCompare(b.sample.crop || '', 'he-IL');
      }
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return sorted;
  }, [filteredRows, sortField, sortDir]);

  // Pre-save validation summary (runs live on draft so cell errors/conflicts show immediately!)
  const draftValidation = useMemo(
    () =>
      validateDraftForReview({
        draft: draftState.present,
        liveSamples: labSamples,
        baselineSampleRevisions: draftState.baselineSampleRevisions,
      }),
    [draftState.present, labSamples, draftState.baselineSampleRevisions]
  );

  // Distinct filter option lists derived from labSamples & allColumns
  const filterOptions = useMemo(() => {
    const materials = Array.from(new Set(allColumns.map((c) => c.material))).sort();
    const dosages = Array.from(new Set(allColumns.map((c) => c.dosage))).sort(
      (a, b) => Number(a) - Number(b)
    );
    const pathogens = Array.from(
      new Set(labSamples.map((s) => s.pathogen).filter(Boolean))
    ).sort();
    const crops = Array.from(new Set(labSamples.map((s) => s.crop).filter(Boolean))).sort();
    return { materials, dosages, pathogens, crops };
  }, [allColumns, labSamples]);

  const activeFiltersCount = useMemo(() => {
    let c = 0;
    if (filters.searchQuery.trim()) c++;
    if (filters.isolateQuery.trim()) c++;
    if (filters.sampleIdQuery.trim()) c++;
    if (filters.materials.length > 0) c++;
    if (filters.dosages.length > 0) c++;
    if (filters.pathogens.length > 0) c++;
    if (filters.crops.length > 0) c++;
    if (filters.roundFilter !== 'ALL') c++;
    if (filters.dateStart || filters.dateEnd) c++;
    if (filters.categories.length > 0) c++;
    if (filters.publishState !== 'ALL') c++;
    if (filters.archiveState !== 'ACTIVE') c++;
    if (filters.missingFilter !== 'NONE') c++;
    return c;
  }, [filters]);

  // ---------------------------------------------------------------------------
  // 8. KEYBOARD SHORTCUTS: Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z / Ctrl+V (Sections 13 & 15)
  // ---------------------------------------------------------------------------
  useEffect(() => {
    if (!isEditMode || !windowHoldsValidLock) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Do not hijack shortcuts inside open modals or text inputs/textareas/selects
      if (
        pasteModalClipboard !== null ||
        isReviewModalOpen ||
        isRollbackModalOpen ||
        isAuditModalOpen ||
        roundModalMode !== null ||
        isAddColModalOpen ||
        drawerState !== null
      ) {
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      const isCtrlOrMeta = e.ctrlKey || e.metaKey;
      if (!isCtrlOrMeta) return;

      const keyLower = e.key.toLowerCase();
      if (keyLower === 'z' && !e.shiftKey) {
        e.preventDefault();
        dispatchDraft({ type: 'UNDO' });
      } else if (keyLower === 'y' || (keyLower === 'z' && e.shiftKey)) {
        e.preventDefault();
        dispatchDraft({ type: 'REDO' });
      }
    };

    const handleWindowPaste = (e: ClipboardEvent) => {
      if (
        pasteModalClipboard !== null ||
        isReviewModalOpen ||
        isRollbackModalOpen ||
        isAuditModalOpen ||
        roundModalMode !== null ||
        isAddColModalOpen ||
        drawerState !== null
      ) {
        return;
      }
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      const clipText = e.clipboardData?.getData('text/plain');
      if (clipText && clipText.trim()) {
        e.preventDefault();
        setInlineEditTarget(null);
        setPasteModalClipboard(clipText);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('paste', handleWindowPaste);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('paste', handleWindowPaste);
    };
  }, [
    isEditMode,
    windowHoldsValidLock,
    pasteModalClipboard,
    isReviewModalOpen,
    isRollbackModalOpen,
    isAuditModalOpen,
    roundModalMode,
    isAddColModalOpen,
    drawerState,
  ]);

  // ---------------------------------------------------------------------------
  // 9. HANDLERS: START/EXIT EDIT, REFRESH, SAVE, ROLLBACK, EXPORT
  // ---------------------------------------------------------------------------
  const handleStartEditing = async (hydrateSaved = false): Promise<boolean> => {
    if (!activeLab || !lockActor) return false;
    setBannerError(null);
    setIsAcquiringLock(true);
    try {
      const { lockToken } = isOwnOtherWindowLock
        ? await transferOwnLabEditLock(activeLab, lockActor)
        : await acquireLabEditLock(activeLab, lockActor);
      setActiveLockToken(lockToken);
      setIsEditMode(true);
      setLockLostMessage(null);
      lastActivityMsRef.current = Date.now();
      lastHeartbeatSentMsRef.current = Date.now();

      if (hydrateSaved && storedDraftCandidate) {
        dispatchDraft({
          type: 'HYDRATE_SAVED_DRAFT',
          snapshot: storedDraftCandidate.snapshot,
          baselineSampleRevisions: storedDraftCandidate.baselineSampleRevisions,
          savedAtIso: storedDraftCandidate.savedAtIso,
        });
        setStoredDraftCandidate(null);
        showSuccess('נעילת העריכה נרכשה והטיוטה השמורה נטענה ונבדקה מול הנתונים העדכניים.');
      } else if (!dirtyDraft) {
        dispatchDraft({ type: 'REFRESH_BASELINES', samples: labSamples });
      }
      return true;
    } catch (err: any) {
      setBannerError(err?.message || 'לא ניתן היה לרכוש נעילת עריכה.');
      return false;
    } finally {
      setIsAcquiringLock(false);
    }
  };

  const handleRenewNow = async () => {
    if (!activeLab || !activeLockToken || !lockActor) return;
    lastActivityMsRef.current = Date.now();
    lastHeartbeatSentMsRef.current = Date.now();
    const res = await renewLabEditLockHeartbeat(activeLab, activeLockToken, lockActor);
    if (res.ok) {
      setInactivitySecondsLeft(null);
      setLockLostMessage(null);
      showSuccess('נעילת העריכה חודשה בהצלחה.');
    } else {
      setLockLostMessage(res.lostReason || 'לא ניתן לחדש את הנעילה — יש לרכוש אותה מחדש.');
    }
  };

  const handleReacquireLostLock = async () => {
    if (!activeLab || !lockActor) return;
    setBannerError(null);
    setIsAcquiringLock(true);
    try {
      const { lockToken } = await acquireLabEditLock(activeLab, lockActor);
      setActiveLockToken(lockToken);
      setLockLostMessage(null);
      lastActivityMsRef.current = Date.now();
      lastHeartbeatSentMsRef.current = Date.now();
      showSuccess(
        'הנעילה נרכשה מחדש. נא לבדוק אם סומנו התנגשויות בטיוטה לפני השמירה.'
      );
    } catch (err: any) {
      setBannerError(err?.message || 'לא ניתן לרכוש נעילה מחדש כעת.');
    } finally {
      setIsAcquiringLock(false);
    }
  };

  const performExitEditMode = async (discardDraft: boolean) => {
    setIsExitConfirmOpen(false);
    const tokenToRelease = activeLockToken;
    setIsEditMode(false);
    setActiveLockToken(null);
    setLockLostMessage(null);
    setInactivitySecondsLeft(null);
    setSelectedCellKeys(new Set());
    setInlineEditTarget(null);

    if (discardDraft) {
      dispatchDraft({ type: 'RESET_AFTER_SAVE', samples: labSamples });
      clearSavedLocalDraft();
    }

    if (activeLab && tokenToRelease && lockActor) {
      try {
        await releaseLabEditLock(
          activeLab,
          tokenToRelease,
          lockActor,
          discardDraft ? 'ביטול טיוטה ויציאה ממצב עריכה' : 'יציאה ממצב עריכה'
        );
      } catch (err) {
        console.warn('Lock release warning:', err);
      }
    }
  };

  const handleRequestExitEdit = () => {
    if (dirtyDraft) {
      setIsExitConfirmOpen(true);
    } else {
      performExitEditMode(true);
    }
  };

  const handleSwitchAdminLab = async (targetLab: LabIdentifier) => {
    if (targetLab === adminSelectedLab) return;
    if (isEditMode || dirtyDraft) {
      const ok = window.confirm(
        'מעבר למעבדה אחרת ישחרר את נעילת העריכה במעבדה הנוכחית. הטיוטה המקומית תישמר בדפדפן. להמשיך?'
      );
      if (!ok) return;
      await performExitEditMode(false);
    }
    setFilters(DEFAULT_MATRIX_FILTERS);
    setSelectedRoundId('ALL');
    setSelectedCellKeys(new Set());
    setAdminSelectedLab(targetLab);
  };

  const handleRefreshFromSite = () => {
    // Live Firestore snapshot keeps `labSamples` fresh; refreshing baselines re-aligns non-conflicting sample revisions WITHOUT wiping the draft (Section 17)!
    if (!dirtyDraft) {
      dispatchDraft({ type: 'REFRESH_BASELINES', samples: labSamples });
      showSuccess('הנתונים רועננו מהאתר בהצלחה.');
      return;
    }

    // Preserve draft intact; check if any sample modified in draft changed concurrently
    const draftNewList = Object.values(draftState.present.newTests) as DraftNewTestItem[];
    const draftUpdList = Object.values(draftState.present.updates) as DraftUpdateTestItem[];
    const draftCanList = Object.values(draftState.present.cancellations) as DraftCancelTestItem[];

    const touchedSampleIds = new Set<string>([
      ...draftNewList.map((t) => t.sampleId),
      ...draftUpdList.map((t) => t.sampleId),
      ...draftCanList.map((t) => t.sampleId),
    ]);

    const changedTouched = labSamples.filter(
      (s) =>
        touchedSampleIds.has(s.id) &&
        (s.resultsRevision ?? 0) !== (draftState.baselineSampleRevisions[s.id] ?? 0)
    );

    // Update baseline revisions for UNTOUCHED samples, while keeping baseline revisions on conflicting tests or refreshing non-conflicting ones
    const updatedRevs = { ...draftState.baselineSampleRevisions };
    for (const s of labSamples) {
      if (!touchedSampleIds.has(s.id)) {
        updatedRevs[s.id] = s.resultsRevision ?? 0;
      } else {
        // Check if any edited/cancelled test on `s` actually had a version change; if only NEW tests exist on `s`, safe to rebase!
        const hasVersionConflictOnSample =
          draftUpdList.some((u) => {
            if (u.sampleId !== s.id) return false;
            const lt = (s.results || []).find((r) => r.id === u.testId);
            return !lt || lt.isCancelled || (lt.version ?? 1) !== (u.originalTest.version ?? 1);
          }) ||
          draftCanList.some((c) => {
            if (c.sampleId !== s.id) return false;
            const lt = (s.results || []).find((r) => r.id === c.testId);
            return !lt || lt.isCancelled || (lt.version ?? 1) !== (c.originalTest.version ?? 1);
          });

        if (!hasVersionConflictOnSample) {
          updatedRevs[s.id] = s.resultsRevision ?? 0;
        }
      }
    }

    dispatchDraft({
      type: 'HYDRATE_SAVED_DRAFT',
      snapshot: draftState.present,
      baselineSampleRevisions: updatedRevs,
      savedAtIso: draftState.lastAutoSavedAtIso,
    });

    if (changedTouched.length > 0) {
      showSuccess(
        `הנתונים רועננו מהאתר ללא מחיקת הטיוטה (${changedTouched.length} דגימות עודכנו באתר — בדוק התנגשויות מסומנות).`
      );
    } else {
      showSuccess('הנתונים רועננו מהאתר והטיוטה נשמרה במלואה ללא התנגשויות.');
    }
  };

  const handleConfirmMatrixSave = async (params: {
    operations: MatrixSaveOperation[];
    excludedErrorTestIds: Set<string>;
    batchId: string;
    idempotencyKey: string;
  }) => {
    if (!activeLab || !activeLockToken || !lockActor) {
      setBannerError('שמירה חסומה: חסרה נעילת עריכה פעילה ותקפה בחלון זה.');
      return;
    }

    const usedExcelPaste =
      (Object.values(draftState.present.newTests) as DraftNewTestItem[]).some(
        (t) => t.source === 'EXCEL_PASTE'
      ) ||
      (Object.values(draftState.present.updates) as DraftUpdateTestItem[]).some(
        (t) => t.source === 'EXCEL_PASTE'
      );

    setIsSavingBatch(true);
    setBannerError(null);
    try {
      const res = await executeMatrixSaveBatch({
        batchId: params.batchId,
        idempotencyKey: params.idempotencyKey,
        lab: activeLab,
        lockToken: activeLockToken,
        actor: lockActor,
        source: usedExcelPaste ? 'EXCEL_PASTE' : 'MATRIX',
        roundId: activeRoundObj?.id || null,
        operations: params.operations,
        baselineSampleRevisions: draftState.baselineSampleRevisions,
      });

      // Reset Undo/Redo stack after save; keep excluded errored rows if any, and KEEP EDIT LOCK HELD (Section 9 & 15)!
      const projectedRevsSamples = labSamples.map((s) => {
        const wasModified = params.operations.some((op) => op.sampleId === s.id);
        return wasModified
          ? { ...s, resultsRevision: (s.resultsRevision ?? 0) + 1 }
          : s;
      });

      dispatchDraft({
        type: 'RESET_AFTER_SAVE',
        samples: projectedRevsSamples,
        keepExcludedTestIds: params.excludedErrorTestIds,
      });

      if (params.excludedErrorTestIds.size === 0) {
        clearSavedLocalDraft();
      }

      setIsReviewModalOpen(false);
      setSelectedCellKeys(new Set());
      showSuccess(
        `נשמרו בהצלחה ${res.deltasCount} שינויים במעבדה ותועדו ביומן הביקורת. נעילת העריכה נותרה פעילה להמשך עבודה.`
      );
    } catch (err: any) {
      setBannerError(err?.message || 'שגיאה בשמירת המטריצה.');
    } finally {
      setIsSavingBatch(false);
    }
  };

  const handleExecuteRollback = async (params: {
    targetBatchId: string;
    reason: string;
    rollbackIdempotencyKey: string;
  }) => {
    if (!activeLab || !activeLockToken || !lockActor) {
      throw new Error('נדרשת נעילת עריכה פעילה בחלון זה לביצוע שחזור.');
    }
    await executeOneStepRollback({
      lab: activeLab,
      targetBatchId: params.targetBatchId,
      rollbackIdempotencyKey: params.rollbackIdempotencyKey,
      lockToken: activeLockToken,
      actor: lockActor,
      reason: params.reason,
    });
    dispatchDraft({ type: 'RESET_AFTER_SAVE', samples: labSamples });
    clearSavedLocalDraft();
    setIsRollbackModalOpen(false);
    showSuccess('השמירה האחרונה שוחזרה בהצלחה למצב שקדם לה ותועדה ביומן הביקורת.');
  };

  const handleAbortPartialBatch = async () => {
    if (!partialSaveBatch || !activeLab || !lockActor) return;
    let token = activeLockToken;
    if (!token || !windowHoldsValidLock) {
      try {
        const acq = await acquireLabEditLock(activeLab, lockActor);
        token = acq.lockToken;
        setActiveLockToken(token);
        setIsEditMode(true);
      } catch (err: any) {
        setBannerError(err?.message || 'יש לרכוש נעילת עריכה להסדרת השמירה החלקית.');
        return;
      }
    }
    const reason = window.prompt(
      'הזן סיבה לביטול מבוקר והסדרת השמירה החלקית שנקטעה:',
      'הסדרת שמירה חלקית שנקטעה'
    );
    if (!reason || !reason.trim()) return;

    try {
      await abortAndRevertPartialBatch({
        partialBatchId: partialSaveBatch.id,
        lab: activeLab,
        lockToken: token,
        actor: lockActor,
        reason: reason.trim(),
      });
      showSuccess('השמירה החלקית בוטלה והוסדרה בהצלחה.');
    } catch (err: any) {
      setBannerError(err?.message || 'שגיאה בהסדרת השמירה החלקית.');
    }
  };

  const handleAdminForceLockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSystemAdmin || !activeLab || !lockActor || !adminLockReason.trim()) return;
    setIsAdminReleasingLock(true);
    setBannerError(null);
    try {
      const { newLockToken } = await adminForceReleaseOrTakeoverLock({
        lab: activeLab,
        adminActor: lockActor,
        reason: adminLockReason.trim(),
        takeoverForEdit: adminLockTakeover,
      });
      setIsAdminLockModalOpen(false);
      setAdminLockReason('');
      if (adminLockTakeover && newLockToken) {
        setActiveLockToken(newLockToken);
        setIsEditMode(true);
        setLockLostMessage(null);
        lastActivityMsRef.current = Date.now();
        lastHeartbeatSentMsRef.current = Date.now();
        showSuccess('הנעילה הועברה לחלון זה ותועדה ביומן הביקורת.');
      } else {
        showSuccess('נעילת העריכה שוחררה במפורש ותועדה ביומן הביקורת.');
      }
    } catch (err: any) {
      setBannerError(err?.message || 'שגיאה בשחרור המנהלי של הנעילה.');
    } finally {
      setIsAdminReleasingLock(false);
    }
  };

  // Export / Copy to Excel (Section 24 & 19)
  const buildExportAoA = useCallback((): string[][] => {
    const getCellExportStr = (row: MatrixIsolateRow, col: MatrixColumnDef): string => {
      const merged = getMergedResultsForSample(row.sampleId);
      const cellTests = getCellTestsForSampleRow(row, col, merged);
      const res = resolveCellDisplayState({
        allCellTests: cellTests,
        displayMode,
        selectedRoundId: effectiveRoundForDisplay,
        serverMeta: row.sample.testServerMeta,
      });
      if (res.scopedTests.length === 0) return '';
      if (res.primaryTest) return getShortCategoryCode(res.primaryTest.category);
      return res.scopedTests.map((t) => getShortCategoryCode(t.category)).join(' / ');
    };

    if (orientation === 'ISOLATES_ROWS') {
      const headerRow = ['תבדיד', 'דגימת מקור', 'פתוגן', 'גידול', ...visibleColumns.map((c) => c.headerLabel)];
      const bodyRows = visibleRows.map((r) => [
        r.displayLabel,
        r.sampleInternalId,
        r.sample.pathogen || '',
        r.sample.crop || '',
        ...visibleColumns.map((c) => getCellExportStr(r, c)),
      ]);
      return [headerRow, ...bodyRows];
    } else {
      const headerRow = ['חומר פעיל וריכוז', 'FRAC Group', ...visibleRows.map((r) => r.displayLabel)];
      const bodyRows = visibleColumns.map((c) => [
        c.headerLabel,
        getFracCode(c.material) ?? '',
        ...visibleRows.map((r) => getCellExportStr(r, c)),
      ]);
      return [headerRow, ...bodyRows];
    }
  }, [
    orientation,
    visibleRows,
    visibleColumns,
    displayMode,
    effectiveRoundForDisplay,
    getMergedResultsForSample,
  ]);

  const handleExportXlsx = async () => {
    if (!activeLab) return;
    const aoa = buildExportAoA();
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    enforceExcelTextOnFracColumns(ws);
    if (!ws['!views']) ws['!views'] = [];
    ws['!views'].push({ rightToLeft: true });
    const wb = XLSX.utils.book_new();
    wb.Workbook = { Views: [{ RTL: true }] };
    XLSX.utils.book_append_sheet(wb, ws, 'מטריצת תוצאות');
    appendDisclaimerSheetToWorkbook(wb, activeDisclaimer);
    const labSlug = activeLabKey === 'bar_ilan' ? 'BarIlan' : 'Eden';
    const fileName = `ON-LAB_Matrix_${labSlug}_${new Date().toISOString().slice(0, 10)}.xlsx`;
    XLSX.writeFile(wb, fileName);

    if (lockActor) {
      await recordStandaloneLabAuditEvent({
        actionType: 'MATRIX_EXPORTED',
        actor: lockActor,
        lab: activeLab,
        source: 'MATRIX',
        executionStatus: 'SUCCESS',
        description: `יוצאה מטריצת תוצאות לאקסל (${visibleRows.length} תבדידים × ${visibleColumns.length} עמודות חומר)`,
        after: {
          rowsCount: visibleRows.length,
          columnsCount: visibleColumns.length,
          orientation,
          displayMode,
        },
      });
    }
    showSuccess('קובץ האקסל יוצא בהצלחה.');
  };

  const handleCopyTsvToClipboard = async () => {
    if (!activeLab) return;
    // Build pure Matrix block (first header = Isolate/Material + column headers) so it can be pasted right into Excel and back!
    const getCellExportStr = (row: MatrixIsolateRow, col: MatrixColumnDef): string => {
      const merged = getMergedResultsForSample(row.sampleId);
      const cellTests = getCellTestsForSampleRow(row, col, merged);
      const res = resolveCellDisplayState({
        allCellTests: cellTests,
        displayMode,
        selectedRoundId: effectiveRoundForDisplay,
        serverMeta: row.sample.testServerMeta,
      });
      if (res.scopedTests.length === 0) return '';
      if (res.primaryTest) return getShortCategoryCode(res.primaryTest.category);
      return res.scopedTests.map((t) => getShortCategoryCode(t.category)).join(' / ');
    };

    const lines: string[][] =
      orientation === 'ISOLATES_ROWS'
        ? [
            ['תבדיד', ...visibleColumns.map((c) => c.headerLabel)],
            ...visibleRows.map((r) => [
              r.displayLabel,
              ...visibleColumns.map((c) => getCellExportStr(r, c)),
            ]),
          ]
        : [
            ['חומר וריכוז', ...visibleRows.map((r) => r.displayLabel)],
            ...visibleColumns.map((c) => [
              c.headerLabel,
              ...visibleRows.map((r) => getCellExportStr(r, c)),
            ]),
          ];

    const tsv = lines.map((line) => line.join('\t')).join('\n');
    try {
      await navigator.clipboard.writeText(tsv);
      showSuccess('המטריצה הועתקה ללוח עם כותרות וריכוזים להדבקה ישירה באקסל.');
    } catch {
      setBannerError('לא ניתן היה להעתיק ללוח הדפדפן.');
    }
  };

  // ---------------------------------------------------------------------------
  // 10. CELL INTERACTION, INLINE QUICK-EDIT & MULTI-CELL BULK FILL
  // ---------------------------------------------------------------------------
  const makeSelectionKey = (rowKey: string, colKey: string) => `${rowKey}@@${colKey}`;

  const handleCellClick = (
    e: React.MouseEvent,
    row: MatrixIsolateRow,
    col: MatrixColumnDef,
    vRowIdx: number,
    vColIdx: number
  ) => {
    setActiveAnchor({ vRow: vRowIdx, vCol: vColIdx });

    if (isEditMode && windowHoldsValidLock && e.shiftKey) {
      e.preventDefault();
      const sKey = makeSelectionKey(row.rowKey, col.colKey);
      setSelectedCellKeys((prev) => {
        const next = new Set(prev);
        if (next.has(sKey)) next.delete(sKey);
        else next.add(sKey);
        return next;
      });
      return;
    }

    if (!isEditMode || !windowHoldsValidLock) {
      setDrawerState({ mode: 'CELL', rowKey: row.rowKey, colKey: col.colKey });
      return;
    }

    // In Edit Mode: check cell tests in current scope
    const mergedTests = getMergedResultsForSample(row.sampleId);
    const cellTests = getCellTestsForSampleRow(row, col, mergedTests);
    const res = resolveCellDisplayState({
      allCellTests: cellTests,
      displayMode,
      selectedRoundId: effectiveRoundForDisplay,
      serverMeta: row.sample.testServerMeta,
    });

    // Section 7: Editing a cell containing multiple tests or ambiguous latest MUST require choosing exact test in drawer!
    if (res.hasMultipleInScope || res.isAmbiguousLatest) {
      setInlineEditTarget(null);
      setDrawerState({ mode: 'CELL', rowKey: row.rowKey, colKey: col.colKey });
      return;
    }

    const primary = res.primaryTest;
    const isDraftNew = primary ? Boolean(draftState.present.newTests[primary.id]) : false;
    const existingUpdate = primary ? draftState.present.updates[primary.id] : undefined;
    const existingCancel = primary ? draftState.present.cancellations[primary.id] : undefined;

    setInlinePopoverError(null);
    setInlineReasonInput(existingUpdate?.reason || existingCancel?.reason || '');
    setInlineEditTarget({
      row,
      col,
      existingTest: primary,
      isExistingSaved: Boolean(primary && !isDraftNew),
    });
  };

  const handleApplyInlineQuickCategory = (
    cat: ResistanceCategory,
    actionMode: 'CREATE_OR_REPEAT' | 'UPDATE_EXISTING'
  ) => {
    if (!inlineEditTarget || !isEditMode || !windowHoldsValidLock) return;
    const { row, col, existingTest, isExistingSaved } = inlineEditTarget;
    const roundToAssign =
      activeRoundObj?.id ||
      (selectedRoundId !== 'ALL' && selectedRoundId !== NO_ROUND_KEY ? selectedRoundId : null);

    if (actionMode === 'CREATE_OR_REPEAT' || !existingTest) {
      // If existingTest is a draft-new test and user clicked a category, update that draft-new test
      const reuseDraftNew = existingTest && draftState.present.newTests[existingTest.id];
      const item: DraftNewTestItem = reuseDraftNew
        ? {
            ...reuseDraftNew,
            category: cat,
            rawCategoryInput: cat,
          }
        : {
            testId: makeId('tst'),
            sampleId: row.sampleId,
            sampleInternalId: row.sampleInternalId,
            isolateId: row.isolateId,
            isolateLabel: row.displayLabel,
            material: col.material,
            dosage: col.dosage,
            unit: col.unit,
            rawCategoryInput: cat,
            category: cat,
            date: defaultDate,
            performer: defaultPerformer,
            notes: '',
            roundId: roundToAssign,
            replicateNumber: null,
            source: 'MATRIX',
          };
      dispatchDraft({ type: 'UPSERT_NEW_TEST', item });
      setInlineEditTarget(null);
      return;
    }

    if (isExistingSaved && existingTest) {
      // Find raw original test on live sample
      const liveSample = labSamples.find((s) => s.id === row.sampleId);
      const liveOrig =
        liveSample?.results?.find((t) => t.id === existingTest.id) || existingTest;
      const prevUpd = draftState.present.updates[existingTest.id];

      const updItem: DraftUpdateTestItem = {
        testId: existingTest.id,
        sampleId: row.sampleId,
        sampleInternalId: row.sampleInternalId,
        isolateId: row.isolateId,
        isolateLabel: row.displayLabel,
        originalTest: liveOrig,
        material: prevUpd?.material ?? liveOrig.material,
        dosage: prevUpd?.dosage ?? liveOrig.dosage,
        unit: prevUpd?.unit ?? (liveOrig.unit || 'PPM'),
        rawCategoryInput: cat,
        category: cat,
        date: prevUpd?.date ?? liveOrig.date,
        performer: prevUpd?.performer ?? liveOrig.user,
        notes: prevUpd?.notes ?? (liveOrig.notes || ''),
        published: prevUpd?.published ?? !!liveOrig.published,
        roundId: prevUpd ? prevUpd.roundId : (liveOrig.roundId || null),
        replicateNumber: prevUpd ? prevUpd.replicateNumber : (liveOrig.replicateNumber ?? null),
        reason: inlineReasonInput.trim() || prevUpd?.reason || '',
        source: 'MATRIX',
      };
      dispatchDraft({ type: 'UPSERT_UPDATE_TEST', item: updItem });
      setInlineEditTarget(null);
    }
  };

  const handleInlineMarkOrUnmarkCancel = () => {
    if (!inlineEditTarget || !inlineEditTarget.existingTest || !isEditMode || !windowHoldsValidLock) {
      return;
    }
    const { row, existingTest } = inlineEditTarget;
    if (draftState.present.cancellations[existingTest.id]) {
      dispatchDraft({ type: 'UNMARK_TEST_FOR_CANCEL', testId: existingTest.id });
      setInlineEditTarget(null);
      return;
    }
    if (!inlineReasonInput.trim()) {
      setInlinePopoverError('נא להזין סיבת ביטול בשדה הסיבה למעלה.');
      return;
    }
    const liveSample = labSamples.find((s) => s.id === row.sampleId);
    const liveOrig =
      liveSample?.results?.find((t) => t.id === existingTest.id) || existingTest;

    dispatchDraft({
      type: 'MARK_TEST_FOR_CANCEL',
      item: {
        testId: existingTest.id,
        sampleId: row.sampleId,
        sampleInternalId: row.sampleInternalId,
        isolateId: row.isolateId,
        isolateLabel: row.displayLabel,
        originalTest: liveOrig,
        reason: inlineReasonInput.trim(),
      },
    });
    setInlineEditTarget(null);
    showSuccess(
      'הבדיקה סומנה לביטול בטיוטה — לחץ על „סקירה ושמירה” כדי להחיל את הביטול באתר.'
    );
  };

  const removableExtraColKeys = useMemo(() => {
    const activeColKeys = new Set<string>();
    for (const s of projectedSamples) {
      for (const t of s.results || []) {
        if (!t.isCancelled) {
          activeColKeys.add(makeMatrixColumnKey(t.material, t.dosage, t.unit));
        }
      }
    }
    const set = new Set<string>();
    for (const ec of draftState.present.extraColumns) {
      const ck = makeMatrixColumnKey(ec.material, ec.dosage, ec.unit);
      if (!activeColKeys.has(ck)) {
        set.add(ck);
      }
    }
    return set;
  }, [projectedSamples, draftState.present.extraColumns]);

  const handleApplyBulkFill = () => {
    if (!isEditMode || !windowHoldsValidLock || selectedCellKeys.size === 0) return;

    const rowMap = new Map<string, MatrixIsolateRow>(visibleRows.map((r) => [r.rowKey, r]));
    const colMap = new Map<string, MatrixColumnDef>(visibleColumns.map((c) => [c.colKey, c]));
    const roundToAssign =
      activeRoundObj?.id ||
      (selectedRoundId !== 'ALL' && selectedRoundId !== NO_ROUND_KEY ? selectedRoundId : null);

    const newTests: DraftNewTestItem[] = [];
    const updates: DraftUpdateTestItem[] = [];
    let skippedMultiCount = 0;

    for (const sKey of selectedCellKeys) {
      const [rKey, cKey] = sKey.split('@@');
      const row = rowMap.get(rKey);
      const col = colMap.get(cKey);
      if (!row || !col) continue;

      const merged = getMergedResultsForSample(row.sampleId);
      const cellTests = getCellTestsForSampleRow(row, col, merged);
      const res = resolveCellDisplayState({
        allCellTests: cellTests,
        displayMode,
        selectedRoundId: effectiveRoundForDisplay,
        serverMeta: row.sample.testServerMeta,
      });

      if (res.scopedTests.length === 0 || bulkPolicy === 'ADD_REPEAT') {
        // If there is already a single draft-new test in scope and policy is UPDATE_EXISTING, update it; else create new
        if (
          bulkPolicy === 'UPDATE_EXISTING' &&
          res.primaryTest &&
          draftState.present.newTests[res.primaryTest.id]
        ) {
          const prevNt = draftState.present.newTests[res.primaryTest.id];
          newTests.push({
            ...prevNt,
            category: bulkCategory,
            rawCategoryInput: bulkCategory,
            notes: bulkNotes.trim() || prevNt.notes,
          });
        } else {
          newTests.push({
            testId: makeId('tst'),
            sampleId: row.sampleId,
            sampleInternalId: row.sampleInternalId,
            isolateId: row.isolateId,
            isolateLabel: row.displayLabel,
            material: col.material,
            dosage: col.dosage,
            unit: col.unit,
            rawCategoryInput: bulkCategory,
            category: bulkCategory,
            date: defaultDate,
            performer: defaultPerformer,
            notes: bulkNotes.trim(),
            roundId: roundToAssign,
            replicateNumber: null,
            source: 'MATRIX',
          });
        }
      } else {
        if (res.hasMultipleInScope || res.isAmbiguousLatest || !res.primaryTest) {
          skippedMultiCount++;
          continue;
        }
        const primary = res.primaryTest;
        if (draftState.present.newTests[primary.id]) {
          const prevNt = draftState.present.newTests[primary.id];
          newTests.push({
            ...prevNt,
            category: bulkCategory,
            rawCategoryInput: bulkCategory,
            notes: bulkNotes.trim() || prevNt.notes,
          });
        } else {
          const liveSample = labSamples.find((s) => s.id === row.sampleId);
          const liveOrig =
            liveSample?.results?.find((t) => t.id === primary.id) || primary;
          updates.push({
            testId: primary.id,
            sampleId: row.sampleId,
            sampleInternalId: row.sampleInternalId,
            isolateId: row.isolateId,
            isolateLabel: row.displayLabel,
            originalTest: liveOrig,
            material: liveOrig.material,
            dosage: liveOrig.dosage,
            unit: liveOrig.unit || 'PPM',
            rawCategoryInput: bulkCategory,
            category: bulkCategory,
            date: liveOrig.date,
            performer: liveOrig.user,
            notes: bulkNotes.trim() || liveOrig.notes || '',
            published: !!liveOrig.published,
            roundId: liveOrig.roundId || null,
            replicateNumber: liveOrig.replicateNumber ?? null,
            reason: bulkReason.trim(),
            source: 'MATRIX',
          });
        }
      }
    }

    if (newTests.length > 0 || updates.length > 0) {
      dispatchDraft({
        type: 'APPLY_BATCH_MUTATIONS',
        newTests,
        updates,
      });
    }
    setSelectedCellKeys(new Set());
    setBulkNotes('');
    if (skippedMultiCount > 0) {
      setBannerError(
        `${skippedMultiCount} תאים עם מספר בדיקות דולגו במילוי המשותף כדי למנוע דריסה לא חד־משמעית.`
      );
    } else {
      showSuccess(`מולאו ${newTests.length + updates.length} תאים בטיוטה (ניתן לביטול בלחיצת Ctrl+Z אחת).`);
    }
  };

  // ---------------------------------------------------------------------------
  // 11. ROUND CREATE/EDIT & EXTRA COLUMN HANDLERS
  // ---------------------------------------------------------------------------
  const openCreateRoundModal = () => {
    setRoundFormName('');
    setRoundFormDate(defaultDate);
    setRoundFormPerformer(defaultPerformer);
    setRoundFormNotes('');
    setRoundFormPlannedKeys(
      isSameLab(activeLab, LAB_BAR_ILAN) ? allColumns.slice(0, 9).map((c) => c.colKey) : []
    );
    setRoundModalMode('CREATE');
  };

  const openEditRoundModal = () => {
    if (!activeRoundObj) return;
    setRoundFormName(activeRoundObj.name);
    setRoundFormDate(activeRoundObj.defaultDate);
    setRoundFormPerformer(activeRoundObj.defaultPerformer);
    setRoundFormNotes(activeRoundObj.notes || '');
    setRoundFormPlannedKeys(
      (activeRoundObj.plannedColumns || []).map((pc) =>
        makeMatrixColumnKey(pc.material, pc.dosage, pc.unit)
      )
    );
    setRoundModalMode('EDIT');
  };

  const handleSaveRoundModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLab || !lockActor || !roundFormName.trim()) return;
    setIsSavingRound(true);
    setBannerError(null);
    try {
      const colByKey = new Map<string, MatrixColumnDef>(allColumns.map((c) => [c.colKey, c]));
      const plannedColumns: PlannedMatrixColumn[] = roundFormPlannedKeys
        .map((k) => colByKey.get(k))
        .filter((c): c is MatrixColumnDef => Boolean(c))
        .map((c) => ({ material: c.material, dosage: c.dosage, unit: c.unit }));

      if (roundModalMode === 'CREATE') {
        const created = await createLabTestRound({
          lab: activeLab,
          name: roundFormName.trim(),
          defaultDate: roundFormDate,
          defaultPerformer: roundFormPerformer,
          notes: roundFormNotes,
          plannedColumns,
          actor: lockActor,
        });
        setSelectedRoundId(created.id);
        setDisplayMode('BY_ROUND');
        showSuccess(`נוצר סבב בדיקה חדש: „${created.name}”.`);
      } else if (roundModalMode === 'EDIT' && activeRoundObj) {
        await updateLabTestRound({
          roundId: activeRoundObj.id,
          lab: activeLab,
          name: roundFormName.trim(),
          defaultDate: roundFormDate,
          defaultPerformer: roundFormPerformer,
          notes: roundFormNotes,
          plannedColumns,
          actor: lockActor,
        });
        showSuccess(`עודכן סבב הבדיקה „${roundFormName.trim()}”.`);
      }
      setRoundModalMode(null);
    } catch (err: any) {
      setBannerError(err?.message || 'שגיאה בשמירת סבב הבדיקה.');
    } finally {
      setIsSavingRound(false);
    }
  };

  const isBarIlanLab = isSameLab(activeLab, LAB_BAR_ILAN);

  const handleOpenAddColumnModal = () => {
    setNewColMaterial('');
    setNewColIsManualMat(false);
    setNewColDosage('');
    setNewColDosageSource('empty');
    setNewColPendingConflict(null);
    setNewColUnit('PPM');
    setIsAddColModalOpen(true);
  };

  /**
   * Always-accessible trigger for adding a Material + Concentration column:
   * If already in Edit Mode, opens the modal immediately; if in View Mode, automatically acquires
   * the lab edit lock (or transfers own stale lock after page refresh) and opens the modal in one click!
   */
  const handleRequestAddColumn = async () => {
    if (isEditMode && windowHoldsValidLock) {
      handleOpenAddColumnModal();
      return;
    }
    if (otherHolderActiveLock && !isOwnOtherWindowLock) {
      setBannerError(
        `${formatActiveLockMessage(otherHolderActiveLock)} לא ניתן להוסיף עמודות בזמן שמשתמש אחר עורך את המטריצה.`
      );
      return;
    }
    const ok = await handleStartEditing(Boolean(storedDraftCandidate));
    if (ok) {
      handleOpenAddColumnModal();
    }
  };

  const handleConfirmAddExtraColumn = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanMat = stripInvisibleBidiMarks(newColMaterial).trim();
    const cleanDos = normalizeDosageString(newColDosage);
    const cleanUnit = normalizeUnit(newColUnit);
    if (!cleanMat || !cleanDos) return;

    dispatchDraft({
      type: 'ADD_EXTRA_COLUMN',
      column: { material: cleanMat, dosage: cleanDos, unit: cleanUnit },
    });
    setIsAddColModalOpen(false);
    showSuccess(`נוספה עמודת עבודה: ${cleanMat} — ${cleanDos} ${cleanUnit}`);
  };

  // ---------------------------------------------------------------------------
  // 12. ACCESS GUARD (Section 3 & 6)
  // ---------------------------------------------------------------------------
  if (isLabManager && !assignedLab) {
    return (
      <div className="bg-white border-2 border-amber-200 rounded-[28px] p-10 text-center shadow-xs my-6">
        <AlertTriangle className="w-10 h-10 text-amber-500 mx-auto mb-3" />
        <p className="text-base font-bold text-amber-900">
          טרם הוגדרה עבורך מעבדה. יש לפנות למנהל המערכת לצורך השלמת השיוך.
        </p>
      </div>
    );
  }

  if (!isExposedToMatrix || !canAccessLabMonitor || !activeLab) {
    return (
      <div className="bg-white border-2 border-red-200 rounded-[28px] p-10 text-center shadow-xs my-6">
        <Lock className="w-10 h-10 text-red-500 mx-auto mb-3" />
        <p className="text-sm font-bold text-red-700">
          אין הרשאת גישה פעילה למטריצת תוצאות המעבדה.
        </p>
      </div>
    );
  }

  // Resolve currently open drawer row/col objects
  const activeDrawerRow = drawerState
    ? allIsolateRows.find((r) => r.rowKey === drawerState.rowKey) || null
    : null;
  const activeDrawerCol =
    drawerState?.colKey
      ? allColumns.find((c) => c.colKey === drawerState.colKey) || null
      : null;
  const activeDrawerCellTests =
    activeDrawerRow && activeDrawerCol
      ? getCellTestsForSampleRow(
          activeDrawerRow,
          activeDrawerCol,
          getMergedResultsForSample(activeDrawerRow.sampleId)
        )
      : [];

  // ---------------------------------------------------------------------------
  // 13. RENDER CELL HELPER (Both Orientations Share Exact Cell Semantics!)
  // ---------------------------------------------------------------------------
  const renderDataCell = (
    row: MatrixIsolateRow,
    col: MatrixColumnDef,
    vRowIdx: number,
    vColIdx: number
  ) => {
    const mergedTests = getMergedResultsForSample(row.sampleId);
    const cellTests = getCellTestsForSampleRow(row, col, mergedTests);
    const res = resolveCellDisplayState({
      allCellTests: cellTests,
      displayMode,
      selectedRoundId: effectiveRoundForDisplay,
      serverMeta: row.sample.testServerMeta,
    });

    const sKey = makeSelectionKey(row.rowKey, col.colKey);
    const isSelectedForBulk = selectedCellKeys.has(sKey);
    const isAnchor = activeAnchor.vRow === vRowIdx && activeAnchor.vCol === vColIdx;
    const isInlineOpen =
      inlineEditTarget?.row.rowKey === row.rowKey &&
      inlineEditTarget?.col.colKey === col.colKey;

    // Inspect draft status across tests belonging to this cell
    const primary = res.primaryTest;
    const scoped = res.scopedTests;

    const hasDraftNew = scoped.some((t) => Boolean(draftState.present.newTests[t.id]));
    const draftUpd = primary ? draftState.present.updates[primary.id] : undefined;
    const hasDraftUpd = scoped.some((t) => Boolean(draftState.present.updates[t.id]));
    const draftCancelList = cellTests.filter((t) =>
      Boolean(draftState.present.cancellations[t.id])
    );
    const isAllScopedPendingCancel =
      scoped.length > 0 &&
      scoped.every((t) => Boolean(draftState.present.cancellations[t.id]));

    const cellErrors: string[] = [];
    const cellConflicts: string[] = [];
    for (const t of [...scoped, ...draftCancelList]) {
      const errs = draftValidation.errorsByTestId[t.id];
      if (errs) cellErrors.push(...errs);
      const cnf = draftValidation.conflictsByTestId[t.id];
      if (cnf && !cellConflicts.includes(cnf)) cellConflicts.push(cnf);
    }

    let cellBg = 'bg-white hover:bg-slate-50/90';
    if (isSelectedForBulk) {
      cellBg = 'bg-indigo-50/90 ring-2 ring-inset ring-indigo-500';
    } else if (cellConflicts.length > 0) {
      cellBg = 'bg-rose-50/70 ring-2 ring-inset ring-rose-400';
    } else if (cellErrors.length > 0) {
      cellBg = 'bg-red-50/60 ring-1 ring-inset ring-red-400';
    } else if (isAllScopedPendingCancel || draftCancelList.length > 0) {
      cellBg = 'bg-slate-100/80';
    } else if (hasDraftNew) {
      cellBg = 'bg-blue-50/50';
    } else if (hasDraftUpd) {
      cellBg = 'bg-amber-50/50';
    }

    return (
      <td
        key={`${row.rowKey}_${col.colKey}`}
        onClick={(e) => handleCellClick(e, row, col, vRowIdx, vColIdx)}
        className={`relative border-b border-l border-slate-200 px-2.5 py-2 align-middle transition-colors cursor-pointer select-none min-w-[148px] ${cellBg} ${
          isAnchor ? 'outline-2 -outline-offset-2 outline-blue-500' : ''
        }`}
      >
        {/* Multi-select checkbox in Edit Mode */}
        {isEditMode && windowHoldsValidLock && (
          <button
            type="button"
            title="סמן תא למילוי משותף (או Shift+לחיצה)"
            onClick={(e) => {
              e.stopPropagation();
              setSelectedCellKeys((prev) => {
                const next = new Set(prev);
                if (next.has(sKey)) next.delete(sKey);
                else next.add(sKey);
                return next;
              });
            }}
            className={`absolute top-1 left-1 p-0.5 rounded transition-opacity ${
              isSelectedForBulk ? 'opacity-100 text-indigo-600' : 'opacity-25 hover:opacity-100 text-slate-400'
            }`}
          >
            {isSelectedForBulk ? (
              <CheckSquare className="w-3.5 h-3.5" />
            ) : (
              <Square className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        {/* Drawer details trigger button */}
        <button
          type="button"
          title="כל פרטי הבדיקה וההיסטוריה"
          onClick={(e) => {
            e.stopPropagation();
            setInlineEditTarget(null);
            setDrawerState({ mode: 'CELL', rowKey: row.rowKey, colKey: col.colKey });
          }}
          className="absolute bottom-1 left-1 p-0.5 rounded text-slate-400 hover:text-blue-600 hover:bg-blue-50 transition-colors"
        >
          <Info className="w-3.5 h-3.5" />
        </button>

        <div className="flex flex-col items-center justify-center gap-1 min-h-[44px] text-center">
          {/* Case A: Ambiguous Latest (Section 7) */}
          {res.isAmbiguousLatest ? (
            <div className="flex flex-col items-center gap-1">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                <AlertTriangle className="w-3 h-3 shrink-0" />
                {res.totalActiveCount} בדיקות (לא חד־משמעי)
              </span>
              <div className="flex flex-wrap justify-center gap-1">
                {scoped.map((t) => (
                  <span
                    key={t.id}
                    className={`px-1.5 py-0.5 rounded text-[10px] font-black border ${
                      CATEGORY_BADGE_STYLES[t.category] || 'bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                  >
                    {getShortCategoryCode(t.category)}
                  </span>
                ))}
              </div>
            </div>
          ) : res.hasMultipleInScope ? (
            /* Case B: Multiple tests in ALL_TESTS or BY_ROUND */
            <div className="flex flex-col items-center gap-1">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-800 text-white">
                <Layers className="w-3 h-3" />
                {scoped.length} בדיקות
              </span>
              <div className="flex flex-wrap justify-center gap-1">
                {scoped.map((t) => {
                  const isPendCancel = Boolean(draftState.present.cancellations[t.id]);
                  const isNt = Boolean(draftState.present.newTests[t.id]);
                  return (
                    <span
                      key={t.id}
                      className={`px-1.5 py-0.5 rounded text-[11px] font-black border ${
                        isPendCancel
                          ? 'line-through bg-slate-200 text-slate-500 border-slate-400'
                          : CATEGORY_BADGE_STYLES[t.category] ||
                            'bg-slate-100 text-slate-800 border-slate-300'
                      }`}
                    >
                      {getShortCategoryCode(t.category)}
                      {isNt ? ' +חדשה' : ''}
                    </span>
                  );
                })}
              </div>
            </div>
          ) : primary ? (
            /* Case C: Single resolved primary test */
            <div className="flex flex-col items-center gap-1">
              <div className="flex items-center gap-1 flex-wrap justify-center">
                <span
                  className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-xs font-black border ${
                    draftState.present.cancellations[primary.id]
                      ? 'line-through bg-slate-200 text-slate-600 border-slate-400'
                      : CATEGORY_BADGE_STYLES[primary.category] ||
                        'bg-slate-100 text-slate-800 border-slate-300'
                  } ${draftUpd ? 'border-dashed ring-1 ring-amber-500' : ''}`}
                >
                  {getShortCategoryCode(primary.category)}
                  {primary.published && !draftState.present.cancellations[primary.id] && (
                    <Globe className="w-3 h-3 text-blue-600" title="מפורסם למפה הציבורית" />
                  )}
                </span>

                {/* Draft state badges — never rely on color alone (Section 24)! */}
                {draftState.present.newTests[primary.id] && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-black bg-blue-600 text-white">
                    חדשה
                  </span>
                )}
                {draftUpd && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">
                    <Edit3 className="w-2.5 h-2.5" />
                    נערך (קודם: {getShortCategoryCode(draftUpd.originalTest.category)})
                  </span>
                )}
                {draftState.present.cancellations[primary.id] && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-black bg-slate-700 text-white">
                    <Ban className="w-2.5 h-2.5" />
                    לביטול
                  </span>
                )}
              </div>

              {res.hasPriorTests && (
                <span className="text-[10px] font-bold text-slate-500">
                  + {res.totalActiveCount - 1} בדיקות קודמות
                </span>
              )}
            </div>
          ) : (
            /* Case D: Empty cell — never claim "missing" when no test plan exists (Section 8) */
            <span className="text-[11px] font-medium text-slate-400">ללא תוצאה</span>
          )}

          {/* Error & Conflict messages directly next to cell (Section 24) */}
          {cellConflicts.length > 0 && (
            <span
              title={cellConflicts.join(' | ')}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-100 text-rose-900 border border-rose-300 text-[10px] font-black"
            >
              <ShieldAlert className="w-3 h-3 shrink-0" />
              התנגשות
            </span>
          )}
          {cellErrors.length > 0 && (
            <span
              title={cellErrors.join(' | ')}
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-100 text-red-800 border border-red-300 text-[10px] font-bold max-w-[140px] truncate"
            >
              <AlertTriangle className="w-3 h-3 shrink-0" />
              {cellErrors[0]}
            </span>
          )}
        </div>

        {/* Inline Quick-Select Popover in Edit Mode */}
        {isInlineOpen && isEditMode && windowHoldsValidLock && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute z-30 top-full mt-1 right-0 w-64 bg-white border-2 border-blue-500 rounded-2xl shadow-xl p-3 text-right space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-1.5">
              <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                <span className="text-[11px] font-black text-slate-700 truncate">
                  {row.displayLabel} · {col.material} ({col.dosage} {col.unit})
                </span>
                <FracBadge material={col.material} size="xs" />
              </div>
              <button
                type="button"
                onClick={() => setInlineEditTarget(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            {inlineEditTarget.isExistingSaved && inlineEditTarget.existingTest ? (
              <>
                <div className="space-y-1">
                  <label className="block text-[10px] font-black text-slate-600">
                    סיבת תיקון / ביטול (חובה בתיקון או ביטול בדיקה):
                  </label>
                  <input
                    type="text"
                    value={inlineReasonInput}
                    onChange={(e) => {
                      setInlineReasonInput(e.target.value);
                      if (inlinePopoverError) setInlinePopoverError(null);
                    }}
                    placeholder="למשל: בדיקת ניסיון / תיקון קריאה..."
                    className={`w-full px-2 py-1 text-xs border rounded-lg focus:outline-none focus:border-blue-500 ${
                      inlinePopoverError ? 'border-red-500 bg-red-50/40' : 'border-slate-300'
                    }`}
                  />
                  {inlinePopoverError && (
                    <p className="text-[10px] font-bold text-red-600">{inlinePopoverError}</p>
                  )}
                </div>
                <div>
                  <div className="text-[10px] font-bold text-slate-500 mb-1">
                    תקן בדיקה קיימת ({getShortCategoryCode(inlineEditTarget.existingTest.category)}):
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_CATEGORIES.map((q) => (
                      <button
                        key={q.code}
                        type="button"
                        onClick={() => handleApplyInlineQuickCategory(q.cat, 'UPDATE_EXISTING')}
                        className={`px-2 py-1 rounded-lg text-xs font-black border transition-transform hover:scale-105 ${
                          CATEGORY_BADGE_STYLES[q.cat]
                        }`}
                      >
                        {q.code}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="border-t border-slate-100 pt-1.5">
                  <div className="text-[10px] font-bold text-blue-700 mb-1">
                    או הוסף בדיקה חוזרת חדשה (בלי לדרוס):
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {QUICK_CATEGORIES.map((q) => (
                      <button
                        key={`rep-${q.code}`}
                        type="button"
                        onClick={() => handleApplyInlineQuickCategory(q.cat, 'CREATE_OR_REPEAT')}
                        className="px-2 py-0.5 rounded-lg text-[11px] font-black bg-blue-50 text-blue-800 border border-blue-200 hover:bg-blue-100"
                      >
                        +{q.code}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="border-t border-slate-100 pt-1.5">
                  <button
                    type="button"
                    onClick={handleInlineMarkOrUnmarkCancel}
                    className={`w-full inline-flex items-center justify-center gap-1.5 py-1.5 rounded-xl text-[11px] font-black border transition-colors ${
                      draftState.present.cancellations[inlineEditTarget.existingTest.id]
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100'
                        : 'bg-rose-50 text-rose-800 border-rose-200 hover:bg-rose-100'
                    }`}
                  >
                    <Ban className="w-3.5 h-3.5" />
                    {draftState.present.cancellations[inlineEditTarget.existingTest.id]
                      ? 'בטל סימון לביטול (החזר בדיקה)'
                      : 'סמן בדיקה לביטול (מחיקה)'}
                  </button>
                </div>
              </>
            ) : (
              <div>
                <div className="text-[10px] font-bold text-slate-600 mb-1.5">
                  בחר תוצאה לבדיקה חדשה:
                </div>
                <div className="flex flex-wrap gap-1">
                  {QUICK_CATEGORIES.map((q) => (
                    <button
                      key={q.code}
                      type="button"
                      onClick={() => handleApplyInlineQuickCategory(q.cat, 'CREATE_OR_REPEAT')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-black border transition-transform hover:scale-105 ${
                        CATEGORY_BADGE_STYLES[q.cat]
                      }`}
                    >
                      {q.code}
                    </button>
                  ))}
                </div>
                {inlineEditTarget.existingTest &&
                  draftState.present.newTests[inlineEditTarget.existingTest.id] && (
                    <button
                      type="button"
                      onClick={() => {
                        dispatchDraft({
                          type: 'REMOVE_NEW_TEST',
                          testId: inlineEditTarget.existingTest!.id,
                        });
                        setInlineEditTarget(null);
                      }}
                      className="mt-2 w-full text-center py-1 rounded-lg text-[11px] font-bold text-red-700 bg-red-50 hover:bg-red-100 border border-red-200"
                    >
                      הסר בדיקה חדשה מהטיוטה
                    </button>
                  )}
              </div>
            )}

            <button
              type="button"
              onClick={() => {
                const t = inlineEditTarget;
                setInlineEditTarget(null);
                setDrawerState({ mode: 'CELL', rowKey: t.row.rowKey, colKey: t.col.colKey });
              }}
              className="w-full py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold transition-colors"
            >
              פתח חלונית מלאה (הערות / ביטול / היסטוריה)
            </button>
          </div>
        )}
      </td>
    );
  };

  // ---------------------------------------------------------------------------
  // 14. MAIN RENDER
  // ---------------------------------------------------------------------------
  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-2 z-40 bg-slate-50 rounded-3xl shadow-2xl border border-slate-300 flex flex-col overflow-hidden p-4'
          : 'space-y-4 pb-20'
      }
      dir="rtl"
    >
      {/* TOP WORKSPACE HEADER CARD */}
      <div className="bg-white border border-slate-200 rounded-[24px] p-4 md:p-5 shadow-xs space-y-4 shrink-0">
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4">
          {/* Left/Right Title: Lab Name, Round Badge & Mode Status */}
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg md:text-xl font-black text-slate-800">
                  מטריצת תוצאות מעבדה
                </h2>

                {/* Lab Switcher (System Admin) vs Fixed Assigned Lab Badge (Lab Manager) */}
                {isSystemAdmin ? (
                  <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200">
                    {LAB_OPTIONS_LIST.map((opt) => {
                      const active = isSameLab(activeLab, opt.value);
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => handleSwitchAdminLab(opt.value)}
                          className={`px-3 py-1 rounded-lg text-xs font-black transition-all ${
                            active
                              ? 'bg-indigo-600 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-indigo-50 text-indigo-800 border border-indigo-200">
                    מעבדה: {formatLabDisplayName(activeLab)}
                  </span>
                )}

                {/* Active Round Badge */}
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-700 border border-slate-200">
                  <Calendar className="w-3.5 h-3.5 text-slate-500" />
                  סבב:{' '}
                  {activeRoundObj
                    ? activeRoundObj.name
                    : selectedRoundId === NO_ROUND_KEY
                    ? 'ללא סבב (היסטורי)'
                    : 'כל הסבבים'}
                </span>

                {/* View vs Edit Mode Pill */}
                {isEditMode && windowHoldsValidLock ? (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-emerald-50 text-emerald-800 border border-emerald-300">
                    <Edit3 className="w-3.5 h-3.5" />
                    מצב עריכה פעיל (נעול לחלון זה)
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-slate-100 text-slate-600 border border-slate-200">
                    <Eye className="w-3.5 h-3.5" />
                    מצב צפייה
                  </span>
                )}
              </div>

              {isSystemAdmin && unassignedCountForAdmin > 0 && (
                <div className="mt-1.5 flex items-center gap-2 text-xs font-bold text-amber-800">
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                  <span>
                    קיימות {unassignedCountForAdmin} דגימות ללא שיוך מעבדה תקין (נגישות למנהל מערכת לבירור).
                  </span>
                  {onInspectUnassignedInManual && (
                    <button
                      type="button"
                      onClick={onInspectUnassignedInManual}
                      className="underline hover:text-amber-950 font-black"
                    >
                      עבור לבירור בתור העבודה
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Top Primary Actions */}
          <div className="flex flex-wrap items-center gap-2">
            {!isEditMode ? (
              <button
                type="button"
                disabled={(Boolean(otherHolderActiveLock) && !isOwnOtherWindowLock) || isAcquiringLock}
                onClick={() => handleStartEditing(false)}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs md:text-sm font-black bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed shadow-xs transition-colors"
              >
                <Unlock className="w-4 h-4" />
                {isAcquiringLock
                  ? 'רוכש נעילה...'
                  : isOwnOtherWindowLock
                  ? 'המשך עריכה בחלון זה'
                  : 'התחל עריכה'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={!windowHoldsValidLock || !dirtyDraft || Boolean(partialSaveBatch)}
                  onClick={() => setIsReviewModalOpen(true)}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs md:text-sm font-black bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed shadow-xs transition-colors"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  סקירה ושמירה
                </button>
                <button
                  type="button"
                  onClick={handleRequestExitEdit}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200 border border-slate-300 transition-colors"
                >
                  יציאה מעריכה
                </button>
              </>
            )}

            <button
              type="button"
              onClick={handleRefreshFromSite}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 transition-colors"
              title="טען נתונים עדכניים מהאתר ללא מחיקת הטיוטה"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              רענן מהאתר
            </button>

            <button
              type="button"
              onClick={() =>
                setOrientation((prev) =>
                  prev === 'ISOLATES_ROWS' ? 'MATERIALS_ROWS' : 'ISOLATES_ROWS'
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-indigo-50 text-indigo-800 hover:bg-indigo-100 border border-indigo-200 transition-colors"
            >
              <ArrowLeftRight className="w-3.5 h-3.5" />
              החלף שורות ועמודות
            </button>

            <button
              type="button"
              onClick={() => setIsRollbackModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-amber-50 text-amber-900 hover:bg-amber-100 border border-amber-200 transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              שחזר למצב שלפני השמירה האחרונה
            </button>

            <button
              type="button"
              onClick={() => setIsAuditModalOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 transition-colors"
            >
              <History className="w-3.5 h-3.5" />
              היסטוריה ({auditEvents.length})
            </button>

            <button
              type="button"
              onClick={handleExportXlsx}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 transition-colors"
              title="ייצוא הטבלה המוצגת לקובץ אקסל"
            >
              <Download className="w-3.5 h-3.5" />
              ייצוא אקסל
            </button>

            <button
              type="button"
              onClick={handleCopyTsvToClipboard}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white text-slate-700 hover:bg-slate-50 border border-slate-200 transition-colors"
              title="העתק טבלה עם כותרות וריכוזים להדבקה באקסל"
            >
              <Copy className="w-3.5 h-3.5" />
              העתק
            </button>

            <button
              type="button"
              onClick={() => setIsFullscreen((f) => !f)}
              className="p-2 rounded-xl bg-white text-slate-600 hover:bg-slate-100 border border-slate-200 transition-colors"
              title={isFullscreen ? 'צא ממסך מלא' : 'מסך מלא'}
            >
              {isFullscreen ? (
                <Minimize2 className="w-4 h-4" />
              ) : (
                <Maximize2 className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>

        {/* Lab Test Concentrations Clarification Notice (Section 17) */}
        <LabConcentrationNotice />

        {/* ACTIVE LOCK BY ANOTHER USER/WINDOW BANNER (Section 9) */}
        {otherHolderActiveLock && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50 border-2 border-amber-300 rounded-2xl px-4 py-3 text-amber-950">
            <div className="flex items-center gap-2.5 text-xs md:text-sm font-black">
              <Lock className="w-5 h-5 text-amber-600 shrink-0" />
              <span>
                {formatActiveLockMessage(otherHolderActiveLock)}
                {isOwnOtherWindowLock ? ' (נעילה שלך מחלון קודם או מלפני רענון הדף)' : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {isOwnOtherWindowLock && (
                <button
                  type="button"
                  disabled={isAcquiringLock}
                  onClick={() => handleStartEditing(Boolean(storedDraftCandidate))}
                  className="px-3.5 py-1.5 rounded-xl bg-blue-600 text-white hover:bg-blue-700 text-xs font-black"
                >
                  העבר את העריכה לחלון זה והמשך
                </button>
              )}
              {isSystemAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setAdminLockReason('');
                    setAdminLockTakeover(false);
                    setIsAdminLockModalOpen(true);
                  }}
                  className="px-3 py-1.5 rounded-xl bg-amber-800 text-white hover:bg-amber-900 text-xs font-bold"
                >
                  שחרר / העבר שליטה (מנהל מערכת)
                </button>
              )}
            </div>
          </div>
        )}

        {/* INACTIVITY PRE-EXPIRY WARNING BANNER (Section 10) */}
        {isEditMode && windowHoldsValidLock && inactivitySecondsLeft !== null && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-amber-50 border-2 border-amber-400 rounded-2xl px-4 py-3 text-amber-950">
            <div className="flex items-center gap-2 text-xs md:text-sm font-black">
              <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
              <span>
                התראת חוסר פעילות: נעילת העריכה תשתחרר אוטומטית בעוד{' '}
                {Math.floor(inactivitySecondsLeft / 60)}:
                {String(inactivitySecondsLeft % 60).padStart(2, '0')} דקות.
              </span>
            </div>
            <button
              type="button"
              onClick={handleRenewNow}
              className="px-3.5 py-1.5 rounded-xl bg-amber-600 text-white hover:bg-amber-700 text-xs font-black"
            >
              המשך עריכה וחדש נעילה
            </button>
          </div>
        )}

        {/* EXPIRED / LOST LOCK BANNER (Section 10) */}
        {isEditMode && lockLostMessage && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-red-50 border-2 border-red-300 rounded-2xl px-4 py-3 text-red-900">
            <div className="flex items-center gap-2.5 text-xs md:text-sm font-bold">
              <ShieldAlert className="w-5 h-5 text-red-600 shrink-0" />
              <span>{lockLostMessage}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={Boolean(otherHolderActiveLock) || isAcquiringLock}
                onClick={handleReacquireLostLock}
                className="px-3.5 py-1.5 rounded-xl bg-red-600 text-white hover:bg-red-700 disabled:opacity-50 text-xs font-black"
              >
                רכוש נעילה מחדש ובדוק שינויים
              </button>
              <button
                type="button"
                onClick={() => performExitEditMode(false)}
                className="px-3 py-1.5 rounded-xl bg-white text-slate-700 border border-slate-300 text-xs font-bold"
              >
                צא למצב צפייה (שמור טיוטה)
              </button>
            </div>
          </div>
        )}

        {/* UNRESOLVED PARTIAL SAVE BANNER (Section 23) */}
        {partialSaveBatch && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-rose-50 border-2 border-rose-400 rounded-2xl px-4 py-3 text-rose-950">
            <div className="flex items-center gap-2 text-xs md:text-sm font-black">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
              <span>
                זוהתה פעולת שמירה חלקית שנקטעה ({partialSaveBatch.completedChunkIndices.length}/
                {partialSaveBatch.totalChunks} חלקים הושלמו). לא ניתן להתחיל שמירה חדשה או שחזור רגיל לפני הסדרתה.
              </span>
            </div>
            <button
              type="button"
              onClick={handleAbortPartialBatch}
              className="px-3.5 py-1.5 rounded-xl bg-rose-700 text-white hover:bg-rose-800 text-xs font-black shrink-0"
            >
              בטל והסדר שמירה חלקית באופן מבוקר
            </button>
          </div>
        )}

        {/* SAVED LOCAL DRAFT RESTORE PROMPT (Section 12) */}
        {!isEditMode && storedDraftCandidate && !otherHolderActiveLock && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-blue-50 border border-blue-200 rounded-2xl px-4 py-3 text-blue-950">
            <div className="text-xs font-bold">
              נמצאה טיוטה שמורה שטרם הוחלה באתר עבור מעבדה זו. פתיחתה תרכוש נעילה ותבדוק מחדש הרשאות ונתונים עדכניים.
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleStartEditing(true)}
                className="px-3 py-1.5 rounded-xl bg-blue-600 text-white hover:bg-blue-700 text-xs font-black"
              >
                רכוש נעילה וטען טיוטה שמורה
              </button>
              <button
                type="button"
                onClick={clearSavedLocalDraft}
                className="px-2.5 py-1.5 rounded-xl bg-white text-slate-600 hover:bg-slate-100 border border-slate-300 text-xs font-bold"
              >
                מחק טיוטה מקומית
              </button>
            </div>
          </div>
        )}

        {/* ERROR / SUCCESS FEEDBACK BANNERS */}
        {bannerError && (
          <div className="flex items-center justify-between gap-3 bg-red-50 border border-red-200 rounded-2xl px-4 py-2.5 text-red-800 text-xs font-bold">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{bannerError}</span>
            </div>
            <button type="button" onClick={() => setBannerError(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        {bannerSuccess && (
          <div className="flex items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 rounded-2xl px-4 py-2.5 text-emerald-800 text-xs font-bold">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{bannerSuccess}</span>
            </div>
            <button type="button" onClick={() => setBannerSuccess(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* SECOND TOOLBAR ROW: REPEAT DISPLAY MODES, ROUND PICKER, EDIT TOOLS & FILTER TOGGLE */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2.5">
            {/* 3 Repeat Display Modes (Section 7) */}
            <div className="inline-flex items-center bg-slate-100 p-1 rounded-xl border border-slate-200">
              <button
                type="button"
                onClick={() => setDisplayMode('BY_ROUND')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                  displayMode === 'BY_ROUND'
                    ? 'bg-white text-blue-700 shadow-xs font-black'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                לפי סבב
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('LATEST')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                  displayMode === 'LATEST'
                    ? 'bg-white text-blue-700 shadow-xs font-black'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                התוצאה האחרונה
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('ALL_TESTS')}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition-all ${
                  displayMode === 'ALL_TESTS'
                    ? 'bg-white text-blue-700 shadow-xs font-black'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                כל הבדיקות
              </button>
            </div>

            {/* Active Round Selector + Create/Edit Round */}
            <div className="flex items-center gap-1.5">
              <select
                value={selectedRoundId}
                onChange={(e) => setSelectedRoundId(e.target.value)}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-50 border border-slate-200 text-slate-800 focus:outline-none focus:border-blue-500"
              >
                <option value="ALL">כל הסבבים</option>
                <option value={NO_ROUND_KEY}>ללא סבב (בדיקות היסטוריות)</option>
                {rounds.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name} ({r.defaultDate})
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={openCreateRoundModal}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-blue-50 text-blue-700 hover:bg-blue-100 border border-blue-200"
              >
                <Plus className="w-3.5 h-3.5" />
                סבב חדש
              </button>

              {activeRoundObj && (
                <button
                  type="button"
                  onClick={openEditRoundModal}
                  className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-100 text-slate-700 hover:bg-slate-200"
                >
                  ערוך סבב / תוכנית
                </button>
              )}

              {/* Always-visible Add Material & Concentration button (enters Edit Mode automatically if needed!) */}
              <button
                type="button"
                disabled={(Boolean(otherHolderActiveLock) && !isOwnOtherWindowLock) || isAcquiringLock}
                onClick={handleRequestAddColumn}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-50 text-emerald-800 hover:bg-emerald-100 border border-emerald-300 disabled:opacity-50 transition-colors shadow-2xs"
              >
                <Plus className="w-3.5 h-3.5" />
                הוסף חומר וריכוז
              </button>
            </div>

            {/* Edit-mode shared defaults & Paste button */}
            {isEditMode && windowHoldsValidLock && (
              <>
                <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-xl border border-slate-200 text-xs">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" />
                  <span className="font-bold text-slate-600">תאריך לבדיקות חדשות:</span>
                  <input
                    type="date"
                    value={defaultDate}
                    onChange={(e) => setDefaultDate(e.target.value)}
                    className="bg-white border border-slate-200 rounded-lg px-2 py-0.5 text-xs font-bold"
                  />
                </div>

                <div className="flex items-center gap-1.5 bg-slate-50 px-2.5 py-1 rounded-xl border border-slate-200 text-xs">
                  <UserIcon className="w-3.5 h-3.5 text-slate-400" />
                  <span className="font-bold text-slate-600">מבצע בדיקה:</span>
                  <input
                    type="text"
                    value={defaultPerformer}
                    onChange={(e) => setDefaultPerformer(e.target.value)}
                    className="bg-white border border-slate-200 rounded-lg px-2 py-0.5 text-xs font-bold w-32"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => setPasteModalClipboard('')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
                >
                  <ClipboardPaste className="w-3.5 h-3.5" />
                  הדבקה מאקסל (Ctrl+V)
                </button>
              </>
            )}
          </div>

          {/* Search, Sort & Collapsible Filter Bar Toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={filters.searchQuery}
              onChange={(e) =>
                setFilters((prev) => ({ ...prev, searchQuery: e.target.value }))
              }
              placeholder="חיפוש תבדיד, דגימה, גידול..."
              className="px-3 py-1.5 rounded-xl text-xs font-medium bg-slate-50 border border-slate-200 w-48 focus:outline-none focus:border-blue-500"
            />

            <select
              value={`${sortField}:${sortDir}`}
              onChange={(e) => {
                const [f, d] = e.target.value.split(':') as [RowSortField, SortDirection];
                setSortField(f);
                setSortDir(d);
              }}
              className="px-2.5 py-1.5 rounded-xl text-xs font-bold bg-slate-50 border border-slate-200 text-slate-700"
            >
              <option value="isolate:asc">מיון: תבדיד (א→ת)</option>
              <option value="isolate:desc">מיון: תבדיד (ת→א)</option>
              <option value="date:desc">מיון: תאריך דגימה (חדש→ישן)</option>
              <option value="date:asc">מיון: תאריך דגימה (ישן→חדש)</option>
              <option value="pathogen:asc">מיון: פתוגן</option>
              <option value="crop:asc">מיון: גידול</option>
            </select>

            <button
              type="button"
              onClick={() => setIsFiltersOpen((o) => !o)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-colors ${
                activeFiltersCount > 0
                  ? 'bg-blue-50 text-blue-800 border-blue-300'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Filter className="w-3.5 h-3.5" />
              סינון מתקדם {activeFiltersCount > 0 ? `(${activeFiltersCount})` : ''}
              {isFiltersOpen ? (
                <ChevronUp className="w-3.5 h-3.5" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>

        {/* COLLAPSIBLE MULTI-FILTER PANEL (Section 8) */}
        {isFiltersOpen && (
          <div className="bg-slate-50/90 border border-slate-200 rounded-2xl p-4 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label className="block font-bold text-slate-600 mb-1">מזהה / שם תבדיד</label>
                <input
                  type="text"
                  value={filters.isolateQuery}
                  onChange={(e) =>
                    setFilters((p) => ({ ...p, isolateQuery: e.target.value }))
                  }
                  placeholder="למשל P001..."
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">מספר דגימה</label>
                <input
                  type="text"
                  value={filters.sampleIdQuery}
                  onChange={(e) =>
                    setFilters((p) => ({ ...p, sampleIdQuery: e.target.value }))
                  }
                  placeholder="מספר דגימת מקור..."
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">מצב פעיל / ארכיון</label>
                <select
                  value={filters.archiveState}
                  onChange={(e) =>
                    setFilters((p) => ({
                      ...p,
                      archiveState: e.target.value as MatrixFiltersState['archiveState'],
                    }))
                  }
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl font-bold"
                >
                  <option value="ACTIVE">פעילות בלבד</option>
                  <option value="ARCHIVED">ארכיון בלבד</option>
                  <option value="ALL">הכול (פעילות + ארכיון)</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">מצב פרסום למפה</label>
                <select
                  value={filters.publishState}
                  onChange={(e) =>
                    setFilters((p) => ({
                      ...p,
                      publishState: e.target.value as MatrixFiltersState['publishState'],
                    }))
                  }
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl font-bold"
                >
                  <option value="ALL">כל מצבי הפרסום</option>
                  <option value="PUBLISHED">מפורסם למפה הציבורית</option>
                  <option value="UNPUBLISHED">טרם פורסם</option>
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">סבב בדיקה (סינון שורות)</label>
                <select
                  value={filters.roundFilter}
                  onChange={(e) =>
                    setFilters((p) => ({ ...p, roundFilter: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl font-bold"
                >
                  <option value="ALL">כל הסבבים</option>
                  <option value={NO_ROUND_KEY}>ללא סבב</option>
                  {rounds.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">מתאריך בדיקה</label>
                <input
                  type="date"
                  value={filters.dateStart}
                  onChange={(e) =>
                    setFilters((p) => ({ ...p, dateStart: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">עד תאריך בדיקה</label>
                <input
                  type="date"
                  value={filters.dateEnd}
                  onChange={(e) =>
                    setFilters((p) => ({ ...p, dateEnd: e.target.value }))
                  }
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-600 mb-1">
                  סינון תבדידים ללא תוצאות
                </label>
                <select
                  value={filters.missingFilter}
                  onChange={(e) =>
                    setFilters((p) => ({
                      ...p,
                      missingFilter: e.target.value as MatrixMissingFilterMode,
                    }))
                  }
                  className="w-full px-2.5 py-1.5 bg-white border border-slate-200 rounded-xl font-bold"
                >
                  <option value="NONE">ללא סינון חוסרים</option>
                  <option value="NO_RESULTS_AT_ALL">1. ללא תוצאות כלל</option>
                  <option value="NO_RESULTS_IN_ROUND">2. ללא תוצאות בסבב שנבחר</option>
                  <option value="NO_RESULT_FOR_COLUMN">3. ללא תוצאה בחומר ובריכוז שנבחרו</option>
                  <option value="PARTIAL_VS_PLAN">
                    4. עם תוצאות חלקיות ביחס לתוכנית בדיקות שהוגדרה
                  </option>
                </select>
              </div>
            </div>

            {filters.missingFilter === 'NO_RESULT_FOR_COLUMN' && (
              <div className="flex items-center gap-2">
                <span className="font-bold text-slate-700">בחר עמודת חומר וריכוז לבדיקה:</span>
                <select
                  value={filters.missingTargetColKey}
                  onChange={(e) =>
                    setFilters((p) => ({ ...p, missingTargetColKey: e.target.value }))
                  }
                  className="px-3 py-1.5 bg-white border border-slate-300 rounded-xl font-bold"
                >
                  <option value="">-- בחר חומר וריכוז --</option>
                  {allColumns.map((c) => {
                    const fracLbl = getFracLabelForMaterial(c.material);
                    return (
                      <option key={c.colKey} value={c.colKey}>
                        {c.headerLabel}{fracLbl ? ` (${fracLbl})` : ''}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            {filters.missingFilter === 'PARTIAL_VS_PLAN' &&
              (!activeRoundObj || (activeRoundObj.plannedColumns || []).length === 0) && (
                <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl px-3 py-2 font-bold">
                  לא הוגדרה תוכנית בדיקות בסבב הנוכחי — תא ריק מציין רק שאין תוצאה ואינו נחשב לבדיקה חסרה. להגדרת תוכנית בחר סבב ולחץ „ערוך סבב / תוכנית”.
                </div>
              )}

            {/* Multi-select chips: Categories, Materials, Dosages, Pathogens, Crops */}
            <div className="space-y-2 pt-2 border-t border-slate-200">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-600 ml-1">קטגוריית תוצאה:</span>
                {QUICK_CATEGORIES.map((q) => {
                  const active = filters.categories.includes(q.cat);
                  return (
                    <button
                      key={q.code}
                      type="button"
                      onClick={() =>
                        setFilters((p) => ({
                          ...p,
                          categories: active
                            ? p.categories.filter((x) => x !== q.cat)
                            : [...p.categories, q.cat],
                        }))
                      }
                      className={`px-2.5 py-0.5 rounded-full font-black border ${
                        active
                          ? 'bg-blue-600 text-white border-blue-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      {q.cat}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-600 ml-1">חומרים פעילים:</span>
                {filterOptions.materials.map((mat) => {
                  const active = filters.materials.includes(mat);
                  return (
                    <button
                      key={mat}
                      type="button"
                      onClick={() =>
                        setFilters((p) => ({
                          ...p,
                          materials: active
                            ? p.materials.filter((x) => x !== mat)
                            : [...p.materials, mat],
                        }))
                      }
                      className={`px-2.5 py-0.5 rounded-full font-bold border inline-flex items-center gap-1.5 ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      <span dir="ltr">{mat}</span>
                      <FracBadge
                        material={mat}
                        size="xs"
                        variant={active ? 'inverted' : 'default'}
                      />
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-600 ml-1">ריכוזים:</span>
                {filterOptions.dosages.map((dos) => {
                  const active = filters.dosages.includes(dos);
                  return (
                    <button
                      key={dos}
                      type="button"
                      onClick={() =>
                        setFilters((p) => ({
                          ...p,
                          dosages: active
                            ? p.dosages.filter((x) => x !== dos)
                            : [...p.dosages, dos],
                        }))
                      }
                      className={`px-2 py-0.5 rounded-full font-bold border ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-700 border-slate-300'
                      }`}
                    >
                      {dos}
                    </button>
                  );
                })}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold text-slate-600 ml-1">פתוגן / גידול:</span>
                  {filterOptions.pathogens.map((pt) => {
                    const active = filters.pathogens.includes(pt);
                    return (
                      <button
                        key={pt}
                        type="button"
                        onClick={() =>
                          setFilters((p) => ({
                            ...p,
                            pathogens: active
                              ? p.pathogens.filter((x) => x !== pt)
                              : [...p.pathogens, pt],
                          }))
                        }
                        className={`px-2.5 py-0.5 rounded-full font-bold border ${
                          active
                            ? 'bg-teal-600 text-white border-teal-600'
                            : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        {pt}
                      </button>
                    );
                  })}
                  {filterOptions.crops.map((cr) => {
                    const active = filters.crops.includes(cr);
                    return (
                      <button
                        key={cr}
                        type="button"
                        onClick={() =>
                          setFilters((p) => ({
                            ...p,
                            crops: active
                              ? p.crops.filter((x) => x !== cr)
                              : [...p.crops, cr],
                          }))
                        }
                        className={`px-2.5 py-0.5 rounded-full font-bold border ${
                          active
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-slate-700 border-slate-300'
                        }`}
                      >
                        {cr}
                      </button>
                    );
                  })}
                </div>

                {activeFiltersCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setFilters(DEFAULT_MATRIX_FILTERS)}
                    className="px-3 py-1 rounded-xl bg-red-50 text-red-700 hover:bg-red-100 border border-red-200 font-black"
                  >
                    אפס את כל הסינונים
                  </button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* MULTI-CELL BULK FILL TOOLBAR (Section 12 & 15) */}
        {isEditMode && windowHoldsValidLock && selectedCellKeys.size > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 bg-indigo-50 border-2 border-indigo-300 rounded-2xl px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="font-black text-indigo-950">
                מילוי משותף ב-{selectedCellKeys.size} תאים שנבחרו:
              </span>
              <select
                value={bulkCategory}
                onChange={(e) => setBulkCategory(e.target.value as ResistanceCategory)}
                className="px-2.5 py-1 bg-white border border-indigo-300 rounded-xl font-black"
              >
                {Object.values(ResistanceCategory).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                value={bulkPolicy}
                onChange={(e) =>
                  setBulkPolicy(e.target.value as 'ADD_REPEAT' | 'UPDATE_EXISTING')
                }
                className="px-2.5 py-1 bg-white border border-indigo-300 rounded-xl font-bold"
              >
                <option value="ADD_REPEAT">בתא עם תוצאה: הוסף כבדיקה חוזרת</option>
                <option value="UPDATE_EXISTING">בתא עם תוצאה יחידה: תקן בדיקה קיימת</option>
              </select>

              {bulkPolicy === 'UPDATE_EXISTING' && (
                <input
                  type="text"
                  value={bulkReason}
                  onChange={(e) => setBulkReason(e.target.value)}
                  placeholder="סיבת תיקון משותפת..."
                  className="px-2.5 py-1 bg-white border border-indigo-300 rounded-xl w-44"
                />
              )}

              <input
                type="text"
                value={bulkNotes}
                onChange={(e) => setBulkNotes(e.target.value)}
                placeholder="הערה משותפת (אופציונלי)..."
                className="px-2.5 py-1 bg-white border border-indigo-300 rounded-xl w-44"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleApplyBulkFill}
                className="px-3.5 py-1.5 rounded-xl bg-indigo-600 text-white hover:bg-indigo-700 font-black"
              >
                החל על התאים שנבחרו
              </button>
              <button
                type="button"
                onClick={() => setSelectedCellKeys(new Set())}
                className="px-2.5 py-1.5 rounded-xl bg-white text-slate-600 border border-slate-300 font-bold"
              >
                נקה בחירה
              </button>
            </div>
          </div>
        )}
      </div>

      {/* INTERACTIVE STICKY MATRIX TABLE (Section 4) */}
      <div
        className={`bg-white border border-slate-200 rounded-[24px] shadow-xs overflow-auto ${
          isFullscreen ? 'flex-1' : 'max-h-[70vh]'
        }`}
      >
        {visibleRows.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <p className="text-sm font-bold text-slate-600">
              {labSamples.length === 0
                ? `טרם הוזנו דגימות המשויכות למעבדת ${formatLabDisplayName(activeLab)}.`
                : 'לא נמצאו תבדידים התואמים לסינון הנוכחי.'}
            </p>
            {activeFiltersCount > 0 && (
              <button
                type="button"
                onClick={() => setFilters(DEFAULT_MATRIX_FILTERS)}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-xs font-bold"
              >
                אפס סינונים
              </button>
            )}
          </div>
        ) : orientation === 'ISOLATES_ROWS' ? (
          /* ORIENTATION 1 (DEFAULT): Isolates in Rows × Materials+Concentrations in Columns */
          <table className="w-full border-collapse text-right">
            <thead>
              <tr>
                <th className="sticky top-0 right-0 z-30 bg-slate-100 border-b-2 border-l-2 border-slate-300 px-3.5 py-3 text-xs font-black text-slate-800 min-w-[185px] shadow-2xs">
                  תבדיד / דגימת מקור ({visibleRows.length})
                </th>
                {visibleColumns.map((col) => (
                  <th
                    key={col.colKey}
                    className="relative sticky top-0 z-20 bg-slate-100 border-b-2 border-l border-slate-300 px-3 py-2.5 text-center min-w-[148px]"
                  >
                    {removableExtraColKeys.has(col.colKey) && (
                      <button
                        type="button"
                        title="הסר עמודת חומר ריקה זו מהתצוגה"
                        onClick={() =>
                          dispatchDraft({ type: 'REMOVE_EXTRA_COLUMN', colKey: col.colKey })
                        }
                        className="absolute top-1 left-1 p-0.5 rounded-md text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <div
                      className="inline-flex items-center justify-center gap-1.5 text-xs font-black text-slate-800 whitespace-nowrap"
                      dir="ltr"
                    >
                      <span>{col.material}</span>
                      <FracBadge material={col.material} size="xs" />
                    </div>
                    <div
                      className="text-[11px] font-bold text-blue-700 mt-0.5 whitespace-nowrap"
                      dir="ltr"
                    >
                      {col.dosage} {col.unit}
                    </div>
                    {col.isPlannedInRound && (
                      <span className="inline-block mt-0.5 px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-800 text-[9px] font-black">
                        בתוכנית הסבב
                      </span>
                    )}
                  </th>
                ))}
                {/* Direct Table Header Button to Add Material & Concentration Column */}
                <th className="sticky top-0 z-20 bg-emerald-50/70 border-b-2 border-l border-slate-300 px-3 py-2.5 text-center min-w-[175px]">
                  <button
                    type="button"
                    disabled={(Boolean(otherHolderActiveLock) && !isOwnOtherWindowLock) || isAcquiringLock}
                    onClick={handleRequestAddColumn}
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-2xs transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    הוסף חומר וריכוז
                  </button>
                  {visibleColumns.length === 0 && (
                    <div className="text-[10px] font-bold text-emerald-900 mt-1">
                      טרם הוגדרו עמודות חומר במעבדה זו
                    </div>
                  )}
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((row, rIdx) => (
                <tr key={row.rowKey} className="group">
                  <th
                    scope="row"
                    onClick={() =>
                      setDrawerState({ mode: 'ISOLATE', rowKey: row.rowKey, colKey: null })
                    }
                    className="sticky right-0 z-10 bg-slate-50 group-hover:bg-blue-50/70 border-b border-l-2 border-slate-300 px-3.5 py-2.5 text-right cursor-pointer transition-colors"
                    title="לחץ לצפייה בפרטי התבדיד ודגימת המקור"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-black text-blue-900 underline decoration-dotted">
                        {row.displayLabel}
                      </span>
                      {row.sample.isArchived && (
                        <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 text-[9px] font-bold">
                          ארכיון
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-slate-500 font-medium truncate max-w-[175px]">
                      {row.isSubIsolate ? `דגימה ${row.sampleInternalId} · ` : ''}
                      {row.sample.crop} · {row.sample.pathogen}
                    </div>
                  </th>
                  {visibleColumns.map((col, cIdx) => renderDataCell(row, col, rIdx, cIdx))}
                  <td className="border-b border-l border-slate-200 bg-slate-50/40 px-3 py-2 text-center">
                    {visibleColumns.length === 0 ? (
                      <button
                        type="button"
                        disabled={(Boolean(otherHolderActiveLock) && !isOwnOtherWindowLock) || isAcquiringLock}
                        onClick={handleRequestAddColumn}
                        className="text-[11px] font-bold text-emerald-700 hover:underline disabled:opacity-40"
                      >
                        + הוסף עמודת חומר וריכוז להזנה
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          /* ORIENTATION 2 (TRANSPOSED): Materials+Concentrations in Rows × Isolates in Columns */
          <table className="w-full border-collapse text-right">
            <thead>
              <tr>
                <th className="sticky top-0 right-0 z-30 bg-slate-100 border-b-2 border-l-2 border-slate-300 px-3.5 py-3 text-xs font-black text-slate-800 min-w-[210px] shadow-2xs">
                  חומר פעיל וריכוז ({visibleColumns.length})
                </th>
                {visibleRows.map((row) => (
                  <th
                    key={row.rowKey}
                    onClick={() =>
                      setDrawerState({ mode: 'ISOLATE', rowKey: row.rowKey, colKey: null })
                    }
                    className="sticky top-0 z-20 bg-slate-100 hover:bg-blue-50 border-b-2 border-l border-slate-300 px-3 py-2.5 text-center min-w-[148px] cursor-pointer"
                    title="לחץ לצפייה בפרטי התבדיד ודגימת המקור"
                  >
                    <div className="text-xs font-black text-blue-900 underline decoration-dotted">
                      {row.displayLabel}
                    </div>
                    <div className="text-[10px] font-medium text-slate-500 truncate max-w-[140px] mx-auto">
                      {row.sample.crop}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visibleColumns.map((col, vRowIdx) => (
                <tr key={col.colKey} className="group">
                  <th
                    scope="row"
                    className="sticky right-0 z-10 bg-slate-50 group-hover:bg-slate-100 border-b border-l-2 border-slate-300 px-3.5 py-2.5 text-right"
                  >
                    <div
                      className="inline-flex items-center justify-center gap-1.5 text-xs font-black text-slate-800 whitespace-nowrap"
                      dir="ltr"
                    >
                      <span>{col.material}</span>
                      <FracBadge material={col.material} size="xs" />
                    </div>
                    <div
                      className="text-[11px] font-bold text-blue-700 whitespace-nowrap"
                      dir="ltr"
                    >
                      {col.dosage} {col.unit}
                    </div>
                  </th>
                  {visibleRows.map((row, vColIdx) =>
                    renderDataCell(row, col, vRowIdx, vColIdx)
                  )}
                </tr>
              ))}
              {/* Direct Row Button to Add Material & Concentration */}
              <tr>
                <th
                  scope="row"
                  className="sticky right-0 z-10 bg-emerald-50/70 border-b border-l-2 border-slate-300 px-3.5 py-3 text-right"
                >
                  <button
                    type="button"
                    disabled={(Boolean(otherHolderActiveLock) && !isOwnOtherWindowLock) || isAcquiringLock}
                    onClick={handleRequestAddColumn}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-black bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-2xs transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    הוסף חומר וריכוז
                  </button>
                </th>
                <td
                  colSpan={visibleRows.length}
                  className="border-b border-l border-slate-200 bg-slate-50/40 px-4 py-3 text-xs font-bold text-slate-500"
                >
                  {visibleColumns.length === 0
                    ? 'טרם הוגדרו חומרים וריכוזים במעבדה זו — לחץ על „+ הוסף חומר וריכוז” כדי להתחיל.'
                    : 'הוספת שורת חומר פעיל וריכוז חדש למטריצה'}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </div>

      {/* Official FRAC Source Attribution Footnote (Section 9) */}
      <FracSourceFootnote className="px-2" />

      {/* FIXED BOTTOM SUMMARY & DRAFT CONTROLS BAR (Section 12, 15, 24) */}
      <div
        className={`${
          isFullscreen
            ? 'mt-3 shrink-0'
            : 'sticky bottom-3 z-30'
        } bg-slate-900 text-white rounded-2xl px-4 py-3 shadow-xl flex flex-col lg:flex-row lg:items-center justify-between gap-3`}
      >
        <div className="flex flex-wrap items-center gap-3 text-xs">
          <span className="font-black text-slate-200">
            סיכום שינויים בטיוטה:
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-blue-500/20 text-blue-200 border border-blue-400/30 font-bold">
            {draftValidation.newCount} בדיקות חדשות
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-200 border border-amber-400/30 font-bold">
            {draftValidation.updatedCount} בדיקות שתוקנו
          </span>
          <span className="px-2.5 py-1 rounded-lg bg-slate-700 text-slate-200 border border-slate-600 font-bold">
            {draftValidation.cancelledCount} בדיקות לביטול
          </span>
          <span
            className={`px-2.5 py-1 rounded-lg font-bold border ${
              draftValidation.errorCount + draftValidation.conflictCount > 0
                ? 'bg-red-500/30 text-red-200 border-red-400/50'
                : 'bg-emerald-500/20 text-emerald-200 border-emerald-400/30'
            }`}
          >
            {draftValidation.errorCount + draftValidation.conflictCount} שגיאות / התנגשויות
          </span>

          {/* Exact Mandatory Auto-save Notice (Section 12) */}
          {dirtyDraft && (
            <span className="text-amber-300 font-bold mr-1">
              הטיוטה נשמרה. השינויים עדיין לא הוחלו באתר.
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isEditMode && (
            <>
              <button
                type="button"
                disabled={draftState.past.length === 0 || !windowHoldsValidLock}
                onClick={() => dispatchDraft({ type: 'UNDO' })}
                title="בטל פעולה — Undo (Ctrl+Z)"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700"
              >
                <Undo2 className="w-3.5 h-3.5" />
                בטל פעולה (Ctrl+Z)
              </button>
              <button
                type="button"
                disabled={draftState.future.length === 0 || !windowHoldsValidLock}
                onClick={() => dispatchDraft({ type: 'REDO' })}
                title="בצע מחדש — Redo (Ctrl+Y)"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-800 hover:bg-slate-700 disabled:opacity-40 border border-slate-700"
              >
                <Redo2 className="w-3.5 h-3.5" />
                בצע מחדש (Ctrl+Y)
              </button>
            </>
          )}

          <button
            type="button"
            onClick={() => setIsRollbackModalOpen(true)}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-bold bg-amber-500/20 text-amber-200 hover:bg-amber-500/30 border border-amber-400/30"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            שחזור השמירה האחרונה
          </button>

          {isEditMode ? (
            <>
              <button
                type="button"
                onClick={handleRequestExitEdit}
                className="px-3 py-1.5 rounded-xl text-xs font-bold bg-slate-700 hover:bg-slate-600 text-slate-200"
              >
                יציאה מעריכה
              </button>
              <button
                type="button"
                disabled={!windowHoldsValidLock || !dirtyDraft || Boolean(partialSaveBatch)}
                onClick={() => setIsReviewModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-black bg-emerald-500 hover:bg-emerald-600 disabled:opacity-40 text-white"
              >
                <CheckCircle2 className="w-4 h-4" />
                סקירה ושמירה
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={(Boolean(otherHolderActiveLock) && !isOwnOtherWindowLock) || isAcquiringLock}
              onClick={() => handleStartEditing(false)}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-xl text-xs font-black bg-blue-500 hover:bg-blue-600 disabled:opacity-40 text-white"
            >
              <Unlock className="w-3.5 h-3.5" />
              {isOwnOtherWindowLock ? 'המשך עריכה בחלון זה' : 'התחל עריכה'}
            </button>
          )}
        </div>
      </div>

      {/* =====================================================================
          MODALS & DRAWERS
         ===================================================================== */}

      {/* 1. Cell & Isolate Details / History / Edit Drawer (Section 5) */}
      {drawerState && activeDrawerRow && (
        <MatrixCellDrawer
          mode={drawerState.mode}
          lab={activeLab}
          row={activeDrawerRow}
          col={activeDrawerCol}
          cellTests={activeDrawerCellTests}
          draft={draftState.present}
          rounds={rounds}
          activeRoundId={
            activeRoundObj?.id ||
            (selectedRoundId !== 'ALL' && selectedRoundId !== NO_ROUND_KEY
              ? selectedRoundId
              : null)
          }
          defaultDate={defaultDate}
          defaultPerformer={defaultPerformer}
          isEditMode={isEditMode && windowHoldsValidLock}
          auditEvents={auditEvents}
          onClose={() => setDrawerState(null)}
          onAddOrUpdateNewDraftTest={(item) =>
            dispatchDraft({ type: 'UPSERT_NEW_TEST', item })
          }
          onRemoveNewDraftTest={(testId) =>
            dispatchDraft({ type: 'REMOVE_NEW_TEST', testId })
          }
          onUpsertUpdateDraftTest={(item) =>
            dispatchDraft({ type: 'UPSERT_UPDATE_TEST', item })
          }
          onRevertUpdateDraftTest={(testId) =>
            dispatchDraft({ type: 'REVERT_UPDATE_TEST', testId })
          }
          onMarkCancelDraftTest={(item) =>
            dispatchDraft({ type: 'MARK_TEST_FOR_CANCEL', item })
          }
          onUnmarkCancelDraftTest={(testId) =>
            dispatchDraft({ type: 'UNMARK_TEST_FOR_CANCEL', testId })
          }
          onRegisterSubIsolate={async (sampleId, label, notes) => {
            if (!activeLab || !activeLockToken || !lockActor) {
              throw new Error('נדרשת נעילת עריכה פעילה להוספת תבדיד.');
            }
            await registerSampleSubIsolate({
              sampleId,
              lab: activeLab,
              label,
              notes,
              lockToken: activeLockToken,
              actor: lockActor,
            });
          }}
        />
      )}

      {/* 2. Excel Paste Preview & Header Mapping Modal (Section 13) */}
      {pasteModalClipboard !== null && isEditMode && windowHoldsValidLock && (
        <MatrixPasteModal
          initialClipboardText={pasteModalClipboard}
          orientation={orientation}
          anchorVisualRowIdx={activeAnchor.vRow}
          anchorVisualColIdx={activeAnchor.vCol}
          visibleRows={visibleRows}
          visibleColumns={visibleColumns}
          displayMode={displayMode}
          selectedRoundId={effectiveRoundForDisplay}
          rounds={rounds}
          defaultDate={defaultDate}
          defaultPerformer={defaultPerformer}
          getMergedSampleResults={getMergedResultsForSample}
          onClose={() => setPasteModalClipboard(null)}
          onCommitPasteToDraft={({ newTests, updates }) => {
            dispatchDraft({
              type: 'APPLY_BATCH_MUTATIONS',
              newTests,
              updates,
            });
            setPasteModalClipboard(null);
            showSuccess(
              `הודבקו לטיוטה ${newTests.length + updates.length} תאים כפעולה אחת (Ctrl+Z יבטל את כל הטווח יחד).`
            );
          }}
        />
      )}

      {/* 3. Pre-Save Validation & Review Modal (Section 17) */}
      {isReviewModalOpen && (
        <MatrixReviewModal
          validation={draftValidation}
          isSubmitting={isSavingBatch}
          onClose={() => setIsReviewModalOpen(false)}
          onApplySharedReason={(reason) =>
            dispatchDraft({ type: 'APPLY_SHARED_REASON', reason })
          }
          onConfirmSave={handleConfirmMatrixSave}
        />
      )}

      {/* 4. One-Step Rollback Modal (Section 21 & 22) */}
      {isRollbackModalOpen && (
        <MatrixRollbackModal
          lab={activeLab}
          latestBatch={latestSaveBatch}
          partialBatch={partialSaveBatch}
          hasActiveWindowLock={isEditMode && windowHoldsValidLock}
          hasOpenDirtyDraft={dirtyDraft}
          onDiscardDraft={() => {
            dispatchDraft({ type: 'RESET_AFTER_SAVE', samples: labSamples });
            clearSavedLocalDraft();
          }}
          onClose={() => setIsRollbackModalOpen(false)}
          onExecuteRollback={handleExecuteRollback}
        />
      )}

      {/* 5. Comprehensive Lab Audit History Modal (Section 20) */}
      {isAuditModalOpen && (
        <MatrixAuditHistoryModal
          events={auditEvents}
          rounds={rounds}
          isSystemAdmin={isSystemAdmin}
          onClose={() => setIsAuditModalOpen(false)}
        />
      )}

      {/* 6. Add Custom Material + Concentration Column Modal (Section 14) */}
      {isAddColModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmAddExtraColumn}
            className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-black text-slate-800">
                הוספת עמודת חומר פעיל וריכוז למטריצה
              </h3>
              <button
                type="button"
                onClick={() => setIsAddColModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {isBarIlanLab ? (
              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label className="block text-xs font-bold text-slate-700">
                      חומר פעיל (רשימת בר אילן או הזנת חומר ידנית)
                    </label>
                    <FracBadge material={newColMaterial} size="xs" />
                  </div>
                  <BarIlanMaterialSelect
                    value={newColMaterial}
                    isManualMode={newColIsManualMat}
                    onSelectPreset={(preset) => {
                      const defDos = getBarIlanDefaultDosage(preset) || '';
                      if (
                        newColDosageSource === 'manual' &&
                        newColDosage.trim() &&
                        newColDosage.trim() !== defDos
                      ) {
                        setNewColPendingConflict({
                          targetMaterial: preset,
                          currentDosage: newColDosage,
                          newDefaultDosage: defDos,
                        });
                        return;
                      }
                      setNewColIsManualMat(false);
                      setNewColMaterial(preset);
                      setNewColDosage(defDos);
                      setNewColDosageSource('auto');
                    }}
                    onActivateManualMode={(initialManualText) => {
                      if (newColDosage.trim()) {
                        setNewColPendingConflict({
                          targetMaterial: initialManualText || '',
                          currentDosage: newColDosage,
                          newDefaultDosage: null,
                        });
                        return;
                      }
                      setNewColIsManualMat(true);
                      setNewColMaterial(initialManualText || '');
                      setNewColDosage('');
                      setNewColDosageSource('empty');
                    }}
                    onSwitchBackToList={() => {
                      setNewColIsManualMat(false);
                      setNewColMaterial('');
                      setNewColDosage('');
                      setNewColDosageSource('empty');
                      setNewColPendingConflict(null);
                    }}
                    onManualTextChange={(v) => setNewColMaterial(v)}
                    onClearPresetSelection={() => {
                      setNewColMaterial('');
                      if (newColDosageSource === 'auto') {
                        setNewColDosage('');
                        setNewColDosageSource('empty');
                      }
                      setNewColPendingConflict(null);
                    }}
                  />
                </div>

                {newColPendingConflict && (
                  <div className="bg-amber-50 border border-amber-300 rounded-2xl p-3 text-xs space-y-2">
                    <div className="font-bold text-amber-950">
                      {newColPendingConflict.newDefaultDosage
                        ? `המינון נערך ידנית (${newColPendingConflict.currentDosage} PPM). האם להחיל את מינון ברירת המחדל של ${newColPendingConflict.targetMaterial} (${newColPendingConflict.newDefaultDosage} PPM) או לשמור את המינון הידני?`
                        : `במעבר להזנת חומר ידנית אין מינון אוטומטי. האם לאפס את המינון הקודם (${newColPendingConflict.currentDosage} PPM) או להשאירו?`}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {newColPendingConflict.newDefaultDosage ? (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setNewColIsManualMat(false);
                              setNewColMaterial(newColPendingConflict.targetMaterial);
                              setNewColDosage(newColPendingConflict.newDefaultDosage!);
                              setNewColDosageSource('auto');
                              setNewColPendingConflict(null);
                            }}
                            className="px-3 py-1 rounded-lg bg-blue-600 text-white font-bold"
                          >
                            החל ברירת מחדל ({newColPendingConflict.newDefaultDosage} PPM)
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setNewColIsManualMat(false);
                              setNewColMaterial(newColPendingConflict.targetMaterial);
                              setNewColDosageSource('manual');
                              setNewColPendingConflict(null);
                            }}
                            className="px-3 py-1 rounded-lg bg-white border border-slate-300 font-bold"
                          >
                            שמור מינון ידני ({newColPendingConflict.currentDosage})
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setNewColIsManualMat(true);
                              setNewColMaterial(newColPendingConflict.targetMaterial || '');
                              setNewColDosage('');
                              setNewColDosageSource('empty');
                              setNewColPendingConflict(null);
                            }}
                            className="px-3 py-1 rounded-lg bg-blue-600 text-white font-bold"
                          >
                            אפס להזנת מינון ידנית
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setNewColIsManualMat(true);
                              setNewColMaterial(newColPendingConflict.targetMaterial || '');
                              setNewColDosageSource('manual');
                              setNewColPendingConflict(null);
                            }}
                            className="px-3 py-1 rounded-lg bg-white border border-slate-300 font-bold"
                          >
                            אשר השארת {newColPendingConflict.currentDosage} PPM
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            ) : (
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <label className="block text-xs font-bold text-slate-700">
                    שם חומר פעיל
                  </label>
                  <FracBadge material={newColMaterial} size="xs" />
                </div>
                <input
                  type="text"
                  required
                  value={newColMaterial}
                  onChange={(e) => setNewColMaterial(e.target.value)}
                  placeholder="הזן חומר פעיל..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm"
                />
              </div>
            )}

            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  ריכוז / מינון
                </label>
                <div
                  className="flex items-center border border-slate-300 rounded-xl overflow-hidden bg-white"
                  dir="ltr"
                >
                  <input
                    type="text"
                    required
                    value={newColDosage}
                    onChange={(e) => {
                      setNewColDosage(e.target.value);
                      setNewColDosageSource('manual');
                    }}
                    placeholder="500"
                    className="flex-1 px-3 py-2 text-sm font-bold focus:outline-none"
                  />
                  <span className="px-2.5 py-2 bg-slate-100 text-xs font-black text-slate-600 border-l border-slate-200">
                    {newColUnit}
                  </span>
                </div>
                {isBarIlanLab && (
                  <p className="text-[11px] text-slate-500 mt-1">
                    מינון ברירת מחדל — ניתן לעריכה (חומר ידני לא יתווסף לרשימה הקבועה)
                  </p>
                )}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">יחידה</label>
                <input
                  type="text"
                  value={newColUnit}
                  onChange={(e) => setNewColUnit(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-bold text-center"
                  dir="ltr"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsAddColModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-700"
              >
                ביטול
              </button>
              <button
                type="submit"
                disabled={!newColMaterial.trim() || !newColDosage.trim()}
                className="px-5 py-2 rounded-xl text-xs font-black bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                הוסף עמודה למטריצה
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 7. Create / Edit Test Round & Test Plan Modal (Section 6 & 8) */}
      {roundModalMode && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveRoundModal}
            className="bg-white rounded-3xl max-w-xl w-full p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-black text-slate-800">
                {roundModalMode === 'CREATE'
                  ? 'יצירת סבב בדיקה חדש'
                  : 'עריכת סבב בדיקה ותוכנית בדיקות'}
              </h3>
              <button
                type="button"
                onClick={() => setRoundModalMode(null)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">שם הסבב (חובה)</label>
                <input
                  type="text"
                  required
                  value={roundFormName}
                  onChange={(e) => setRoundFormName(e.target.value)}
                  placeholder="למשל: סבב חורף 2026 — סריקה ראשונית"
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-sm font-bold"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  תאריך ביצוע ברירת מחדל לסבב
                </label>
                <input
                  type="date"
                  required
                  value={roundFormDate}
                  onChange={(e) => setRoundFormDate(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">
                  מבצע בדיקה משותף לסבב
                </label>
                <input
                  type="text"
                  required
                  value={roundFormPerformer}
                  onChange={(e) => setRoundFormPerformer(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block font-bold text-slate-700 mb-1">הערות לסבב</label>
                <input
                  type="text"
                  value={roundFormNotes}
                  onChange={(e) => setRoundFormNotes(e.target.value)}
                  placeholder="אופציונלי..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl"
                />
              </div>
            </div>

            {/* Optional Planned Columns for Section 8 filter 4 */}
            <div className="border-t border-slate-100 pt-3 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black text-slate-700">
                  תוכנית בדיקות לסבב (אופציונלי — לזיהוי תוצאות חלקיות):
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setRoundFormPlannedKeys(
                      roundFormPlannedKeys.length === allColumns.length
                        ? []
                        : allColumns.map((c) => c.colKey)
                    )
                  }
                  className="text-[11px] font-bold text-blue-600 hover:underline"
                >
                  {roundFormPlannedKeys.length === allColumns.length
                    ? 'נקה הכול'
                    : 'בחר את כל העמודות'}
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-44 overflow-y-auto bg-slate-50 p-2.5 rounded-xl border border-slate-200">
                {allColumns.map((c) => {
                  const checked = roundFormPlannedKeys.includes(c.colKey);
                  return (
                    <label
                      key={c.colKey}
                      className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setRoundFormPlannedKeys((prev) =>
                            checked ? prev.filter((k) => k !== c.colKey) : [...prev, c.colKey]
                          )
                        }
                      />
                      <span dir="ltr" className="inline-flex flex-wrap items-center gap-1.5">
                        <span>{c.headerLabel}</span>
                        <FracBadge material={c.material} size="xs" />
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setRoundModalMode(null)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-700"
              >
                ביטול
              </button>
              <button
                type="submit"
                disabled={isSavingRound || !roundFormName.trim()}
                className="px-5 py-2 rounded-xl text-xs font-black bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50"
              >
                {isSavingRound ? 'שומר...' : 'שמור סבב'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 8. System Admin Explicit Lock Release / Takeover Modal (Section 9 & 10) */}
      {isAdminLockModalOpen && isSystemAdmin && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handleAdminForceLockSubmit}
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-amber-300 space-y-4"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h3 className="text-base font-black text-amber-950">
                שחרור / העברת נעילת עריכה (מנהל מערכת)
              </h3>
              <button
                type="button"
                onClick={() => setIsAdminLockModalOpen(false)}
                className="text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs font-medium text-slate-600 leading-relaxed">
              פעולה זו תבטל מיד את תוקף הנעילה של החלון הפעיל ותתועד ביומן הביקורת. החלון הקודם לא יוכל להמשיך לשמור מכוח ההרשאה הישנה.
            </p>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                סיבה מפורשת לשחרור הנעילה (חובה):
              </label>
              <textarea
                required
                rows={2}
                value={adminLockReason}
                onChange={(e) => setAdminLockReason(e.target.value)}
                placeholder="למשל: מחשב במעבדה נשאר פתוח ללא מענה..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs"
              />
            </div>

            <label className="flex items-center gap-2 text-xs font-bold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={adminLockTakeover}
                onChange={(e) => setAdminLockTakeover(e.target.checked)}
              />
              <span>העבר את נעילת העריכה אליי כעת בחלון זה</span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsAdminLockModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-700"
              >
                ביטול
              </button>
              <button
                type="submit"
                disabled={isAdminReleasingLock || !adminLockReason.trim()}
                className="px-4 py-2 rounded-xl text-xs font-black bg-amber-700 text-white hover:bg-amber-800 disabled:opacity-50"
              >
                {isAdminReleasingLock
                  ? 'מבצע...'
                  : adminLockTakeover
                  ? 'העבר נעילה אליי'
                  : 'שחרר נעילה'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* 9. Exit Edit Mode with Dirty Draft Modal */}
      {isExitConfirmOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-200 space-y-4">
            <h3 className="text-base font-black text-slate-800">
              יציאה ממצב עריכה — קיימים שינויים בטיוטה
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              נעילת העריכה במעבדה תשוחרר. האם לשמור את הטיוטה מקומית בדפדפן להמשך עבודה מאוחר יותר, או לבטל ולמחוק את שינויי הטיוטה שלא נשמרו?
            </p>
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setIsExitConfirmOpen(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-700"
              >
                חזור לעריכה
              </button>
              <button
                type="button"
                onClick={() => performExitEditMode(false)}
                className="px-3.5 py-2 rounded-xl text-xs font-bold bg-blue-50 text-blue-800 border border-blue-200"
              >
                צא ושמור טיוטה מקומית
              </button>
              <button
                type="button"
                onClick={() => performExitEditMode(true)}
                className="px-3.5 py-2 rounded-xl text-xs font-black bg-red-600 text-white hover:bg-red-700"
              >
                בטל טיוטה וצא מעריכה
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
