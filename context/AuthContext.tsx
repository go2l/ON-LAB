import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { onAuthStateChanged, User, signOut } from 'firebase/auth';
import { doc, getDoc, onSnapshot, setDoc } from 'firebase/firestore';
import { auth, db } from '../firebaseConfig';
import { Sample } from '../types';
import { isSameLab, LabIdentifier, normalizeLabName } from '../utils/labs';
import {
    IS_LOCAL_TEST_SANDBOX,
    getSandboxState,
    subscribeSandbox,
} from '../utils/devTestSandbox';
import { IS_EMERGENCY_SINGLE_DOC_MODE } from '../utils/emergencyRollbackMode';

export type UserRole = 'sampler' | 'lab_admin' | 'system_admin' | null;

function parseStrictWhitelistRole(rawRole: unknown): UserRole {
    if (rawRole === 'sampler' || rawRole === 'lab_admin' || rawRole === 'system_admin') {
        return rawRole;
    }
    return null;
}

function isGoogleVerifiedFirebaseUser(currentUser: User): boolean {
    if (!currentUser.email || !currentUser.emailVerified) {
        return false;
    }
    // Verify Google sign-in provider (in Emulator / Production)
    const hasGoogleProvider =
        Array.isArray(currentUser.providerData) &&
        currentUser.providerData.some((p) => p && p.providerId === 'google.com');
    return hasGoogleProvider;
}

interface AuthContextType {
    user: User | null;
    role: UserRole;
    assignedLab: LabIdentifier | null;
    fullName: string | null;
    loading: boolean;
    /** True when the server whitelist record marks this account as a protected system owner */
    isOwner: boolean;
    /** True when the server whitelist record grants access to the Lab Results Matrix */
    canAccessLabMatrix: boolean;
    /** True ONLY for system administrators (all labs + user management) */
    isSystemAdmin: boolean;
    /** Alias kept strictly equal to isSystemAdmin so lab managers never inherit system-wide admin actions */
    isAdmin: boolean;
    /** True for lab managers restricted to a specific assignedLab */
    isLabManager: boolean;
    /** True for users allowed into the Lab Monitor route (system_admin, or lab_admin WITH a valid assignedLab) */
    canAccessLabMonitor: boolean;
    /** True for users allowed into Reports & Maps export route (system_admin, or lab_admin WITH a valid assignedLab) */
    canAccessReports: boolean;
    /** True for authenticated users allowed to submit field samples and view sample lists (sampler, lab_admin, system_admin) */
    isSampler: boolean;
    /** True strictly when the user's role is 'sampler' (field sampler only) */
    isFieldSampler: boolean;
    /** Checks whether a sample was created by or explicitly shared (`additionalCollectorEmail`) with the current user */
    isOwnSample: (
        sample?: Pick<
            Sample,
            'createdByUid' | 'additionalCollectorEmail'
        > | null
    ) => boolean;
    /** Checks whether the current user is allowed to see a sample in SampleList (matches Firestore Rules 1-to-1) */
    canViewSampleInList: (
        sample?: Pick<
            Sample,
            'lab' | 'createdByUid' | 'additionalCollectorEmail'
        > | null
    ) => boolean;
    /** Checks whether the current user is authorized to view/edit a sample in Lab Monitor (strictly assignedLab or system_admin) */
    canManageSample: (sample?: Pick<Sample, 'lab'> | null) => boolean;
}

const AuthContext = createContext<AuthContextType>({
    user: null,
    role: null,
    assignedLab: null,
    fullName: null,
    loading: true,
    isOwner: false,
    canAccessLabMatrix: false,
    isSystemAdmin: false,
    isAdmin: false,
    isLabManager: false,
    canAccessLabMonitor: false,
    canAccessReports: false,
    isSampler: false,
    isFieldSampler: false,
    isOwnSample: () => false,
    canViewSampleInList: () => false,
    canManageSample: () => false,
});

