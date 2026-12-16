import {
  Crop,
  CultivationSystem,
  DisclaimerVersionDefinition,
  Pathogen,
  Region,
  RegisteredDisclaimerAcceptance,
  ResistanceCategory,
  Sample,
  SampleStatus,
} from '../types';
import {
  BUILTIN_DISCLAIMER_VERSIONS,
  DEFAULT_ACTIVE_DISCLAIMER_VERSION,
  DISCLAIMER_V1_0,
} from './disclaimerCatalog';
import { clearInMemoryGuestAcceptance } from './disclaimerStorage';
import { LogEntry } from './logging';

/**
 * Isolated Development-Only Test Sandbox (`import.meta.env.DEV && VITE_LOCAL_TEST_SANDBOX === 'true'`).
 *
 * Ensures all UI, E2E, security, and role tests execute in a strictly isolated local environment
 * with ZERO network requests or mutations to production Firebase (`on-lab-76801`).
 * Dead-code-eliminated by Vite during `vite build` (`import.meta.env.DEV === false`).
 */

export const IS_LOCAL_TEST_SANDBOX =
  Boolean(import.meta.env.DEV) && import.meta.env.VITE_LOCAL_TEST_SANDBOX === 'true';

export interface SandboxAuthUser {
  uid: string;
  email: string;
  displayName: string;
}

