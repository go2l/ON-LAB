import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import {
    collection,
    onSnapshot,
    updateDoc,
    doc,
    getDoc,
    getDocFromServer,
    query,
    orderBy,
    runTransaction,
    serverTimestamp,
    writeBatch,
} from 'firebase/firestore';
import { auth, db } from '../firebaseConfig';
import {
    LabEditLock,
    LabSaveBatch,
    Sample,
    SampleStatus,
    SampleEvent,
    SavedTestDelta,
    SensitivityTest,
    FieldTrialTest,
} from '../types';
import { logActivity } from '../utils/logging';
import {
    LabIdentifier,
    formatLabDisplayName,
    getLabDocKey,
    isSameLab,
    normalizeLabName,
} from '../utils/labs';
import {
    formatActiveLockMessage,
    isLockActive,
} from '../utils/labLockService';
import { recordStandaloneLabAuditEvent } from '../utils/labPersistenceService';
import { getActiveSensitivityTests } from '../utils/matrixEngine';
import { useAuth } from './AuthContext';
import { useDisclaimer } from './DisclaimerContext';
import {
    PUBLIC_MAP_SAMPLES_COLLECTION,
    buildPublicMapSampleDoc,
    hydratePublicMapDocToSample,
    reconcilePublicMapSamples,
    syncPublicMapSampleInBatch,
    syncPublicMapSampleInTx,
} from '../utils/publicMapSync';
import {
    IS_LOCAL_TEST_SANDBOX,
    getSandboxState,
    sandboxAddSample,
    subscribeSandbox,
} from '../utils/devTestSandbox';

interface BioshieldContextType {
    samples: Sample[];
    results: Record<string, SensitivityTest[]>;
    activeView: string;
    setView: (view: string) => void;
    addSample: (newSample: Omit<Sample, 'id' | 'status' | 'internalId' | 'history'> & { status?: SampleStatus }) => Promise<string>;
    updateStatus: (id: string, status: SampleStatus) => Promise<void>;
    updateSample: (id: string, data: Partial<Sample>) => Promise<void>;
    reassignSampleLab: (sampleId: string, newLab: LabIdentifier, reason?: string) => Promise<void>;
    addResult: (
        sampleId: string,
        results: SensitivityTest[],
        newStatus?: SampleStatus,
        labStatus?: 'פעילה' | 'בשימור' | 'נהרסה' | 'לא רלוונטי',
        fieldTrials?: FieldTrialTest[],
        expectedRevision?: number
    ) => Promise<void>;
    selectedSampleId: string | null;
    selectSample: (id: string | null) => void;
    toggleArchive: (id: string, isArchived: boolean) => Promise<void>;
    deleteSample: (id: string) => Promise<void>;
}

const BioshieldContext = createContext<BioshieldContextType | undefined>(undefined);

async function fetchLiveDoc(docRef: ReturnType<typeof doc>) {
    try {
        return await getDocFromServer(docRef);
    } catch (err: any) {
        if (err?.code === 'unavailable') {
            return await getDoc(docRef);
        }
        throw err;
    }
}

function translateWriteError(err: any): Error {
    if (
        err instanceof Error &&
        (err.name === 'LabPermissionError' ||
            err.name === 'LabLockConflictError' ||
            err.name === 'ConcurrencyConflictError')
    ) {
        return err;
    }
    if (err?.code === 'permission-denied') {
        const permErr = new Error(
            'השמירה נחסמה על ידי השרת: אין הרשאת עריכה עדכנית או שהמעבדה נעולה כעת לעריכה במטריצת התוצאות. הנתונים הקיימים לא נפגעו.'
        );
        permErr.name = 'LabPermissionError';
        return permErr;
    }
    return err instanceof Error ? err : new Error(String(err));
}

function createPermissionError(message: string): Error {
    const err = new Error(message);
    err.name = 'LabPermissionError';
    return err;
}

function generateId(prefix: string): string {
    const rnd =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    return `${prefix}-${rnd}`;
}

export function isValidGmailAddress(email: string): boolean {
    return /^[a-zA-Z0-9._%+-]+@gmail\.com$/i.test(email.trim());
}

