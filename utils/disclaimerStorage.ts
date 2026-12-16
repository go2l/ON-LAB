import { GuestDisclaimerAcceptance } from '../types';

/**
 * Guest Disclaimer Acceptance Local Storage Manager (Section 8)
 *
 * TECHNICAL & SECURITY NOTE:
 * - Stores ONLY `{ accepted, disclaimerVersion, acceptedAt }` in the browser's LocalStorage.
 * - Collects ZERO personal identifiers (no email, name, IP address, or device fingerprint)
 *   and does NOT create an anonymous Firebase Authentication account or write to Firestore.
 * - A local guest acceptance is strictly a client-side UX acknowledgement for viewing public
 *   information; it is NOT a server-verified audit record, does NOT prove identity, grants NO
 *   additional permissions, and is NEVER used as a substitute for Firebase Authentication or
 *   Firestore-verified acceptance for registered users.
 * - If LocalStorage is blocked/unavailable (e.g. strict browser privacy mode), falls back to
 *   an in-memory acceptance valid solely for the current page visit so the guest is not locked
 *   out, and re-prompts on the next visit.
 */

export const GUEST_DISCLAIMER_STORAGE_KEY = 'on_lab_il_disclaimer_acceptance';

let inMemoryVisitAcceptance: GuestDisclaimerAcceptance | null = null;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

export function readGuestDisclaimerAcceptance(
  customStorage?: StorageLike | null
): GuestDisclaimerAcceptance | null {
  const storage = customStorage !== undefined ? customStorage : getDefaultStorage();

  if (storage) {
    try {
      const raw = storage.getItem(GUEST_DISCLAIMER_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (
          parsed &&
          typeof parsed === 'object' &&
          parsed.accepted === true &&
          typeof parsed.disclaimerVersion === 'string' &&
          parsed.disclaimerVersion.trim().length > 0 &&
          typeof parsed.acceptedAt === 'string'
        ) {
          return {
            accepted: true,
            disclaimerVersion: parsed.disclaimerVersion,
            acceptedAt: parsed.acceptedAt,
          };
        }
      }
    } catch {
      // Fall back to in-memory visit state when LocalStorage throws or contains invalid JSON
    }
  }

  return inMemoryVisitAcceptance;
}

export function hasValidGuestDisclaimerAcceptance(
  activeVersion: string,
  customStorage?: StorageLike | null
): boolean {
  const record = readGuestDisclaimerAcceptance(customStorage);
  if (!record) return false;
  return record.accepted === true && record.disclaimerVersion === activeVersion;
}

export function saveGuestDisclaimerAcceptance(
  version: string,
  customStorage?: StorageLike | null
): { record: GuestDisclaimerAcceptance; persistedToLocalStorage: boolean } {
  const record: GuestDisclaimerAcceptance = {
    accepted: true,
    disclaimerVersion: version,
    acceptedAt: new Date().toISOString(),
  };

  // Always update in-memory fallback for current visit
  inMemoryVisitAcceptance = record;

  const storage = customStorage !== undefined ? customStorage : getDefaultStorage();
  if (storage) {
    try {
      storage.setItem(GUEST_DISCLAIMER_STORAGE_KEY, JSON.stringify(record));
      return { record, persistedToLocalStorage: true };
    } catch {
      // Blocked or quota exceeded — current visit still succeeds via inMemoryVisitAcceptance
      return { record, persistedToLocalStorage: false };
    }
  }

  return { record, persistedToLocalStorage: false };
}

export function clearInMemoryGuestAcceptance(): void {
  inMemoryVisitAcceptance = null;
}
