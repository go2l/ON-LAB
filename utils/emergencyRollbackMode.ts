/**
 * Emergency Single-Document Lab-Scoped Compatibility Mode (`VITE_EMERGENCY_SINGLE_DOC_MODE=true`).
 *
 * Why this exists (instead of reverting to pre-hardening commit `1941f74`):
 * - Pre-hardening commit `1941f74` executed an unfiltered collection-wide query
 *   `query(collection(db, 'samples'), orderBy('date', 'desc'))` for ALL authenticated users,
 *   which fails (`PERMISSION_DENIED`) for `lab_admin` and `sampler` under hardened rules unless
 *   Firestore permissions were weakened back to collection-wide read.
 * - Enabling `VITE_EMERGENCY_SINGLE_DOC_MODE=true` in Render operates directly on merged
 *   single-document `samples` (bypassing `sample_lab_internal`) WHILE executing strictly
 *   lab-scoped queries (`where('lab', 'in', labVariants)`) for `lab_admin` and temporarily
 *   pausing private `samples` queries for `sampler`s — 100% compatible with
 *   `firestore.rules.legacy_hardened_rollback.rules` (`HARDENED_ROLLBACK_V1`) with ZERO
 *   weakening of permissions!
 */
export function resolveEmergencySingleDocMode(rawVal?: unknown): boolean {
  return rawVal === 'true' || rawVal === true;
}

export const IS_EMERGENCY_SINGLE_DOC_MODE: boolean =
  (typeof import.meta !== 'undefined' &&
    Boolean((import.meta as any).env) &&
    resolveEmergencySingleDocMode((import.meta as any).env.VITE_EMERGENCY_SINGLE_DOC_MODE)) ||
  (typeof process !== 'undefined' &&
    Boolean(process.env) &&
    resolveEmergencySingleDocMode(process.env.VITE_EMERGENCY_SINGLE_DOC_MODE));
