import React, { createContext, useContext, useState, useEffect, useRef, ReactNode } from 'react';
import {
    collection,
    onSnapshot,
    doc,
    getDoc,
    getDocFromServer,
    query,
    orderBy,
    runTransaction,
    serverTimestamp,
    where,
    writeBatch,
    deleteField,
} from 'firebase/firestore';
import { auth, db } from '../firebaseConfig';
import {
    LabEditLock,
    LabSaveBatch,
    Sample,
    SampleLabInternalDoc,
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
    getLabQueryVariants,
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
    SAMPLE_COUNTERS_COLLECTION,
    SAMPLE_LAB_INTERNAL_COLLECTION,
    buildSampleLabInternalPayload,
    buildSamplerVisibleResults,
    formatSeriesInternalId,
    mergeSampleWithInternalDoc,
    resolveSeriesPrefixForPathogen,
    syncSampleLabInternalInBatch,
    syncSampleLabInternalInTx,
} from '../utils/sampleLabInternalSync';
import {
    IS_LOCAL_TEST_SANDBOX,
    getSandboxState,
    sandboxAddSample,
    subscribeSandbox,
} from '../utils/devTestSandbox';
import { IS_EMERGENCY_SINGLE_DOC_MODE } from '../utils/emergencyRollbackMode';

interface BioshieldContextType {
    /** Private authorized samples for the signed-in user (strictly role- & query-scoped, deduplicated) */
    samples: Sample[];
    /** Active sensitivity tests for private authorized samples */
    results: Record<string, SensitivityTest[]>;
    /** Sanitized nationwide public map feed (`public_map_samples`) for the public map view (`ManagerDashboard`) */
    publicMapSamples: Sample[];
    /** Published sensitivity tests for the nationwide public map feed */
    publicMapResults: Record<string, SensitivityTest[]>;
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

/**
 * Deduplicates multiple scoped query buckets by `sample.id` and enriches lab-authorized
 * samples with their protected `sample_lab_internal/{sampleId}` companion document.
 */
export function mergeScopedSampleBuckets(
    buckets: Map<string, Map<string, Sample>>,
    internalById: Map<string, SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }>,
    canReadInternalForSample: (s: Sample) => boolean
): Sample[] {
    const mergedMap = new Map<string, Sample>();
    for (const bucket of buckets.values()) {
        for (const [id, s] of bucket.entries()) {
            mergedMap.set(id, s);
        }
    }

    const list: Sample[] = [];
    for (const [id, baseSample] of mergedMap.entries()) {
        const internalDoc = canReadInternalForSample(baseSample) ? internalById.get(id) : null;
        list.push(mergeSampleWithInternalDoc(baseSample, internalDoc));
    }

    list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    return list;
}

