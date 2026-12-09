import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import {
    collection,
    onSnapshot,
    addDoc,
    updateDoc,
    deleteDoc,
    doc,
    getDoc,
    getDocFromServer,
    query,
    orderBy
} from 'firebase/firestore';
import { auth, db } from '../firebaseConfig';
import { Sample, SampleStatus, SampleEvent, SensitivityTest, FieldTrialTest } from '../types';
import { logActivity } from '../utils/logging';
import {
    LabIdentifier,
    formatLabDisplayName,
    isSameLab,
    normalizeLabName
} from '../utils/labs';

const OWNER_EMAIL = 'ohad126@gmail.com';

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
        fieldTrials?: FieldTrialTest[]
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
    if (err instanceof Error && err.name === 'LabPermissionError') {
        return err;
    }
    if (err?.code === 'permission-denied') {
        const permErr = new Error(
            'השמירה נחסמה על ידי השרת: אין לך הרשאת עריכה עדכנית לדגימה זו (ייתכן שהרשאותיך או שיוך המעבדה השתנו). הנתונים הקיימים לא נפגעו.'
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

export const BioshieldProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
    const [samples, setSamples] = useState<Sample[]>([]);
    const [results, setResults] = useState<Record<string, SensitivityTest[]>>({});
    const [activeView, setActiveView] = useState('landing');
    const [selectedSampleId, setSelectedSampleId] = useState<string | null>(null);

    // Real-time listener for samples
    useEffect(() => {
        const q = query(collection(db, 'samples'), orderBy('date', 'desc'));

        const unsubscribe = onSnapshot(
            q,
            (snapshot) => {
                const fetchedSamples: Sample[] = snapshot.docs.map((d) => ({
                    id: d.id,
                    ...d.data()
                } as Sample));

                setSamples(fetchedSamples);

                const extractedResults: Record<string, SensitivityTest[]> = {};
                fetchedSamples.forEach((s) => {
                    if (s.results) {
                        extractedResults[s.id] = s.results;
                    }
                });
                setResults(extractedResults);
            },
            (error) => {
                console.error('Error fetching samples: ', error);
            }
        );

        return () => unsubscribe();
    }, []);

    const selectSample = (id: string | null) => {
        setSelectedSampleId(id);
    };

    /**
     * Live server-backed authorization check executed before EVERY sample mutation.
     * Verifies BOTH:
     *   1. The user's current role & assignedLab in Firestore `whitelist/{email}`
     *   2. The sample's current `lab` in Firestore `samples/{sampleId}`
     */
    const verifyLiveSampleWriteAccess = async (
        sampleId: string,
        options: { requireSystemAdmin?: boolean } = {}
    ): Promise<{
        liveSample: Sample;
        isSystemAdmin: boolean;
        actorLabel: string;
    }> => {
        const currentUser = auth.currentUser;
        if (!currentUser || !currentUser.email) {
            throw createPermissionError('השמירה נחסמה: אינך מחובר למערכת. יש להתחבר מחדש.');
        }

        const emailKey = currentUser.email.trim().toLowerCase();
        const isOwner = emailKey === OWNER_EMAIL;

        const whitelistSnap = await fetchLiveDoc(doc(db, 'whitelist', emailKey));
        if (!whitelistSnap.exists() && !isOwner) {
            throw createPermissionError(
                'השמירה נחסמה: הרשאת המשתמש שלך הוסרה מהמערכת בזמן שהמסך היה פתוח. הנתונים שכבר נשמרו לא נפגעו.'
            );
        }

        const whitelistData = whitelistSnap.exists() ? (whitelistSnap.data() as Record<string, any>) : {};
        const effectiveRole = isOwner ? 'system_admin' : (whitelistData.role || 'sampler');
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

        return { liveSample, isSystemAdmin: isSysAdmin, actorLabel };
    };

    const addSample = async (
        newSampleData: Omit<Sample, 'id' | 'status' | 'internalId' | 'history'> & { status?: SampleStatus }
    ) => {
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

        const newSample: Omit<Sample, 'id'> = {
            ...newSampleData,
            internalId: newInternalId,
            status: newSampleData.status || SampleStatus.PENDING_LAB_CONFIRMATION,
            isArchived: false,
            history: [initialEvent],
            pesticideHistory: newSampleData.pesticideHistory || [],
            results: []
        };

        try {
            const docRef = await addDoc(collection(db, 'samples'), newSample);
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
                history: updatedHistory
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
            await updateDoc(sampleRef, { isArchived });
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
            await deleteDoc(doc(db, 'samples', id));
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

            // Update ONLY `lab` and `history` so all test results, field trials, notes, status & archive flags remain 100% untouched
            await updateDoc(doc(db, 'samples', sampleId), {
                lab: normalizedNewLab,
                history: updatedHistory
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

    const addResult = async (
        sampleId: string,
        newResults: SensitivityTest[],
        newStatus?: SampleStatus,
        labStatus?: 'פעילה' | 'בשימור' | 'נהרסה' | 'לא רלוונטי',
        fieldTrials?: FieldTrialTest[]
    ) => {
        try {
            const { liveSample, actorLabel } = await verifyLiveSampleWriteAccess(sampleId);

            const sanitize = (obj: any): any => {
                const newObj = { ...obj };
                Object.keys(newObj).forEach((key) => {
                    if (newObj[key] === undefined) {
                        newObj[key] = null;
                    }
                });
                return newObj;
            };

            const oldResults = liveSample.results || [];
            const oldResultsMap = new Map<string, SensitivityTest>(oldResults.map((r) => [r.id, r]));

            const addedTests: SensitivityTest[] = [];
            const updatedTests: SensitivityTest[] = [];

            const sanitizedResults = newResults.map((r) => sanitize(r) as SensitivityTest);

            sanitizedResults.forEach((newTest) => {
                const oldTest = oldResultsMap.get(newTest.id);
                if (!oldTest) {
                    addedTests.push(newTest);
                } else {
                    const hasChanged =
                        oldTest.material !== newTest.material ||
                        oldTest.dosage !== newTest.dosage ||
                        oldTest.category !== newTest.category ||
                        oldTest.notes !== newTest.notes ||
                        oldTest.published !== newTest.published;

                    if (hasChanged) {
                        updatedTests.push(newTest);
                    }
                }
            });

            const addedEvents: SampleEvent[] = addedTests.map((test) => ({
                id: `ev-${Date.now()}-add-${test.id}`,
                timestamp: new Date().toISOString(),
                type: 'RESULT_ADDED',
                user: test.user || actorLabel || 'חוקר מעבדה',
                description: `בדיקה נוספה: ${test.material} - ${test.dosage} PPM - ${test.category}`
            }));

            const updatedEvents: SampleEvent[] = updatedTests.map((test) => {
                const oldTest = oldResultsMap.get(test.id);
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

            const sanitizedEvents = [...addedEvents, ...updatedEvents].map((e) => sanitize(e) as SampleEvent);

            // Field Trials logic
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

            const sanitizedFieldTrialEvents = fieldTrialEvents.map((e) => sanitize(e) as SampleEvent);
            const updatedHistory = [
                ...(liveSample.history || []),
                ...sanitizedEvents,
                ...sanitizedFieldTrialEvents
            ];

            const updates: Record<string, any> = {
                results: sanitizedResults,
                history: updatedHistory
            };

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

            const sampleRef = doc(db, 'samples', sampleId);
            await updateDoc(sampleRef, updates);

            let logAction = 'UPDATE_RESULTS';
            const logDetails: Record<string, any> = {
                sampleId,
                internalId: liveSample.internalId,
                lab: liveSample.lab
            };

            if (addedTests.length > 0 || addedTrialsCount > 0) {
                logAction = 'ADD_RESULTS';
                if (addedTests.length > 0) logDetails.addedLabTests = addedTests.length;
                if (addedTrialsCount > 0) logDetails.addedFieldTrials = addedTrialsCount;
            } else if (updatedTests.length > 0) {
                const oldTest = oldResultsMap.get(updatedTests[0].id);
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

            await logActivity(logAction, logDetails);
        } catch (e) {
            console.error('Error adding results: ', e);
            throw translateWriteError(e);
        }
    };

    const updateSample = async (id: string, data: Partial<Sample>) => {
        try {
            const { liveSample, actorLabel } = await verifyLiveSampleWriteAccess(id, {
                requireSystemAdmin: true
            });
            const sampleRef = doc(db, 'samples', id);

            // Prevent overwriting id; strip undefined keys
            const payload: Record<string, any> = { ...data };
            delete payload.id;

            const changes: Record<string, any> = {};
            (Object.keys(payload) as Array<keyof Sample>).forEach((key) => {
                const newVal = payload[key];
                const oldVal = liveSample[key];
                if (JSON.stringify(newVal) !== JSON.stringify(oldVal)) {
                    changes[key] = newVal;
                }
            });

            // If System Admin changed `lab` via full edit, ensure canonical normalization and append documented history event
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

            await updateDoc(sampleRef, payload);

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
