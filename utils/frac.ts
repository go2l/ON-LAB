import * as XLSX from 'xlsx';

/**
 * Central Single Source of Truth for Active Ingredient -> FRAC Group classification.
 * Source: Fungicide Resistance Action Committee (FRAC) Code List 2026.
 *
 * IMPORTANT INVARIANTS:
 * - All FRAC codes are stored strictly as strings (never numeric) to preserve leading zeros
 *   and alphanumeric/composite codes (e.g. "M02", "U13", "7 + 11") and prevent Excel auto-casting.
 * - Unknown active ingredients NEVER receive a guessed or approximate FRAC code (returns null).
 * - Resolves existing/historical spelling variants in-memory without mutating Firestore documents.
 */

export const FRAC_CODE_LIST_YEAR = '2026';
export const FRAC_OFFICIAL_URL = 'https://www.frac.info/';
export const FRAC_SOURCE_NOTE_TEXT =
  'סיווג קבוצות מנגנוני הפעולה מבוסס על FRAC Code List 2026.';

export interface FracIngredientDefinition {
  /** Stable internal identifier for the active ingredient */
  id: string;
  /** Standard display name in English */
  canonicalName: string;
  /** Official FRAC code string (e.g. "11", "7 + 11", "M02", "U13") */
  fracCode: string;
  /** Individual FRAC group codes participating in this ingredient/formulation */
  fracGroups: readonly string[];
  /** Known case-insensitive aliases & historical spelling variants */
  aliases: readonly string[];
}

export const FRAC_INGREDIENTS_CATALOG: readonly FracIngredientDefinition[] = Object.freeze([
  {
    id: 'azoxystrobin',
    canonicalName: 'Azoxystrobin',
    fracCode: '11',
    fracGroups: ['11'],
    aliases: ['azoxystrobin'],
  },
  {
    id: 'bupirimate',
    canonicalName: 'Bupirimate',
    fracCode: '8',
    fracGroups: ['8'],
    aliases: ['bupirimate'],
  },
  {
    id: 'boscalid_pyraclostrobin',
    canonicalName: 'Boscalid + Pyraclostrobin',
    fracCode: '7 + 11',
    fracGroups: ['7', '11'],
    aliases: [
      'boscalid + pyraclostrobin',
      'boscalid+pyraclostrobin',
    ],
  },
  {
    id: 'carbendazim',
    canonicalName: 'Carbendazim',
    fracCode: '1',
    fracGroups: ['1'],
    aliases: ['carbendazim'],
  },
  {
    id: 'metrafenone',
    canonicalName: 'Metrafenone',
    fracCode: '50',
    fracGroups: ['50'],
    aliases: ['metrafenone'],
  },
  {
    id: 'flutianil',
    canonicalName: 'Flutianil',
    fracCode: 'U13',
    fracGroups: ['U13'],
    aliases: ['flutianil'],
  },
  {
    id: 'sulfur_wp',
    canonicalName: 'Sulfur W.P.',
    fracCode: 'M02',
    fracGroups: ['M02'],
    aliases: [
      'sulfur w.p.',
      'sulfur w.p',
      'sulfur wp',
      'sulfur',
      'sulphur w.p.',
      'sulphur w.p',
      'sulphur wp',
      'sulphur',
      'solfur w.p.',
      'solfur w.p',
      'solfur wp',
      'solfur',
    ],
  },
  {
    id: 'polyoxin',
    canonicalName: 'Polyoxin',
    fracCode: '19',
    fracGroups: ['19'],
    aliases: ['polyoxin'],
  },
  {
    id: 'penconazole',
    canonicalName: 'Penconazole',
    fracCode: '3',
    fracGroups: ['3'],
    aliases: [
      'penconazole',
      'penoconazole',
      'penoconozole',
    ],
  },
  // Standalone components of Boscalid + Pyraclostrobin when entered individually:
  {
    id: 'boscalid',
    canonicalName: 'Boscalid',
    fracCode: '7',
    fracGroups: ['7'],
    aliases: ['boscalid'],
  },
  {
    id: 'pyraclostrobin',
    canonicalName: 'Pyraclostrobin',
    fracCode: '11',
    fracGroups: ['11'],
    aliases: ['pyraclostrobin'],
  },
]);

/**
 * Strips invisible Unicode BiDi / zero-width control marks.
 */
function stripBidiControls(raw: string): string {
  return raw.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');
}

/**
 * Normalizes an active ingredient string for deterministic lookup:
 * - Strips invisible BiDi marks
 * - Trims & lowercases
 * - Normalizes spacing around '+'
 * - Normalizes 'w.p' / 'wp' / 'w.p.' suffix formatting
 * - Collapses redundant whitespace
 */
export function normalizeMaterialForLookup(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  let cleaned = stripBidiControls(raw).trim().toLowerCase();
  if (!cleaned) return '';

  // Normalize '+' spacing for mixtures
  cleaned = cleaned.replace(/\s*\+\s*/g, ' + ');
  // Collapse whitespace
  cleaned = cleaned.replace(/\s+/g, ' ');
  // Normalize W.P. variations ("w.p", "w. p.", "wp") -> "w.p."
  cleaned = cleaned.replace(/\bw\.?\s*p\.?(?=$|\s)/g, 'w.p.');

  return cleaned.trim();
}

const BY_ID_MAP = new Map<string, FracIngredientDefinition>();
const BY_NORMALIZED_NAME_MAP = new Map<string, FracIngredientDefinition>();