export const useAuth = () => useContext(AuthContext);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [user, setUser] = useState<User | null>(null);
    const [role, setRole] = useState<UserRole>(null);
    const [assignedLab, setAssignedLab] = useState<LabIdentifier | null>(null);
    const [fullName, setFullName] = useState<string | null>(null);
    const [isOwner, setIsOwner] = useState<boolean>(false);
    const [canAccessLabMatrix, setCanAccessLabMatrix] = useState<boolean>(false);
    const [loading, setLoading] = useState(true);

    const resetAuthState = () => {
        setRole(null);
        setAssignedLab(null);
        setFullName(null);
        setIsOwner(false);
        setCanAccessLabMatrix(false);
    };

    useEffect(() => {
        if (IS_LOCAL_TEST_SANDBOX) {
            const syncFromSandbox = () => {
                const s = getSandboxState();
                const cu = s.currentUser;
                if (!cu) {
                    setUser(null);
                    resetAuthState();
                    setLoading(false);
                    return;
                }
                const emailKey = cu.email.trim().toLowerCase();
                const wl = s.whitelist[emailKey] as any;
                const strictRole = wl && wl.active !== false ? parseStrictWhitelistRole(wl.role) : null;
                if (!wl || !strictRole) {
                    setUser(null);
                    resetAuthState();
                    setLoading(false);
                    return;
                }
                const effectiveLab: LabIdentifier | null =
                    strictRole === 'lab_admin' ? normalizeLabName(wl.assignedLab) : null;
                setUser(cu as unknown as User);
                setRole(strictRole);
                setAssignedLab(effectiveLab);
                setFullName(wl.fullName || cu.displayName || null);
                setIsOwner(Boolean(wl.isOwner));
                setCanAccessLabMatrix(
                    Boolean(wl.canAccessMatrix) && (strictRole === 'system_admin' || Boolean(effectiveLab))
                );
                setLoading(false);
            };
            syncFromSandbox();
            return subscribeSandbox(syncFromSandbox);
        }

        let whitelistUnsubscribe: (() => void) | null = null;

        const cleanupWhitelist = () => {
            if (whitelistUnsubscribe) {
                whitelistUnsubscribe();
                whitelistUnsubscribe = null;
            }
        };

        const unsubscribeAuth = onAuthStateChanged(auth, async (currentUser) => {
            cleanupWhitelist();

            if (!currentUser) {
                setUser(null);
                resetAuthState();
                setLoading(false);
                return;
            }

            // Fail-closed: require verified email and Google sign-in provider
            if (!isGoogleVerifiedFirebaseUser(currentUser)) {
                console.warn('Rejected non-Google or unverified auth session:', currentUser.email);
                alert('ההתחברות מותרת באמצעות חשבון Google מאומת בלבד.');
                await signOut(auth);
                setUser(null);
                resetAuthState();
                setLoading(false);
                return;
            }

            const emailKey = currentUser.email!.trim().toLowerCase();
            let isFirstSnapshot = true;

            whitelistUnsubscribe = onSnapshot(
                doc(db, 'whitelist', emailKey),
                async (whitelistSnap) => {
                    const whitelistData = whitelistSnap.exists() ? whitelistSnap.data() : null;
                    const isExplicitlyInactive = Boolean(whitelistData && whitelistData.active === false);
                    const strictRole =
                        whitelistData && !isExplicitlyInactive
                            ? parseStrictWhitelistRole(whitelistData.role)
                            : null;

                    if (!whitelistSnap.exists() || !strictRole) {
                        if (isFirstSnapshot) {
                            console.warn('User not authorized or invalid role in whitelist:', emailKey);
                            alert(
                                !whitelistSnap.exists() || isExplicitlyInactive
                                    ? `הגישה נדחתה: הכתובת ${emailKey} אינה מורשית במערכת. יש לפנות למנהל המערכת.`
                                    : `הגישה נדחתה: הגדרת התפקיד עבור ${emailKey} אינה תקינה. יש לפנות למנהל המערכת.`
                            );
                            await signOut(auth);
                            setUser(null);
                        }
                        // If removed/deactivated while session is open, revoke role/lab immediately so listeners disconnect & open screens block saves
                        resetAuthState();
                        setLoading(false);
                        isFirstSnapshot = false;
                        return;
                    }

                    setUser(currentUser);

                    const effectiveLab: LabIdentifier | null =
                        strictRole === 'lab_admin'
                            ? normalizeLabName(whitelistData!.assignedLab)
                            : null;

                    setRole(strictRole);
                    setAssignedLab(effectiveLab);
                    setFullName(whitelistData!.fullName || null);
                    setIsOwner(whitelistData!.isOwner === true);
                    setCanAccessLabMatrix(
                        whitelistData!.canAccessMatrix === true &&
                            (strictRole === 'system_admin' || Boolean(effectiveLab))
                    );

                    // Sync user metadata profile on initial login or change (non-blocking)
                    try {
                        const userDocRef = doc(db, 'users', currentUser.uid);
                        const userDoc = await getDoc(userDocRef);
                        const storedRole = userDoc.exists() ? userDoc.data().role : undefined;
                        const storedLab = userDoc.exists() ? (userDoc.data().assignedLab ?? null) : undefined;
                        const whitelistLab = whitelistData!.assignedLab ?? null;

                        if (!userDoc.exists() || storedRole !== strictRole || storedLab !== whitelistLab) {
                            await setDoc(
                                userDocRef,
                                {
                                    email: currentUser.email,
                                    role: strictRole,
                                    assignedLab: whitelistLab,
                                    lastLogin: new Date().toISOString(),
                                },
                                { merge: true }
                            );
                        }
                    } catch (syncErr) {
                        console.warn('Non-fatal user profile sync warning:', syncErr);
                    }

                    setLoading(false);
                    isFirstSnapshot = false;
                },
                async (error) => {
                    console.error('Error verifying whitelist:', error);
                    if (isFirstSnapshot) {
                        alert('שגיאת אימות מול השרת. נא לנסות שנית.');
                        await signOut(auth);
                        setUser(null);
                    }
                    resetAuthState();
                    setLoading(false);
                    isFirstSnapshot = false;
                }
            );
        });

        return () => {
            cleanupWhitelist();
            unsubscribeAuth();
        };
    }, []);

    const isSystemAdmin = role === 'system_admin';
    const isLabManager = role === 'lab_admin';
    const hasValidAssignedLab = isLabManager && Boolean(assignedLab);
    // Fail-closed: a lab_admin with missing/invalid assignedLab gets NO lab monitor or lab reports access!
    const canAccessLabMonitor = isSystemAdmin || hasValidAssignedLab;
    const canAccessReports = isSystemAdmin || hasValidAssignedLab;
    const isFieldSampler = role === 'sampler';
    // In Emergency Single-Doc Rollback Mode (`HARDENED_ROLLBACK_V1`), private `samples` access is temporarily
    // restricted strictly to `system_admin` and assigned `lab_admin` so merged internal lab fields never leak to samplers.
    const isSampler = IS_EMERGENCY_SINGLE_DOC_MODE
        ? isSystemAdmin || hasValidAssignedLab
        : role === 'sampler' || role === 'lab_admin' || role === 'system_admin';

    const userEmailLower = user?.email ? user.email.trim().toLowerCase() : '';
    const userUid = user?.uid || '';

    const isOwnSample = useCallback(
        (
            sample?: Pick<
                Sample,
                'createdByUid' | 'additionalCollectorEmail'
            > | null
        ): boolean => {
            if (!sample || !user || !isSampler) return false;
            if (userUid && sample.createdByUid && sample.createdByUid === userUid) {
                return true;
            }
            if (
                userEmailLower &&
                sample.additionalCollectorEmail &&
                sample.additionalCollectorEmail.trim().toLowerCase() === userEmailLower
            ) {
                return true;
            }
            return false;
        },
        [user, isSampler, userUid, userEmailLower]
    );

    const canManageSample = useCallback(
        (sample?: Pick<Sample, 'lab'> | null): boolean => {
            if (!sample) return false;
            if (isSystemAdmin) return true;
            if (isLabManager && assignedLab) {
                return isSameLab(sample.lab, assignedLab);
            }
            return false;
        },
        [isSystemAdmin, isLabManager, assignedLab]
    );

    const canViewSampleInList = useCallback(
        (
            sample?: Pick<
                Sample,
                'lab' | 'createdByUid' | 'additionalCollectorEmail'
            > | null
        ): boolean => {
            if (!sample || !user || !isSampler) return false;
            if (isSystemAdmin) return true;
            if (IS_EMERGENCY_SINGLE_DOC_MODE) {
                return canManageSample(sample);
            }
            if (isLabManager) {
                // Updated Permission Table #6: Lab Manager in SampleList sees:
                // (1) samples sent to their assignedLab, OR (2) samples they created, OR (3) samples shared with them!
                return canManageSample(sample) || isOwnSample(sample);
            }
            if (isFieldSampler) {
                // Updated Permission Table #7: Regular Sampler sees ONLY samples they created OR samples shared with them!
                return isOwnSample(sample);
            }
            return false;
        },
        [user, isSampler, isSystemAdmin, isLabManager, isFieldSampler, canManageSample, isOwnSample]
    );

    const value: AuthContextType = {
        user,
        role,
        assignedLab,
        fullName,
        loading,
        isOwner,
        canAccessLabMatrix,
        isSystemAdmin,
        isAdmin: isSystemAdmin,
        isLabManager,
        canAccessLabMonitor,
        canAccessReports,
        isSampler,
        isFieldSampler,
        isOwnSample,
        canViewSampleInList,
        canManageSample,
    };

    return (
        <AuthContext.Provider value={value}>
            {!loading && children}
        </AuthContext.Provider>
    );
};
