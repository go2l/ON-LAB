import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { signOut } from 'firebase/auth';
import { auth } from '../firebaseConfig';
import { DisclaimerVersionDefinition } from '../types';
import { useAuth } from './AuthContext';
import { getBuiltInActiveDisclaimer } from '../utils/disclaimerCatalog';
import {
  hasValidGuestDisclaimerAcceptance,
  saveGuestDisclaimerAcceptance,
} from '../utils/disclaimerStorage';
import {
  DisclaimerVersionChangedError,
  acceptDisclaimerForRegisteredUser,
  fetchActiveDisclaimerVersion,
  fetchRegisteredUserAcceptance,
} from '../utils/disclaimerService';
import {
  IS_LOCAL_TEST_SANDBOX,
  sandboxLoginAs,
  subscribeSandbox,
} from '../utils/devTestSandbox';

interface DisclaimerContextType {
  activeDisclaimer: DisclaimerVersionDefinition;
  /** True while verifying registered user's Firestore acceptance or resolving auth state */
  isCheckingAcceptance: boolean;
  /** True only when the current visitor (guest or registered user) has validly approved the active version */
  hasAcceptedCurrentVersion: boolean;
  /** True when the mandatory first-entry / new-version gate modal must block the UI */
  requiresMandatoryAcceptance: boolean;
  /** True when a user clicked a link (Home card, Footer, Lab screen, Admin history) to read the full text */
  isViewModalOpen: boolean;
  /** True whenever either mandatory or read-only modal is displayed (used to lock background scroll) */
  isAnyDisclaimerModalOpen: boolean;
  /** Disclaimer version currently shown inside the modal (active version or historical version preview) */
  modalDisclaimer: DisclaimerVersionDefinition;
  /** Non-null notice when version changed while modal was open */
  versionUpdateNotice: string | null;
  /** Opens the shared modal in regular read-only view mode */
  openDisclaimerModal: (versionOverride?: DisclaimerVersionDefinition) => void;
  /** Closes the shared modal ONLY when in regular view mode (never bypasses mandatory gate) */
  closeDisclaimerModal: () => void;
  /** Submits acceptance for the displayed version (LocalStorage/memory for guest; atomic Firestore tx for registered user) */
  acceptDisplayedDisclaimer: (displayedVersion: string) => Promise<void>;
  /** Allows a logged-in user who declines to accept to sign out cleanly */
  declineAndLogout: () => Promise<void>;
}

const DisclaimerContext = createContext<DisclaimerContextType | undefined>(undefined);

export const useDisclaimer = (): DisclaimerContextType => {
  const ctx = useContext(DisclaimerContext);
  if (!ctx) {
    throw new Error('useDisclaimer must be used within a DisclaimerProvider');
  }
  return ctx;
};

