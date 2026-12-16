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

export type UserRole = 'sampler' | 'lab_admin' | 'system_admin' | null;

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
    /** True for users allowed into the Lab Monitor route (system_admin or lab_admin) */
    canAccessLabMonitor: boolean;
    /** True for authenticated users allowed to submit field samples and view standard lists */
    isSampler: boolean;
    /** Checks whether the current user is authorized to view/edit a sample in Lab Monitor */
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
    isSampler: false,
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

    useEffect(() => {
        if (IS_LOCAL_TEST_SANDBOX) {
            const syncFromSandbox = () => {
                const s = getSandboxState();
                const cu = s.currentUser;
                if (!cu) {
                    setUser(null);
                    setRole(null);
                    setAssignedLab(null);
                    setFullName(null);
                    setIsOwner(false);
                    setCanAccessLabMatrix(false);
                    setLoading(false);
                    return;
                }
                const emailKey = cu.email.trim().toLowerCase();
                const wl = s.whitelist[emailKey];
                if (!wl) {
                    setUser(null);
                    setRole(null);
                    setAssignedLab(null);
                    setFullName(null);
                    setIsOwner(false);
                    setCanAccessLabMatrix(false);
                    setLoading(false);
                    return;
                }
                const effectiveRole: UserRole = wl.role || 'sampler';
                const effectiveLab: LabIdentifier | null =
                    effectiveRole === 'lab_admin' ? normalizeLabName(wl.assignedLab) : null;
                setUser(cu as unknown as User);
                setRole(effectiveRole);
                setAssignedLab(effectiveLab);
                setFullName(wl.fullName || cu.displayName || null);
                setIsOwner(Boolean(wl.isOwner));
                setCanAccessLabMatrix(Boolean(wl.canAccessMatrix));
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
                setRole(null);
                setAssignedLab(null);
                setFullName(null);
                setIsOwner(false);
                setCanAccessLabMatrix(false);
                setLoading(false);
                return;
            }

            if (!currentUser.email) {
                await signOut(auth);
                setUser(null);
                setRole(null);
                setAssignedLab(null);
                setFullName(null);
                setIsOwner(false);
                setCanAccessLabMatrix(false);
                setLoading(false);
                return;
            }

            const emailKey = currentUser.email.trim().toLowerCase();
            let isFirstSnapshot = true;

            whitelistUnsubscribe = onSnapshot(
                doc(db, 'whitelist', emailKey),
                async (whitelistSnap) => {
                    if (!whitelistSnap.exists()) {
                        if (isFirstSnapshot) {
                            console.warn('User not in whitelist:', emailKey);
                            alert(`הגישה נדחתה: הכתובת ${emailKey} אינה מורשית במערכת. יש לפנות למנהל המערכת.`);
                            await signOut(auth);
                            setUser(null);
                        }
                        // If removed while session is open, revoke role/lab immediately so open screens block saves cleanly
                        setRole(null);
                        setAssignedLab(null);
                        setFullName(null);
                        setIsOwner(false);
                        setCanAccessLabMatrix(false);
                        setLoading(false);
                        isFirstSnapshot = false;
                        return;
                    }

                    setUser(currentUser);

                    const whitelistData = whitelistSnap.data();
                    const effectiveRole: UserRole = (whitelistData.role as UserRole) || 'sampler';
                    const effectiveLab: LabIdentifier | null =
                        effectiveRole === 'lab_admin'
                            ? normalizeLabName(whitelistData.assignedLab)
                            : null;

                    setRole(effectiveRole);
                    setAssignedLab(effectiveLab);
                    setFullName(whitelistData.fullName || null);
                    setIsOwner(whitelistData.isOwner === true);
                    setCanAccessLabMatrix(whitelistData.canAccessMatrix === true);

                    // Sync user metadata profile on initial login or change (non-blocking)
                    try {
                        const userDocRef = doc(db, 'users', currentUser.uid);
                        const userDoc = await getDoc(userDocRef);
                        const storedRole = userDoc.exists() ? userDoc.data().role : undefined;
                        const storedLab = userDoc.exists() ? (userDoc.data().assignedLab ?? null) : undefined;
                        const whitelistLab = whitelistData.assignedLab ?? null;

                        if (!userDoc.exists() || storedRole !== effectiveRole || storedLab !== whitelistLab) {
                            await setDoc(
                                userDocRef,
                                {
                                    email: currentUser.email,
                                    role: effectiveRole,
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
                    setRole(null);
                    setAssignedLab(null);
                    setFullName(null);
                    setIsOwner(false);
                    setCanAccessLabMatrix(false);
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
    const canAccessLabMonitor = isSystemAdmin || isLabManager;
    const isSampler = role === 'sampler' || role === 'lab_admin' || role === 'system_admin';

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
        isSampler,
        canManageSample,
    };

    return (
        <AuthContext.Provider value={value}>
            {!loading && children}
        </AuthContext.Provider>
    );
};