export interface SandboxWhitelistRecord {
  email: string;
  role: 'sampler' | 'lab_admin' | 'system_admin';
  isOwner?: boolean;
  canAccessMatrix?: boolean;
  assignedLab?: string | null;
  fullName?: string;
  occupation?: string;
  company?: string;
  phone?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface SandboxState {
  currentUser: SandboxAuthUser | null;
  activeDisclaimerVersion: string;
  versions: Record<string, DisclaimerVersionDefinition>;
  acceptances: Record<string, RegisteredDisclaimerAcceptance>;
  whitelist: Record<string, SandboxWhitelistRecord>;
  users: Record<string, { uid: string; email: string; role: string; assignedLab?: string | null }>;
  samples: Sample[];
  logs: LogEntry[];
  forceNextAcceptanceFailure: boolean;
}

const SANDBOX_SESSION_KEY = '__on_lab_dev_sandbox_state_v1__';

function createInitialSandboxState(): SandboxState {
  const v09Historical: DisclaimerVersionDefinition = {
    versionId: 'v0.9',
    version: '0.9',
    title: DISCLAIMER_V1_0.title,
    paragraphs: DISCLAIMER_V1_0.paragraphs,
    fullText: DISCLAIMER_V1_0.fullText,
    createdAt: '2026-06-01T07:00:00.000Z',
    effectiveFrom: '2026-06-01T07:00:00.000Z',
    status: 'historical',
  };

  return {
    currentUser: null,
    activeDisclaimerVersion: DEFAULT_ACTIVE_DISCLAIMER_VERSION,
    versions: {
      '0.9': v09Historical,
      ...BUILTIN_DISCLAIMER_VERSIONS,
    },
    whitelist: {
      'admin.sandbox@example.org': {
        email: 'admin.sandbox@example.org',
        role: 'system_admin',
        isOwner: true,
        canAccessMatrix: true,
        fullName: 'מנהל מערכת (בדיקות)',
        occupation: 'מנהל מערכת ראשי',
        company: 'ON-LAB-IL',
        phone: '050-0000001',
        createdAt: '2026-01-10T08:00:00.000Z',
      },
      'yariv.lab@example.org': {
        email: 'yariv.lab@example.org',
        role: 'lab_admin',
        assignedLab: 'בר אילן - יריב בן נעים',
        fullName: 'ד״ר יריב בן נעים',
        occupation: 'מנהל מעבדה',
        company: 'אוניברסיטת בר-אילן',
        phone: '050-0000002',
        createdAt: '2026-02-15T08:00:00.000Z',
      },
      'nadav.eden@example.org': {
        email: 'nadav.eden@example.org',
        role: 'lab_admin',
        assignedLab: 'תחנת עדן - נדב ניצן',
        fullName: 'ד״ר נדב ניצן',
        occupation: 'מנהל מעבדה',
        company: 'תחנת עדן',
        phone: '050-0000003',
        createdAt: '2026-02-20T08:00:00.000Z',
      },
      'dana.sampler@example.org': {
        email: 'dana.sampler@example.org',
        role: 'sampler',
        fullName: 'דנה כהן',
        occupation: 'מדריכת הגנת הצומח',
        company: 'שה״מ',
        phone: '050-0000004',
        createdAt: '2026-03-05T08:00:00.000Z',
      },
      'new.researcher@example.org': {
        email: 'new.researcher@example.org',
        role: 'sampler',
        fullName: 'רועי לוי',
        occupation: 'אגרונום שטח',
        company: 'מו״פ דרום',
        phone: '050-0000005',
        createdAt: '2026-11-01T08:00:00.000Z',
      },
    },
    users: {
      'uid-sandbox-admin': {
        uid: 'uid-sandbox-admin',
        email: 'admin.sandbox@example.org',
        role: 'system_admin',
      },
      'uid-yariv-lab': {
        uid: 'uid-yariv-lab',
        email: 'yariv.lab@example.org',
        role: 'lab_admin',
        assignedLab: 'בר אילן - יריב בן נעים',
      },
      'uid-nadav-eden': {
        uid: 'uid-nadav-eden',
        email: 'nadav.eden@example.org',
        role: 'lab_admin',
        assignedLab: 'תחנת עדן - נדב ניצן',
      },
      'uid-dana-sampler': {
        uid: 'uid-dana-sampler',
        email: 'dana.sampler@example.org',
        role: 'sampler',
      },
      'uid-new-researcher': {
        uid: 'uid-new-researcher',
        email: 'new.researcher@example.org',
        role: 'sampler',
      },
    },
    acceptances: {
      'uid-sandbox-admin_0.9': {
        acceptanceId: 'uid-sandbox-admin_0.9',
        userId: 'uid-sandbox-admin',
        userEmail: 'admin.sandbox@example.org',
        userName: 'מנהל מערכת (בדיקות)',
        disclaimerVersion: '0.9',
        acceptedAt: '2026-07-01T06:30:00.000Z',
        accepted: true,
        acceptanceSource: 'registered_user',
      },
      'uid-sandbox-admin_1.0': {
        acceptanceId: 'uid-sandbox-admin_1.0',
        userId: 'uid-sandbox-admin',
        userEmail: 'admin.sandbox@example.org',
        userName: 'מנהל מערכת (בדיקות)',
        disclaimerVersion: '1.0',
        acceptedAt: '2026-12-16T07:00:00.000Z',
        accepted: true,
        acceptanceSource: 'registered_user',
      },
      'uid-yariv-lab_1.0': {
        acceptanceId: 'uid-yariv-lab_1.0',
        userId: 'uid-yariv-lab',
        userEmail: 'yariv.lab@example.org',
        userName: 'ד״ר יריב בן נעים',
        disclaimerVersion: '1.0',
        acceptedAt: '2026-12-16T07:15:00.000Z',
        accepted: true,
        acceptanceSource: 'registered_user',
      },
      'uid-dana-sampler_0.9': {
        acceptanceId: 'uid-dana-sampler_0.9',
        userId: 'uid-dana-sampler',
        userEmail: 'dana.sampler@example.org',
        userName: 'דנה כהן',
        disclaimerVersion: '0.9',
        acceptedAt: '2026-08-12T08:20:00.000Z',
        accepted: true,
        acceptanceSource: 'registered_user',
      },
    },
    samples: [
      {
        id: 'sandbox-sample-1',
        internalId: 'B001',
        collectorName: 'דנה כהן',
        collectorPhone: '050-0000004',
        collectorEmail: 'dana.sampler@example.org',
        createdByUid: 'uid-dana-sampler',
        createdByEmail: 'dana.sampler@example.org',
        date: '2026-11-20T08:00:00.000Z',
        region: Region.BESOR,
        crop: Crop.EGGPLANT,
        variety: 'קלאסי',
        cultivationSystem: CultivationSystem.GREENHOUSE,
        pathogen: Pathogen.BOTRYTIS,
        coordinates: { lat: 31.26, lng: 34.46 },
        status: SampleStatus.RESULTS_ENTERED,
        municipality: 'עין הבשור',
        plotName: 'חלקה 4',
        lab: 'בר אילן - יריב בן נעים',
        priority: 'רגיל',
        pesticideHistory: [],
        history: [
          {
            id: 'ev-1',
            timestamp: '2026-11-20T08:00:00.000Z',
            type: 'CREATED',
            user: 'דנה כהן',
            description: 'דגימה נוצרה בשטח',
          },
          {
            id: 'ev-2',
            timestamp: '2026-11-21T09:00:00.000Z',
            type: 'LAB_CONFIRMATION',
            user: 'ד״ר יריב בן נעים',
            description: 'סטטוס שונה ל: התקבל במעבדה',
          },
        ],
        results: [
          {
            id: 't-101',
            material: 'Boscalid',
            dosage: '10',
            unit: 'PPM',
            category: ResistanceCategory.R,
            date: '2026-11-24T10:00:00.000Z',
            user: 'ד״ר יריב בן נעים',
            published: true,
          },
          {
            id: 't-102',
            material: 'Fludioxonil',
            dosage: '1',
            unit: 'PPM',
            category: ResistanceCategory.S,
            date: '2026-11-24T10:00:00.000Z',
            user: 'ד״ר יריב בן נעים',
            published: true,
          },
        ],
        labStatus: 'פעילה',
      },
      {
        id: 'sandbox-sample-2',
        internalId: 'P001',
        collectorName: 'רועי לוי',
        collectorPhone: '050-0000005',
        collectorEmail: 'new.researcher@example.org',
        createdByUid: 'uid-new-researcher',
        createdByEmail: 'new.researcher@example.org',
        date: '2026-12-02T09:30:00.000Z',
        region: Region.ARAVA,
        crop: Crop.PEPPER,
        variety: 'אדום',
        cultivationSystem: CultivationSystem.NET_HOUSE,
        pathogen: Pathogen.PODOSPHAERA,
        coordinates: { lat: 30.65, lng: 35.24 },
        status: SampleStatus.RESULTS_ENTERED,
        municipality: 'חצבה',
        plotName: 'מבנה 12',
        lab: 'תחנת עדן - נדב ניצן',
        priority: 'רגיל',
        pesticideHistory: [],
        history: [
          {
            id: 'ev-3',
            timestamp: '2026-12-02T09:30:00.000Z',
            type: 'CREATED',
            user: 'רועי לוי',
            description: 'דגימה נוצרה בשטח',
          },
        ],
        results: [
          {
            id: 't-201',
            material: 'Cyflufenamid',
            dosage: '5',
            unit: 'PPM',
            category: ResistanceCategory.HS,
            date: '2026-12-05T11:00:00.000Z',
            user: 'ד״ר נדב ניצן',
            published: true,
          },
        ],
        labStatus: 'פעילה',
      },
    ],
    logs: [
      {
        id: 'disclaimer_accept_uid-sandbox-admin_1.0',
        timestamp: '2026-12-16T07:00:00.000Z',
        userId: 'uid-sandbox-admin',
        userName: 'מנהל מערכת (בדיקות)',
        action: 'DISCLAIMER_ACCEPTED',
        details: {
          eventId: 'disclaimer_accept_uid-sandbox-admin_1.0',
          acceptanceId: 'uid-sandbox-admin_1.0',
          userId: 'uid-sandbox-admin',
          userEmail: 'admin.sandbox@example.org',
          userName: 'מנהל מערכת (בדיקות)',
          disclaimerVersion: '1.0',
          source: 'registered_user_modal',
          executionStatus: 'SUCCESS',
        },
      },
    ],
    forceNextAcceptanceFailure: false,
  };
}

let state: SandboxState | null = null;
const listeners = new Set<() => void>();

function loadSandboxState(): SandboxState {
  if (state) return state;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const saved = window.sessionStorage.getItem(SANDBOX_SESSION_KEY);
      if (saved) {
        state = JSON.parse(saved) as SandboxState;
        return state;
      }
    }
  } catch {
    // ignore sessionStorage errors
  }
  state = createInitialSandboxState();
  return state;
}