export const BioshieldProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const {
        user,
        role,
        assignedLab,
        isSampler,
        isFieldSampler,
        isLabManager,
        isSystemAdmin,
        canViewSampleInList,
        canManageSample,
        loading: authLoading,
    } = useAuth();
    const { hasAcceptedCurrentVersion } = useDisclaimer();

    const [samples, setSamples] = useState<Sample[]>([]);
    const [results, setResults] = useState<Record<string, SensitivityTest[]>>({});
    const [publicMapSamples, setPublicMapSamples] = useState<Sample[]>([]);
    const [publicMapResults, setPublicMapResults] = useState<Record<string, SensitivityTest[]>>({});
    const [activeView, setActiveView] = useState('landing');
    const [selectedSampleId, setSelectedSampleId] = useState<string | null>(null);
    const hasReconciledPublicMapRef = useRef(false);

    // 1. Public Map Feed Listener (`public_map_samples`):
    //    Active for ALL visitors (Guest, Sampler, Lab Manager, System Admin) after accepting disclaimer,
    //    guaranteeing that the public map displays identical sanitized nationwide data with zero PII leak.
    useEffect(() => {
        if (authLoading || !hasAcceptedCurrentVersion) {
            setPublicMapSamples([]);
            setPublicMapResults({});
            return;
        }

        if (IS_LOCAL_TEST_SANDBOX) {
            const syncSandboxPublic = () => {
                const rawSamples = [...getSandboxState().samples];
                const pubList: Sample[] = rawSamples
                    .map((s) => {
                        const pubDoc = buildPublicMapSampleDoc(s);
                        return pubDoc ? hydratePublicMapDocToSample(s.id, pubDoc) : null;
                    })
                    .filter((s): s is Sample => s !== null);

                setPublicMapSamples(pubList);
                const extractedPubResults: Record<string, SensitivityTest[]> = {};
                pubList.forEach((s) => {
                    if (s.results) {
                        extractedPubResults[s.id] = s.results;
                    }
                });
                setPublicMapResults(extractedPubResults);
            };
            syncSandboxPublic();
            return subscribeSandbox(syncSandboxPublic);
        }

        const pubQuery = query(
            collection(db, PUBLIC_MAP_SAMPLES_COLLECTION),
            orderBy('date', 'desc')
        );
        const unsubscribePub = onSnapshot(
            pubQuery,
            (snapshot) => {
                const publicList: Sample[] = snapshot.docs.map((d) =>
                    hydratePublicMapDocToSample(d.id, d.data())
                );
                setPublicMapSamples(publicList);
                const extractedResults: Record<string, SensitivityTest[]> = {};
                publicList.forEach((s) => {
                    if (s.results) {
                        extractedResults[s.id] = s.results;
                    }
                });
                setPublicMapResults(extractedResults);
            },
            (error) => {
                console.error('Error fetching public map samples: ', error);
            }
        );
        return () => unsubscribePub();
    }, [authLoading, hasAcceptedCurrentVersion]);

    // 2. Scoped Private Authorized Samples & Internal Lab Metadata Listeners:
    //    - Guests / unwhitelisted / revoked users: 0 private listeners, memory cleared immediately.
    //    - Field Sampler (`sampler`): listens ONLY to `createdByUid == uid` + `additionalCollectorEmail == emailLower`.
    //    - Lab Manager (`lab_admin`): listens ONLY to `lab in assignedLabVariants` + `createdByUid == uid` + `additionalCollectorEmail == emailLower`,
    //      plus `sample_lab_internal` ONLY for their `assignedLabVariants`!
    //    - System Admin (`system_admin`): listens to all `samples` + all `sample_lab_internal`.
    const userEmailLower = user?.email ? user.email.trim().toLowerCase() : '';
    const userUid = user?.uid || '';

    useEffect(() => {
        const isAuthorizedMember = Boolean(user && isSampler && role);

        if (authLoading || !hasAcceptedCurrentVersion || !isAuthorizedMember) {
            setSamples([]);
            setResults({});
            return;
        }

        if (IS_LOCAL_TEST_SANDBOX) {
            const syncSandboxPrivate = () => {
                const rawSamples = [...getSandboxState().samples];
                const scopedSamples = rawSamples
                    .filter((s) => canViewSampleInList(s))
                    .map((s) => {
                        if (isSystemAdmin || canManageSample(s)) {
                            return s;
                        }
                        // Strip lab-internal fields for samplers or lab managers viewing another lab's sample!
                        return {
                            ...s,
                            results: buildSamplerVisibleResults(s.results),
                            fieldTrials: undefined,
                            history: [],
                            testServerMeta: undefined,
                            lastLockToken: undefined,
                            editSource: undefined,
                            isolates: undefined,
                        };
                    });

                setSamples(scopedSamples);
                const extractedResults: Record<string, SensitivityTest[]> = {};
                scopedSamples.forEach((s) => {
                    if (s.results) {
                        extractedResults[s.id] = getActiveSensitivityTests(s.results);
                    }
                });
                setResults(extractedResults);
            };
            syncSandboxPrivate();
            return subscribeSandbox(syncSandboxPrivate);
        }

        const sampleBuckets = new Map<string, Map<string, Sample>>();
        const internalDocsMap = new Map<
            string,
            SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }
        >();
        const unsubscribers: Array<() => void> = [];
        let isDisposed = false;

        const canReadInternal = (s: Sample): boolean => {
            if (isSystemAdmin) return true;
            if (isLabManager && assignedLab) return isSameLab(s.lab, assignedLab);
            return false;
        };

        const recomputeMergedSamples = () => {
            if (isDisposed) return;
            const merged = mergeScopedSampleBuckets(sampleBuckets, internalDocsMap, canReadInternal);
            setSamples(merged);

            const extractedResults: Record<string, SensitivityTest[]> = {};
            merged.forEach((s) => {
                if (s.results) {
                    extractedResults[s.id] = getActiveSensitivityTests(s.results);
                }
            });
            setResults(extractedResults);

            if (isSystemAdmin && !hasReconciledPublicMapRef.current && sampleBuckets.has('admin_all')) {
                hasReconciledPublicMapRef.current = true;
                reconcilePublicMapSamples(merged).catch((err) => {
                    console.warn('[PublicMapSync] Background reconciliation warning:', err);
                });
            }
        };

        const registerSampleBucket = (bucketKey: string, qRef: ReturnType<typeof query>) => {
            sampleBuckets.set(bucketKey, new Map());
            const unsub = onSnapshot(
                qRef,
                (snap) => {
                    const nextMap = new Map<string, Sample>();
                    snap.docs.forEach((d) => {
                        nextMap.set(d.id, { id: d.id, ...(d.data() as Record<string, any>) } as Sample);
                    });
                    sampleBuckets.set(bucketKey, nextMap);
                    recomputeMergedSamples();
                },
                (err) => {
                    console.error(`[SamplesListener:${bucketKey}] permission/query warning:`, err);
                    sampleBuckets.set(bucketKey, new Map());
                    recomputeMergedSamples();
                }
            );
            unsubscribers.push(unsub);
        };

        const registerInternalListener = (qRef: ReturnType<typeof query>) => {
            const unsub = onSnapshot(
                qRef,
                (snap) => {
                    internalDocsMap.clear();
                    snap.docs.forEach((d) => {
                        internalDocsMap.set(
                            d.id,
                            d.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }
                        );
                    });
                    recomputeMergedSamples();
                },
                (err) => {
                    console.error('[SampleLabInternalListener] warning:', err);
                    internalDocsMap.clear();
                    recomputeMergedSamples();
                }
            );
            unsubscribers.push(unsub);
        };

        if (IS_EMERGENCY_SINGLE_DOC_MODE) {
            // Emergency Single-Doc Rollback Mode (`HARDENED_ROLLBACK_V1`):
            // Operates directly on merged single-doc `samples` WITHOUT `sample_lab_internal` and WITHOUT
            // weakening Firestore permissions (strictly lab-scoped query for `lab_admin`, 0 private queries for `sampler`).
            if (isSystemAdmin) {
                registerSampleBucket('admin_all', query(collection(db, 'samples'), orderBy('date', 'desc')));
            } else if (isLabManager && assignedLab) {
                const labVariants = getLabQueryVariants(assignedLab);
                if (labVariants.length > 0) {
                    registerSampleBucket(
                        'assigned_lab',
                        query(collection(db, 'samples'), where('lab', 'in', labVariants))
                    );
                }
            }
        } else if (isSystemAdmin) {
            registerSampleBucket('admin_all', query(collection(db, 'samples'), orderBy('date', 'desc')));
            registerInternalListener(query(collection(db, SAMPLE_LAB_INTERNAL_COLLECTION)));
        } else {
            // Both `sampler` and `lab_admin` can view samples they created or that were shared with their verified email
            if (userUid) {
                registerSampleBucket(
                    'created_by_me',
                    query(collection(db, 'samples'), where('createdByUid', '==', userUid))
                );
            }
            if (userEmailLower) {
                registerSampleBucket(
                    'shared_with_me',
                    query(
                        collection(db, 'samples'),
                        where('additionalCollectorEmail', '==', userEmailLower)
                    )
                );
            }

            // `lab_admin` with a valid `assignedLab` additionally gets all samples & internal lab records of their assigned lab
            if (isLabManager && assignedLab) {
                const labVariants = getLabQueryVariants(assignedLab);
                if (labVariants.length > 0) {
                    registerSampleBucket(
                        'assigned_lab',
                        query(collection(db, 'samples'), where('lab', 'in', labVariants))
                    );
                    registerInternalListener(
                        query(
                            collection(db, SAMPLE_LAB_INTERNAL_COLLECTION),
                            where('lab', 'in', labVariants)
                        )
                    );
                }
            }
        }

        return () => {
            isDisposed = true;
            unsubscribers.forEach((u) => u());
        };
    }, [
        authLoading,
        hasAcceptedCurrentVersion,
        userUid,
        userEmailLower,
        role,
        isSampler,
        isLabManager,
        isSystemAdmin,
        assignedLab,
        canViewSampleInList,
        canManageSample,
    ]);

    const selectSample = (id: string | null) => {
        setSelectedSampleId(id);
    };

    const verifyLiveSampleWriteAccess = async (
        sampleId: string,
        options: { requireSystemAdmin?: boolean } = {}
    ): Promise<{
        liveBaseSample: Sample;
        liveInternalDoc: (SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] }) | null;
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
        if (!currentUser || !currentUser.email || !currentUser.emailVerified) {
            throw createPermissionError('השמירה נחסמה: אינך מחובר עם חשבון Google מאומת. יש להתחבר מחדש.');
        }

        const emailKey = currentUser.email.trim().toLowerCase();

        const whitelistSnap = await fetchLiveDoc(doc(db, 'whitelist', emailKey));
        if (!whitelistSnap.exists() || whitelistSnap.data()?.active === false) {
            throw createPermissionError(
                'השמירה נחסמה: הרשאת המשתמש שלך הוסרה מהמערכת בזמן שהמסך היה פתוח. הנתונים שכבר נשמרו לא נפגעו.'
            );
        }

        const whitelistData = whitelistSnap.data() as Record<string, any>;
        const effectiveRole = whitelistData.role;
        if (
            effectiveRole !== 'sampler' &&
            effectiveRole !== 'lab_admin' &&
            effectiveRole !== 'system_admin'
        ) {
            throw createPermissionError('השמירה נחסמה: הגדרת התפקיד שלך במערכת אינה תקינה.');
        }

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

        const liveBaseSample = { id: sampleSnap.id, ...(sampleSnap.data() as Omit<Sample, 'id'>) } as Sample;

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

            const sampleAssignedLab = normalizeLabName(liveBaseSample.lab);
            if (!sampleAssignedLab || !isSameLab(userAssignedLab, sampleAssignedLab)) {
                throw createPermissionError(
                    'השמירה נחסמה: אינך מורשה לערוך דגימה זו כיוון שהיא משויכת למעבדה אחרת (ברשימת הדגימות עומדת לך הרשאת צפייה בלבד).'
                );
            }
        }

        // Now that lab write authorization is verified, fetch the protected internal lab doc if not in emergency single-doc mode
        const internalSnap = IS_EMERGENCY_SINGLE_DOC_MODE
            ? null
            : await fetchLiveDoc(doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sampleId));
        const liveInternalDoc = internalSnap && internalSnap.exists()
            ? (internalSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
            : null;
        const liveSample = mergeSampleWithInternalDoc(liveBaseSample, liveInternalDoc);

        return {
            liveBaseSample,
            liveInternalDoc,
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

        const canonicalLab = normalizeLabName(newSampleData.lab);
        if (!canonicalLab) {
            throw new Error('יש לבחור מעבדה קולטת תקינה.');
        }

        const rawAdditionalEmail = (newSampleData.additionalCollectorEmail || '').trim().toLowerCase();
        if (rawAdditionalEmail && !isValidGmailAddress(rawAdditionalEmail)) {
            throw new Error('בשדה „דוא״ל של דוגם נוסף” ניתן להזין כתובת ג׳ימייל (@gmail.com) בלבד.');
        }

        const currentUser = auth.currentUser;
        const actorUid = currentUser?.uid || user?.uid || null;
        const actorEmail = (currentUser?.email || user?.email || '').trim().toLowerCase() || null;

        if (!actorUid || !actorEmail) {
            throw createPermissionError('לא ניתן להזין דגימה ללא משתמש מחובר ומאומת.');
        }

        const effectiveCollectorEmail =
            (newSampleData.collectorEmail && newSampleData.collectorEmail.trim()) ||
            (isFieldSampler ? actorEmail : '');

        const pathogen = newSampleData.pathogen;
        const prefix = resolveSeriesPrefixForPathogen(pathogen);
        const timestamp = new Date().toISOString();

        const initialEvent: SampleEvent = {
            id: `ev-${Date.now()}`,
            timestamp,
            type: 'CREATED',
            user: newSampleData.collectorName,
            description: 'דגימה נוצרה בשטח',
        };

        if (IS_LOCAL_TEST_SANDBOX) {
            const existingIds = getSandboxState()
                .samples.map((s) => s.internalId)
                .filter((id) => id && id.startsWith(prefix));
            let maxNum = 0;
            existingIds.forEach((id) => {
                const n = parseInt(id.replace(prefix, ''), 10);
                if (!isNaN(n) && n > maxNum) maxNum = n;
            });
            const sandboxInternalId = formatSeriesInternalId(prefix, maxNum + 1);
            sandboxAddSample({
                ...newSampleData,
                lab: canonicalLab,
                collectorEmail: effectiveCollectorEmail,
                additionalCollectorEmail: rawAdditionalEmail || '',
                createdByUid: actorUid,
                createdByEmail: actorEmail,
                internalId: sandboxInternalId,
                status: newSampleData.status || SampleStatus.PENDING_LAB_CONFIRMATION,
                isArchived: false,
                history: [initialEvent],
                pesticideHistory: newSampleData.pesticideHistory || [],
                results: [],
                resultsRevision: 0,
            });
            return sandboxInternalId;
        }

        try {
            const counterRef = doc(db, SAMPLE_COUNTERS_COLLECTION, prefix);
            const MAX_COUNTER_CONTENTION_ATTEMPTS = 6;
            let allocatedResult: { allocatedInternalId: string; allocatedDocId: string } | null = null;

            for (let attempt = 1; attempt <= MAX_COUNTER_CONTENTION_ATTEMPTS; attempt++) {
                let observedCounterNum = -1;
                try {
                    allocatedResult = await runTransaction(db, async (tx) => {
                        // Generate a fresh unique document ID on EVERY transaction attempt so concurrency retries never collide!
                        const docRef = doc(collection(db, 'samples'));
                        const counterSnap = await tx.get(counterRef);
                        if (!counterSnap.exists()) {
                            throw new Error(
                                `מונה סדרת הדגימות (${prefix}) טרם אותחל במערכת. יש לפנות למנהל המערכת לאתחול המונים.`
                            );
                        }
                        const prevNum = Number(counterSnap.data()?.lastNumber ?? 0);
                        observedCounterNum = prevNum;
                        const nextNum = prevNum + 1;
                        const newInternalId = formatSeriesInternalId(prefix, nextNum);

                        // Strip any lab-internal fields from the sampler-facing `samples/{id}` document
                        const cleanBaseSample: Record<string, any> = {
                            ...newSampleData,
                            lab: canonicalLab,
                            collectorEmail: effectiveCollectorEmail,
                            additionalCollectorEmail: rawAdditionalEmail || '',
                            createdByUid: actorUid,
                            createdByEmail: actorEmail,
                            internalId: newInternalId,
                            status: newSampleData.status || SampleStatus.PENDING_LAB_CONFIRMATION,
                            isArchived: false,
                            pesticideHistory: newSampleData.pesticideHistory || [],
                            results: [],
                            resultsRevision: 0,
                        };
                        delete cleanBaseSample.history;
                        delete cleanBaseSample.fieldTrials;
                        delete cleanBaseSample.testServerMeta;
                        delete cleanBaseSample.lastLockToken;
                        delete cleanBaseSample.editSource;
                        delete cleanBaseSample.isolates;

                        // 1. Advance series counter atomically (+1) bound to `docRef.id` & `newInternalId`
                        tx.update(counterRef, {
                            prefix,
                            lastNumber: nextNum,
                            lastSampleId: docRef.id,
                            lastInternalId: newInternalId,
                            updatedAt: serverTimestamp(),
                            updatedByUid: actorUid,
                        });

                        // 2. Create `samples/{sampleId}` (+ protected `sample_lab_internal/{sampleId}`, or single merged write in emergency single-doc mode)
                        const internalPayload = buildSampleLabInternalPayload({
                            sampleId: docRef.id,
                            internalId: newInternalId,
                            lab: canonicalLab,
                            allResults: [],
                            history: [initialEvent],
                            fieldTrials: [],
                            isolates: [],
                            resultsRevision: 0,
                            testServerMeta: {},
                            lastLockToken: null,
                            editSource: null,
                        });
                        syncSampleLabInternalInTx(tx, docRef.id, internalPayload, cleanBaseSample, {
                            isCreate: true,
                        });

                        // 4. Create initial PII-free `public_map_samples/{sampleId}` projection
                        syncPublicMapSampleInTx(tx, docRef.id, cleanBaseSample as Omit<Sample, 'id'>);

                        return { allocatedInternalId: newInternalId, allocatedDocId: docRef.id };
                    });
                    break;
                } catch (txErr: any) {
                    // Firestore evaluates strict `+1` Security Rules before returning ABORTED when another user
                    // concurrently incremented `sample_counters/{prefix}`. Retry ONLY if the counter genuinely advanced!
                    if (
                        attempt < MAX_COUNTER_CONTENTION_ATTEMPTS &&
                        observedCounterNum >= 0 &&
                        (txErr?.code === 'permission-denied' || txErr?.code === 'aborted')
                    ) {
                        const liveCounter = await fetchLiveDoc(counterRef).catch(() => null);
                        const liveNum = liveCounter?.exists() ? Number(liveCounter.data()?.lastNumber ?? -1) : -1;
                        if (liveNum > observedCounterNum) {
                            continue;
                        }
                    }
                    throw txErr;
                }
            }

            if (!allocatedResult) {
                throw new Error('עומס זמני בהקצאת מספר דגימה — נסה שוב.');
            }
            const { allocatedInternalId, allocatedDocId } = allocatedResult;

            await logActivity('CREATE_SAMPLE', {
                sampleId: allocatedDocId,
                internalId: allocatedInternalId,
                pathogen,
                lab: canonicalLab,
            });
            return allocatedInternalId;
        } catch (e) {
            console.error('Error adding document: ', e);
            throw translateWriteError(e);
        }
    };

    const updateStatus = async (id: string, status: SampleStatus) => {
        try {
            const { liveSample, actorLabel } = await verifyLiveSampleWriteAccess(id);
            const canonicalLab = normalizeLabName(liveSample.lab) || liveSample.lab || '';
            const sampleRef = doc(db, 'samples', id);

            const newEvent: SampleEvent = {
                id: `ev-${Date.now()}`,
                timestamp: new Date().toISOString(),
                type: status === SampleStatus.RECEIVED_LAB ? 'LAB_CONFIRMATION' : 'STATUS_CHANGE',
                user: actorLabel || 'צוות מעבדה',
                description: `סטטוס שונה ל: ${status}`,
            };

            const updatedHistory = [...(liveSample.history || []), newEvent];
            const internalPayload = buildSampleLabInternalPayload({
                sampleId: id,
                internalId: liveSample.internalId,
                lab: canonicalLab,
                allResults: liveSample.results || [],
                history: updatedHistory,
                fieldTrials: liveSample.fieldTrials || [],
                isolates: liveSample.isolates || [],
                resultsRevision: liveSample.resultsRevision ?? 0,
                testServerMeta: liveSample.testServerMeta || {},
                lastLockToken: null,
                editSource: 'MANUAL_FORM',
            });

            const batch = writeBatch(db);
            syncSampleLabInternalInBatch(batch, id, internalPayload, { status });
            await batch.commit();

            await logActivity('UPDATE_STATUS', {
                sampleId: id,
                internalId: liveSample.internalId,
                lab: liveSample.lab,
                newStatus: status,
            });
        } catch (e) {
            console.error('Error updating status: ', e);
            throw translateWriteError(e);
        }
    };

    const toggleArchive = async (id: string, isArchived: boolean) => {
        try {
            const { liveSample } = await verifyLiveSampleWriteAccess(id);
            const canonicalLab = normalizeLabName(liveSample.lab) || liveSample.lab || '';
            const sampleRef = doc(db, 'samples', id);
            const batch = writeBatch(db);

            const internalPayload = buildSampleLabInternalPayload({
                sampleId: id,
                internalId: liveSample.internalId,
                lab: canonicalLab,
                allResults: liveSample.results || [],
                history: liveSample.history || [],
                fieldTrials: liveSample.fieldTrials || [],
                isolates: liveSample.isolates || [],
                resultsRevision: liveSample.resultsRevision ?? 0,
                testServerMeta: liveSample.testServerMeta || {},
                lastLockToken: null,
                editSource: 'MANUAL_FORM',
            });
            syncSampleLabInternalInBatch(batch, id, internalPayload, { isArchived });

            syncPublicMapSampleInBatch(batch, id, {
                ...liveSample,
                isArchived,
            });
            await batch.commit();
            await logActivity('TOGGLE_ARCHIVE', {
                sampleId: id,
                internalId: liveSample.internalId,
                lab: liveSample.lab,
                isArchived,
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
            syncSampleLabInternalInBatch(batch, id, null);
            syncPublicMapSampleInBatch(batch, id, null);
            await batch.commit();
            await logActivity('DELETE_SAMPLE', {
                sampleId: id,
                internalId: liveSample.internalId,
                lab: liveSample.lab,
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
                requireSystemAdmin: true,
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
                }`,
            };

            const updatedHistory = [...(liveSample.history || []), reassignEvent];
            const internalPayload = buildSampleLabInternalPayload({
                sampleId,
                internalId: liveSample.internalId,
                lab: normalizedNewLab,
                allResults: liveSample.results || [],
                history: updatedHistory,
                fieldTrials: liveSample.fieldTrials || [],
                isolates: liveSample.isolates || [],
                resultsRevision: liveSample.resultsRevision ?? 0,
                testServerMeta: liveSample.testServerMeta || {},
                lastLockToken: null,
                editSource: 'MANUAL_FORM',
            });

            const batch = writeBatch(db);
            syncSampleLabInternalInBatch(batch, sampleId, internalPayload, {
                lab: normalizedNewLab,
            });
            await batch.commit();

            await logActivity('REASSIGN_SAMPLE_LAB', {
                sampleId,
                internalId: liveSample.internalId,
                previousLab: previousLab || 'ללא שיוך',
                newLab: normalizedNewLab,
                reason: trimmedReason || null,
            });
        } catch (e) {
            console.error('Error reassigning sample lab: ', e);
            throw translateWriteError(e);
        }
    };

    /**
     * Manual Form result saving — atomically coordinated with Matrix edit locks, optimistic concurrency,
     * server timestamps, soft-cancellation history in `sample_lab_internal`, and 1-step rollback batches (`lab_save_batches`).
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
        const { actorLabel, actorUid, actorEmail, isSystemAdmin: actorIsSysAdmin } = preCheck;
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
                const internalRef = doc(db, SAMPLE_LAB_INTERNAL_COLLECTION, sampleId);

                const [sampleSnap, internalSnap, wlSnap] = await Promise.all([
                    tx.get(sampleRef),
                    IS_EMERGENCY_SINGLE_DOC_MODE ? Promise.resolve(null) : tx.get(internalRef),
                    tx.get(doc(db, 'whitelist', actorEmail)),
                ]);

                if (!sampleSnap.exists()) {
                    throw createPermissionError('הדגימה המבוקשת לא נמצאה במערכת.');
                }
                const baseSample = { id: sampleSnap.id, ...sampleSnap.data() } as Sample;
                const internalDoc = internalSnap?.exists()
                    ? (internalSnap.data() as SampleLabInternalDoc & { fullActiveResults?: SensitivityTest[] })
                    : null;
                const liveSample = mergeSampleWithInternalDoc(baseSample, internalDoc);

                const canonicalLab = normalizeLabName(liveSample.lab);
                const labKey = getLabDocKey(canonicalLab);

                if (!wlSnap.exists() || wlSnap.data()?.active === false) {
                    throw createPermissionError('השמירה נחסמה: הרשאת המשתמש הוסרה.');
                }
                const wl = wlSnap.data()!;
                if (
                    wl.role !== 'system_admin' &&
                    (wl.role !== 'lab_admin' || !canonicalLab || !isSameLab(wl.assignedLab, canonicalLab))
                ) {
                    throw createPermissionError(
                        'השמירה נחסמה: הרשאותיך או שיוך המעבדה השתנו בזמן שהמסך היה פתוח.'
                    );
                }

                // Block manual form saves whenever the lab's Matrix is actively locked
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

                if (labKey) {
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
                    description: `בדיקה נוספה: ${test.material} - ${test.dosage} PPM - ${test.category}`,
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
                        description: desc,
                    };
                });

                const cancelledEvents: SampleEvent[] = newlyCancelledTests.map((test) => ({
                    id: `ev-${Date.now()}-can-${test.id}`,
                    timestamp: new Date().toISOString(),
                    type: 'RESULT_CANCELLED',
                    user: actorLabel || 'חוקר מעבדה',
                    description: `בדיקה סומנה כמבוטלת: ${test.material} - ${test.dosage} PPM`,
                }));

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
                            description: `ניסוי צמח שלם נוסף: ${t.treatmentMaterial} (${t.dosage}) - יעילות ${t.efficacyRate}%`,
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
                            description: desc,
                        });
                    });

                    removedTrials.forEach((t) => {
                        fieldTrialEvents.push({
                            id: `ev-${Date.now()}-ft-del-${t.id}`,
                            timestamp: new Date().toISOString(),
                            type: 'RESULT_UPDATED',
                            user: actorLabel || 'חוקר מעבדה',
                            description: `ניסוי צמח שלם נמחק: ${t.treatmentMaterial}`,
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

                const baseSampleUpdates: Record<string, any> = {};
                const nextRevision =
                    deltas.length > 0
                        ? (baseSample.resultsRevision ?? liveSample.resultsRevision ?? 0) + 1
                        : baseSample.resultsRevision ?? liveSample.resultsRevision ?? 0;

                if (deltas.length > 0) {
                    baseSampleUpdates.results = buildSamplerVisibleResults(mergedResults);
                    baseSampleUpdates.resultsRevision = nextRevision;
                }

                if (labStatus && labStatus !== liveSample.labStatus) {
                    baseSampleUpdates.labStatus = labStatus;
                    const statusEvent: SampleEvent = {
                        id: `ev-${Date.now()}-labStatus`,
                        timestamp: new Date().toISOString(),
                        type: 'STATUS_CHANGE',
                        user: actorLabel || 'צוות מעבדה',
                        description: `סטטוס פיזי במעבדה שונה ל: ${labStatus}`,
                    };
                    updatedHistory.push(sanitize(statusEvent));
                }

                if (newStatus && newStatus !== liveSample.status) {
                    baseSampleUpdates.status = newStatus;
                    const statusEvent: SampleEvent = {
                        id: `ev-${Date.now()}-status`,
                        timestamp: new Date().toISOString(),
                        type: newStatus === SampleStatus.RECEIVED_LAB ? 'LAB_CONFIRMATION' : 'STATUS_CHANGE',
                        user: actorLabel || 'צוות מעבדה',
                        description: `סטטוס שונה ל: ${newStatus} (עם הזנת תוצאות)`,
                    };
                    updatedHistory.push(sanitize(statusEvent));
                }

                const internalPayload = buildSampleLabInternalPayload({
                    sampleId,
                    internalId: liveSample.internalId,
                    lab: canonicalLab || liveSample.lab || '',
                    allResults: deltas.length > 0 ? mergedResults : allExistingTests,
                    history: updatedHistory,
                    fieldTrials:
                        sanitizedFieldTrials !== undefined
                            ? sanitizedFieldTrials
                            : liveSample.fieldTrials || [],
                    isolates: liveSample.isolates || [],
                    resultsRevision: nextRevision,
                    testServerMeta: nextServerMeta,
                    lastLockToken: null,
                    editSource: 'MANUAL_FORM',
                });
                syncSampleLabInternalInTx(tx, sampleId, internalPayload, baseSampleUpdates);

                syncPublicMapSampleInTx(tx, sampleId, {
                    ...liveSample,
                    results: deltas.length > 0 ? mergedResults : (liveSample.results || []),
                    labStatus: baseSampleUpdates.labStatus ?? liveSample.labStatus,
                    status: baseSampleUpdates.status ?? liveSample.status,
                });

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
                        isSystemAdmin: actorIsSysAdmin,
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
            const { liveBaseSample, liveSample, actorLabel } = await verifyLiveSampleWriteAccess(id, {
                requireSystemAdmin: true,
            });
            const sampleRef = doc(db, 'samples', id);

            // Strip internal/read-only properties so `updateSample` never writes lab-internal fields onto `samples`!
            const payload: Record<string, any> = { ...data };
            delete payload.id;
            delete payload.internalId;
            delete payload.results;
            delete payload.resultsRevision;
            delete payload.history;
            delete payload.fieldTrials;
            delete payload.testServerMeta;
            delete payload.lastLockToken;
            delete payload.editSource;
            delete payload.isolates;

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
                const oldVal = liveBaseSample[key];
                if (JSON.stringify(newVal) !== JSON.stringify(oldVal)) {
                    changes[key] = newVal;
                }
            });

            let nextHistory = [...(liveSample.history || [])];
            let effectiveLab = normalizeLabName(liveSample.lab) || liveSample.lab || '';

            if (payload.lab !== undefined && payload.lab !== liveSample.lab) {
                const normalizedLab = normalizeLabName(payload.lab);
                if (!normalizedLab) {
                    throw createPermissionError('יש לבחור מעבדה תקינה לשיוך הדגימה.');
                }
                payload.lab = normalizedLab;
                changes.lab = normalizedLab;
                effectiveLab = normalizedLab;

                const reassignEvent: SampleEvent = {
                    id: `ev-${Date.now()}-lab-reassign`,
                    timestamp: new Date().toISOString(),
                    type: 'LAB_REASSIGNED',
                    user: actorLabel || 'מנהל מערכת',
                    description: `תיקון שיוך מעבדה: מ-„${
                        liveSample.lab ? formatLabDisplayName(liveSample.lab) : 'ללא שיוך'
                    }” ל-„${formatLabDisplayName(normalizedLab)}”`,
                };
                nextHistory = [...nextHistory, reassignEvent];
            }

            // Clean up any legacy internal fields if present on `liveBaseSample` during System Admin update (separated mode only)
            if (!IS_EMERGENCY_SINGLE_DOC_MODE) {
                if ('history' in liveBaseSample) payload.history = deleteField();
                if ('fieldTrials' in liveBaseSample) payload.fieldTrials = deleteField();
                if ('testServerMeta' in liveBaseSample) payload.testServerMeta = deleteField();
                if ('lastLockToken' in liveBaseSample) payload.lastLockToken = deleteField();
                if ('editSource' in liveBaseSample) payload.editSource = deleteField();
            }

            const internalPayload = buildSampleLabInternalPayload({
                sampleId: id,
                internalId: liveSample.internalId,
                lab: effectiveLab,
                allResults: liveSample.results || [],
                history: nextHistory,
                fieldTrials: liveSample.fieldTrials || [],
                isolates: liveSample.isolates || [],
                resultsRevision: liveSample.resultsRevision ?? 0,
                testServerMeta: liveSample.testServerMeta || {},
                lastLockToken: null,
                editSource: 'MANUAL_FORM',
            });

            const batch = writeBatch(db);
            syncSampleLabInternalInBatch(batch, id, internalPayload, payload);
            syncPublicMapSampleInBatch(batch, id, {
                ...liveSample,
                ...(data as Partial<Sample>),
                lab: effectiveLab,
            });
            await batch.commit();

            if (changes.lab !== undefined) {
                await logActivity('REASSIGN_SAMPLE_LAB', {
                    sampleId: id,
                    internalId: liveSample.internalId,
                    previousLab: liveSample.lab || 'ללא שיוך',
                    newLab: changes.lab,
                });
            }

            if (Object.keys(changes).length > 0) {
                await logActivity('UPDATE_SAMPLE', {
                    sampleId: id,
                    internalId: liveSample.internalId,
                    updates: changes,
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
                publicMapSamples,
                publicMapResults,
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
                deleteSample,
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
