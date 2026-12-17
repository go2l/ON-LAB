import assert from 'node:assert/strict';

// Pure deterministic unit test for Frontend multi-listener deduplication & lab-internal isolation
// Mirrors `mergeScopedSampleBuckets` & `mergeSampleWithInternalDoc` 1-to-1.

function mergeSampleWithInternalDoc(baseSample, internalDoc) {
  if (!internalDoc) return baseSample;

  const baseActive = (baseSample.results || []).filter((t) => !t.isCancelled);
  const fullActiveMap = new Map(
    (internalDoc.fullActiveResults || []).map((t) => [t.id, t])
  );
  const enrichedActive = baseActive.map((bt) => {
    const rich = fullActiveMap.get(bt.id);
    return rich ? { ...bt, ...rich } : bt;
  });

  const seenIds = new Set(enrichedActive.map((t) => t.id));
  const cancelledList = (internalDoc.cancelledResults || []).filter((ct) => {
    if (!ct || seenIds.has(ct.id)) return false;
    seenIds.add(ct.id);
    return true;
  });

  return {
    ...baseSample,
    results: [...enrichedActive, ...cancelledList],
    history: internalDoc.history || [],
    fieldTrials: internalDoc.fieldTrials || [],
    isolates: internalDoc.isolates || [],
    resultsRevision: internalDoc.resultsRevision ?? baseSample.resultsRevision ?? 0,
    testServerMeta: internalDoc.testServerMeta || {},
    lastLockToken: internalDoc.lastLockToken ?? null,
    editSource: internalDoc.editSource ?? null,
  };
}

function mergeScopedSampleBuckets(buckets, internalById, canReadInternalForSample) {
  const mergedMap = new Map();
  for (const bucket of buckets.values()) {
    for (const [id, s] of bucket.entries()) {
      mergedMap.set(id, s);
    }
  }
  const list = [];
  for (const [id, baseSample] of mergedMap.entries()) {
    const internalDoc = canReadInternalForSample(baseSample) ? internalById.get(id) : null;
    list.push(mergeSampleWithInternalDoc(baseSample, internalDoc));
  }
  list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return list;
}

console.log('=== RUNNING FRONTEND MULTI-LISTENER DEDUPLICATION & ISOLATION TESTS ===');

const sampleInOwnLabAndCreatedAndShared = {
  id: 'doc-1',
  internalId: 'P002',
  date: '2026-12-10T00:00:00.000Z',
  lab: 'בר אילן - יריב בן נעים',
  createdByUid: 'uid-barilan',
  additionalCollectorEmail: 'barilan.mgr@gmail.com',
  results: [{ id: 't1', material: 'Azoxystrobin', dosage: '500', category: 'S (רגיש)', user: '' }],
};

const sampleCreatedByMgrInOtherLab = {
  id: 'doc-2',
  internalId: 'B008',
  date: '2026-12-12T00:00:00.000Z',
  lab: 'תחנת עדן - נדב ניצן',
  createdByUid: 'uid-barilan',
  additionalCollectorEmail: '',
  results: [{ id: 't2', material: 'Boscalid', dosage: '100', category: 'R (עמיד)', user: '' }],
};

const buckets = new Map([
  ['assigned_lab', new Map([['doc-1', sampleInOwnLabAndCreatedAndShared]])],
  [
    'created_by_me',
    new Map([
      ['doc-1', sampleInOwnLabAndCreatedAndShared],
      ['doc-2', sampleCreatedByMgrInOtherLab],
    ]),
  ],
  ['shared_with_me', new Map([['doc-1', sampleInOwnLabAndCreatedAndShared]])],
]);

const internalById = new Map([
  [
    'doc-1',
    {
      sampleId: 'doc-1',
      internalId: 'P002',
      lab: 'בר אילן - יריב בן נעים',
      history: [{ id: 'ev-1', type: 'CREATED', description: 'נוצרה' }],
      fieldTrials: [{ id: 'ft-1', conclusion: 'רגיש בשטח' }],
      cancelledResults: [{ id: 'tc-1', material: 'Old', isCancelled: true }],
      fullActiveResults: [
        { id: 't1', material: 'Azoxystrobin', dosage: '500', category: 'S (רגיש)', user: 'חוקר בר אילן' },
      ],
      isolates: [],
      resultsRevision: 2,
      testServerMeta: {},
      lastLockToken: 'lck-bi',
      editSource: 'MATRIX',
    },
  ],
  [
    'doc-2',
    {
      sampleId: 'doc-2',
      internalId: 'B008',
      lab: 'תחנת עדן - נדב ניצן',
      history: [{ id: 'ev-secret', type: 'NOTE_ADDED', description: 'סודי למעבדת עדן' }],
      fieldTrials: [{ id: 'ft-secret', conclusion: 'עמיד בשטח' }],
      cancelledResults: [],
      fullActiveResults: [],
      isolates: [],
      resultsRevision: 1,
      testServerMeta: {},
      lastLockToken: 'lck-eden',
      editSource: 'MANUAL_FORM',
    },
  ],
]);