function persistSandboxState() {
  if (!state) return;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      window.sessionStorage.setItem(SANDBOX_SESSION_KEY, JSON.stringify(state));
    }
  } catch {
    // ignore
  }
  listeners.forEach((cb) => cb());
}

export function getSandboxState(): SandboxState {
  return loadSandboxState();
}

export function subscribeSandbox(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function sandboxLoginAs(email: string | null): void {
  const s = loadSandboxState();
  if (!email) {
    s.currentUser = null;
    persistSandboxState();
    return;
  }
  const cleanEmail = email.trim().toLowerCase();
  const wl = s.whitelist[cleanEmail];
  const existingUserEntry = Object.values(s.users).find(
    (u) => u.email.toLowerCase() === cleanEmail
  );
  const uid = existingUserEntry?.uid || `uid-${cleanEmail.replace(/[^a-z0-9]/g, '-')}`;
  s.currentUser = {
    uid,
    email: cleanEmail,
    displayName: wl?.fullName || cleanEmail.split('@')[0],
  };
  if (wl) {
    s.users[uid] = {
      uid,
      email: cleanEmail,
      role: wl.role,
      assignedLab: wl.assignedLab || null,
    };
  }
  persistSandboxState();
}

export function sandboxPublishNewVersion(
  newVersion: string,
  paragraphs?: readonly string[]
): void {
  const s = loadSandboxState();
  const prevActive = s.versions[s.activeDisclaimerVersion];
  if (prevActive) {
    s.versions[s.activeDisclaimerVersion] = {
      ...prevActive,
      status: 'historical',
    };
  }
  const p = paragraphs || DISCLAIMER_V1_0.paragraphs;
  s.versions[newVersion] = {
    versionId: `v${newVersion}`,
    version: newVersion,
    title: DISCLAIMER_V1_0.title,
    paragraphs: p,
    fullText: p.join('\n\n'),
    createdAt: new Date().toISOString(),
    effectiveFrom: new Date().toISOString(),
    status: 'active',
  };
  s.activeDisclaimerVersion = newVersion;
  persistSandboxState();
}

export function sandboxSetForceNextAcceptanceFailure(fail: boolean): void {
  const s = loadSandboxState();
  s.forceNextAcceptanceFailure = fail;
  persistSandboxState();
}

export function sandboxReset(): void {
  state = createInitialSandboxState();
  persistSandboxState();
}

export function sandboxAddSample(newSample: Omit<Sample, 'id'>): string {
  const s = loadSandboxState();
  const id = `sandbox-sample-${Date.now()}`;
  s.samples.unshift({ id, ...newSample });
  persistSandboxState();
  return id;
}

export function sandboxRecordAcceptance(params: {
  uid: string;
  email: string;
  userName: string;
  displayedVersion: string;
}): {
  status: 'accepted' | 'already_accepted';
  record: RegisteredDisclaimerAcceptance;
} {
  const s = loadSandboxState();
  if (s.forceNextAcceptanceFailure) {
    s.forceNextAcceptanceFailure = false;
    const failEventId = `disclaimer_fail_${Date.now()}`;
    s.logs.unshift({
      id: failEventId,
      timestamp: new Date().toISOString(),
      userId: params.uid,
      userName: params.userName,
      action: 'DISCLAIMER_ACCEPT_FAILED',
      details: {
        eventId: failEventId,
        userId: params.uid,
        userEmail: params.email,
        userName: params.userName,
        disclaimerVersion: params.displayedVersion,
        acceptanceId: null,
        source: 'registered_user_modal',
        executionStatus: 'FAILED',
        reason: 'Simulated network/server failure',
      },
    });
    persistSandboxState();
    throw new Error('שגיאת תקשורת מול השרת בעת שמירת האישור. אנא נסה שנית.');
  }

  if (params.displayedVersion !== s.activeDisclaimerVersion) {
    const err = new Error(
      `גרסת ההבהרה עודכנה לגרסה ${s.activeDisclaimerVersion}. נא לקרוא את הנוסח המעודכן ולאשר מחדש.`
    );
    (err as any).code = 'DISCLAIMER_VERSION_CHANGED';
    (err as any).latestVersion = s.versions[s.activeDisclaimerVersion];
    throw err;
  }

  const acceptanceId = `${params.uid}_${params.displayedVersion}`;
  if (s.acceptances[acceptanceId]) {
    return { status: 'already_accepted', record: s.acceptances[acceptanceId] };
  }

  const nowIso = new Date().toISOString();
  const record: RegisteredDisclaimerAcceptance = {
    acceptanceId,
    userId: params.uid,
    userEmail: params.email,
    userName: params.userName,
    disclaimerVersion: params.displayedVersion,
    acceptedAt: nowIso,
    accepted: true,
    acceptanceSource: 'registered_user',
  };
  s.acceptances[acceptanceId] = record;

  const eventId = `disclaimer_accept_${acceptanceId}`;
  s.logs.unshift({
    id: eventId,
    timestamp: nowIso,
    userId: params.uid,
    userName: params.userName,
    action: 'DISCLAIMER_ACCEPTED',
    details: {
      eventId,
      acceptanceId,
      userId: params.uid,
      userEmail: params.email,
      userName: params.userName,
      disclaimerVersion: params.displayedVersion,
      source: 'registered_user_modal',
      executionStatus: 'SUCCESS',
    },
  });

  persistSandboxState();
  return { status: 'accepted', record };
}

export function applySandboxUrlParams(): void {
  if (!IS_LOCAL_TEST_SANDBOX || typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  let mutated = false;

  if (params.get('__sandbox_reset') === '1') {
    state = createInitialSandboxState();
    clearInMemoryGuestAcceptance();
    try {
      window.localStorage.removeItem('on_lab_il_disclaimer_acceptance');
    } catch {
      // ignore
    }
    mutated = true;
  }

  const loginEmail = params.get('__sandbox_login');
  if (loginEmail !== null) {
    if (loginEmail === '' || loginEmail === 'guest') {
      loadSandboxState().currentUser = null;
    } else {
      const s = loadSandboxState();
      const cleanEmail = loginEmail.trim().toLowerCase();
      const wl = s.whitelist[cleanEmail];
      const existingUserEntry = Object.values(s.users).find(
        (u) => u.email.toLowerCase() === cleanEmail
      );
      const uid =
        existingUserEntry?.uid || `uid-${cleanEmail.replace(/[^a-z0-9]/g, '-')}`;
      s.currentUser = {
        uid,
        email: cleanEmail,
        displayName: wl?.fullName || cleanEmail.split('@')[0],
      };
      if (wl) {
        s.users[uid] = {
          uid,
          email: cleanEmail,
          role: wl.role,
          assignedLab: wl.assignedLab || null,
        };
      }
    }
    mutated = true;
  }

  if (params.get('__sandbox_fail_once') === '1') {
    loadSandboxState().forceNextAcceptanceFailure = true;
    mutated = true;
  }

  const nextVer = params.get('__sandbox_version');
  if (nextVer && nextVer.trim()) {
    const s = loadSandboxState();
    if (s.activeDisclaimerVersion !== nextVer.trim()) {
      const prevActive = s.versions[s.activeDisclaimerVersion];
      if (prevActive) {
        s.versions[s.activeDisclaimerVersion] = { ...prevActive, status: 'historical' };
      }
      s.versions[nextVer.trim()] = {
        versionId: `v${nextVer.trim()}`,
        version: nextVer.trim(),
        title: DISCLAIMER_V1_0.title,
        paragraphs: DISCLAIMER_V1_0.paragraphs,
        fullText: DISCLAIMER_V1_0.fullText,
        createdAt: new Date().toISOString(),
        effectiveFrom: new Date().toISOString(),
        status: 'active',
      };
      s.activeDisclaimerVersion = nextVer.trim();
      mutated = true;
    }
  }

  if (mutated) {
    persistSandboxState();
    // Strip __sandbox_* params cleanly from the address bar so screenshots show clean URLs
    const cleanUrl = new URL(window.location.href);
    ['__sandbox_reset', '__sandbox_login', '__sandbox_fail_once', '__sandbox_version'].forEach(
      (k) => cleanUrl.searchParams.delete(k)
    );
    window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
  }
}

if (IS_LOCAL_TEST_SANDBOX && typeof window !== 'undefined') {
  applySandboxUrlParams();
  (window as any).__DEV_SANDBOX__ = {
    getState: getSandboxState,
    loginAs: sandboxLoginAs,
    publishNewVersion: sandboxPublishNewVersion,
    setForceNextFailure: sandboxSetForceNextAcceptanceFailure,
    reset: sandboxReset,
  };
}
