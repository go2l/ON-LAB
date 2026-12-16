import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useSearchParams, useNavigate } from 'react-router-dom';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import {
  Sample,
  ResistanceCategory,
  SampleStatus,
  SensitivityTest,
  FieldTrialTest,
  TrialConclusion,
  LabEditLock
} from '../types';
import { useBioshield } from '../context/BioshieldContext';
import { useAuth } from '../context/AuthContext';
import { formatDate } from '../utils/dateFormatter';
import {
  LAB_BAR_ILAN,
  LAB_EDEN,
  LAB_OPTIONS_LIST,
  LabIdentifier,
  formatLabDisplayName,
  getBarIlanDefaultDosage,
  getLabQueryVariants,
  isBarIlanPresetMaterial,
  isKnownLab,
  isSameLab,
  normalizeLabName
} from '../utils/labs';
import { getActiveSensitivityTests } from '../utils/matrixEngine';
import {
  formatActiveLockMessage,
  isLockActive,
  subscribeToLabLock
} from '../utils/labLockService';
import { BarIlanMaterialSelect } from './BarIlanMaterialSelect';
import { LabMatrixView } from './matrix/LabMatrixView';
import { LabConcentrationNotice } from './LabConcentrationNotice';
import { FracBadge } from './FracBadge';
import { FracSourceFootnote } from './FracSourceFootnote';
import { IS_LOCAL_TEST_SANDBOX } from '../utils/devTestSandbox';
import {
  Beaker,
  FlaskConical,
  ClipboardList,
  ChevronLeft,
  Search,
  Save,
  AlertCircle,
  Clock,
  ShieldCheck,
  Archive,
  Plus,
  Trash2,
  Sprout,
  ChevronUp,
  Globe,
  AlertTriangle,
  ArrowLeftRight,
  X,
  CheckCircle2,
  Lock,
  Table2
} from 'lucide-react';

interface LabDashboardProps {
  samples: Sample[];
  onUpdateStatus: (id: string, status: SampleStatus) => Promise<void>;
  onSaveResult: (
    sampleId: string,
    result: SensitivityTest[],
    newStatus?: SampleStatus,
    labStatus?: 'פעילה' | 'בשימור' | 'נהרסה' | 'לא רלוונטי',
    fieldTrials?: FieldTrialTest[],
    expectedRevision?: number
  ) => Promise<void>;
}