// 1. Overlapping document across 3 listeners appears EXACTLY ONCE!
const merged = mergeScopedSampleBuckets(
  buckets,
  internalById,
  (s) => s.lab === 'בר אילן - יריב בן נעים'
);
assert.equal(merged.length, 2, 'Overlapping sample across 3 listeners must appear exactly once');
assert.deepEqual(
  merged.map((s) => s.id),
  ['doc-2', 'doc-1'],
  'Sorted descending by date'
);

// 2. Own-lab sample gets enriched internal fields; cross-lab sample DOES NOT get other lab internal fields!
const ownLabMerged = merged.find((s) => s.id === 'doc-1');
const otherLabMerged = merged.find((s) => s.id === 'doc-2');
assert.equal(ownLabMerged.fieldTrials.length, 1);
assert.equal(ownLabMerged.results.length, 2); // 1 active + 1 cancelled
assert.equal(otherLabMerged.fieldTrials, undefined);
assert.equal(otherLabMerged.lastLockToken, undefined);

// 3. Removing sample from `shared_with_me` while still in `assigned_lab` & `created_by_me` keeps it once;
//    removing from ALL buckets removes it immediately!
buckets.set('shared_with_me', new Map());
const afterUnshare = mergeScopedSampleBuckets(
  buckets,
  internalById,
  (s) => s.lab === 'בר אילן - יריב בן נעים'
);
assert.equal(afterUnshare.some((s) => s.id === 'doc-1'), true);

buckets.get('created_by_me').delete('doc-2');
const afterRemoveCrossLab = mergeScopedSampleBuckets(
  buckets,
  internalById,
  (s) => s.lab === 'בר אילן - יריב בן נעים'
);
assert.equal(afterRemoveCrossLab.length, 1);
assert.equal(afterRemoveCrossLab[0].id, 'doc-1');

// 4. `VITE_EMERGENCY_SINGLE_DOC_MODE=true` query planner & single-write adapter verification
function planPrivateListeners({ emergencySingleDocMode, role, assignedLab, userUid, userEmail }) {
  if (emergencySingleDocMode) {
    if (role === 'system_admin') return { sampleBuckets: ['admin_all'], internalListener: false };
    if (role === 'lab_admin' && assignedLab) return { sampleBuckets: ['assigned_lab'], internalListener: false };
    return { sampleBuckets: [], internalListener: false };
  }
  if (role === 'system_admin') return { sampleBuckets: ['admin_all'], internalListener: true };
  const sampleBuckets = [];
  if (userUid) sampleBuckets.push('created_by_me');
  if (userEmail) sampleBuckets.push('shared_with_me');
  if (role === 'lab_admin' && assignedLab) sampleBuckets.push('assigned_lab');
  return { sampleBuckets, internalListener: Boolean(role === 'lab_admin' && assignedLab) };
}

assert.deepEqual(
  planPrivateListeners({
    emergencySingleDocMode: true,
    role: 'lab_admin',
    assignedLab: 'בר אילן - יריב בן נעים',
    userUid: 'uid-yariv',
    userEmail: 'yar2710@gmail.com',
  }),
  { sampleBuckets: ['assigned_lab'], internalListener: false },
  'In VITE_EMERGENCY_SINGLE_DOC_MODE=true, lab_admin runs ONLY assigned_lab query and 0 internal listeners'
);
assert.deepEqual(
  planPrivateListeners({
    emergencySingleDocMode: true,
    role: 'sampler',
    assignedLab: null,
    userUid: 'uid-yoel',
    userEmail: 'yoel.messika@gmail.com',
  }),
  { sampleBuckets: [], internalListener: false },
  'In VITE_EMERGENCY_SINGLE_DOC_MODE=true, sampler opens 0 private samples listeners while internal data is merged'
);
assert.deepEqual(
  planPrivateListeners({
    emergencySingleDocMode: true,
    role: 'system_admin',
    assignedLab: null,
    userUid: 'uid-ohad',
    userEmail: 'ohad126@gmail.com',
  }),
  { sampleBuckets: ['admin_all'], internalListener: false },
  'In VITE_EMERGENCY_SINGLE_DOC_MODE=true, system_admin reads merged samples directly without internal listener'
);

console.log('✅ ALL FRONTEND DEDUPLICATION, INTERNAL ISOLATION & EMERGENCY MODE ASSERTIONS PASSED!\n');