export const BioshieldProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const { user, isSampler, isFieldSampler, isSystemAdmin, loading: authLoading } = useAuth();
    const { hasAcceptedCurrentVersion } = useDisclaimer();
    const [samples, setSamples] = useState<Sample[]>([]);
    const [results, setResults] = useState<Record<string, SensitivityTest[]>>({});
    const [activeView, setActiveView] = useState('landing');
    const [selectedSampleId, setSelectedSampleId] = useState<string | null>(null);
    const hasReconciledPublicMapRef = useRef(false);

    // Real-time listener:
    // - Guests (!user or !isSampler) read ONLY from `public_map_samples` (zero PII, zero unpublished results).
    // - Authenticated authorized users read from `samples`.
    useEffect(() => {
        if (authLoading || !hasAcceptedCurrentVersion) {
            setSamples([]);
            setResults({});
            return;
        }

        const isAuthorizedMember = Boolean(user && isSampler);

        if (IS_LOCAL_TEST_SANDBOX) {
            const syncSandboxSamples = () => {
                const rawSamples = [...getSandboxState().samples];
                const fetchedSamples: Sample[] = isAuthorizedMember
                    ? rawSamples
                    : rawSamples
                          .map((s) => {
                              const pubDoc = buildPublicMapSampleDoc(s);
                              return pubDoc ? hydratePublicMapDocToSample(s.id, pubDoc) : null;
                          })
                          .filter((s): s is Sample => s !== null);

                setSamples(fetchedSamples);
                const extractedResults: Record<string, SensitivityTest[]> = {};
                fetchedSamples.forEach((s) => {
                    if (s.results) {
                        extractedResults[s.id] = getActiveSensitivityTests(s.results);
                    }
                });
                setResults(extractedResults);
            };
            syncSandboxSamples();
            return subscribeSandbox(syncSandboxSamples);
        }

        if (!isAuthorizedMember) {
            const pubQuery = query(
                collection(db, PUBLIC_MAP_SAMPLES_COLLECTION),
                orderBy('date', 'desc')
            );
            const unsubscribePub = onSnapshot(
                pubQuery,
                (snapshot) => {
                    const publicSamples: Sample[] = snapshot.docs.map((d) =>
                        hydratePublicMapDocToSample(d.id, d.data())
                    );
                    setSamples(publicSamples);
                    const extractedResults: Record<string, SensitivityTest[]> = {};
                    publicSamples.forEach((s) => {
                        if (s.results) {
                            extractedResults[s.id] = s.results;
                        }
                    });
                    setResults(extractedResults);
                },
                (error) => {
                    console.error('Error fetching public map samples: ', error);
                }
            );
            return () => unsubscribePub();
        }

        const q = query(collection(db, 'samples'), orderBy('date', 'desc'));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const fetchedSamples: Sample[] = snapshot.docs.map((d) => ({
                    id: d.id,
                    ...d.data()
                } as Sample));

                setSamples(fetchedSamples);

                // Expose ONLY active (non-cancelled) results to map/reports consumers
                const extractedResults: Record<string, SensitivityTest[]> = {};
                fetchedSamples.forEach((s) => {
                    if (s.results) {
                        extractedResults[s.id] = getActiveSensitivityTests(s.results);
                    }
                });
                setResults(extractedResults);

                if (isSystemAdmin && !hasReconciledPublicMapRef.current) {
                    hasReconciledPublicMapRef.current = true;
                    reconcilePublicMapSamples(fetchedSamples).catch((err) => {
                        console.warn('[PublicMapSync] Background reconciliation warning:', err);
                    });
                }
            },
            (error) => {
                console.error('Error fetching samples: ', error);
            }
        );

        return () => unsubscribe();
    }, [authLoading, hasAcceptedCurrentVersion, user?.uid, isSampler, isSystemAdmin]);

    const selectSample = (id: string | null) => {
        setSelectedSampleId(id);
    };

    const verifyLiveSampleWriteAccess = async (
        sampleId: string,
        options: { requireSystemAdmin?: boolean } = {}
    ): Promise<{
        liveSample: Sample;
        isSystemAdmin: boolean;
        actorLabel: string;
        actorUid: string;
        actorEmail: string;
    }> => {
        if (!hasAcceptedCurrentVersion) {
            throw createPermissionError('הפעולה נחסמה: יש לקרוא ולאשר את נוסח ההבהרה העדכני לפני ביצוע פעולות במערכת.');
        }

        const currentUser = auth.currentUser;
        if (!currentUser || !currentUser.email) {
            throw createPermissionError('השמירה נחסמה: אינך מחובר למערכת. יש להתחבר מחדש.');
        }

        const emailKey = currentUser.email.trim().toLowerCase();

        const whitelistSnap = await fetchLiveDoc(doc(db, 'whitelist', emailKey));
        if (!whitelistSnap.exists()) {
            throw createPermissionError(
                'השמירה נחסמה: הרשאת המשתמש שלך הוסרה מהמערכת בזמן שהמסך היה פתוח. הנתונים שכבר נשמרו לא נפגעו.'
            );
        }

        const whitelistData = whitelistSnap.data() as Record<string, any>;
        const effectiveRole = whitelistData.role || 'sampler';
        const isSysAdmin = effectiveRole === 'system_admin';
        const actorLabel = (whitelistData.fullName && String(whitelistData.fullName).trim()) || currentUser.email;

        if (options.requireSystemAdmin && !isSysAdmin) {
            throw createPermissionError('פעולה זו מותרת למנהל מערכת בלבד.');
        }

        const sampleRef = doc(db, 'samples', sampleId);
        const sampleSnap = await fetchLiveDoc(sampleRef);
        if (!sampleSnap.exists()) {
            throw createPermissionError('הדגימה המבוקשת לא נמצאה במערכת.');
        }

        const liveSample = { id: sampleSnap.id, ...(sampleSnap.data() as Omit<Sample, 'id'>) } as Sample;

        if (!isSysAdmin) {
            if (effectiveRole !== 'lab_admin') {
                throw createPermissionError(
                    'השמירה נחסמה: הרשאת „מנהל מעבדה” שלך הוסרה או שונתה בזמן שהמסך היה פתוח. הנתונים שכבר נשמרו לא נפגעו.'
                );
            }

            const userAssignedLab = normalizeLabName(whitelistData.assignedLab);
            if (!userAssignedLab) {
                throw createPermissionError(
                    'השמירה נחסמה: טרם הוגדרה עבורך מעבדה משויכת. יש לפנות למנהל המערכת לצורך השלמת השיוך.'
                );
            }

            const sampleAssignedLab = normalizeLabName(liveSample.lab);
            if (!sampleAssignedLab || !isSameLab(userAssignedLab, sampleAssignedLab)) {
                throw createPermissionError(
                    'השמירה נחסמה: אינך מורשה לערוך דגימה זו כיוון ששיוך המעבדה שלך או של הדגימה אינו תואם עוד. הנתונים שכבר נשמרו לא נפגעו.'
                );
            }
        }

        return {
            liveSample,
            isSystemAdmin: isSysAdmin,
            actorLabel,
            actorUid: currentUser.uid,
            actorEmail: emailKey,
        };
    };

    const addSample = async (
        newSampleData: Omit<Sample, 'id' | 'status' | 'internalId' | 'history'> & { status?: SampleStatus }
    ) => {
        if (!hasAcceptedCurrentVersion) {
            throw createPermissionError('הפעולה נחסמה: יש לקרוא ולאשר את נוסח ההבהרה העדכני לפני הזנת דגימה.');
        }

        const pathogen = newSampleData.pathogen || 'Unknown';

        let prefix = 'UN';
        if (pathogen.includes('Botrytis')) {
            prefix = 'B';
        } else if (pathogen.includes('Podosphaera')) {
            prefix = 'P';
        } else if (pathogen.includes('Alternaria')) {
            prefix = 'A';
        } else {
            prefix = pathogen.substring(0, 1).toUpperCase();
        }

        const existingIds = samples
            .map((s) => s.internalId)
            .filter((id) => id && id.startsWith(prefix));

        let maxNum = 0;
        existingIds.forEach((id) => {
            const numPartStr = id.replace(prefix, '');
            const numPart = parseInt(numPartStr, 10);
            if (!isNaN(numPart) && numPart > maxNum) {
                maxNum = numPart;
            }
        });

        const nextNum = maxNum + 1;
        const newInternalId = `${prefix}${nextNum.toString().padStart(3, '0')}`;
        const timestamp = new Date().toISOString();

        const initialEvent: SampleEvent = {
            id: `ev-${Date.now()}`,
            timestamp,
            type: 'CREATED',
            user: newSampleData.collectorName,
            description: 'דגימה נוצרה בשטח'
        };

        const currentUser = auth.currentUser;
        const actorUid = currentUser?.uid || user?.uid || null;
        const actorEmail = (currentUser?.email || user?.email || '').trim().toLowerCase() || null;
        const effectiveCollectorEmail =
            (newSampleData.collectorEmail && newSampleData.collectorEmail.trim()) ||
            (isFieldSampler && actorEmail ? actorEmail : '');

        const rawAdditionalEmail = (newSampleData.additionalCollectorEmail || '').trim().toLowerCase();
        if (rawAdditionalEmail && !isValidGmailAddress(rawAdditionalEmail)) {
            throw new Error('בשדה „דוא״ל של דוגם נוסף” ניתן להזין כתובת ג׳ימייל (@gmail.com) בלבד.');
        }

        const newSample: Omit<Sample, 'id'> = {
            ...newSampleData,
            collectorEmail: effectiveCollectorEmail,
            additionalCollectorEmail: rawAdditionalEmail || '',
            createdByUid: actorUid,
            createdByEmail: actorEmail,
            internalId: newInternalId,
            status: newSampleData.status || SampleStatus.PENDING_LAB_CONFIRMATION,
            isArchived: false,
            history: [initialEvent],
            pesticideHistory: newSampleData.pesticideHistory || [],
            results: [],
            resultsRevision: 0,
        };

        if (IS_LOCAL_TEST_SANDBOX) {
            sandboxAddSample(newSample);
            return newInternalId;
        }

        try {
            const docRef = doc(collection(db, 'samples'));
            const batch = writeBatch(db);
            batch.set(docRef, newSample);
            syncPublicMapSampleInBatch(batch, docRef.id, newSample);
            await batch.commit();

            await logActivity('CREATE_SAMPLE', {
                sampleId: docRef.id,
                internalId: newInternalId,
                pathogen,
                lab: newSample.lab
            });
            return newInternalId;
        } catch (e) {
            console.error('Error adding document: ', e);
            throw translateWriteError(e);
        }
    };

    const updateStatus = async (id: string, status: SampleStatus) => {
        try {
            const { liveSample, actorLabel } = await verifyLiveSampleWriteAccess(id);
            const sampleRef = doc(db, 'samples', id);

            const newEvent: SampleEvent = {
                id: `ev-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: status === SampleStatus.RECEIVED_LAB ? 'LAB_CONFIRMATION' : 'STATUS_CHANGE',
                user: actorLabel || 'צוות מעבדה',
                description: `סטטוס שונה ל: ${status}`
            };

            const updatedHistory = [...(liveSample.history || []), newEvent];

            await updateDoc(sampleRef, {
                status,
                history: updatedHistory,
                editSource: 'MANUAL_FORM',
                lastLockToken: null,
            });
            await logActivity('UPDATE_STATUS', {
                sampleId: id,
                internalId: liveSample.internalId,
                lab: liveSample.lab,
                newStatus: status
            });
        } catch (e) {
            console.error('Error updating status: ', e);
            throw translateWriteError(e);
        }
    };

    const toggleArchive = async (id: string, isArchived: boolean) => {
        try {
            const { liveSample } = await verifyLiveSampleWriteAccess(id);
            const sampleRef = doc(db, 'samples', id);
            const batch = writeBatch(db);
            batch.update(sampleRef, {
                isArchived,
                editSource: 'MANUAL_FORM',
                lastLockToken: null,
            });
            syncPublicMapSampleInBatch(batch, id, {
                ...liveSample,
                isArchived,
            });
            await batch.commit();
            await logActivity('TOGGLE_ARCHIVE', {
                sampleId: id,
                internalId: liveSample.internalId,
                lab: liveSample.lab,
                isArchived
            });
        } catch (e) {
            console.error('Error toggling archive: ', e);
            throw translateWriteError(e);
        }
    };

    const deleteSample = async (id: string) => {
        try {
            const { liveSample } = await verifyLiveSampleWriteAccess(id, { requireSystemAdmin: true });
            const batch = writeBatch(db);
            batch.delete(doc(db, 'samples', id));
            syncPublicMapSampleInBatch(batch, id, null);
            await batch.commit();
            await logActivity('DELETE_SAMPLE', {
                sampleId: id,
                internalId: liveSample.internalId,
                lab: liveSample.lab
            });
        } catch (e) {
            console.error('Error deleting sample: ', e);
            throw translateWriteError(e);
        }
    };

    const reassignSampleLab = async (sampleId: string, newLab: LabIdentifier, reason?: string) => {
        try {
            const normalizedNewLab = normalizeLabName(newLab);
            if (!normalizedNewLab) {
                throw createPermissionError('יש לבחור מעבדה תקינה לשיוך הדגימה.');
            }

            const { liveSample, actorLabel } = await verifyLiveSampleWriteAccess(sampleId, {
                requireSystemAdmin: true
            });

            const previousLab = liveSample.lab || '';
            if (isSameLab(previousLab, normalizedNewLab) && previousLab === normalizedNewLab) {
                return;
            }

            const trimmedReason = reason?.trim();
            const prevDisplay = previousLab ? formatLabDisplayName(previousLab) : 'ללא שיוך';
            const nextDisplay = formatLabDisplayName(normalizedNewLab);

            const reassignEvent: SampleEvent = {
                id: `ev-${Date.now()}-lab-reassign`,
                timestamp: new Date().toISOString(),
                type: 'LAB_REASSIGNED',
                user: actorLabel || 'מנהל מערכת',
                description: `תיקון שיוך מעבדה: מ-„${prevDisplay}” ל-„${nextDisplay}”${
                    trimmedReason ? ` (סיבה: ${trimmedReason})` : ''
                }`
            };

            const updatedHistory = [...(liveSample.history || []), reassignEvent];

            await updateDoc(doc(db, 'samples', sampleId), {
                lab: normalizedNewLab,
                history: updatedHistory,
                editSource: 'MANUAL_FORM',
                lastLockToken: null,
            });

            await logActivity('REASSIGN_SAMPLE_LAB', {
                sampleId,
                internalId: liveSample.internalId,
                previousLab: previousLab || 'ללא שיוך',
                newLab: normalizedNewLab,
                reason: trimmedReason || null
            });
        } catch (e) {
            console.error('Error reassigning sample lab: ', e);
            throw translateWriteError(e);
        }
    };

    /**
     * Manual Form result saving — atomically coordinated with Matrix edit locks, optimistic concurrency,
     * server timestamps, soft-cancellation history, and 1-step rollback batches (`lab_save_batches`).
     */
    const addResult = async (
        sampleId: string,
        newResults: SensitivityTest[],
        newStatus?: SampleStatus,
        labStatus?: 'פעילה' | 'בשימור' | 'נהרסה' | 'לא רלוונטי',
        fieldTrials?: FieldTrialTest[],
        expectedRevision?: number
    ) => {
        const preCheck = await verifyLiveSampleWriteAccess(sampleId);
        const { actorLabel, actorUid, actorEmail, isSystemAdmin } = preCheck;
        const manualBatchId = generateId('mbat');

        const sanitize = (obj: any): any => {
            if (obj === null || obj === undefined || typeof obj !== 'object') return obj;
            if (Array.isArray(obj)) return obj.map(sanitize);
            const newObj: Record<string, any> = {};
            Object.keys(obj).forEach((key) => {
                newObj[key] = obj[key] === undefined ? null : sanitize(obj[key]);
            });
            return newObj;
        };

        try {
            let logAction = 'UPDATE_RESULTS';
            const logDetails: Record<string, any> = { sampleId };

            await runTransaction(db, async (tx) => {
                const sampleRef = doc(db, 'samples', sampleId);
                const sampleSnap = await tx.get(sampleRef);
                if (!sampleSnap.exists()) {
                    throw createPermissionError('הדגימה המבוקשת לא נמצאה במערכת.');
                }
                const liveSample = { id: sampleSnap.id, ...sampleSnap.data() } as Sample;
                const canonicalLab = normalizeLabName(liveSample.lab);
                const labKey = getLabDocKey(canonicalLab);

                // Re-verify live whitelist inside transaction
                const wlSnap = await tx.get(doc(db, 'whitelist', actorEmail));
                if (!wlSnap.exists()) {
                    throw createPermissionError('השמירה נחסמה: הרשאת המשתמש הוסרה.');
                }
                const wl = wlSnap.data();
                if (
                    wl.role !== 'system_admin' &&
                    (wl.role !== 'lab_admin' || !canonicalLab || !isSameLab(wl.assignedLab, canonicalLab))
                ) {
                    throw createPermissionError(
                        'השמירה נחסמה: הרשאותיך או שיוך המעבדה השתנו בזמן שהמסך היה פתוח.'
                    );
                }

                // Section 11: Block manual form saves whenever the lab's Matrix is actively locked!
                if (labKey) {
                    const lockSnap = await tx.get(doc(db, 'lab_locks', labKey));
                    if (lockSnap.exists()) {
                        const lock = lockSnap.data() as LabEditLock;
                        if (isLockActive(lock)) {
                            const lockErr = new Error(
                                `השמירה דרך הטופס הידני חסומה כעת: ${formatActiveLockMessage(lock)}`
                            );
                            lockErr.name = 'LabLockConflictError';
                            throw lockErr;
                        }
                    }
                }

                // Check for unresolved partial save batch in this lab
                if (labKey) {
                    // Optimistic revision check if caller supplied expectedRevision
                    const currentRev = liveSample.resultsRevision ?? 0;
                    if (expectedRevision !== undefined && currentRev !== expectedRevision) {
                        const revErr = new Error(
                            `נתוני הבדיקות של דגימה ${liveSample.internalId} עודכנו במקביל מחלון אחר. רענן את הדגימה לפני שמירה.`
                        );
                        revErr.name = 'ConcurrencyConflictError';
                        throw revErr;
                    }
                }

                logDetails.internalId = liveSample.internalId;
                logDetails.lab = liveSample.lab;

                const allExistingTests = liveSample.results || [];
                const previouslyCancelledTests = allExistingTests.filter((t) => !!t.isCancelled);
                const oldActiveTests = allExistingTests.filter((t) => !t.isCancelled);
                const oldActiveMap = new Map<string, SensitivityTest>(
                    oldActiveTests.map((r) => [r.id, r])
                );

                const incomingActive = newResults
                    .filter((r) => !r.isCancelled)
                    .map((r) => sanitize(r) as SensitivityTest);
                const incomingIds = new Set(incomingActive.map((r) => r.id));

                const nextServerMeta: Record<string, any> = { ...(liveSample.testServerMeta || {}) };
                const deltas: SavedTestDelta[] = [];
                const perTestAuditDocs: Array<{ id: string; data: Record<string, any> }> = [];

                const addedTests: SensitivityTest[] = [];
                const updatedTests: SensitivityTest[] = [];
                const newlyCancelledTests: SensitivityTest[] = [];

                const finalActiveTests: SensitivityTest[] = incomingActive.map((newTest) => {
                    const oldTest = oldActiveMap.get(newTest.id);
                    if (!oldTest) {
                        const created: SensitivityTest = sanitize({
                            ...newTest,
                            unit: newTest.unit || 'PPM',
                            version: 1,
                            createdByUid: actorUid,
                            createdByEmail: actorEmail,
                            createdByName: actorLabel,
                            updatedByUid: actorUid,
                            updatedByEmail: actorEmail,
                            updatedByName: actorLabel,
                            isCancelled: false,
                            lastSaveBatchId: manualBatchId,
                        });
                        addedTests.push(created);
                        nextServerMeta[created.id] = {
                            createdAt: serverTimestamp(),
                            updatedAt: serverTimestamp(),
                        };

                        if (canonicalLab && labKey) {
                            deltas.push({
                                sampleId,
                                sampleInternalId: liveSample.internalId,
                                isolateKey: created.isolateId ? `${sampleId}::${created.isolateId}` : sampleId,
                                isolateLabel: created.isolateLabel || liveSample.internalId,
                                testId: created.id,
                                roundId: created.roundId || null,
                                operation: 'CREATE',
                                reason: null,
                                before: null,
                                after: created,
                                versionBefore: 0,
                                versionAfter: 1,
                            });
                            const audId = generateId('aud');
                            perTestAuditDocs.push({
                                id: audId,
                                data: {
                                    id: audId,
                                    saveBatchId: manualBatchId,
                                    actionType: 'TEST_CREATED',
                                    serverTimestamp: serverTimestamp(),
                                    actorUid,
                                    actorEmail,
                                    actorName: actorLabel,
                                    lab: canonicalLab,
                                    labKey,
                                    sampleId,
                                    sampleInternalId: liveSample.internalId,
                                    testId: created.id,
                                    source: 'MANUAL_FORM',
                                    before: null,
                                    after: created,
                                    versionBefore: 0,
                                    versionAfter: 1,
                                    executionStatus: 'SUCCESS',
                                    description: `נוצרה בדיקה בטופס הידני: ${created.material} (${created.dosage} ${created.unit || 'PPM'}) → ${created.category}`,
                                },
                            });
                        }
                        return created;
                    }

                    const hasChanged =
                        oldTest.material !== newTest.material ||
                        oldTest.dosage !== newTest.dosage ||
                        oldTest.category !== newTest.category ||
                        (oldTest.notes || '') !== (newTest.notes || '') ||
                        !!oldTest.published !== !!newTest.published;

                    if (!hasChanged) {
                        return sanitize(oldTest);
                    }

                    const oldVer = oldTest.version ?? 1;
                    const nextVer = oldVer + 1;
                    const updated: SensitivityTest = sanitize({
                        ...oldTest,
                        ...newTest,
                        unit: newTest.unit || oldTest.unit || 'PPM',
                        version: nextVer,
                        updatedByUid: actorUid,
                        updatedByEmail: actorEmail,
                        updatedByName: actorLabel,
                        lastSaveBatchId: manualBatchId,
                    });
                    updatedTests.push(updated);
                    nextServerMeta[updated.id] = {
                        ...(nextServerMeta[updated.id] || {}),
                        updatedAt: serverTimestamp(),
                    };

                    if (canonicalLab && labKey) {
                        const isOnlyPublish =
                            !!oldTest.published !== !!updated.published &&
                            oldTest.material === updated.material &&
                            oldTest.dosage === updated.dosage &&
                            oldTest.category === updated.category;

                        deltas.push({
                            sampleId,
                            sampleInternalId: liveSample.internalId,
                            isolateKey: updated.isolateId ? `${sampleId}::${updated.isolateId}` : sampleId,
                            isolateLabel: updated.isolateLabel || liveSample.internalId,
                            testId: updated.id,
                            roundId: updated.roundId || null,
                            operation: 'UPDATE',
                            reason: 'עדכון דרך ממשק ההזנה הידני',
                            before: sanitize(oldTest),
                            after: updated,
                            versionBefore: oldVer,
                            versionAfter: nextVer,
                        });
                        const audId = generateId('aud');
                        perTestAuditDocs.push({
                            id: audId,
                            data: {
                                id: audId,
                                saveBatchId: manualBatchId,
                                actionType: isOnlyPublish
                                    ? updated.published
                                        ? 'TEST_PUBLISHED'
                                        : 'TEST_UNPUBLISHED'
                                    : 'TEST_UPDATED',
                                serverTimestamp: serverTimestamp(),
                                actorUid,
                                actorEmail,
                                actorName: actorLabel,
                                lab: canonicalLab,
                                labKey,
                                sampleId,
                                sampleInternalId: liveSample.internalId,
                                testId: updated.id,
                                source: 'MANUAL_FORM',
                                before: sanitize(oldTest),
                                after: updated,
                                versionBefore: oldVer,
                                versionAfter: nextVer,
                                reason: 'עדכון דרך ממשק ההזנה הידני',
                                executionStatus: 'SUCCESS',
                                description: isOnlyPublish
                                    ? updated.published
                                        ? `פורסמה תוצאה למפה (${updated.material})`
                                        : `הוסר פרסום מהמפה (${updated.material})`
                                    : `עודכנה בדיקה בטופס הידני: ${updated.material} (${updated.dosage} ${updated.unit || 'PPM'})`,
                            },
                        });
                    }
                    return updated;
                });

                // Soft-cancel any previously active test removed in the manual UI (preserves history & enables 1-step rollback!)
                for (const oldActive of oldActiveTests) {
                    if (!incomingIds.has(oldActive.id)) {
                        const oldVer = oldActive.version ?? 1;
                        const nextVer = oldVer + 1;
                        const softCancelled: SensitivityTest = sanitize({
                            ...oldActive,
                            isCancelled: true,
                            published: false,
                            cancelledReason: 'הוסר דרך ממשק ההזנה הידני',
                            cancelledByEmail: actorEmail,
                            cancelledByName: actorLabel,
                            version: nextVer,
                            updatedByUid: actorUid,
                            updatedByEmail: actorEmail,
                            updatedByName: actorLabel,
                            lastSaveBatchId: manualBatchId,
                        });
                        newlyCancelledTests.push(softCancelled);
                        nextServerMeta[softCancelled.id] = {
                            ...(nextServerMeta[softCancelled.id] || {}),
                            updatedAt: serverTimestamp(),
                            cancelledAt: serverTimestamp(),
                        };

                        if (canonicalLab && labKey) {
                            deltas.push({
                                sampleId,
                                sampleInternalId: liveSample.internalId,
                                isolateKey: softCancelled.isolateId
                                    ? `${sampleId}::${softCancelled.isolateId}`
                                    : sampleId,
                                isolateLabel: softCancelled.isolateLabel || liveSample.internalId,
                                testId: softCancelled.id,
                                roundId: softCancelled.roundId || null,
                                operation: 'CANCEL',
                                reason: 'הוסר דרך ממשק ההזנה הידני',
                                before: sanitize(oldActive),
                                after: softCancelled,
                                versionBefore: oldVer,
                                versionAfter: nextVer,
                            });
                            const audId = generateId('aud');
                            perTestAuditDocs.push({
                                id: audId,
                                data: {
                                    id: audId,
                                    saveBatchId: manualBatchId,
                                    actionType: 'TEST_CANCELLED',
                                    serverTimestamp: serverTimestamp(),
                                    actorUid,
                                    actorEmail,
                                    actorName: actorLabel,
                                    lab: canonicalLab,
                                    labKey,
                                    sampleId,
                                    sampleInternalId: liveSample.internalId,
                                    testId: softCancelled.id,
                                    source: 'MANUAL_FORM',
                                    before: sanitize(oldActive),
                                    after: softCancelled,
                                    versionBefore: oldVer,
                                    versionAfter: nextVer,
                                    reason: 'הוסר דרך ממשק ההזנה הידני',
                                    executionStatus: 'SUCCESS',
                                    description: `בוטלה בדיקה בטופס הידני: ${softCancelled.material}`,
                                },
                            });
                        }
                    }
                }

                const mergedResults: SensitivityTest[] = [
                    ...finalActiveTests,
                    ...newlyCancelledTests,
                    ...previouslyCancelledTests.map((t) => sanitize(t)),
                ];

                const addedEvents: SampleEvent[] = addedTests.map((test) => ({
                    id: `ev-${Date.now()}-add-${test.id}`,
                    timestamp: new Date().toISOString(),
                    type: 'RESULT_ADDED',
                    user: test.user || actorLabel || 'חוקר מעבדה',
                    description: `בדיקה נוספה: ${test.material} - ${test.dosage} PPM - ${test.category}`
                }));

                const updatedEvents: SampleEvent[] = updatedTests.map((test) => {
                    const oldTest = oldActiveMap.get(test.id);
                    let desc = `עדכון תוצאה קיים: ${test.material} - ${test.dosage} PPM - ${test.category}`;
                    let evtType: SampleEvent['type'] = 'RESULT_UPDATED';

                    if (oldTest) {
                        const isOnlyPublishToggle =
                            oldTest.published !== test.published &&
                            oldTest.material === test.material &&
                            oldTest.dosage === test.dosage &&
                            oldTest.category === test.category;

                        if (isOnlyPublishToggle) {
                            desc = test.published
                                ? `פרסום תוצאה במפה: ${test.material}`
                                : `הסרת פרסום מהמפה: ${test.material}`;
                            evtType = test.published ? 'PUBLISHED_TO_MAP' : 'UNPUBLISHED_FROM_MAP';
                        }
                    }

                    return {
                        id: `ev-${Date.now()}-upd-${test.id}`,
                        timestamp: new Date().toISOString(),
                        type: evtType,
                        user: actorLabel || test.user || 'חוקר מעבדה',
                        description: desc
                    };
                });

                const cancelledEvents: SampleEvent[] = newlyCancelledTests.map((test) => ({
                    id: `ev-${Date.now()}-can-${test.id}`,
                    timestamp: new Date().toISOString(),
                    type: 'RESULT_CANCELLED',
                    user: actorLabel || 'חוקר מעבדה',
                    description: `בדיקה סומנה כמבוטלת: ${test.material} - ${test.dosage} PPM`,
                }));

                // Field Trials logic (preserved separately from Sensitivity Matrix per Section 5)
                const fieldTrialEvents: SampleEvent[] = [];
                const sanitizedFieldTrials = fieldTrials
                    ? fieldTrials.map((t) => sanitize(t) as FieldTrialTest)
                    : undefined;
                let addedTrialsCount = 0;

                if (sanitizedFieldTrials) {
                    const oldFieldTrials = liveSample.fieldTrials || [];
                    const oldFieldTrialsMap = new Map<string, FieldTrialTest>(
                        oldFieldTrials.map((t) => [t.id, t])
                    );

                    const addedTrials: FieldTrialTest[] = [];
                    const updatedTrials: FieldTrialTest[] = [];
                    const removedTrials: FieldTrialTest[] = [];

                    const currentTrialIds = new Set(sanitizedFieldTrials.map((t) => t.id));
                    sanitizedFieldTrials.forEach((newTrial) => {
                        const oldTrial = oldFieldTrialsMap.get(newTrial.id);
                        if (!oldTrial) {
                            addedTrials.push(newTrial);
                        } else {
                            const hasChanged =
                                oldTrial.isolateId !== newTrial.isolateId ||
                                oldTrial.testDate !== newTrial.testDate ||
                                oldTrial.plantVariety !== newTrial.plantVariety ||
                                oldTrial.plantCount !== newTrial.plantCount ||
                                oldTrial.inoculationDate !== newTrial.inoculationDate ||
                                oldTrial.treatmentMaterial !== newTrial.treatmentMaterial ||
                                oldTrial.dosage !== newTrial.dosage ||
                                oldTrial.diseaseSeverityControl !== newTrial.diseaseSeverityControl ||
                                oldTrial.diseaseSeverityTreated !== newTrial.diseaseSeverityTreated ||
                                oldTrial.efficacyRate !== newTrial.efficacyRate ||
                                oldTrial.phytotoxicity !== newTrial.phytotoxicity ||
                                oldTrial.conclusion !== newTrial.conclusion ||
                                oldTrial.notes !== newTrial.notes ||
                                oldTrial.published !== newTrial.published;

                            if (hasChanged) {
                                updatedTrials.push(newTrial);
                            }
                        }
                    });

                    addedTrialsCount = addedTrials.length;

                    oldFieldTrials.forEach((oldTrial) => {
                        if (!currentTrialIds.has(oldTrial.id)) {
                            removedTrials.push(oldTrial);
                        }
                    });

                    addedTrials.forEach((t) => {
                        fieldTrialEvents.push({
                            id: `ev-${Date.now()}-ft-add-${t.id}`,
                            timestamp: new Date().toISOString(),
                            type: 'RESULT_ADDED',
                            user: t.user || actorLabel || 'חוקר מעבדה',
                            description: `ניסוי צמח שלם נוסף: ${t.treatmentMaterial} (${t.dosage}) - יעילות ${t.efficacyRate}%`
                        });
                    });

                    updatedTrials.forEach((t) => {
                        const oldTrial = oldFieldTrialsMap.get(t.id);
                        let desc = `ניסוי צמח שלם עודכן: ${t.treatmentMaterial} (${t.dosage}) - יעילות ${t.efficacyRate}%`;
                        let evtType: SampleEvent['type'] = 'RESULT_UPDATED';

                        if (
                            oldTrial &&
                            oldTrial.published !== t.published &&
                            oldTrial.treatmentMaterial === t.treatmentMaterial
                        ) {
                            const isOnlyPublish =
                                oldTrial.diseaseSeverityControl === t.diseaseSeverityControl;
                            if (isOnlyPublish) {
                                desc = t.published
                                    ? `פרסום ניסוי צמח שלם במפה: ${t.treatmentMaterial}`
                                    : `הסרת ניסוי צמח שלם מהמפה: ${t.treatmentMaterial}`;
                                evtType = t.published ? 'PUBLISHED_TO_MAP' : 'UNPUBLISHED_FROM_MAP';
                            }
                        }

                        fieldTrialEvents.push({
                            id: `ev-${Date.now()}-ft-upd-${t.id}`,
                            timestamp: new Date().toISOString(),
                            type: evtType,
                            user: actorLabel || t.user || 'חוקר מעבדה',
                            description: desc
                        });
                    });

                    removedTrials.forEach((t) => {
                        fieldTrialEvents.push({
                            id: `ev-${Date.now()}-ft-del-${t.id}`,
                            timestamp: new Date().toISOString(),
                            type: 'RESULT_UPDATED',
                            user: actorLabel || 'חוקר מעבדה',
                            description: `ניסוי צמח שלם נמחק: ${t.treatmentMaterial}`
                        });
                    });
                }

                const updatedHistory = [
                    ...(liveSample.history || []),
                    ...addedEvents.map(sanitize),
                    ...updatedEvents.map(sanitize),
                    ...cancelledEvents.map(sanitize),
                    ...fieldTrialEvents.map(sanitize),
                ];

                const updates: Record<string, any> = {
                    history: updatedHistory,
                    editSource: 'MANUAL_FORM',
                    lastLockToken: null,
                };

                if (deltas.length > 0) {
                    updates.results = mergedResults;
                    updates.resultsRevision = (liveSample.resultsRevision ?? 0) + 1;
                    updates.testServerMeta = nextServerMeta;
                }

                if (sanitizedFieldTrials !== undefined) {
                    updates.fieldTrials = sanitizedFieldTrials;
                }

                if (labStatus && labStatus !== liveSample.labStatus) {
                    updates.labStatus = labStatus;
                    const statusEvent: SampleEvent = {
                        id: `ev-${Date.now()}-labStatus`,
                        timestamp: new Date().toISOString(),
                        type: 'STATUS_CHANGE',
                        user: actorLabel || 'צוות מעבדה',
                        description: `סטטוס פיזי במעבדה שונה ל: ${labStatus}`
                    };
                    updatedHistory.push(sanitize(statusEvent));
                    updates.history = updatedHistory;
                }

                if (newStatus && newStatus !== liveSample.status) {
                    updates.status = newStatus;
                    const statusEvent: SampleEvent = {
                        id: `ev-${Date.now()}-status`,
                        timestamp: new Date().toISOString(),
                        type: newStatus === SampleStatus.RECEIVED_LAB ? 'LAB_CONFIRMATION' : 'STATUS_CHANGE',
                        user: actorLabel || 'צוות מעבדה',
                        description: `סטטוס שונה ל: ${newStatus} (עם הזנת תוצאות)`
                    };
                    updatedHistory.push(sanitize(statusEvent));
                    updates.history = updatedHistory;
                }

                tx.update(sampleRef, updates);
                syncPublicMapSampleInTx(tx, sampleId, {
                    ...liveSample,
                    results: deltas.length > 0 ? mergedResults : (liveSample.results || []),
                    labStatus: updates.labStatus ?? liveSample.labStatus,
                    status: updates.status ?? liveSample.status,
                });

                // Write lab_save_batches & lab_audit_events when sensitivity test deltas occurred (Section 21)
                if (deltas.length > 0 && canonicalLab && labKey) {
                    const batchDoc: LabSaveBatch = sanitize({
                        id: manualBatchId,
                        idempotencyKey: manualBatchId,
                        lab: canonicalLab,
                        labKey,
                        source: 'MANUAL_FORM',
                        status: 'COMPLETED',
                        serverTimestamp: null,
                        actorUid,
                        actorEmail,
                        actorName: actorLabel,
                        roundId: null,
                        summary: {
                            createdCount: addedTests.length,
                            updatedCount: updatedTests.length,
                            cancelledCount: newlyCancelledTests.length,
                            restoredCount: 0,
                            affectedSamplesCount: 1,
                        },
                        deltas,
                        totalChunks: 1,
                        completedChunkIndices: [0],
                        isEligibleForRollback: true,
                        rolledBackByBatchId: null,
                        rollbackOfBatchId: null,
                        rollbackReason: null,
                        errorMessage: null,
                    });

                    tx.set(doc(db, 'lab_save_batches', manualBatchId), {
                        ...batchDoc,
                        serverTimestamp: serverTimestamp(),
                    });

                    const sumAudId = generateId('aud');
                    tx.set(doc(db, 'lab_audit_events', sumAudId), {
                        id: sumAudId,
                        saveBatchId: manualBatchId,
                        actionType: 'BATCH_SAVED',
                        serverTimestamp: serverTimestamp(),
                        actorUid,
                        actorEmail,
                        actorName: actorLabel,
                        lab: canonicalLab,
                        labKey,
                        sampleId,
                        sampleInternalId: liveSample.internalId,
                        source: 'MANUAL_FORM',
                        before: null,
                        after: batchDoc.summary,
                        executionStatus: 'SUCCESS',
                        description: `שמירה ידנית בדגימה ${liveSample.internalId}: ${addedTests.length} חדשות · ${updatedTests.length} עודכנו · ${newlyCancelledTests.length} בוטלו`,
                    });

                    for (const pAud of perTestAuditDocs) {
                        tx.set(doc(db, 'lab_audit_events', pAud.id), pAud.data);
                    }
                }

                if (addedTests.length > 0 || addedTrialsCount > 0) {
                    logAction = 'ADD_RESULTS';
                    if (addedTests.length > 0) logDetails.addedLabTests = addedTests.length;
                    if (addedTrialsCount > 0) logDetails.addedFieldTrials = addedTrialsCount;
                } else if (updatedTests.length > 0) {
                    const oldTest = oldActiveMap.get(updatedTests[0].id);
                    if (oldTest) {
                        const isOnlyPublishToggle =
                            oldTest.published !== updatedTests[0].published &&
                            oldTest.material === updatedTests[0].material &&
                            oldTest.dosage === updatedTests[0].dosage &&
                            oldTest.category === updatedTests[0].category;

                        if (isOnlyPublishToggle) {
                            logAction = updatedTests[0].published ? 'PUBLISH_MAP' : 'UNPUBLISH_MAP';
                            logDetails.material = updatedTests[0].material;
                        } else {
                            logDetails.updatedResults = updatedTests.length;
                        }
                    }
                } else {
                    if (newStatus && newStatus !== liveSample.status) logDetails.newStatus = newStatus;
                    if (labStatus && labStatus !== liveSample.labStatus) logDetails.labStatus = labStatus;
                }
            });

            await logActivity(logAction, logDetails);
        } catch (e: any) {
            console.error('Error adding results: ', e);
            if (preCheck.liveSample.lab) {
                await recordStandaloneLabAuditEvent({
                    actionType: 'SAVE_BLOCKED_OR_FAILED',
                    actor: {
                        uid: actorUid,
                        email: actorEmail,
                        name: actorLabel,
                        isSystemAdmin,
                    },
                    lab: preCheck.liveSample.lab,
                    source: 'MANUAL_FORM',
                    sampleId,
                    sampleInternalId: preCheck.liveSample.internalId,
                    executionStatus:
                        e?.name === 'ConcurrencyConflictError' || e?.name === 'LabLockConflictError'
                            ? 'CONFLICT'
                            : 'FAILED',
                    description: `ניסיון שמירה ידנית בדגימה ${preCheck.liveSample.internalId} נחסם: ${e?.message || String(e)}`,
                });
            }
            throw translateWriteError(e);
        }
    };

    const updateSample = async (id: string, data: Partial<Sample>) => {
        try {
            const { liveSample, actorLabel } = await verifyLiveSampleWriteAccess(id, {
                requireSystemAdmin: true
            });
            const sampleRef = doc(db, 'samples', id);

            const payload: Record<string, any> = { ...data };
            delete payload.id;

            if (payload.additionalCollectorEmail !== undefined) {
                const rawAdditional = String(payload.additionalCollectorEmail || '').trim().toLowerCase();
                if (rawAdditional && !isValidGmailAddress(rawAdditional)) {
                    throw new Error('בשדה „דוא״ל של דוגם נוסף” ניתן להזין כתובת ג׳ימייל (@gmail.com) בלבד.');
                }
                payload.additionalCollectorEmail = rawAdditional;
            }

            const changes: Record<string, any> = {};
            (Object.keys(payload) as Array<keyof Sample>).forEach((key) => {
                const newVal = payload[key];
                const oldVal = liveSample[key];
                if (JSON.stringify(newVal) !== JSON.stringify(oldVal)) {
                    changes[key] = newVal;
                }
            });

            if (payload.lab !== undefined && payload.lab !== liveSample.lab) {
                const normalizedLab = normalizeLabName(payload.lab);
                if (!normalizedLab) {
                    throw createPermissionError('יש לבחור מעבדה תקינה לשיוך הדגימה.');
                }
                payload.lab = normalizedLab;
                changes.lab = normalizedLab;

                const reassignEvent: SampleEvent = {
                    id: `ev-${Date.now()}-lab-reassign`,
                    timestamp: new Date().toISOString(),
                    type: 'LAB_REASSIGNED',
                    user: actorLabel || 'מנהל מערכת',
                    description: `תיקון שיוך מעבדה: מ-„${
                        liveSample.lab ? formatLabDisplayName(liveSample.lab) : 'ללא שיוך'
                    }” ל-„${formatLabDisplayName(normalizedLab)}”`
                };
                payload.history = [...(liveSample.history || []), reassignEvent];
            }

            payload.editSource = 'MANUAL_FORM';
            payload.lastLockToken = null;

            const batch = writeBatch(db);
            batch.update(sampleRef, payload);
            syncPublicMapSampleInBatch(batch, id, {
                ...liveSample,
                ...(payload as Partial<Sample>),
            });
            await batch.commit();

            if (changes.lab !== undefined) {
                await logActivity('REASSIGN_SAMPLE_LAB', {
                    sampleId: id,
                    internalId: liveSample.internalId,
                    previousLab: liveSample.lab || 'ללא שיוך',
                    newLab: changes.lab
                });
            }

            if (Object.keys(changes).length > 0) {
                await logActivity('UPDATE_SAMPLE', {
                    sampleId: id,
                    internalId: liveSample.internalId,
                    updates: changes
                });
            }
        } catch (e) {
            console.error('Error updating sample: ', e);
            throw translateWriteError(e);
        }
    };

    return (
        <BioshieldContext.Provider
            value={{
                samples,
                results,
                activeView,
                setView: setActiveView,
                addSample,
                updateStatus,
                updateSample,
                reassignSampleLab,
                addResult,
                selectedSampleId,
                selectSample,
                toggleArchive,
                deleteSample
            }}
        >
            {children}
        </BioshieldContext.Provider>
    );
};

export const useBioshield = () => {
    const context = useContext(BioshieldContext);
    if (context === undefined) {
        throw new Error('useBioshield must be used within a BioshieldProvider');
    }
    return context;
};
