import {
  collection,
  doc,
  getDocs,
  Transaction,
  WriteBatch,
  writeBatch,
} from 'firebase/firestore';
import { db } from '../firebaseConfig';
import {
  GeoPoint,
  Pathogen,
  Region,
  ResistanceCategory,
  Sample,
  SampleStatus,
  SensitivityTest,
} from '../types';
import { getActiveSensitivityTests } from './matrixEngine';

/**
 * Sanitized Public Map Projection (`public_map_samples/{sampleId}`).
 *
 * SECURITY INVARIANT:
 * - Contains ONLY non-archived, non-destroyed samples (`!isArchived && labStatus !== 'נהרסה'`).
 * - Strips ALL personal & internal fields:
 *   NO collectorName, collectorPhone, collectorEmail, plotName, municipality, variety,
 *   cultivationSystem, pesticideHistory, notes, lab, history, fieldTrials, isolates,
 *   unpublished/cancelled tests, researcher emails/names, or internal test notes.
 * - Schema keys are strictly enforced by `firestore.rules` (`.keys().hasOnly([...])`).
 */

export const PUBLIC_MAP_SAMPLES_COLLECTION = 'public_map_samples';

export interface PublicMapPublishedTest {
  id: string;
  material: string;
  dosage: string;
  unit: string;
  category: ResistanceCategory;
  date: string;
  published: true;
}

export interface PublicMapSampleDoc {
  internalId: string;
  date: string;
  region: Region;
  crop: string;
  pathogen: Pathogen;
  coordinates: GeoPoint;
  labStatus: 'פעילה' | 'בשימור' | 'לא רלוונטי';
  isArchived: false;
  results: PublicMapPublishedTest[];
}

export function shouldExposeSampleOnPublicMap(
  sample: Pick<Sample, 'isArchived' | 'labStatus'>
): boolean {
  if (sample.isArchived) return false;
  if (sample.labStatus === 'נהרסה') return false;
  return true;
}

export function buildPublicMapSampleDoc(
  sample: Omit<Sample, 'id'> | Sample
): PublicMapSampleDoc | null {
  if (!shouldExposeSampleOnPublicMap(sample)) {
    return null;
  }

  const activeTests = getActiveSensitivityTests(sample.results);
  const publishedResults: PublicMapPublishedTest[] = activeTests
    .filter((t) => t.published === true)
    .map((t) => ({
      id: String(t.id),
      material: String(t.material || ''),
      dosage: String(t.dosage || ''),
      unit: String(t.unit || 'PPM'),
      category: t.category,
      date: String(t.date || sample.date || new Date().toISOString()),
      published: true as const,
    }));

  const rawLabStatus = sample.labStatus;
  const safeLabStatus: 'פעילה' | 'בשימור' | 'לא רלוונטי' =
    rawLabStatus === 'בשימור' || rawLabStatus === 'לא רלוונטי'
      ? rawLabStatus
      : 'פעילה';

  return {
    internalId: String(sample.internalId || ''),
    date: String(sample.date || new Date().toISOString()),
    region: sample.region,
    crop: String(sample.crop || ''),
    pathogen: sample.pathogen,
    coordinates: {
      lat: Number(sample.coordinates?.lat ?? 31.5),
      lng: Number(sample.coordinates?.lng ?? 34.8),
    },
    labStatus: safeLabStatus,
    isArchived: false,
    results: publishedResults,
  };
}

/**
 * Hydrates a `public_map_samples` document into a safe in-memory `Sample` view object
 * for the public Home Page map (`ManagerDashboard`) with empty non-PII placeholders.
 */