export const DisclaimerProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, fullName, loading: authLoading } = useAuth();

  const [activeDisclaimer, setActiveDisclaimer] = useState<DisclaimerVersionDefinition>(() =>
    getBuiltInActiveDisclaimer()
  );
  const [isVersionResolved, setIsVersionResolved] = useState<boolean>(false);
  const [isCheckingRegistered, setIsCheckingRegistered] = useState<boolean>(false);
  const [registeredAcceptedVersion, setRegisteredAcceptedVersion] = useState<{
    uid: string;
    version: string;
  } | null>(null);
  const [guestAcceptedVersion, setGuestAcceptedVersion] = useState<string | null>(() => {
    const builtIn = getBuiltInActiveDisclaimer();
    return hasValidGuestDisclaimerAcceptance(builtIn.version) ? builtIn.version : null;
  });

  const [isViewModalOpen, setIsViewModalOpen] = useState<boolean>(false);
  const [viewedVersionOverride, setViewedVersionOverride] =
    useState<DisclaimerVersionDefinition | null>(null);
  const [versionUpdateNotice, setVersionUpdateNotice] = useState<string | null>(null);

  const checkRequestIdRef = useRef(0);

  // 1. Check active disclaimer version once at visit start (and on sandbox version change in dev tests)
  useEffect(() => {
    let cancelled = false;

    const loadVersion = async () => {
      const resolved = await fetchActiveDisclaimerVersion();
      if (cancelled) return;
      setActiveDisclaimer(resolved);
      setGuestAcceptedVersion(
        hasValidGuestDisclaimerAcceptance(resolved.version) ? resolved.version : null
      );
      setIsVersionResolved(true);
    };

    loadVersion();

    if (IS_LOCAL_TEST_SANDBOX) {
      const unsub = subscribeSandbox(() => {
        loadVersion();
      });
      return () => {
        cancelled = true;
        unsub();
      };
    }

    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Evaluate acceptance state whenever auth user or active disclaimer version changes.
  //    CRITICAL (Sections 9, 10, 12, 19):
  //    - For registered users: NEVER trust LocalStorage; verify Firestore once per session/user/version.
  //    - Hold `isCheckingRegistered = true` until verification resolves to prevent any flash of protected UI.
  //    - For guests: verify LocalStorage / in-memory visit fallback with zero extra Firestore reads.
  useEffect(() => {
    if (authLoading) {
      return;
    }

    if (!user) {
      // Guest visitor
      setRegisteredAcceptedVersion(null);
      setIsCheckingRegistered(false);
      setGuestAcceptedVersion(
        hasValidGuestDisclaimerAcceptance(activeDisclaimer.version)
          ? activeDisclaimer.version
          : null
      );
      return;
    }

    // Registered user: check if already verified in memory for this exact (uid, activeDisclaimer.version)
    if (
      registeredAcceptedVersion &&
      registeredAcceptedVersion.uid === user.uid &&
      registeredAcceptedVersion.version === activeDisclaimer.version
    ) {
      setIsCheckingRegistered(false);
      return;
    }

    const reqId = ++checkRequestIdRef.current;
    setIsCheckingRegistered(true);

    (async () => {
      try {
        // Also ensure we have the freshest active version on login
        const latestDisclaimer = await fetchActiveDisclaimerVersion();
        if (reqId !== checkRequestIdRef.current) return;

        if (latestDisclaimer.version !== activeDisclaimer.version) {
          setActiveDisclaimer(latestDisclaimer);
        }

        const record = await fetchRegisteredUserAcceptance(
          user.uid,
          latestDisclaimer.version
        );
        if (reqId !== checkRequestIdRef.current) return;

        if (record && record.accepted === true) {
          setRegisteredAcceptedVersion({
            uid: user.uid,
            version: latestDisclaimer.version,
          });
          // Sync local browser state after verified Firebase record so subsequent logout does not re-prompt needlessly (Section 10)
          saveGuestDisclaimerAcceptance(latestDisclaimer.version);
          setGuestAcceptedVersion(latestDisclaimer.version);
        } else {
          setRegisteredAcceptedVersion(null);
        }
      } catch (err) {
        console.error('[Disclaimer] Error checking registered user acceptance:', err);
        if (reqId === checkRequestIdRef.current) {
          // Fail-closed on error: never grant protected access without verified acceptance
          setRegisteredAcceptedVersion(null);
        }
      } finally {
        if (reqId === checkRequestIdRef.current) {
          setIsCheckingRegistered(false);
        }
      }
    })();
  }, [authLoading, user?.uid, activeDisclaimer.version]);

  const isCheckingAcceptance = useMemo(() => {
    if (authLoading) return true;
    if (user) {
      if (isCheckingRegistered) return true;
      // If user just became non-null on this render before useEffect fired, stay in checking state (zero flash!)
      if (
        !isVersionResolved &&
        (!registeredAcceptedVersion || registeredAcceptedVersion.uid !== user.uid)
      ) {
        return true;
      }
      return false;
    }
    return false;
  }, [
    authLoading,
    user,
    isCheckingRegistered,
    isVersionResolved,
    registeredAcceptedVersion,
  ]);

  // Synchronous safeguard for the exact render frame where `user` transitions from null -> User
  const [verifiedUidSnapshot, setVerifiedUidSnapshot] = useState<string | null>(null);
  useEffect(() => {
    if (!authLoading && !isCheckingRegistered) {
      setVerifiedUidSnapshot(user ? user.uid : '__guest__');
    }
  }, [authLoading, isCheckingRegistered, user]);

  const effectiveIsChecking =
    isCheckingAcceptance ||
    (Boolean(user) && verifiedUidSnapshot !== user?.uid &&
      !(
        registeredAcceptedVersion &&
        registeredAcceptedVersion.uid === user?.uid &&
        registeredAcceptedVersion.version === activeDisclaimer.version
      ));

  const hasAcceptedCurrentVersion = useMemo(() => {
    if (effectiveIsChecking) return false;
    if (user) {
      return (
        registeredAcceptedVersion !== null &&
        registeredAcceptedVersion.uid === user.uid &&
        registeredAcceptedVersion.version === activeDisclaimer.version
      );
    }
    return guestAcceptedVersion === activeDisclaimer.version;
  }, [
    effectiveIsChecking,
    user,
    registeredAcceptedVersion,
    guestAcceptedVersion,
    activeDisclaimer.version,
  ]);

  const requiresMandatoryAcceptance = !effectiveIsChecking && !hasAcceptedCurrentVersion;

  const openDisclaimerModal = useCallback(
    (versionOverride?: DisclaimerVersionDefinition) => {
      setViewedVersionOverride(versionOverride || null);
      setIsViewModalOpen(true);
    },
    []
  );

  const closeDisclaimerModal = useCallback(() => {
    if (requiresMandatoryAcceptance) {
      // Mandatory gate cannot be closed without accepting
      return;
    }
    setIsViewModalOpen(false);
    setViewedVersionOverride(null);
  }, [requiresMandatoryAcceptance]);

  const acceptDisplayedDisclaimer = useCallback(
    async (displayedVersion: string) => {
      setVersionUpdateNotice(null);

      if (!user) {
        // Guest acceptance: verify version hasn't changed at confirmation moment
        const latest = await fetchActiveDisclaimerVersion();
        if (latest.version !== displayedVersion) {
          setActiveDisclaimer(latest);
          setVersionUpdateNotice(
            `פורסמה גרסה עדכנית של ההבהרה (${latest.version}). נא לקרוא את הנוסח המעודכן ולאשר מחדש.`
          );
          throw new DisclaimerVersionChangedError(latest);
        }

        saveGuestDisclaimerAcceptance(displayedVersion);
        setGuestAcceptedVersion(displayedVersion);
        return;
      }

      // Registered user acceptance: atomic Firestore write + activity log
      try {
        await acceptDisclaimerForRegisteredUser({
          user,
          whitelistFullName: fullName,
          displayedVersion,
        });

        // Mark accepted ONLY after Firestore transaction succeeded!
        setRegisteredAcceptedVersion({
          uid: user.uid,
          version: displayedVersion,
        });
        setVerifiedUidSnapshot(user.uid);

        // Also update LocalStorage for current version so subsequent logout doesn't needlessly re-prompt (Section 10)
        saveGuestDisclaimerAcceptance(displayedVersion);
        setGuestAcceptedVersion(displayedVersion);
      } catch (err: any) {
        if (err instanceof DisclaimerVersionChangedError) {
          setActiveDisclaimer(err.latestDisclaimer);
          setVersionUpdateNotice(err.message);
        }
        throw err;
      }
    },
    [user, fullName]
  );

  const declineAndLogout = useCallback(async () => {
    if (IS_LOCAL_TEST_SANDBOX) {
      sandboxLoginAs(null);
      return;
    }
    await signOut(auth);
  }, []);

  const modalDisclaimer = useMemo(() => {
    if (requiresMandatoryAcceptance) {
      return activeDisclaimer;
    }
    return viewedVersionOverride || activeDisclaimer;
  }, [requiresMandatoryAcceptance, viewedVersionOverride, activeDisclaimer]);

  const isAnyDisclaimerModalOpen = requiresMandatoryAcceptance || isViewModalOpen;

  const value = useMemo<DisclaimerContextType>(
    () => ({
      activeDisclaimer,
      isCheckingAcceptance: effectiveIsChecking,
      hasAcceptedCurrentVersion,
      requiresMandatoryAcceptance,
      isViewModalOpen,
      isAnyDisclaimerModalOpen,
      modalDisclaimer,
      versionUpdateNotice,
      openDisclaimerModal,
      closeDisclaimerModal,
      acceptDisplayedDisclaimer,
      declineAndLogout,
    }),
    [
      activeDisclaimer,
      effectiveIsChecking,
      hasAcceptedCurrentVersion,
      requiresMandatoryAcceptance,
      isViewModalOpen,
      isAnyDisclaimerModalOpen,
      modalDisclaimer,
      versionUpdateNotice,
      openDisclaimerModal,
      closeDisclaimerModal,
      acceptDisplayedDisclaimer,
      declineAndLogout,
    ]
  );

  return (
    <DisclaimerContext.Provider value={value}>
      {children}
    </DisclaimerContext.Provider>
  );
};
