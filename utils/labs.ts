import { LabDocKey } from '../types';

export const LAB_BAR_ILAN = 'בר אילן - יריב בן נעים' as const;
export const LAB_EDEN = 'תחנת עדן - נדב ניצן' as const;

/**
 * Rollout exposure flag for „מטריצת תוצאות מעבדה”.
 * Currently restricted strictly to `ohad126@gmail.com` per explicit deployment directive.
 */
export const MATRIX_ROLLOUT_ALLOWED_EMAILS = ['ohad126@gmail.com'] as const;

export function isUserExposedToLabMatrix(email?: string | null): boolean {
  if (!email || typeof email !== 'string') return false;
  const clean = email.trim().toLowerCase();
  return (MATRIX_ROLLOUT_ALLOWED_EMAILS as readonly string[]).includes(clean);
}

export function getLabDocKey(lab?: string | null): LabDocKey | null {
  const norm = normalizeLabName(lab);
  if (norm === LAB_BAR_ILAN) return 'bar_ilan';
  if (norm === LAB_EDEN) return 'eden';
  return null;
}

export function getLabFromDocKey(labKey?: string | null): LabIdentifier | null {
  if (labKey === 'bar_ilan') return LAB_BAR_ILAN;
  if (labKey === 'eden') return LAB_EDEN;
  return null;
}

/**
 * Strips invisible Unicode BiDi / zero-width control marks (such as U+202C found in legacy records)
 * for display & column-matching WITHOUT altering stored historical values.
 */
export function stripInvisibleBidiMarks(text?: string | null): string {
  if (!text || typeof text !== 'string') return '';
  return text.replace(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').trim();
}

/**
 * Fixed active-ingredient presets exclusively for Yariv Ben-Naim's lab (Bar-Ilan).
 * Manual entries are stored on the individual test only and never mutate this list.
 */
export const BAR_ILAN_ACTIVE_INGREDIENTS = [
  'Azoxystrobin',
  'Bupirimate',
  'Boscalid + pyraclostrobin',
  'Carbendazim',
  'Metrafenone',
  'Flutianil',
  'Solfur W.P',
  'Polyoxin',
  'Penoconozole',
] as const;

export type BarIlanPresetMaterial = (typeof BAR_ILAN_ACTIVE_INGREDIENTS)[number];

/**
 * Immutable default dosages (in PPM) for Yariv Ben-Naim's lab (Bar-Ilan) preset materials.
 */
export const BAR_ILAN_DEFAULT_DOSAGES_PPM: Readonly<Record<BarIlanPresetMaterial, string>> = Object.freeze({
  Azoxystrobin: '500',
  Bupirimate: '2000',
  'Boscalid + pyraclostrobin': '500',
  Carbendazim: '1000',
  Metrafenone: '670',
  Flutianil: '200',
  'Solfur W.P': '5000',
  Polyoxin: '250',
  Penoconozole: '1000',
});

export function isBarIlanPresetMaterial(material?: string | null): material is BarIlanPresetMaterial {
  if (!material) return false;
  return (BAR_ILAN_ACTIVE_INGREDIENTS as readonly string[]).includes(material.trim());
}

export function getBarIlanDefaultDosage(material?: string | null): string | null {
  if (!material) return null;
  const trimmed = material.trim();
  if (isBarIlanPresetMaterial(trimmed)) {
    return BAR_ILAN_DEFAULT_DOSAGES_PPM[trimmed];
  }
  return null;
}

export const KNOWN_LABS = [LAB_BAR_ILAN, LAB_EDEN] as const;
export type LabIdentifier = (typeof KNOWN_LABS)[number];

export interface LabOption {
  value: LabIdentifier;
  label: string;
}

export const LAB_OPTIONS_LIST: LabOption[] = [
  {
    value: LAB_BAR_ILAN,
    label: 'בר אילן — יריב בן נעים',
  },
  {
    value: LAB_EDEN,
    label: 'תחנת עדן — נדב ניצן',
  },
];

/**
 * Normalizes a lab string (handling hyphen '-', en-dash '–', em-dash '—', and surrounding spaces)
 * into one of the canonical stored LabIdentifier values, WITHOUT guessing unknown or empty values.
 */
export function normalizeLabName(lab?: string | null): LabIdentifier | null {
  if (!lab || typeof lab !== 'string') return null;

  const cleaned = lab
    .trim()
    .replace(/\s*[—–-]\s*/g, ' - ')
    .replace(/\s+/g, ' ');

  if (cleaned === LAB_BAR_ILAN) return LAB_BAR_ILAN;
  if (cleaned === LAB_EDEN) return LAB_EDEN;

  return null;
}

export function isKnownLab(lab?: string | null): boolean {
  return normalizeLabName(lab) !== null;
}

/**
 * Compares two lab strings safely. Returns false if either lab is missing or unrecognized.
 */
export function isSameLab(labA?: string | null, labB?: string | null): boolean {
  const normA = normalizeLabName(labA);
  const normB = normalizeLabName(labB);
  if (!normA || !normB) return false;
  return normA === normB;
}

/**
 * Formats a stored lab value for human-friendly display using an em-dash.
 */
export function formatLabDisplayName(lab?: string | null): string {
  const normalized = normalizeLabName(lab);
  if (normalized === LAB_BAR_ILAN) return 'בר אילן — יריב בן נעים';
  if (normalized === LAB_EDEN) return 'תחנת עדן — נדב ניצן';
  if (!lab || !lab.trim()) return 'ללא שיוך מעבדה';
  return `${lab} (שיוך לא תקין)`;
}

/**
 * Returns valid string variants (ASCII hyphen, em-dash, en-dash) for Firestore 'in' queries
 * so all valid representations of the assigned lab are matched without modifying stored records.
 */
export function getLabQueryVariants(lab?: string | null): string[] {
  const normalized = normalizeLabName(lab);
  if (!normalized) return [];
  return [
    normalized,
    normalized.replace(' - ', ' — '),
    normalized.replace(' - ', ' – '),
  ];
}