export function hydratePublicMapDocToSample(
  id: string,
  data: Record<string, any>
): Sample {
  const safeResults: SensitivityTest[] = Array.isArray(data.results)
    ? data.results
        .filter((t: any) => t && t.published === true)
        .map((t: any) => ({
          id: String(t.id || ''),
          material: String(t.material || ''),
          dosage: String(t.dosage || ''),
          unit: String(t.unit || 'PPM'),
          category: t.category as ResistanceCategory,
          date: String(t.date || ''),
          user: '',
          published: true,
        }))
    : [];

  return {
    id,
    internalId: String(data.internalId || ''),
    collectorName: '',
    collectorPhone: '',
    collectorEmail: '',
    date: String(data.date || ''),
    region: data.region as Region,
    crop: String(data.crop || ''),
    variety: '',
    cultivationSystem: '',
    pathogen: data.pathogen as Pathogen,
    coordinates: {
      lat: Number(data.coordinates?.lat ?? 31.5),
      lng: Number(data.coordinates?.lng ?? 34.8),
    },
    status:
      safeResults.length > 0
        ? SampleStatus.RESULTS_ENTERED
        : SampleStatus.IN_TESTING,
    isArchived: false,
    labStatus:
      data.labStatus === 'בשימור' || data.labStatus === 'לא רלוונטי'
        ? data.labStatus
        : 'פעילה',
    pesticideHistory: [],
    history: [],
    results: safeResults,
  };
}

export function syncPublicMapSampleInBatch(
  batch: WriteBatch,
  sampleId: string,
  sample: Omit<Sample, 'id'> | Sample | null
): void {
  const pubRef = doc(db, PUBLIC_MAP_SAMPLES_COLLECTION, sampleId);
  if (!sample) {
    batch.delete(pubRef);
    return;
  }
  const pubDoc = buildPublicMapSampleDoc(sample);
  if (pubDoc) {
    batch.set(pubRef, pubDoc);
  } else {
    batch.delete(pubRef);
  }
}

export function syncPublicMapSampleInTx(
  tx: Transaction,
  sampleId: string,
  sample: Omit<Sample, 'id'> | Sample | null
): void {
  const pubRef = doc(db, PUBLIC_MAP_SAMPLES_COLLECTION, sampleId);
  if (!sample) {
    tx.delete(pubRef);
    return;
  }
  const pubDoc = buildPublicMapSampleDoc(sample);
  if (pubDoc) {
    tx.set(pubRef, pubDoc);
  } else {
    tx.delete(pubRef);
  }
}

function canonicalizeForCompare(val: any): any {
  if (Array.isArray(val)) {
    return val.map(canonicalizeForCompare);
  }
  if (val && typeof val === 'object') {
    const sorted: Record<string, any> = {};
    for (const key of Object.keys(val).sort()) {
      sorted[key] = canonicalizeForCompare(val[key]);
    }
    return sorted;
  }
  return val;
}

function isSamePublicMapDoc(a: Record<string, any>, b: PublicMapSampleDoc): boolean {
  return (
    JSON.stringify(canonicalizeForCompare(a)) ===
    JSON.stringify(canonicalizeForCompare(b))
  );
}

/**
 * Idempotent reconciliation helper (executed by System Admin session if any diff exists)
 * ensuring `public_map_samples` mirrors active `samples` 1-to-1 with zero stale records.
 */
export async function reconcilePublicMapSamples(samples: Sample[]): Promise<void> {
  const existingPubSnap = await getDocs(collection(db, PUBLIC_MAP_SAMPLES_COLLECTION));
  const existingPubMap = new Map<string, Record<string, any>>();
  existingPubSnap.forEach((d) => existingPubMap.set(d.id, d.data()));

  const ops: Array<{ type: 'set'; id: string; data: PublicMapSampleDoc } | { type: 'delete'; id: string }> = [];
  const expectedIds = new Set<string>();

  for (const s of samples) {
    const expectedDoc = buildPublicMapSampleDoc(s);
    if (!expectedDoc) {
      if (existingPubMap.has(s.id)) {
        ops.push({ type: 'delete', id: s.id });
      }
      continue;
    }

    expectedIds.add(s.id);
    const currentPub = existingPubMap.get(s.id);
    if (!currentPub || !isSamePublicMapDoc(currentPub, expectedDoc)) {
      ops.push({ type: 'set', id: s.id, data: expectedDoc });
    }
  }

  for (const pubId of existingPubMap.keys()) {
    if (!expectedIds.has(pubId)) {
      ops.push({ type: 'delete', id: pubId });
    }
  }

  const CHUNK_SIZE = 200;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const chunk = ops.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);
    for (const op of chunk) {
      const ref = doc(db, PUBLIC_MAP_SAMPLES_COLLECTION, op.id);
      if (op.type === 'set') {
        batch.set(ref, op.data);
      } else {
        batch.delete(ref);
      }
    }
    await batch.commit();
  }
}