export const LabDashboard: React.FC<LabDashboardProps> = ({
  samples,
  onUpdateStatus,
  onSaveResult
}) => {
  const {
    toggleArchive,
    reassignSampleLab,
    selectedSampleId,
    selectSample
  } = useBioshield();
  const {
    user,
    fullName,
    isSystemAdmin,
    isLabManager,
    canAccessLabMonitor,
    canAccessLabMatrix,
    assignedLab,
    canManageSample
  } = useAuth();

  const { sampleId: routeSampleParam } = useParams<{ sampleId?: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();

  const actorDisplayName = (fullName && fullName.trim()) || user?.email || 'חוקר מעבדה';

  // Scoped Firestore subscription for Lab Managers so Lab Monitor strictly queries only their assigned lab
  const [labScopedSamples, setLabScopedSamples] = useState<Sample[]>([]);
  const [scopedLoading, setScopedLoading] = useState<boolean>(false);

  useEffect(() => {
    if (!isLabManager || !assignedLab) {
      setLabScopedSamples([]);
      setScopedLoading(false);
      return;
    }

    if (IS_LOCAL_TEST_SANDBOX) {
      setLabScopedSamples(samples.filter((s) => isSameLab(s.lab, assignedLab)));
      setScopedLoading(false);
      return;
    }

    const variants = getLabQueryVariants(assignedLab);
    if (variants.length === 0) {
      setLabScopedSamples([]);
      return;
    }

    setScopedLoading(true);
    const q = query(collection(db, 'samples'), where('lab', 'in', variants));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        const docs: Sample[] = snapshot.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<Sample, 'id'>) } as Sample))
          .filter((s) => isSameLab(s.lab, assignedLab));
        setLabScopedSamples(docs);
        setScopedLoading(false);
      },
      (err) => {
        console.error('Error loading lab-scoped samples:', err);
        setScopedLoading(false);
      }
    );

    return () => unsubscribe();
  }, [isLabManager, assignedLab]);

  // Base authorized dataset for this user in Lab Monitor
  const authorizedSamples = useMemo<Sample[]>(() => {
    if (isSystemAdmin) {
      return samples;
    }
    if (isLabManager && assignedLab) {
      // Combine real-time scoped listener (primary) with strict lab equality filter (defense-in-depth)
      const source = labScopedSamples.length > 0 || !scopedLoading ? labScopedSamples : samples;
      return source.filter((s) => isSameLab(s.lab, assignedLab));
    }
    return [];
  }, [isSystemAdmin, isLabManager, assignedLab, labScopedSamples, scopedLoading, samples]);

  const [selectedSample, setSelectedSample] = useState<Sample | null>(null);
  const canViewMatrix = canAccessLabMatrix;
  const [workspaceTab, setWorkspaceTab] = useState<'manual' | 'matrix'>(() =>
    searchParams.get('tab') === 'matrix' ? 'matrix' : 'manual'
  );
  const effectiveWorkspaceTab: 'manual' | 'matrix' = canViewMatrix ? workspaceTab : 'manual';
  const [selectedSampleLabLock, setSelectedSampleLabLock] = useState<LabEditLock | null>(null);
  const [searchTerm, setSearchTerm] = useState('');
  const [viewMode, setViewMode] = useState<'active' | 'archived'>('active');
  const [filterLab, setFilterLab] = useState<string>('ALL');
  const [filterPathogen, setFilterPathogen] = useState('ALL');

  // Banners & status messages
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [directLinkDeniedMessage, setDirectLinkDeniedMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Explicit Lab Reassignment Modal State (System Admin only)
  const [isReassignModalOpen, setIsReassignModalOpen] = useState(false);
  const [reassignTargetLab, setReassignTargetLab] = useState<LabIdentifier | ''>('');
  const [reassignReason, setReassignReason] = useState('');
  const [isReassigning, setIsReassigning] = useState(false);

  const [sensitivityTests, setSensitivityTests] = useState<SensitivityTest[]>([]);
  const [newTest, setNewTest] = useState<Partial<SensitivityTest>>({
    material: '',
    dosage: '',
    category: ResistanceCategory.S
  });
  const [editingTestId, setEditingTestId] = useState<string | null>(null);
  const [isManualMaterialMode, setIsManualMaterialMode] = useState(false);
  const [hasUnconfirmedMaterialSearch, setHasUnconfirmedMaterialSearch] = useState(false);
  const [dosageSource, setDosageSource] = useState<'empty' | 'auto_default' | 'manual_or_existing'>('empty');
  const [pendingDosageConflict, setPendingDosageConflict] = useState<
    | {
        type: 'switch_preset';
        targetMaterial: string;
        currentDosage: string;
        newDefaultDosage: string;
      }
    | {
        type: 'switch_to_manual_material';
        previousMaterial: string;
        currentDosage: string;
      }
    | null
  >(null);
  const [labStatus, setLabStatus] = useState<'פעילה' | 'בשימור' | 'נהרסה' | 'לא רלוונטי'>('פעילה');

  const isBarIlanSelectedSample = useMemo(
    () => (selectedSample ? isSameLab(selectedSample.lab, LAB_BAR_ILAN) : false),
    [selectedSample?.lab]
  );

  // Field Trials State
  const [fieldTrials, setFieldTrials] = useState<FieldTrialTest[]>([]);
  const [newTrial, setNewTrial] = useState<Partial<FieldTrialTest>>({
    isolateId: '',
    plantVariety: '',
    plantCount: 5,
    testDate: new Date().toISOString().split('T')[0],
    inoculationDate: new Date().toISOString().split('T')[0],
    treatmentMaterial: '',
    dosage: '',
    diseaseSeverityControl: 80,
    diseaseSeverityTreated: 20,
    efficacyRate: 75,
    conclusion: 'רגיש בשטח',
    notes: '',
    user: actorDisplayName
  });
  const [editingTrialId, setEditingTrialId] = useState<string | null>(null);
  const [showTrialForm, setShowTrialForm] = useState(false);

  type SortKey = 'internalId' | 'date' | 'region' | 'crop' | 'status';
  type SortOrder = 'asc' | 'desc';
  const [sortKey, setSortKey] = useState<SortKey>('internalId');
  const [sortOrder, setSortOrder] = useState<SortOrder>('asc');

  const showSuccessBanner = (msg: string) => {
    setActionError(null);
    setActionSuccess(msg);
    setTimeout(() => {
      setActionSuccess((curr) => (curr === msg ? null : curr));
    }, 5000);
  };

  // Enforce direct-link / query-param / context selection permissions
  const querySampleParam = searchParams.get('sampleId') || searchParams.get('sample');
  const requestedExternalSampleKey = routeSampleParam || querySampleParam || selectedSampleId;

  useEffect(() => {
    if (!requestedExternalSampleKey) return;
    // Wait until samples have loaded before deciding
    if (samples.length === 0 && scopedLoading) return;
    if (samples.length === 0) return;

    const matchSample = (list: Sample[], key: string) =>
      list.find(
        (s) =>
          s.id === key ||
          s.internalId.toLowerCase() === key.trim().toLowerCase()
      );

    const authorizedMatch = matchSample(authorizedSamples, requestedExternalSampleKey);
    if (authorizedMatch) {
      setDirectLinkDeniedMessage(null);
      setActionError(null);
      setSelectedSample(authorizedMatch);
      if (authorizedMatch.isArchived && viewMode === 'active') {
        setViewMode('archived');
      } else if (!authorizedMatch.isArchived && viewMode === 'archived') {
        setViewMode('active');
      }
      return;
    }

    // Check if it exists in the system (belongs to the other lab or unassigned) or was a direct link attempt
    const systemMatch = matchSample(samples, requestedExternalSampleKey);
    if (systemMatch || routeSampleParam || querySampleParam) {
      setSelectedSample(null);
      selectSample(null);
      setDirectLinkDeniedMessage(
        'הגישה נחסמה: הדגימה המבוקשת אינה משויכת למעבדה שלך ואינה נגישה לצפייה או לעריכה.'
      );
      if (routeSampleParam) {
        navigate('/lab-monitor', { replace: true });
      } else if (querySampleParam) {
        setSearchParams({}, { replace: true });
      }
    }
  }, [
    requestedExternalSampleKey,
    authorizedSamples,
    samples,
    scopedLoading,
    routeSampleParam,
    querySampleParam
  ]);

  // Keep selectedSample synced with live updates IF user is still authorized for it.
  // Note: If permissions or sample lab changed while the form is already open, we intentionally DO NOT
  // silently swallow the screen; we keep the open sample in a revoked-permission state so any save attempt
  // is explicitly blocked with a clear error message, without harming already-saved data.
  const isSelectedSampleStillAuthorized = useMemo(() => {
    if (!selectedSample) return true;
    if (!canAccessLabMonitor) return false;
    return canManageSample(selectedSample);
  }, [selectedSample, canAccessLabMonitor, canManageSample]);

  useEffect(() => {
    if (!selectedSample) return;
    const updatedInAll = samples.find((s) => s.id === selectedSample.id);
    if (!updatedInAll) {
      // Sample was deleted by System Admin
      setSelectedSample(null);
      return;
    }
    // Only auto-refresh form fields from Firestore when still authorized, so we don't leak updates from another lab
    if (canManageSample(updatedInAll) && updatedInAll !== selectedSample) {
      setSelectedSample(updatedInAll);
    } else if (!canManageSample(updatedInAll) && updatedInAll.lab !== selectedSample.lab) {
      // Reflect the updated `lab` tag so `isSelectedSampleStillAuthorized` immediately becomes false
      setSelectedSample((prev) => (prev ? { ...prev, lab: updatedInAll.lab } : null));
    }
  }, [samples, canManageSample]);

  // Subscribe to the selected sample's lab lock so Manual Mode warns immediately if Matrix is locked
  useEffect(() => {
    if (!selectedSample || !selectedSample.lab) {
      setSelectedSampleLabLock(null);
      return;
    }
    const unsub = subscribeToLabLock(selectedSample.lab, (lck) => {
      setSelectedSampleLabLock(lck);
    });
    return () => unsub();
  }, [selectedSample?.id, selectedSample?.lab]);

  const activeMatrixLockOnSelectedSample = useMemo(
    () => (isLockActive(selectedSampleLabLock) ? selectedSampleLabLock : null),
    [selectedSampleLabLock]
  );

  useEffect(() => {
    if (selectedSample) {
      const existingTests = getActiveSensitivityTests(selectedSample.results);
      setSensitivityTests([...existingTests]);
      setLabStatus(selectedSample.labStatus || 'פעילה');
      setFieldTrials(selectedSample.fieldTrials || []);
    } else {
      setSensitivityTests([]);
      setLabStatus('פעילה');
      setFieldTrials([]);
    }
    setEditingTestId(null);
    setIsManualMaterialMode(false);
    setHasUnconfirmedMaterialSearch(false);
    setDosageSource('empty');
    setPendingDosageConflict(null);
    setNewTest({ material: '', dosage: '', category: ResistanceCategory.S });

    setEditingTrialId(null);
    setShowTrialForm(false);
    setNewTrial({
      isolateId: '',
      plantVariety: '',
      plantCount: 5,
      testDate: new Date().toISOString().split('T')[0],
      inoculationDate: new Date().toISOString().split('T')[0],
      treatmentMaterial: '',
      dosage: '',
      diseaseSeverityControl: 80,
      diseaseSeverityTreated: 20,
      efficacyRate: 75,
      conclusion: 'רגיש בשטח',
      notes: '',
      user: actorDisplayName
    });
  }, [selectedSample?.id, selectedSample?.resultsRevision]);

  // Counters strictly scoped to authorizedSamples
  const activeCount = useMemo(
    () => authorizedSamples.filter((s) => !s.isArchived).length,
    [authorizedSamples]
  );
  const archivedCount = useMemo(
    () => authorizedSamples.filter((s) => !!s.isArchived).length,
    [authorizedSamples]
  );
  const unassignedSamplesCount = useMemo(
    () => (isSystemAdmin ? authorizedSamples.filter((s) => !isKnownLab(s.lab)).length : 0),
    [isSystemAdmin, authorizedSamples]
  );
  const barIlanCount = useMemo(
    () => (isSystemAdmin ? authorizedSamples.filter((s) => isSameLab(s.lab, LAB_BAR_ILAN)).length : 0),
    [isSystemAdmin, authorizedSamples]
  );
  const edenCount = useMemo(
    () => (isSystemAdmin ? authorizedSamples.filter((s) => isSameLab(s.lab, LAB_EDEN)).length : 0),
    [isSystemAdmin, authorizedSamples]
  );

  const availablePathogens = useMemo(
    () => Array.from(new Set(authorizedSamples.map((s) => s.pathogen))).filter(Boolean),
    [authorizedSamples]
  );

  const filteredSamples = useMemo(() => {
    return authorizedSamples.filter((s) => {
      const q = searchTerm.toLowerCase().trim();
      const matchesSearch =
        !q ||
        s.internalId.toLowerCase().includes(q) ||
        s.region.toLowerCase().includes(q) ||
        (s.crop && s.crop.toLowerCase().includes(q));

      let matchesLab = true;
      if (isSystemAdmin && filterLab !== 'ALL') {
        if (filterLab === 'UNASSIGNED') {
          matchesLab = !isKnownLab(s.lab);
        } else {
          matchesLab = isSameLab(s.lab, filterLab);
        }
      }

      const matchesPathogen = filterPathogen === 'ALL' || s.pathogen === filterPathogen;
      const matchesView = viewMode === 'active' ? !s.isArchived : !!s.isArchived;

      return matchesSearch && matchesLab && matchesPathogen && matchesView;
    });
  }, [authorizedSamples, searchTerm, isSystemAdmin, filterLab, filterPathogen, viewMode]);

  const sortedSamples = useMemo(() => {
    return [...filteredSamples].sort((a, b) => {
      const valA = a[sortKey];
      const valB = b[sortKey];

      if (valA === undefined || valA === null) return 1;
      if (valB === undefined || valB === null) return -1;

      if (typeof valA === 'string' && typeof valB === 'string') {
        return sortOrder === 'asc'
          ? valA.localeCompare(valB, 'he-IL')
          : valB.localeCompare(valA, 'he-IL');
      }

      if (valA < valB) return sortOrder === 'asc' ? -1 : 1;
      if (valA > valB) return sortOrder === 'asc' ? 1 : -1;
      return 0;
    });
  }, [filteredSamples, sortKey, sortOrder]);

  const handleSelectQueueSample = (sample: Sample) => {
    if (!canManageSample(sample)) {
      setDirectLinkDeniedMessage(
        'הגישה נחסמה: אינך מורשה לצפות או לערוך דגימה זו.'
      );
      return;
    }
    setDirectLinkDeniedMessage(null);
    setActionError(null);
    setActionSuccess(null);
    setSelectedSample(sample);
    selectSample(sample.id);
  };

  const handleConfirmReceipt = async () => {
    if (!selectedSample) return;
    setActionError(null);
    setActionSuccess(null);
    setIsSaving(true);
    try {
      await onUpdateStatus(selectedSample.id, SampleStatus.RECEIVED_LAB);
      setSelectedSample({ ...selectedSample, status: SampleStatus.RECEIVED_LAB });
      showSuccessBanner('קבלת הדגימה הפיזית במעבדה אושרה ונשמרה בהצלחה.');
    } catch (err: any) {
      setActionError(err?.message || 'שגיאה באישור קבלת הדגימה.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleSelectBarIlanPreset = (nextMaterial: string) => {
    const prevMaterial = (newTest.material || '').trim();
    const currentDosage = (newTest.dosage || '').trim();
    const defaultDosage = getBarIlanDefaultDosage(nextMaterial) || '';

    setIsManualMaterialMode(false);

    // Selecting the exact same material already active should not prompt a conflict
    if (prevMaterial === nextMaterial && currentDosage) {
      return;
    }

    // Empty or still automatic default -> apply the new material's default dosage automatically
    if (!currentDosage || dosageSource === 'empty' || dosageSource === 'auto_default') {
      setNewTest((prev) => ({
        ...prev,
        material: nextMaterial,
        dosage: defaultDosage
      }));
      setDosageSource(defaultDosage ? 'auto_default' : 'empty');
      setPendingDosageConflict(null);
      return;
    }

    // Dosage was manually edited (or loaded from an existing saved test):
    // Do NOT silently overwrite it — ask the user whether to keep it or apply the new default.
    setNewTest((prev) => ({
      ...prev,
      material: nextMaterial
    }));
    setPendingDosageConflict({
      type: 'switch_preset',
      targetMaterial: nextMaterial,
      currentDosage,
      newDefaultDosage: defaultDosage
    });
  };

  const handleActivateBarIlanManualMode = (initialManualText: string) => {
    const prevMaterial = (newTest.material || '').trim();
    const currentDosage = (newTest.dosage || '').trim();

    setIsManualMaterialMode(true);

    if (!currentDosage || dosageSource === 'empty') {
      setNewTest((prev) => ({
        ...prev,
        material: initialManualText,
        dosage: ''
      }));
      setDosageSource('empty');
      setPendingDosageConflict(null);
      return;
    }

    // If the previous dosage came automatically from a preset material, clear it so no automatic
    // dosage from the previous material remains on a manual material entry.
    if (dosageSource === 'auto_default') {
      setNewTest((prev) => ({
        ...prev,
        material: initialManualText,
        dosage: ''
      }));
      setDosageSource('empty');
      setPendingDosageConflict(null);
      return;
    }

    // If the dosage was manually entered / from an existing test, require explicit confirmation
    // before keeping it on the new manual material.
    setNewTest((prev) => ({
      ...prev,
      material: initialManualText
    }));
    setPendingDosageConflict({
      type: 'switch_to_manual_material',
      previousMaterial: prevMaterial || 'החומר הקודם',
      currentDosage
    });
  };

  const handleSwitchBackToBarIlanList = () => {
    setIsManualMaterialMode(false);
    setPendingDosageConflict(null);
    setNewTest((prev) => ({
      ...prev,
      material: isBarIlanPresetMaterial(prev.material) ? prev.material : ''
    }));
  };

  const handleClearBarIlanPreset = () => {
    setPendingDosageConflict(null);
    if (dosageSource === 'auto_default') {
      setNewTest((prev) => ({ ...prev, material: '', dosage: '' }));
      setDosageSource('empty');
    } else {
      setNewTest((prev) => ({ ...prev, material: '' }));
    }
  };

  const handleDosageInputChange = (val: string) => {
    setNewTest((prev) => ({ ...prev, dosage: val }));
    if (isBarIlanSelectedSample) {
      setDosageSource(val.trim() ? 'manual_or_existing' : 'empty');
      setPendingDosageConflict(null);
    }
  };

  const addSensitivityTest = () => {
    if (isBarIlanSelectedSample && !isManualMaterialMode && hasUnconfirmedMaterialSearch) {
      setActionError('יש לבחור חומר פעיל מתוך הרשימה, או לבחור באפשרות „הזנת חומר ידנית”.');
      return;
    }

    if (isBarIlanSelectedSample && pendingDosageConflict) {
      setActionError(
        pendingDosageConflict.type === 'switch_preset'
          ? 'החלפת חומר פעיל כאשר קיים מינון ידני — נא לבחור האם לשמור את המינון הידני או להחיל את מינון ברירת המחדל.'
          : 'נא להזין מינון חדש או לאשר את השארת המינון הקיים עבור החומר הידני.'
      );
      return;
    }

    const trimmedMaterial = (newTest.material || '').trim();
    const trimmedDosage = (newTest.dosage || '').trim();
    if (!trimmedMaterial || !trimmedDosage) return;
    setActionError(null);

    if (editingTestId) {
      setSensitivityTests((prev) =>
        prev.map((t) =>
          t.id === editingTestId
            ? {
                ...t,
                material: trimmedMaterial,
                dosage: trimmedDosage,
                category: newTest.category!,
                notes: newTest.notes,
                user: t.user || actorDisplayName,
                date: new Date().toISOString()
              }
            : t
        )
      );
      setEditingTestId(null);
    } else {
      const testToAdd: SensitivityTest = {
        id: Date.now().toString(),
        material: trimmedMaterial,
        dosage: trimmedDosage,
        category: newTest.category || ResistanceCategory.S,
        date: new Date().toISOString(),
        user: actorDisplayName,
        notes: newTest.notes,
        published: false
      };
      setSensitivityTests((prev) => [testToAdd, ...prev]);
    }
    setNewTest({ material: '', dosage: '', category: ResistanceCategory.S, notes: '' });
    setIsManualMaterialMode(false);
    setHasUnconfirmedMaterialSearch(false);
    setDosageSource('empty');
    setPendingDosageConflict(null);
  };

  const editTest = (test: SensitivityTest) => {
    // Opening an existing test preserves its exact saved dosage without overwriting it with defaults
    setNewTest({ ...test });
    setEditingTestId(test.id);
    setHasUnconfirmedMaterialSearch(false);
    setPendingDosageConflict(null);
    if (isBarIlanSelectedSample) {
      setIsManualMaterialMode(!isBarIlanPresetMaterial(test.material));
      setDosageSource((test.dosage || '').trim() ? 'manual_or_existing' : 'empty');
    } else {
      setIsManualMaterialMode(false);
      setDosageSource('empty');
    }
  };

  const removeSensitivityTest = (id: string) => {
    if (confirm('האם למחוק בדיקה זו?')) {
      setSensitivityTests((prev) => prev.filter((t) => t.id !== id));
      if (editingTestId === id) {
        setEditingTestId(null);
        setIsManualMaterialMode(false);
        setHasUnconfirmedMaterialSearch(false);
        setDosageSource('empty');
        setPendingDosageConflict(null);
        setNewTest({ material: '', dosage: '', category: ResistanceCategory.S });
      }
    }
  };

  const handleSaveResult = async () => {
    if (!selectedSample) return;
    setActionError(null);
    setActionSuccess(null);
    setIsSaving(true);
    try {
      const newStatus =
        sensitivityTests.length > 0 || fieldTrials.length > 0
          ? SampleStatus.RESULTS_ENTERED
          : SampleStatus.RECEIVED_LAB;
      await onSaveResult(
        selectedSample.id,
        sensitivityTests,
        newStatus,
        labStatus,
        fieldTrials,
        selectedSample.resultsRevision
      );
      showSuccessBanner('נתוני המעבדה, תוצאות הבדיקות וניסויי הצמח נשמרו בהצלחה.');
    } catch (err: any) {
      setActionError(err?.message || 'שגיאה בשמירת התוצאות.');
    } finally {
      setIsSaving(false);
    }
  };

  const calculateEfficacy = (
    control: number,
    treated: number
  ): { efficacy: number; conclusion: TrialConclusion } => {
    if (!control || control <= 0) return { efficacy: 0, conclusion: 'תוצאה גבולית' };
    const eff = Math.round((1 - treated / control) * 100);
    let conclusion: TrialConclusion = 'תוצאה גבולית';
    if (eff >= 75) {
      conclusion = 'רגיש בשטח';
    } else if (eff <= 40) {
      conclusion = 'עמיד בשטח';
    }
    return { efficacy: eff, conclusion };
  };

  const handleSeverityChange = (
    field: 'diseaseSeverityControl' | 'diseaseSeverityTreated',
    value: number
  ) => {
    setNewTrial((prev) => {
      const control =
        field === 'diseaseSeverityControl' ? value : prev.diseaseSeverityControl || 0;
      const treated =
        field === 'diseaseSeverityTreated' ? value : prev.diseaseSeverityTreated || 0;
      const { efficacy, conclusion } = calculateEfficacy(control, treated);
      return {
        ...prev,
        [field]: value,
        efficacyRate: efficacy,
        conclusion
      };
    });
  };

  const addFieldTrial = () => {
    if (!newTrial.treatmentMaterial || !newTrial.dosage) {
      alert('נא למלא חומר נבדק ומינון.');
      return;
    }

    if (editingTrialId) {
      setFieldTrials((prev) =>
        prev.map((t) =>
          t.id === editingTrialId
            ? {
                ...t,
                isolateId: newTrial.isolateId || '',
                plantVariety: newTrial.plantVariety || '',
                plantCount: Number(newTrial.plantCount) || 5,
                testDate: newTrial.testDate || new Date().toISOString().split('T')[0],
                inoculationDate:
                  newTrial.inoculationDate || new Date().toISOString().split('T')[0],
                treatmentMaterial: newTrial.treatmentMaterial!,
                dosage: newTrial.dosage!,
                diseaseSeverityControl: Number(newTrial.diseaseSeverityControl) || 0,
                diseaseSeverityTreated: Number(newTrial.diseaseSeverityTreated) || 0,
                efficacyRate: Number(newTrial.efficacyRate) || 0,
                phytotoxicity: newTrial.phytotoxicity || 'אין',
                conclusion: newTrial.conclusion || 'תוצאה גבולית',
                notes: newTrial.notes,
                user: t.user || actorDisplayName
              }
            : t
        )
      );
      setEditingTrialId(null);
    } else {
      const trialToAdd: FieldTrialTest = {
        id: Date.now().toString(),
        sampleId: selectedSample?.id || '',
        isolateId: newTrial.isolateId || '',
        plantVariety: newTrial.plantVariety || '',
        plantCount: Number(newTrial.plantCount) || 5,
        testDate: newTrial.testDate || new Date().toISOString().split('T')[0],
        inoculationDate:
          newTrial.inoculationDate || new Date().toISOString().split('T')[0],
        treatmentMaterial: newTrial.treatmentMaterial!,
        dosage: newTrial.dosage!,
        diseaseSeverityControl: Number(newTrial.diseaseSeverityControl) || 0,
        diseaseSeverityTreated: Number(newTrial.diseaseSeverityTreated) || 0,
        efficacyRate: Number(newTrial.efficacyRate) || 0,
        phytotoxicity: newTrial.phytotoxicity || 'אין',
        conclusion: newTrial.conclusion || 'תוצאה גבולית',
        notes: newTrial.notes,
        user: actorDisplayName,
        published: false
      };
      setFieldTrials((prev) => [trialToAdd, ...prev]);
    }

    setNewTrial({
      isolateId: '',
      plantVariety: '',
      plantCount: 5,
      testDate: new Date().toISOString().split('T')[0],
      inoculationDate: new Date().toISOString().split('T')[0],
      treatmentMaterial: '',
      dosage: '',
      diseaseSeverityControl: 80,
      diseaseSeverityTreated: 20,
      efficacyRate: 75,
      conclusion: 'רגיש בשטח',
      notes: '',
      user: actorDisplayName
    });
    setShowTrialForm(false);
  };

  const editFieldTrial = (trial: FieldTrialTest) => {
    setNewTrial(trial);
    setEditingTrialId(trial.id);
    setShowTrialForm(true);
  };

  const removeFieldTrial = (id: string) => {
    if (confirm('האם למחוק ניסוי זה?')) {
      setFieldTrials((prev) => prev.filter((t) => t.id !== id));
      if (editingTrialId === id) {
        setEditingTrialId(null);
        setNewTrial({
          isolateId: '',
          plantVariety: '',
          plantCount: 5,
          testDate: new Date().toISOString().split('T')[0],
          inoculationDate: new Date().toISOString().split('T')[0],
          treatmentMaterial: '',
          dosage: '',
          diseaseSeverityControl: 80,
          diseaseSeverityTreated: 20,
          efficacyRate: 75,
          conclusion: 'רגיש בשטח',
          notes: '',
          user: actorDisplayName
        });
      }
    }
  };

  const togglePublishSensitivityTest = (id: string) => {
    setSensitivityTests((prev) =>
      prev.map((t) => (t.id === id ? { ...t, published: !t.published } : t))
    );
  };

  const togglePublishFieldTrial = (id: string) => {
    setFieldTrials((prev) =>
      prev.map((t) => (t.id === id ? { ...t, published: !t.published } : t))
    );
  };

  const handleArchiveSample = async () => {
    if (!selectedSample) return;
    if (!confirm('האם להעביר דגימה זו לארכיון? היא תוסתר מתור העבודה השוטף.')) return;
    setActionError(null);
    setActionSuccess(null);
    setIsSaving(true);
    try {
      await toggleArchive(selectedSample.id, true);
      setSelectedSample(null);
      selectSample(null);
      showSuccessBanner('הדגימה הועברה לארכיון בהצלחה.');
    } catch (err: any) {
      setActionError(err?.message || 'שגיאה בהעברת הדגימה לארכיון.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreSample = async () => {
    if (!selectedSample) return;
    if (!confirm('האם להחזיר דגימה זו לרשימה הפעילה?')) return;
    setActionError(null);
    setActionSuccess(null);
    setIsSaving(true);
    try {
      await toggleArchive(selectedSample.id, false);
      setSelectedSample(null);
      selectSample(null);
      showSuccessBanner('הדגימה שוחזרה לתור העבודה הפעיל.');
    } catch (err: any) {
      setActionError(err?.message || 'שגיאה בשחזור הדגימה מהארכיון.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleOpenReassignModal = () => {
    if (!isSystemAdmin || !selectedSample) return;
    const currentNorm = normalizeLabName(selectedSample.lab);
    const defaultTarget =
      currentNorm === LAB_BAR_ILAN
        ? LAB_EDEN
        : currentNorm === LAB_EDEN
        ? LAB_BAR_ILAN
        : '';
    setReassignTargetLab(defaultTarget);
    setReassignReason('');
    setIsReassignModalOpen(true);
  };

  const handleConfirmReassignLab = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSystemAdmin || !selectedSample || !reassignTargetLab) return;

    setIsReassigning(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      await reassignSampleLab(selectedSample.id, reassignTargetLab, reassignReason);
      setSelectedSample({ ...selectedSample, lab: reassignTargetLab });
      setIsReassignModalOpen(false);
      showSuccessBanner(
        `שיוך המעבדה של דגימה ${selectedSample.internalId} עודכן ל-„${formatLabDisplayName(
          reassignTargetLab
        )}” ותועד ביומן הפעולות.`
      );
    } catch (err: any) {
      setActionError(err?.message || 'שגיאה בתיקון שיוך המעבדה.');
    } finally {
      setIsReassigning(false);
    }
  };

  // Requirement 6: Lab Manager without assignedLab (when no open sample is being tested for mid-session revocation)
  if (isLabManager && !assignedLab && !selectedSample) {
    return (
      <div className="max-w-2xl mx-auto my-12 animate-fade-in" dir="rtl">
        <div className="bg-white border-2 border-amber-200 rounded-[32px] p-10 md:p-14 text-center shadow-sm">
          <div className="w-20 h-20 bg-amber-50 rounded-3xl flex items-center justify-center mx-auto mb-6 border border-amber-100">
            <AlertTriangle className="w-10 h-10 text-amber-500" />
          </div>
          <h2 className="text-2xl font-black text-slate-800 mb-4">מעקב מעבדה — נדרש שיוך מעבדה</h2>
          <p className="text-base font-bold text-amber-900 bg-amber-50/80 border border-amber-200 rounded-2xl p-5 leading-relaxed">
            טרם הוגדרה עבורך מעבדה. יש לפנות למנהל המערכת לצורך השלמת השיוך.
          </p>
        </div>
      </div>
    );
  }

  // Permission revoked completely while on Lab Monitor without an open sample
  if (!canAccessLabMonitor && !selectedSample) {
    return (
      <div className="max-w-2xl mx-auto my-12 animate-fade-in" dir="rtl">
        <div className="bg-white border-2 border-red-200 rounded-[32px] p-10 md:p-14 text-center shadow-sm">
          <div className="w-20 h-20 bg-red-50 rounded-3xl flex items-center justify-center mx-auto mb-6 border border-red-100">
            <Lock className="w-10 h-10 text-red-500" />
          </div>
          <h2 className="text-2xl font-black text-slate-800 mb-3">הרשאת הגישה למסך הוסרה</h2>
          <p className="text-sm font-bold text-red-700 bg-red-50 border border-red-200 rounded-2xl p-4 mb-6">
            הרשאותיך למסך „מעקב מעבדה” הוסרו או עודכנו על ידי מנהל המערכת.
          </p>
          <button
            type="button"
            onClick={() => navigate('/')}
            className="px-6 py-3 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-colors text-sm"
          >
            חזרה לדף הבית
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 animate-fade-in pb-12" dir="rtl">
      {/* Top Header: Assigned Lab Banner (Requirement 3 & 4) */}
      <div className="bg-white border border-slate-200 rounded-[28px] p-5 md:p-6 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <div className="p-3.5 bg-blue-50 rounded-2xl border border-blue-100 shrink-0">
            <Beaker className="w-7 h-7 text-blue-600" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl md:text-2xl font-black text-slate-800">מעקב מעבדה</h1>
              {isSystemAdmin ? (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-red-50 text-red-700 border border-red-200">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  מנהל מערכת — כלל המעבדות
                </span>
              ) : assignedLab ? (
                <span
                  data-testid="assigned-lab-header"
                  className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full text-xs md:text-sm font-black bg-indigo-50 text-indigo-800 border border-indigo-200"
                >
                  מעבדה משויכת: {formatLabDisplayName(assignedLab)}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-black bg-amber-50 text-amber-800 border border-amber-200">
                  ללא שיוך מעבדה פעיל
                </span>
              )}
            </div>
            <p className="text-xs md:text-sm text-slate-500 mt-1 font-medium">
              {isSystemAdmin
                ? 'צפייה, סינון ועריכה של דגימות שתי המעבדות ובירור שיוכי דגימות'
                : assignedLab
                ? `מוצגות דגימות המיועדות למעבדת ${formatLabDisplayName(assignedLab)} בלבד`
                : 'הרשאת המעבדה הוסרה או טרם הוגדרה'}
            </p>
          </div>
        </div>

        {/* Workspace Mode Switcher (controlled via server whitelist canAccessMatrix flag) + Summary Counters */}
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          {canViewMatrix && (
            <div className="inline-flex p-1 bg-slate-100 rounded-2xl border border-slate-200">
              <button
                type="button"
                onClick={() => setWorkspaceTab('manual')}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black transition-all ${
                  effectiveWorkspaceTab === 'manual'
                    ? 'bg-white text-blue-700 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <ClipboardList className="w-4 h-4" />
                תור עבודה והזנה ידנית
              </button>
              <button
                type="button"
                onClick={() => setWorkspaceTab('matrix')}
                className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-black transition-all ${
                  effectiveWorkspaceTab === 'matrix'
                    ? 'bg-blue-600 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Table2 className="w-4 h-4" />
                מטריצת תוצאות מעבדה
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 text-xs font-bold">
            {isSystemAdmin ? (
              <>
                <span className="px-3 py-1.5 rounded-xl bg-slate-50 text-slate-700 border border-slate-200">
                  בר אילן: {barIlanCount}
                </span>
                <span className="px-3 py-1.5 rounded-xl bg-slate-50 text-slate-700 border border-slate-200">
                  תחנת עדן: {edenCount}
                </span>
                {unassignedSamplesCount > 0 && (
                  <span className="px-3 py-1.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 flex items-center gap-1">
                    <AlertTriangle className="w-3.5 h-3.5" />
                    ללא שיוך תקין: {unassignedSamplesCount}
                  </span>
                )}
              </>
            ) : (
              <>
                <span className="px-3 py-1.5 rounded-xl bg-blue-50 text-blue-700 border border-blue-100">
                  פעילות: {activeCount}
                </span>
                <span className="px-3 py-1.5 rounded-xl bg-slate-50 text-slate-600 border border-slate-200">
                  בארכיון: {archivedCount}
                </span>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Direct Link / Unauthorized Sample Alert */}
      {directLinkDeniedMessage && (
        <div
          role="alert"
          data-testid="direct-link-denied-banner"
          className="bg-red-50 border-2 border-red-200 text-red-800 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-sm animate-fade-in"
        >
          <div className="flex items-center gap-3">
            <Lock className="w-5 h-5 text-red-600 shrink-0" />
            <span className="text-sm font-bold">{directLinkDeniedMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setDirectLinkDeniedMessage(null)}
            className="p-1.5 text-red-400 hover:text-red-700 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Active Matrix Edit Lock Warning when in Manual Mode (Section 11) */}
      {effectiveWorkspaceTab === 'manual' && activeMatrixLockOnSelectedSample && (
        <div
          role="alert"
          data-testid="manual-matrix-locked-banner"
          className="bg-amber-50 border-2 border-amber-300 text-amber-950 rounded-2xl p-4 flex items-center gap-3 shadow-sm animate-fade-in"
        >
          <Lock className="w-5 h-5 text-amber-600 shrink-0" />
          <div className="text-xs md:text-sm font-black">
            {formatActiveLockMessage(activeMatrixLockOnSelectedSample)} שמירת תוצאות דרך הטופס הידני במעבדה זו חסומה עד לשחרור הנעילה במטריצה.
          </div>
        </div>
      )}

      {/* Save / Action Error Banner */}
      {actionError && (
        <div
          role="alert"
          data-testid="save-error-banner"
          className="bg-red-50 border-2 border-red-300 text-red-800 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-sm animate-fade-in"
        >
          <div className="flex items-center gap-3">
            <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
            <span className="text-sm font-bold">{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError(null)}
            className="p-1.5 text-red-400 hover:text-red-700 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Save / Action Success Banner */}
      {actionSuccess && (
        <div
          role="status"
          data-testid="save-success-banner"
          className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl p-4 flex items-center justify-between gap-3 shadow-sm animate-fade-in"
        >
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <span className="text-sm font-bold">{actionSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionSuccess(null)}
            className="p-1.5 text-emerald-500 hover:text-emerald-800 rounded-lg"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {canViewMatrix && effectiveWorkspaceTab === 'matrix' ? (
        <LabMatrixView
          samples={authorizedSamples}
          onInspectUnassignedInManual={() => {
            setFilterLab('UNASSIGNED');
            setWorkspaceTab('manual');
          }}
        />
      ) : (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        {/* Sidebar: Specimen Queue */}
        <div className="lg:col-span-4 space-y-6">
          <div className="flex flex-col gap-4 mb-2 px-2">
            <div className="flex items-center justify-between">
              <h3 className="font-extrabold text-slate-800 flex items-center">
                <ClipboardList className="w-5 h-5 ml-2 text-blue-600" />
                תור עבודה למעבדה
              </h3>
              <span
                data-testid="queue-count-badge"
                className="text-xs bg-blue-100 text-blue-700 px-3 py-1 rounded-full font-bold shadow-sm"
              >
                {filteredSamples.length} דגימות
              </span>
            </div>

            <div className="flex p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => {
                  setViewMode('active');
                  setSelectedSample(null);
                  selectSample(null);
                }}
                className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                  viewMode === 'active'
                    ? 'bg-white text-blue-600 shadow-sm'
                    : 'text-slate-400 hover:text-slate-600'
                }`}
              >
                פעיל ({activeCount})
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode('archived');
                  setSelectedSample(null);
                  selectSample(null);
                }}
                className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${
                  viewMode === 'archived'
                    ? 'bg-white text-blue-600 shadow-sm'
                    : 'text-slate-400 hover:text-slate-600'
                }`}
              >
                ארכיון ({archivedCount})
              </button>
            </div>
          </div>

          <div className="flex flex-col gap-2 px-1 mb-2">
            {/* Lab filter is ONLY shown to System Admin */}
            {isSystemAdmin && (
              <select
                value={filterLab}
                onChange={(e) => {
                  setFilterLab(e.target.value);
                  setSelectedSample(null);
                }}
                className="input-clean py-2 text-xs font-bold"
              >
                <option value="ALL">כל המעבדות ({authorizedSamples.length})</option>
                {LAB_OPTIONS_LIST.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
                {unassignedSamplesCount > 0 && (
                  <option value="UNASSIGNED">
                    דגימות ללא שיוך תקין למעבדה ({unassignedSamplesCount})
                  </option>
                )}
              </select>
            )}

            <select
              value={filterPathogen}
              onChange={(e) => setFilterPathogen(e.target.value)}
              className="input-clean py-2 text-xs"
            >
              <option value="ALL">כל הפתוגנים</option>
              {availablePathogens.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </div>

          <div className="relative">
            <Search className="absolute right-3 top-3 w-4 h-4 text-slate-400" />
            <input
              type="text"
              placeholder="חיפוש דגימה (מזהה/אזור/גידול)..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full bg-white border border-slate-200 rounded-[20px] py-3 pr-10 pl-4 text-sm focus:border-blue-500 focus:ring-2 focus:ring-blue-100 outline-none transition-all shadow-sm"
            />
          </div>

          <div className="flex items-center gap-2 px-2 text-xs">
            <span className="text-slate-400 font-bold shrink-0">מיון לפי:</span>
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as SortKey)}
              className="flex-1 bg-white border border-slate-200 rounded-xl py-1.5 px-3 font-bold text-slate-700 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-100 transition-all shadow-sm"
            >
              <option value="internalId">מספר דגימה</option>
              <option value="date">תאריך דיגום</option>
              <option value="region">אזור</option>
              <option value="crop">גידול</option>
              <option value="status">סטטוס</option>
            </select>
            <button
              type="button"
              onClick={() => setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))}
              className="p-2 bg-white border border-slate-200 rounded-xl font-bold text-slate-600 hover:bg-slate-50 hover:text-blue-600 transition-all shadow-sm flex items-center justify-center shrink-0 w-8 h-8"
              title={sortOrder === 'asc' ? 'סדר עולה' : 'סדר יורד'}
            >
              {sortOrder === 'asc' ? '↑' : '↓'}
            </button>
          </div>

          <div className="space-y-3 overflow-y-auto max-h-[600px] pl-2 scrollbar-thin">
            {sortedSamples.length === 0 ? (
              <div className="bg-white border border-dashed border-slate-200 rounded-3xl p-8 text-center text-slate-400 text-xs font-bold">
                אין דגימות להצגה בתצוגה זו
              </div>
            ) : (
              sortedSamples.map((sample) => {
                const isSelected = selectedSample?.id === sample.id;
                const validLab = isKnownLab(sample.lab);
                return (
                  <button
                    key={sample.id}
                    type="button"
                    onClick={() => handleSelectQueueSample(sample)}
                    className={`w-full text-right p-5 rounded-[24px] border transition-all group relative overflow-hidden ${
                      isSelected
                        ? 'bg-blue-600 border-blue-600 text-white shadow-lg shadow-blue-200 translate-x-[-4px]'
                        : 'bg-white border-slate-100 hover:border-blue-200 text-slate-600 shadow-sm'
                    }`}
                  >
                    <div className="flex justify-between items-start relative z-10">
                      <p
                        className={`text-sm font-black ${
                          isSelected ? 'text-white' : 'text-slate-800'
                        }`}
                      >
                        {sample.internalId}
                      </p>
                      <div
                        className={`text-[10px] px-2 py-0.5 rounded-lg font-bold uppercase tracking-wider ${
                          isSelected
                            ? 'bg-white/20 text-white'
                            : 'bg-blue-50 text-blue-500'
                        }`}
                      >
                        {sample.status}
                      </div>
                    </div>
                    <div className="mt-2 flex items-center justify-between text-xs relative z-10">
                      <span
                        className={`flex-1 font-medium ${
                          isSelected ? 'text-blue-50' : 'text-slate-400'
                        }`}
                      >
                        {sample.region} • {sample.crop}
                      </span>
                      <ChevronLeft
                        className={`w-4 h-4 transition-transform ${
                          isSelected ? 'translate-x-[-2px]' : 'opacity-0'
                        }`}
                      />
                    </div>
                    {isSystemAdmin && (
                      <div className="mt-2 pt-2 border-t border-black/5 flex items-center justify-between text-[11px]">
                        <span
                          className={`font-bold ${
                            isSelected
                              ? 'text-blue-100'
                              : validLab
                              ? 'text-indigo-600'
                              : 'text-amber-600'
                          }`}
                        >
                          {formatLabDisplayName(sample.lab)}
                        </span>
                      </div>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Main Area: Result Entry & Details */}
        <div className="lg:col-span-8">
          {selectedSample ? (
            <div className="bg-white rounded-[32px] border border-slate-200 p-6 md:p-10 shadow-sm animate-fade-in relative overflow-hidden">
              <div
                className={`absolute top-0 right-0 left-0 h-2 ${
                  isSelectedSampleStillAuthorized ? 'bg-blue-600' : 'bg-red-500'
                }`}
              />

              {/* Mid-session permission change notice on already-open sample */}
              {!isSelectedSampleStillAuthorized && (
                <div className="mb-6 bg-amber-50 border border-amber-300 rounded-2xl p-4 flex items-center justify-between gap-3 text-amber-900">
                  <div className="flex items-center gap-3 text-xs md:text-sm font-bold">
                    <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
                    <span>
                      שים לב: הרשאת העריכה שלך או שיוך המעבדה של דגימה זו השתנו בזמן שהמסך היה פתוח. שמירת שינויים חדשים תיחסם.
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSample(null);
                      selectSample(null);
                      setActionError(null);
                    }}
                    className="px-3 py-1.5 bg-white border border-amber-300 rounded-xl text-xs font-bold hover:bg-amber-100 shrink-0"
                  >
                    סגור דגימה
                  </button>
                </div>
              )}

              <div className="flex flex-col sm:flex-row justify-between items-start gap-4 mb-8 pb-6 border-b border-slate-100">
                <div>
                  <div className="flex flex-wrap items-center gap-3 mb-2">
                    <h2 className="text-3xl font-black text-slate-800">
                      {selectedSample.internalId}
                    </h2>
                    <div
                      className={`px-3 py-1 rounded-lg text-xs font-bold border flex items-center ${
                        selectedSample.status === SampleStatus.PENDING_LAB_CONFIRMATION
                          ? 'bg-amber-50 text-amber-600 border-amber-100'
                          : 'bg-purple-50 text-purple-600 border-purple-100'
                      }`}
                    >
                      <Clock className="w-3 h-3 ml-1.5" />
                      {selectedSample.status === SampleStatus.PENDING_LAB_CONFIRMATION
                        ? 'ממתין לאישור קבלה'
                        : 'פענוח בתהליך'}
                    </div>
                  </div>
                  <p className="text-slate-500 font-medium text-sm">
                    פרוטוקול עיבוד דגימה מעבדתי - ON-LAB-IL
                  </p>
                </div>

                {/* Sample Lab Assignment Badge + System Admin Explicit Reassign Action */}
                <div className="flex flex-col items-start sm:items-end gap-2 bg-slate-50 border border-slate-200 rounded-2xl px-4 py-3">
                  <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
                    מעבדה יעד של הדגימה
                  </span>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-black ${
                        isKnownLab(selectedSample.lab)
                          ? 'text-indigo-800'
                          : 'text-amber-700'
                      }`}
                    >
                      {formatLabDisplayName(selectedSample.lab)}
                    </span>
                    {isSystemAdmin && (
                      <button
                        type="button"
                        onClick={handleOpenReassignModal}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold bg-white hover:bg-blue-50 text-blue-600 border border-blue-200 transition-colors shadow-sm"
                        title="תיקון מתועד של שיוך המעבדה של הדגימה"
                      >
                        <ArrowLeftRight className="w-3 h-3" />
                        <span>תיקון שיוך מעבדה</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-5 gap-6 mb-10">
                <DetailItem label="אזור" value={selectedSample.region} />
                <DetailItem label="גידול" value={selectedSample.crop} />
                <DetailItem label="פתוגן" value={selectedSample.pathogen} />
                <DetailItem label="תאריך דיגום" value={formatDate(selectedSample.date)} />
                <div>
                  <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">
                    סטטוס דגימה
                  </p>
                  <select
                    value={labStatus}
                    onChange={(e) => setLabStatus(e.target.value as any)}
                    className="w-full bg-slate-50 border border-slate-200 rounded-xl px-3 py-1.5 text-xs font-bold text-slate-700 outline-none focus:ring-2 focus:ring-blue-500"
                  >
                    <option value="פעילה">פעילה</option>
                    <option value="בשימור">בשימור</option>
                    <option value="נהרסה">נהרסה</option>
                    <option value="לא רלוונטי">לא רלוונטי</option>
                  </select>
                </div>
              </div>

              {selectedSample.status === SampleStatus.PENDING_LAB_CONFIRMATION ? (
                <div className="bg-amber-50 rounded-3xl p-10 md:p-12 text-center border border-amber-100">
                  <AlertCircle className="w-16 h-16 text-amber-400 mx-auto mb-6" />
                  <h3 className="text-xl font-black text-amber-900 mb-2">
                    טרם אושרה קבלת הדגימה הפיזית
                  </h3>
                  <p className="text-amber-700/70 mb-8 max-w-md mx-auto">
                    יש לוודא שהדגימה הגיעה למעבדה וקיימת התאמה בין המזהה הדיגיטלי לתווית שעל השקית.
                  </p>
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={handleConfirmReceipt}
                    className="bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-black py-4 px-10 rounded-2xl transition-all shadow-lg shadow-amber-200 flex items-center justify-center mx-auto"
                  >
                    <ShieldCheck className="ml-3 w-5 h-5" />
                    <span>{isSaving ? 'מאשר קבלה...' : 'אשר קבלת דגימה פיזית'}</span>
                  </button>
                </div>
              ) : (
                <div className="space-y-10 animate-fade-in">
                  {/* Sensitivity Tests Module */}
                  <div className="bg-slate-50 p-6 md:p-8 rounded-[28px] border border-slate-100">
                    <h4 className="text-lg font-extrabold text-slate-800 mb-4 flex items-center justify-between">
                      <span className="flex items-center">
                        <FlaskConical className="w-5 h-5 ml-3 text-blue-600" />
                        היסטוריית בדיקות רגישות
                      </span>
                      <span className="text-xs bg-slate-200 text-slate-600 px-3 py-1 rounded-full">
                        {sensitivityTests.length} בדיקות
                      </span>
                    </h4>

                    <LabConcentrationNotice className="mb-6" />

                    {/* Add/Edit Form */}
                    <div
                      className={`grid grid-cols-1 md:grid-cols-12 gap-4 items-start mb-8 bg-white p-6 rounded-2xl border ${
                        editingTestId
                          ? 'border-amber-200 shadow-md ring-4 ring-amber-50'
                          : 'border-slate-100'
                      }`}
                    >
                      <div
                        className={`${
                          isBarIlanSelectedSample ? 'md:col-span-7' : 'md:col-span-3'
                        } space-y-2`}
                      >
                        <div className="flex items-center justify-between gap-2 mr-1">
                          <label className="text-xs font-bold text-slate-500">
                            חומר פעיל
                          </label>
                          <FracBadge material={newTest.material} size="xs" />
                        </div>
                        {isBarIlanSelectedSample ? (
                          <BarIlanMaterialSelect
                            value={newTest.material || ''}
                            isManualMode={isManualMaterialMode}
                            onSelectPreset={handleSelectBarIlanPreset}
                            onActivateManualMode={handleActivateBarIlanManualMode}
                            onSwitchBackToList={handleSwitchBackToBarIlanList}
                            onManualTextChange={(val) =>
                              setNewTest((prev) => ({ ...prev, material: val }))
                            }
                            onClearPresetSelection={handleClearBarIlanPreset}
                            onPendingInputChange={setHasUnconfirmedMaterialSearch}
                          />
                        ) : (
                          <input
                            type="text"
                            value={newTest.material}
                            onChange={(e) =>
                              setNewTest({ ...newTest, material: e.target.value })
                            }
                            className="input-clean bg-slate-50"
                            placeholder="שם החומר"
                          />
                        )}
                      </div>
                      <div
                        className={`${
                          isBarIlanSelectedSample ? 'md:col-span-5' : 'md:col-span-2'
                        } space-y-2`}
                      >
                        <label className="text-xs font-bold text-slate-500 mr-1">
                          {isBarIlanSelectedSample ? 'מינון' : 'מינון (PPM)'}
                        </label>
                        {isBarIlanSelectedSample ? (
                          <div className="space-y-1.5">
                            <div
                              dir="ltr"
                              className="flex items-stretch w-full rounded-xl border border-slate-200 bg-slate-50 focus-within:bg-white focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-100 overflow-hidden transition-all"
                            >
                              <input
                                type="text"
                                inputMode="decimal"
                                value={newTest.dosage || ''}
                                onChange={(e) => handleDosageInputChange(e.target.value)}
                                dir="ltr"
                                className="flex-1 min-w-0 bg-transparent py-3 px-3.5 text-sm text-left font-black text-slate-800 outline-none placeholder:text-slate-400"
                                placeholder="0"
                                data-testid="bar-ilan-dosage-input"
                              />
                              <span
                                dir="ltr"
                                className="px-3.5 flex items-center bg-slate-100 border-l border-slate-200 text-xs font-black text-slate-500 select-none shrink-0"
                              >
                                PPM
                              </span>
                            </div>
                            {dosageSource === 'auto_default' && (newTest.dosage || '').trim() && (
                              <p
                                className="text-[11px] font-bold text-blue-600 pr-1 leading-tight"
                                data-testid="bar-ilan-default-dosage-caption"
                              >
                                מינון ברירת מחדל — ניתן לעריכה
                              </p>
                            )}
                            {dosageSource === 'manual_or_existing' &&
                              !isManualMaterialMode &&
                              isBarIlanPresetMaterial(newTest.material) &&
                              getBarIlanDefaultDosage(newTest.material) !==
                                (newTest.dosage || '').trim() && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    const def = getBarIlanDefaultDosage(newTest.material);
                                    if (def) {
                                      setNewTest((prev) => ({ ...prev, dosage: def }));
                                      setDosageSource('auto_default');
                                      setPendingDosageConflict(null);
                                    }
                                  }}
                                  className="text-[11px] font-bold text-slate-500 hover:text-blue-600 underline pr-1 leading-tight text-right block"
                                >
                                  החל ברירת מחדל ({getBarIlanDefaultDosage(newTest.material)} PPM)
                                </button>
                              )}
                          </div>
                        ) : (
                          <input
                            type="text"
                            value={newTest.dosage}
                            onChange={(e) =>
                              setNewTest({ ...newTest, dosage: e.target.value })
                            }
                            className="input-clean bg-slate-50"
                            placeholder="מינון"
                          />
                        )}
                      </div>
                      <div
                        className={`${
                          isBarIlanSelectedSample ? 'md:col-span-4' : 'md:col-span-3'
                        } space-y-2`}
                      >
                        <label className="text-xs font-bold text-slate-500 mr-1">
                          תגובת התבדיד
                        </label>
                        <select
                          value={newTest.category}
                          onChange={(e) =>
                            setNewTest({
                              ...newTest,
                              category: e.target.value as ResistanceCategory
                            })
                          }
                          className="input-clean bg-slate-50"
                        >
                          {Object.values(ResistanceCategory).map((cat) => (
                            <option key={cat} value={cat}>
                              {cat}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div
                        className={`${
                          isBarIlanSelectedSample ? 'md:col-span-5' : 'md:col-span-2'
                        } space-y-2`}
                      >
                        <label className="text-xs font-bold text-slate-500 mr-1">
                          הערות
                        </label>
                        <input
                          type="text"
                          value={newTest.notes || ''}
                          onChange={(e) =>
                            setNewTest({ ...newTest, notes: e.target.value })
                          }
                          className="input-clean bg-slate-50"
                          placeholder={
                            isBarIlanSelectedSample
                              ? 'הערות (אופציונלי)...'
                              : 'אופציונלי'
                          }
                        />
                      </div>
                      <div
                        className={`${
                          isBarIlanSelectedSample ? 'md:col-span-3' : 'md:col-span-2'
                        } md:pt-6`}
                      >
                        <button
                          type="button"
                          onClick={addSensitivityTest}
                          className={`w-full font-black py-3 rounded-xl transition-all flex items-center justify-center ${
                            editingTestId
                              ? 'bg-amber-500 hover:bg-amber-600 text-white shadow-lg shadow-amber-200'
                              : 'bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-200'
                          }`}
                        >
                          {editingTestId ? (
                            <>
                              <Save className="w-4 h-4 ml-2" />
                              עדכן
                            </>
                          ) : (
                            <>
                              <Plus className="w-5 h-5 ml-2" />
                              הוסף
                            </>
                          )}
                        </button>
                        {editingTestId && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTestId(null);
                              setIsManualMaterialMode(false);
                              setHasUnconfirmedMaterialSearch(false);
                              setDosageSource('empty');
                              setPendingDosageConflict(null);
                              setNewTest({
                                material: '',
                                dosage: '',
                                category: ResistanceCategory.S,
                                notes: ''
                              });
                            }}
                            className="w-full mt-2 text-xs font-bold text-slate-400 hover:text-slate-600"
                          >
                            ביטול עריכה
                          </button>
                        )}
                      </div>

                      {/* Explicit Dosage Confirmation Bar when switching material after manual dosage edit or switching to manual material */}
                      {isBarIlanSelectedSample && pendingDosageConflict && (
                        <div
                          className="md:col-span-12 bg-amber-50 border border-amber-200 rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 animate-fade-in"
                          data-testid="bar-ilan-dosage-conflict-prompt"
                        >
                          <div className="flex items-center gap-2.5 text-xs font-bold text-amber-900">
                            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                            {pendingDosageConflict.type === 'switch_preset' ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                <span>
                                  המינון הוגדר ידנית ({pendingDosageConflict.currentDosage} PPM). מה להחיל עבור{' '}
                                  <span dir="ltr" className="font-black">
                                    {pendingDosageConflict.targetMaterial}
                                  </span>
                                  ?
                                </span>
                                <FracBadge material={pendingDosageConflict.targetMaterial} size="xs" />
                              </span>
                            ) : (
                              <span>
                                קיים מינון מהחומר הקודם ({pendingDosageConflict.currentDosage} PPM). עבור הזנת חומר ידנית אין מינון אוטומטי — בחר האם לאפס או לשמור אותו:
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            {pendingDosageConflict.type === 'switch_preset' ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDosageSource('manual_or_existing');
                                    setPendingDosageConflict(null);
                                    setActionError(null);
                                  }}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 transition-colors"
                                >
                                  שמור מינון ידני ({pendingDosageConflict.currentDosage} PPM)
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNewTest((prev) => ({
                                      ...prev,
                                      dosage: pendingDosageConflict.newDefaultDosage
                                    }));
                                    setDosageSource('auto_default');
                                    setPendingDosageConflict(null);
                                    setActionError(null);
                                  }}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-sm transition-colors"
                                >
                                  החל ברירת מחדל ({pendingDosageConflict.newDefaultDosage} PPM)
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setNewTest((prev) => ({ ...prev, dosage: '' }));
                                    setDosageSource('empty');
                                    setPendingDosageConflict(null);
                                    setActionError(null);
                                  }}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white shadow-sm transition-colors"
                                >
                                  נקה להזנת מינון חדש
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDosageSource('manual_or_existing');
                                    setPendingDosageConflict(null);
                                    setActionError(null);
                                  }}
                                  className="px-3 py-1.5 rounded-xl text-xs font-bold bg-white hover:bg-amber-100 text-amber-900 border border-amber-300 transition-colors"
                                >
                                  אשר השארת מינון ({pendingDosageConflict.currentDosage} PPM)
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* History List */}
                    {sensitivityTests.length > 0 && (
                      <div className="space-y-3">
                        {sensitivityTests.map((test) => (
                          <div
                            key={test.id}
                            className="flex flex-col md:flex-row md:items-center justify-between bg-white border border-slate-100 p-4 rounded-xl shadow-sm hover:border-blue-200 transition-all group gap-4"
                          >
                            <div className="flex flex-wrap gap-4 md:gap-6 items-center flex-1">
                              <div className="flex flex-col min-w-[140px] md:min-w-[180px] max-w-full">
                                <span className="text-[10px] font-bold text-slate-400">
                                  חומר
                                </span>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span dir="auto" className="text-sm font-black break-words text-right">
                                    {test.material}
                                  </span>
                                  <FracBadge material={test.material} size="xs" />
                                </div>
                              </div>
                              <div className="flex flex-col min-w-[70px] md:min-w-[90px]">
                                <span className="text-[10px] font-bold text-slate-400">
                                  מינון
                                </span>
                                <span dir="ltr" className="text-sm font-bold text-right">
                                  {test.dosage} {isBarIlanSelectedSample && !String(test.dosage).toUpperCase().includes('PPM') ? 'PPM' : ''}
                                </span>
                              </div>
                              <div className="flex flex-col min-w-[100px] md:min-w-[140px]">
                                <span className="text-[10px] font-bold text-slate-400">
                                  תגובה
                                </span>
                                <span className="text-xs font-black px-2 py-0.5 rounded-md bg-slate-100 w-fit">
                                  {test.category}
                                </span>
                              </div>
                              <div className="flex flex-col min-w-[110px]">
                                <span className="text-[10px] font-bold text-slate-400">
                                  סטטוס פרסום
                                </span>
                                <button
                                  type="button"
                                  onClick={() => togglePublishSensitivityTest(test.id)}
                                  className={`flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold transition-all border outline-none ${
                                    test.published
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 hover:border-emerald-300'
                                      : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100 hover:border-slate-300'
                                  }`}
                                  title={
                                    test.published
                                      ? 'לחץ כדי לבטל פרסום מהמפה'
                                      : 'לחץ כדי לפרסם במפת דף הבית'
                                  }
                                >
                                  <Globe
                                    className={`w-3.5 h-3.5 ${
                                      test.published
                                        ? 'text-emerald-600 animate-pulse'
                                        : 'text-slate-400'
                                    }`}
                                  />
                                  <span>{test.published ? 'מפורסם במפה' : 'לא מפורסם'}</span>
                                </button>
                              </div>
                              <div className="flex flex-col flex-1 min-w-[160px]">
                                <span className="text-[10px] font-bold text-slate-400">
                                  הערות ופרטים
                                </span>
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-xs text-slate-500">
                                    {formatDate(test.date || Date.now())}
                                  </span>
                                  <span className="text-slate-300 hidden md:inline">•</span>
                                  <span className="text-xs text-slate-500">{test.user}</span>
                                  {test.notes && (
                                    <>
                                      <span className="text-slate-300 hidden md:inline">•</span>
                                      <span className="text-xs text-slate-600 italic truncate max-w-[150px]">
                                        {test.notes}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2 pt-2 md:pt-0 border-t md:border-t-0 md:border-r border-slate-100 md:pr-4 md:mr-4 justify-end md:justify-start">
                              <button
                                type="button"
                                onClick={() => editTest(test)}
                                className="p-2 bg-slate-50 md:bg-transparent rounded-lg text-slate-400 hover:text-blue-600 transition-colors"
                                title="ערוך בדיקה"
                              >
                                <svg
                                  width="16"
                                  height="16"
                                  viewBox="0 0 24 24"
                                  fill="none"
                                  stroke="currentColor"
                                  strokeWidth="2"
                                  strokeLinecap="round"
                                  strokeLinejoin="round"
                                >
                                  <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                                </svg>
                              </button>
                              <button
                                type="button"
                                onClick={() => removeSensitivityTest(test.id)}
                                className="p-2 bg-slate-50 md:bg-transparent rounded-lg text-slate-400 hover:text-red-500 transition-colors"
                                title="מחק בדיקה"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                        <FracSourceFootnote className="pt-3 border-t border-slate-200/70" />
                      </div>
                    )}
                  </div>

                  {/* Advanced Lab Tests (Field Trials) Module — available to System Admin and authorized Lab Manager */}
                  <div className="bg-slate-50 p-6 md:p-8 rounded-[28px] border border-slate-100 mt-8">
                    <h4 className="text-lg font-extrabold text-slate-800 mb-6 flex items-center justify-between">
                      <span className="flex items-center">
                        <Sprout className="w-5 h-5 ml-3 text-green-600 animate-pulse" />
                        בדיקות מעבדה מתקדמות (ניסוי צמח שלם / שטח)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setShowTrialForm(!showTrialForm);
                          if (showTrialForm && editingTrialId) {
                            setEditingTrialId(null);
                            setNewTrial({
                              isolateId: '',
                              plantVariety: '',
                              plantCount: 5,
                              testDate: new Date().toISOString().split('T')[0],
                              inoculationDate: new Date().toISOString().split('T')[0],
                              treatmentMaterial: '',
                              dosage: '',
                              diseaseSeverityControl: 80,
                              diseaseSeverityTreated: 20,
                              efficacyRate: 75,
                              conclusion: 'רגיש בשטח',
                              notes: '',
                              user: actorDisplayName
                            });
                          }
                        }}
                        className="text-xs bg-white text-blue-600 hover:bg-blue-50 border border-slate-200 px-4 py-2 rounded-xl flex items-center gap-1.5 transition-all shadow-sm font-bold"
                      >
                        {showTrialForm ? (
                          <>
                            <ChevronUp className="w-3.5 h-3.5" />
                            סגור טופס
                          </>
                        ) : (
                          <>
                            <Plus className="w-3.5 h-3.5" />
                            {editingTrialId ? 'ערוך ניסוי' : 'הוסף ניסוי שטח'}
                          </>
                        )}
                      </button>
                    </h4>

                    {showTrialForm && (
                      <div
                        className={`mb-8 bg-white p-6 rounded-2xl border transition-all ${
                          editingTrialId
                            ? 'border-amber-200 shadow-md ring-4 ring-amber-50'
                            : 'border-slate-100'
                        }`}
                      >
                        <h5 className="text-xs font-black text-slate-400 uppercase tracking-widest mb-4">
                          {editingTrialId
                            ? 'עריכת פרטי ניסוי שטח'
                            : 'פרטי ניסוי צמח שלם חדש'}
                        </h5>
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              מזהה תבדיד
                            </label>
                            <input
                              type="text"
                              value={newTrial.isolateId}
                              onChange={(e) =>
                                setNewTrial({ ...newTrial, isolateId: e.target.value })
                              }
                              className="input-clean bg-slate-50 text-sm"
                              placeholder="לדוגמה: ISO-001"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              זן מארח (פונדקאי)
                            </label>
                            <input
                              type="text"
                              value={newTrial.plantVariety}
                              onChange={(e) =>
                                setNewTrial({ ...newTrial, plantVariety: e.target.value })
                              }
                              className="input-clean bg-slate-50 text-sm"
                              placeholder="לדוגמה: בלאק ביוטי"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              מספר צמחים בניסוי
                            </label>
                            <input
                              type="number"
                              min="1"
                              value={newTrial.plantCount}
                              onChange={(e) =>
                                setNewTrial({
                                  ...newTrial,
                                  plantCount: Number(e.target.value)
                                })
                              }
                              className="input-clean bg-slate-50 text-sm"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              פיטוטוקסיות
                            </label>
                            <select
                              value={newTrial.phytotoxicity}
                              onChange={(e) =>
                                setNewTrial({
                                  ...newTrial,
                                  phytotoxicity: e.target.value
                                })
                              }
                              className="input-clean bg-slate-50 text-sm"
                            >
                              <option value="אין">אין</option>
                              <option value="קלה">קלה</option>
                              <option value="בינונית">בינונית</option>
                              <option value="קשה">קשה</option>
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-4">
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              תאריך זריעה/ביצוע
                            </label>
                            <input
                              type="date"
                              value={newTrial.testDate}
                              onChange={(e) =>
                                setNewTrial({ ...newTrial, testDate: e.target.value })
                              }
                              className="input-clean bg-slate-50 text-sm"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              תאריך הדבקה
                            </label>
                            <input
                              type="date"
                              value={newTrial.inoculationDate}
                              onChange={(e) =>
                                setNewTrial({
                                  ...newTrial,
                                  inoculationDate: e.target.value
                                })
                              }
                              className="input-clean bg-slate-50 text-sm"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              חומר הגנה / תכשיר
                            </label>
                            <input
                              type="text"
                              value={newTrial.treatmentMaterial}
                              onChange={(e) =>
                                setNewTrial({
                                  ...newTrial,
                                  treatmentMaterial: e.target.value
                                })
                              }
                              className="input-clean bg-slate-50 text-sm"
                              placeholder="שם התכשיר"
                            />
                          </div>
                          <div className="space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              מינון (ריכוז / סמ&quot;ק)
                            </label>
                            <input
                              type="text"
                              value={newTrial.dosage}
                              onChange={(e) =>
                                setNewTrial({ ...newTrial, dosage: e.target.value })
                              }
                              className="input-clean bg-slate-50 text-sm"
                              placeholder="לדוגמה: 0.2%"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8 mb-6 bg-slate-50 p-4 rounded-xl border border-slate-100">
                          <div className="space-y-3">
                            <div className="flex justify-between text-xs font-bold">
                              <span className="text-red-600 font-bold">
                                חומרת מחלה בקבוצת ביקורת:
                              </span>
                              <span className="bg-red-50 text-red-600 px-2.5 py-0.5 rounded-lg">
                                {newTrial.diseaseSeverityControl}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="100"
                              value={newTrial.diseaseSeverityControl}
                              onChange={(e) =>
                                handleSeverityChange(
                                  'diseaseSeverityControl',
                                  Number(e.target.value)
                                )
                              }
                              className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-red-500"
                            />
                          </div>

                          <div className="space-y-3">
                            <div className="flex justify-between text-xs font-bold">
                              <span className="text-blue-600 font-bold">
                                חומרת מחלה בקבוצה מטופלת:
                              </span>
                              <span className="bg-blue-50 text-blue-600 px-2.5 py-0.5 rounded-lg">
                                {newTrial.diseaseSeverityTreated}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="100"
                              value={newTrial.diseaseSeverityTreated}
                              onChange={(e) =>
                                handleSeverityChange(
                                  'diseaseSeverityTreated',
                                  Number(e.target.value)
                                )
                              }
                              className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-blue-500"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-12 gap-4 mb-6 items-center">
                          <div className="md:col-span-4 bg-blue-50/50 p-4 rounded-xl border border-blue-100/50 flex flex-col justify-center items-center h-full">
                            <span className="text-[10px] font-bold text-slate-400 uppercase">
                              יעילות הדברה מחושבת
                            </span>
                            <span className="text-2xl font-black text-blue-600 mt-1">
                              {newTrial.efficacyRate}%
                            </span>
                          </div>

                          <div className="md:col-span-4 space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              מסקנת הניסוי
                            </label>
                            <select
                              value={newTrial.conclusion}
                              onChange={(e) =>
                                setNewTrial({
                                  ...newTrial,
                                  conclusion: e.target.value as TrialConclusion
                                })
                              }
                              className="input-clean bg-slate-50 text-sm font-bold"
                            >
                              <option value="רגיש בשטח">רגיש בשטח (יעיל ≥ 75%)</option>
                              <option value="עמיד בשטח">עמיד בשטח (יעיל ≤ 40%)</option>
                              <option value="תוצאה גבולית">תוצאה גבולית (41% - 74%)</option>
                            </select>
                          </div>

                          <div className="md:col-span-4 space-y-2">
                            <label className="text-xs font-bold text-slate-500 mr-1">
                              הערות לניסוי
                            </label>
                            <input
                              type="text"
                              value={newTrial.notes || ''}
                              onChange={(e) =>
                                setNewTrial({ ...newTrial, notes: e.target.value })
                              }
                              className="input-clean bg-slate-50 text-sm"
                              placeholder="לדוגמה: סימני נבילה קלים"
                            />
                          </div>
                        </div>

                        <div className="flex justify-end gap-3 pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => {
                              setShowTrialForm(false);
                              setEditingTrialId(null);
                            }}
                            className="px-4 py-2.5 text-xs font-bold text-slate-400 hover:text-slate-600 transition-colors"
                          >
                            ביטול
                          </button>
                          <button
                            type="button"
                            onClick={addFieldTrial}
                            className={`font-bold px-6 py-2.5 rounded-xl text-xs transition-all flex items-center gap-2 text-white shadow-sm ${
                              editingTrialId
                                ? 'bg-amber-500 hover:bg-amber-600'
                                : 'bg-blue-600 hover:bg-blue-700'
                            }`}
                          >
                            <Save className="w-4 h-4" />
                            {editingTrialId ? 'עדכן ניסוי' : 'שמור ניסוי'}
                          </button>
                        </div>
                      </div>
                    )}

                    {fieldTrials.length > 0 ? (
                      <div className="space-y-4">
                        {fieldTrials.map((trial) => {
                          const isResistant = trial.conclusion === 'עמיד בשטח';
                          const isSensitive = trial.conclusion === 'רגיש בשטח';

                          return (
                            <div
                              key={trial.id}
                              className="bg-white border border-slate-100 p-5 rounded-2xl shadow-sm hover:border-green-200 transition-all"
                            >
                              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                                <div className="flex-1 space-y-3">
                                  <div className="flex flex-wrap items-center gap-3">
                                    <span className="text-xs bg-slate-100 text-slate-700 font-black px-2.5 py-1 rounded-lg">
                                      תבדיד: {trial.isolateId || 'לא מוגדר'}
                                    </span>
                                    <span className="text-xs text-slate-400">
                                      {formatDate(trial.testDate)} • זן:{' '}
                                      {trial.plantVariety || 'לא מוגדר'} ({trial.plantCount}{' '}
                                      צמחים)
                                    </span>
                                    <span
                                      className={`text-xs font-black px-2.5 py-1 rounded-lg mr-auto md:mr-0 ${
                                        isSensitive
                                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-100'
                                          : isResistant
                                          ? 'bg-rose-50 text-rose-700 border border-rose-100'
                                          : 'bg-amber-50 text-amber-700 border border-amber-100'
                                      }`}
                                    >
                                      {trial.conclusion}
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => togglePublishFieldTrial(trial.id)}
                                      className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold transition-all border outline-none mr-auto md:mr-0 ${
                                        trial.published
                                          ? 'bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100'
                                          : 'bg-slate-50 text-slate-400 border-slate-200 hover:bg-slate-100'
                                      }`}
                                    >
                                      <Globe
                                        className={`w-3.5 h-3.5 ${
                                          trial.published
                                            ? 'text-emerald-600 animate-pulse'
                                            : 'text-slate-400'
                                        }`}
                                      />
                                      <span>
                                        {trial.published ? 'מפורסם במפה' : 'לא מפורסם'}
                                      </span>
                                    </button>
                                  </div>

                                  <div className="flex flex-wrap gap-6 items-center">
                                    <div>
                                      <span className="text-[10px] font-bold text-slate-400 block">
                                        תכשיר נבדק
                                      </span>
                                      <span className="text-sm font-black text-slate-800 inline-flex flex-wrap items-center gap-1.5">
                                        <span dir="auto">{trial.treatmentMaterial} ({trial.dosage})</span>
                                        <FracBadge material={trial.treatmentMaterial} size="xs" />
                                      </span>
                                    </div>
                                    <div>
                                      <span className="text-[10px] font-bold text-slate-400 block">
                                        חומרת מחלה
                                      </span>
                                      <span className="text-xs font-bold text-slate-600">
                                        ביקורת: {trial.diseaseSeverityControl}% | מטופל:{' '}
                                        {trial.diseaseSeverityTreated}%
                                      </span>
                                    </div>
                                    <div>
                                      <span className="text-[10px] font-bold text-slate-400 block">
                                        פיטוטוקסיות
                                      </span>
                                      <span
                                        className={`text-xs font-bold ${
                                          trial.phytotoxicity !== 'אין'
                                            ? 'text-amber-600 font-extrabold'
                                            : 'text-slate-600'
                                        }`}
                                      >
                                        {trial.phytotoxicity}
                                      </span>
                                    </div>
                                    {trial.notes && (
                                      <div className="flex-1 min-w-[150px]">
                                        <span className="text-[10px] font-bold text-slate-400 block">
                                          הערות
                                        </span>
                                        <span className="text-xs text-slate-600 italic">
                                          {trial.notes}
                                        </span>
                                      </div>
                                    )}
                                  </div>

                                  <div className="space-y-1.5">
                                    <div className="flex justify-between text-xs font-bold">
                                      <span className="text-slate-500">מדד יעילות הדברה:</span>
                                      <span
                                        className={
                                          isSensitive
                                            ? 'text-emerald-600'
                                            : isResistant
                                            ? 'text-rose-600'
                                            : 'text-amber-600'
                                        }
                                      >
                                        {trial.efficacyRate}%
                                      </span>
                                    </div>
                                    <div className="w-full bg-slate-100 h-2.5 rounded-full overflow-hidden flex">
                                      <div
                                        style={{
                                          width: `${Math.max(
                                            0,
                                            Math.min(100, trial.efficacyRate)
                                          )}%`
                                        }}
                                        className={`h-full rounded-full transition-all ${
                                          isSensitive
                                            ? 'bg-emerald-500'
                                            : isResistant
                                            ? 'bg-rose-500'
                                            : 'bg-amber-500'
                                        }`}
                                      />
                                    </div>
                                  </div>
                                </div>

                                <div className="flex items-center gap-2 pt-3 md:pt-0 border-t md:border-t-0 md:border-r border-slate-100 md:pr-4 md:mr-4 justify-end">
                                  <button
                                    type="button"
                                    onClick={() => editFieldTrial(trial)}
                                    className="p-2 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-slate-50 transition-colors"
                                    title="ערוך ניסוי"
                                  >
                                    <svg
                                      width="16"
                                      height="16"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="2"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    >
                                      <path d="M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z"></path>
                                    </svg>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => removeFieldTrial(trial.id)}
                                    className="p-2 rounded-lg text-slate-400 hover:text-red-500 hover:bg-slate-50 transition-colors"
                                    title="מחק ניסוי"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-center p-8 bg-white rounded-2xl border border-dashed border-slate-200">
                        <p className="text-sm text-slate-400 font-medium">
                          טרם בוצעו ניסויי צמח שלם/שטח עבור דגימה זו.
                        </p>
                        <button
                          type="button"
                          onClick={() => setShowTrialForm(true)}
                          className="mt-3 text-xs text-blue-600 hover:text-blue-700 font-bold underline"
                        >
                          לחץ כאן להוספת הניסוי הראשון
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Inline Feedback & Lock Notice right above Save Button so errors are never missed off-screen */}
                  {activeMatrixLockOnSelectedSample && (
                    <div className="bg-amber-50 border-2 border-amber-300 text-amber-950 rounded-2xl p-4 flex items-center gap-3">
                      <Lock className="w-5 h-5 text-amber-600 shrink-0" />
                      <span className="text-xs md:text-sm font-black">
                        {formatActiveLockMessage(activeMatrixLockOnSelectedSample)} שמירה דרך הטופס הידני חסומה עד לשחרור הנעילה במטריצה.
                      </span>
                    </div>
                  )}
                  {actionError && (
                    <div className="bg-red-50 border-2 border-red-300 text-red-800 rounded-2xl p-4 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                        <span className="text-xs md:text-sm font-bold">{actionError}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActionError(null)}
                        className="p-1 text-red-400 hover:text-red-700"
                      >
                        <X className="w-4 h-4" />
                      </button>
                    </div>
                  )}
                  {actionSuccess && (
                    <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-2xl p-4 flex items-center gap-2.5">
                      <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                      <span className="text-xs md:text-sm font-bold">{actionSuccess}</span>
                    </div>
                  )}

                  <div className="flex flex-col md:flex-row gap-4">
                    {!selectedSample.isArchived && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={handleArchiveSample}
                        className="bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-slate-600 font-bold py-5 px-6 rounded-[20px] transition-all flex items-center justify-center order-2 md:order-1"
                        title="הסתר מהתור והעבר לארכיון"
                      >
                        <Archive className="ml-2 w-5 h-5" />
                        <span>ארכב (הסתר)</span>
                      </button>
                    )}

                    {selectedSample.isArchived && (
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={handleRestoreSample}
                        className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-black py-5 rounded-[20px] transition-all flex items-center justify-center shadow-xl shadow-blue-100 text-lg"
                      >
                        <ClipboardList className="ml-3 w-6 h-6" />
                        <span>{isSaving ? 'משחזר...' : 'שחזר לתור עבודה'}</span>
                      </button>
                    )}

                    {!selectedSample.isArchived && (
                      <button
                        type="button"
                        disabled={isSaving || Boolean(activeMatrixLockOnSelectedSample)}
                        data-testid="save-lab-updates-btn"
                        onClick={handleSaveResult}
                        className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-black py-5 px-8 rounded-[20px] transition-all flex items-center justify-center shadow-xl shadow-blue-100 text-lg md:flex-[2] order-1 md:order-2"
                      >
                        <Save className="ml-3 w-6 h-6" />
                        <span>{isSaving ? 'שומר עדכונים...' : 'שמירת עדכונים'}</span>
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-center p-12 md:p-20 bg-slate-50 rounded-[40px] border-2 border-dashed border-slate-200">
              <div className="w-24 h-24 bg-white rounded-[24px] shadow-sm flex items-center justify-center mb-6">
                <Beaker className="w-10 h-10 text-slate-300" />
              </div>
              <h3 className="text-2xl font-black text-slate-800 mb-3">בחירת דגימה לעיבוד</h3>
              <p className="text-slate-500 max-w-sm font-medium leading-relaxed">
                אנא בחר דגימה מתור ההמתנה בצד ימין כדי לאשר קבלה, להזין תוצאות מעבדה ולבצע סיווג עמידות.
              </p>
            </div>
          )}
        </div>
      </div>
      )}

      {/* Explicit, Documented Lab Reassignment Modal (System Admin ONLY) */}
      {isSystemAdmin && isReassignModalOpen && selectedSample && (
        <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
          <div
            className="bg-white rounded-3xl max-w-md w-full p-6 shadow-2xl border border-slate-100 space-y-5"
            dir="rtl"
          >
            <div className="flex justify-between items-start border-b border-slate-100 pb-4">
              <div>
                <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
                  <ArrowLeftRight className="w-5 h-5 text-blue-600" />
                  תיקון שיוך מעבדה לדגימה {selectedSample.internalId}
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  מעבדה נוכחית: <span className="font-bold">{formatLabDisplayName(selectedSample.lab)}</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsReassignModalOpen(false)}
                className="p-2 text-slate-400 hover:text-slate-600 rounded-xl"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmReassignLab} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  העבר שיוך למעבדה <span className="text-red-500">*</span>
                </label>
                <select
                  required
                  value={reassignTargetLab}
                  onChange={(e) => setReassignTargetLab(e.target.value as LabIdentifier | '')}
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none text-sm font-bold bg-white"
                >
                  <option value="">בחר מעבדה יעד...</option>
                  {LAB_OPTIONS_LIST.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">
                  הערה / סיבת התיקון (לתיעוד ביומן הפעולות)
                </label>
                <input
                  type="text"
                  value={reassignReason}
                  onChange={(e) => setReassignReason(e.target.value)}
                  placeholder="לדוגמה: תיקון בחירה שגויה בטופס הדיגום"
                  className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none text-sm"
                />
              </div>

              <div className="bg-blue-50 border border-blue-100 rounded-2xl p-3.5 text-xs text-blue-900 leading-relaxed">
                פעולה זו תעביר את הרשאת הצפייה והעריכה במעקב המעבדה למעבדה הנבחרת ותתועד ביומן הפעולות ובהיסטוריית הדגימה, בלי למחוק או לשנות תוצאות בדיקות, הערות או היסטוריה קיימת.
              </div>

              <div className="flex justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setIsReassignModalOpen(false)}
                  className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 text-sm font-bold"
                >
                  ביטול
                </button>
                <button
                  type="submit"
                  disabled={isReassigning || !reassignTargetLab}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-xl text-sm font-bold shadow-md shadow-blue-200"
                >
                  {isReassigning ? 'מעדכן שיוך...' : 'אשר תיקון שיוך'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

const DetailItem = ({ label, value }: { label: string; value: string }) => (
  <div>
    <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-2">{label}</p>
    <p className="text-sm font-black text-slate-800">{value}</p>
  </div>
);