for (const def of FRAC_INGREDIENTS_CATALOG) {
  BY_ID_MAP.set(def.id.toLowerCase(), def);
  BY_NORMALIZED_NAME_MAP.set(normalizeMaterialForLookup(def.canonicalName), def);
  for (const alias of def.aliases) {
    BY_NORMALIZED_NAME_MAP.set(normalizeMaterialForLookup(alias), def);
  }
}

/**
 * Resolves a single (non-split) active ingredient by ID or normalized name/alias.
 */
export function getFracDefinition(materialOrId?: string | null): FracIngredientDefinition | null {
  if (!materialOrId || typeof materialOrId !== 'string') return null;
  const trimmedId = stripBidiControls(materialOrId).trim().toLowerCase();
  if (!trimmedId) return null;

  const byId = BY_ID_MAP.get(trimmedId);
  if (byId) return byId;

  const norm = normalizeMaterialForLookup(materialOrId);
  return BY_NORMALIZED_NAME_MAP.get(norm) || null;
}

/**
 * Returns a canonical matching key for an active ingredient so historical spelling variants
 * (e.g. "Penoconozole", "Penoconazole", "Solfur W.P", "Boscalid + pyraclostrobin")
 * map to the same canonical key as their standard spelling without modifying stored DB values.
 */
export function getCanonicalMaterialMatchKey(material?: string | null): string {
  const def = getFracDefinition(material);
  if (def) {
    return normalizeMaterialForLookup(def.canonicalName);
  }
  return normalizeMaterialForLookup(material);
}

/**
 * Resolves the official FRAC code string for an active ingredient (by ID, name, alias,
 * or multi-ingredient '+' combination where ALL components are recognized).
 *
 * Returns `null` if the material is empty, unrecognized, or contains any unrecognized component.
 */
export function getFracCode(materialOrId?: string | null): string | null {
  if (!materialOrId || typeof materialOrId !== 'string') return null;

  const direct = getFracDefinition(materialOrId);
  if (direct) {
    return String(direct.fracCode);
  }

  // Support multi-ingredient formulations separated by '+' when every component is known
  const norm = normalizeMaterialForLookup(materialOrId);
  if (norm.includes(' + ')) {
    const parts = norm.split(' + ').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1) {
      const resolvedCodes: string[] = [];
      for (const part of parts) {
        const partDef = BY_ID_MAP.get(part) || BY_NORMALIZED_NAME_MAP.get(part);
        if (!partDef) {
          // Never guess or display partial FRAC codes if any component is unknown
          return null;
        }
        resolvedCodes.push(String(partDef.fracCode));
      }
      return resolvedCodes.join(' + ');
    }
  }

  return null;
}

/**
 * Formats a resolved FRAC code string for badge display, e.g. "FRAC 11", "FRAC 7 + 11", "FRAC M02".
 */
export function formatFracLabel(fracCode: string): string {
  return `FRAC ${String(fracCode).trim()}`;
}

/**
 * Convenience helper returning "FRAC <code/>" for a material, or `null` if unknown.
 */
export function getFracLabelForMaterial(materialOrId?: string | null): string | null {
  const code = getFracCode(materialOrId);
  return code ? formatFracLabel(code) : null;
}

/**
 * Returns all distinct known FRAC code strings defined in the catalog, sorted logically
 * (numeric single groups ascending, composite groups, alphanumeric M/U groups).
 */
export function compareFracCodes(a: string, b: string): number {
  if (a === b) return 0;
  const isCompositeA = a.includes('+');
  const isCompositeB = b.includes('+');
  const numA = !isCompositeA && /^\d+$/.test(a) ? Number(a) : null;
  const numB = !isCompositeB && /^\d+$/.test(b) ? Number(b) : null;

  if (numA !== null && numB !== null) return numA - numB;
  if (numA !== null) return -1;
  if (numB !== null) return 1;
  if (!isCompositeA && isCompositeB) return -1;
  if (isCompositeA && !isCompositeB) return 1;
  return a.localeCompare(b, 'en');
}

export function getAllKnownFracCodes(): string[] {
  const codes = Array.from(new Set(FRAC_INGREDIENTS_CATALOG.map((d) => d.fracCode)));
  return codes.sort(compareFracCodes);
}

/**
 * Enforces Excel Text format (`t: 's'`, `z: '@'`) on every cell belonging to any column
 * header named `FRAC Group` (or custom matching header) in a SheetJS worksheet, preventing
 * Excel from converting codes like "11", "1", "7 + 11", or "M02" into numbers or formulas.
 */
export function enforceExcelTextOnFracColumns(
  ws: XLSX.WorkSheet,
  headerNames: readonly string[] = ['FRAC Group']
): void {
  const ref = ws['!ref'];
  if (!ref) return;

  const targetHeaders = new Set(headerNames.map((h) => h.trim().toLowerCase()));
  const range = XLSX.utils.decode_range(ref);
  const fracColIndices: number[] = [];

  for (let c = range.s.c; c <= range.e.c; c++) {
    const headerAddr = XLSX.utils.encode_cell({ r: range.s.r, c });
    const headerCell = ws[headerAddr];
    const headerVal = headerCell?.v !== undefined ? String(headerCell.v).trim().toLowerCase() : '';
    if (targetHeaders.has(headerVal)) {
      fracColIndices.push(c);
    }
  }

  if (fracColIndices.length === 0) return;

  for (let r = range.s.r + 1; r <= range.e.r; r++) {
    for (const c of fracColIndices) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const existing = ws[addr];
      const strVal =
        existing && existing.v !== undefined && existing.v !== null ? String(existing.v) : '';
      ws[addr] = {
        ...(existing || {}),
        t: 's',
        v: strVal,
        w: strVal,
        z: '@',
      };
    }
  }
}
