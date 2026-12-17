import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} from '@firebase/rules-unit-testing';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  deleteDoc,
} from 'firebase/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const PROJECT_ID = 'demo-on-lab-security-test';

const LAB_BAR_ILAN = 'בר אילן - יריב בן נעים';
const LAB_BAR_ILAN_EM = 'בר אילן — יריב בן נעים';
const LAB_BAR_ILAN_EN = 'בר אילן – יריב בן נעים';
const LAB_EDEN = 'תחנת עדן - נדב ניצן';
const LAB_EDEN_EM = 'תחנת עדן — נדב ניצן';
const LAB_EDEN_EN = 'תחנת עדן – נדב ניצן';

const BAR_ILAN_VARIANTS = [LAB_BAR_ILAN, LAB_BAR_ILAN_EM, LAB_BAR_ILAN_EN];
const EDEN_VARIANTS = [LAB_EDEN, LAB_EDEN_EM, LAB_EDEN_EN];

function googleToken(email, name = email) {
  return {
    email,
    email_verified: true,
    name,
    firebase: {
      sign_in_provider: 'google.com',
    },
  };
}

function passwordToken(email) {
  return {
    email,
    email_verified: true,
    firebase: {
      sign_in_provider: 'password',
    },
  };
}

function unverifiedGoogleToken(email) {
  return {
    email,
    email_verified: false,
    firebase: {
      sign_in_provider: 'google.com',
    },
  };
}

function baseSampleFixture(overrides = {}) {
  return {
    internalId: 'P001',
    collectorName: 'דוגם בדיקה',
    collectorPhone: '050-0000000',
    collectorEmail: 'sampler1@gmail.com',
    additionalCollectorEmail: '',
    createdByUid: 'uid-sampler-1',
    createdByEmail: 'sampler1@gmail.com',
    date: '2026-12-01T00:00:00.000Z',
    region: 'מישור החוף',
    crop: 'מלפפון',
    variety: 'בזלת',
    cultivationSystem: 'חממה',
    pathogen: 'Podosphaera xanthii',
    coordinates: { lat: 32.06, lng: 34.84 },
    status: 'ממתינה לאישור קבלה במעבדה',
    isArchived: false,
    lab: LAB_BAR_ILAN,
    priority: 'רגיל',
    pesticideHistory: [],
    results: [],
    resultsRevision: 0,
    ...overrides,
  };
}

function internalLabFixture(sampleId, internalId, lab, overrides = {}) {
  return {
    sampleId,
    internalId,
    lab,
    history: [
      {
        id: 'ev-1',
        timestamp: '2026-12-01T00:00:00.000Z',
        type: 'CREATED',
        user: 'דוגם בדיקה',
        description: 'דגימה נוצרה בשטח',
      },
    ],
    fieldTrials: [
      {
        id: 'ft-secret-1',
        sampleId,
        isolateId: 'ISO-1',
        testDate: '2026-12-05',
        plantVariety: 'בזלת',
        plantCount: 5,
        inoculationDate: '2026-12-01',
        treatmentMaterial: 'Azoxystrobin',
        dosage: '500',
        diseaseSeverityControl: 80,
        diseaseSeverityTreated: 10,
        efficacyRate: 88,
        phytotoxicity: 'אין',
        conclusion: 'רגיש בשטח',
        notes: 'הערת ניסוי מעבדה פנימית סודית',
        user: 'חוקר מעבדה',
        published: false,
      },
    ],
    cancelledResults: [],
    fullActiveResults: [],
    isolates: [],
    resultsRevision: 0,
    testServerMeta: {},
    lastLockToken: 'lck-secret-internal-token',
    editSource: 'MANUAL_FORM',
    ...overrides,
  };
}

async function runAllTests() {
  const rules = fs.readFileSync(path.join(PROJECT_ROOT, 'firestore.rules'), 'utf8');
  const testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
    },
  });

  let passed = 0;
  async function step(title, fn) {
    process.stdout.write(`  • ${title} ... `);
    await fn();
    passed++;
    console.log('PASS');
  }

  try {
    await testEnv.clearFirestore();

    // Seed baseline database state using security-rules-disabled admin context
    await testEnv.withSecurityRulesDisabled(async (ctx) => {
      const adminDb = ctx.firestore();

      // Whitelist users
      await setDoc(doc(adminDb, 'whitelist', 'sysadmin@gmail.com'), {
        role: 'system_admin',
        isOwner: true,
        canAccessMatrix: true,
        fullName: 'מנהל מערכת',
      });
      await setDoc(doc(adminDb, 'whitelist', 'barilan.mgr@gmail.com'), {
        role: 'lab_admin',
        assignedLab: LAB_BAR_ILAN,
        canAccessMatrix: true,
        fullName: 'יריב מנהל בר אילן',
      });
      await setDoc(doc(adminDb, 'whitelist', 'eden.mgr@gmail.com'), {
        role: 'lab_admin',
        assignedLab: LAB_EDEN,
        canAccessMatrix: false,
        fullName: 'נדב מנהל עדן',
      });
      await setDoc(doc(adminDb, 'whitelist', 'unassigned.mgr@gmail.com'), {
        role: 'lab_admin',
        // Missing assignedLab -> must fail-closed on lab reads/writes!
        fullName: 'מנהל מעבדה ללא שיוך',
      });
      await setDoc(doc(adminDb, 'whitelist', 'badrole@gmail.com'), {
        role: 'super_hacker', // Invalid role -> must fail-closed!
      });
      await setDoc(doc(adminDb, 'whitelist', 'sampler1@gmail.com'), {
        role: 'sampler',
        fullName: 'דוגם א',
      });
      await setDoc(doc(adminDb, 'whitelist', 'sampler2@gmail.com'), {
        role: 'sampler',
        fullName: 'דוגם ב',
      });

      // Disclaimer acceptances (version 1.0) for active test accounts
      const acceptUsers = [
        ['uid-sysadmin', 'sysadmin@gmail.com'],
        ['uid-barilan-mgr', 'barilan.mgr@gmail.com'],
        ['uid-eden-mgr', 'eden.mgr@gmail.com'],
        ['uid-unassigned-mgr', 'unassigned.mgr@gmail.com'],
        ['uid-badrole', 'badrole@gmail.com'],
        ['uid-sampler-1', 'sampler1@gmail.com'],
        ['uid-sampler-2', 'sampler2@gmail.com'],
        ['uid-unwhitelisted', 'stranger@gmail.com'],
      ];
      for (const [uid, email] of acceptUsers) {
        await setDoc(doc(adminDb, 'disclaimer_acceptances', `${uid}_1.0`), {
          acceptanceId: `${uid}_1.0`,
          userId: uid,
          userEmail: email,
          userName: email,
          disclaimerVersion: '1.0',
          accepted: true,
          acceptanceSource: 'registered_user',
          acceptedAt: new Date(),
        });
      }

      // Initialize atomic series counters (B=5, P=14, A=0)
      await setDoc(doc(adminDb, 'sample_counters', 'B'), {
        prefix: 'B',
        lastNumber: 5,
        lastSampleId: null,
        lastInternalId: 'B005',
        updatedAt: new Date(),
        updatedByUid: 'uid-sysadmin',
      });
      await setDoc(doc(adminDb, 'sample_counters', 'P'), {
        prefix: 'P',
        lastNumber: 14,
        lastSampleId: null,
        lastInternalId: 'P014',
        updatedAt: new Date(),
        updatedByUid: 'uid-sysadmin',
      });
      await setDoc(doc(adminDb, 'sample_counters', 'A'), {
        prefix: 'A',
        lastNumber: 0,
        lastSampleId: null,
        lastInternalId: null,
        updatedAt: new Date(),
        updatedByUid: 'uid-sysadmin',
      });

      // Seed comprehensive sample matrix covering ALL rows of Permission Tables #6 & #7 + dash variants + legacy missing optional fields:
      // 1. s_sampler1_own_barilan: created by sampler1, sent to Bar-Ilan
      await setDoc(
        doc(adminDb, 'samples', 's_sampler1_own_barilan'),
        baseSampleFixture({
          internalId: 'P001',
          createdByUid: 'uid-sampler-1',
          createdByEmail: 'sampler1@gmail.com',
          lab: LAB_BAR_ILAN,
        })
      );
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_sampler1_own_barilan'),
        internalLabFixture('s_sampler1_own_barilan', 'P001', LAB_BAR_ILAN)
      );

      // 2. s_shared_with_sampler1_eden: created by sampler2, shared with sampler1 AND shared with barilan.mgr? No, separate docs for clean matrix:
      await setDoc(
        doc(adminDb, 'samples', 's_shared_with_sampler1_eden'),
        baseSampleFixture({
          internalId: 'B001',
          pathogen: 'Botrytis cinerea',
          createdByUid: 'uid-sampler-2',
          createdByEmail: 'sampler2@gmail.com',
          additionalCollectorEmail: 'sampler1@gmail.com',
          lab: LAB_EDEN_EM, // Em-dash variant!
        })
      );
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_shared_with_sampler1_eden'),
        internalLabFixture('s_shared_with_sampler1_eden', 'B001', LAB_EDEN_EM)
      );

      // 3. s_barilan_mgr_created_own_lab: Table #6 Row 1 (Bar-Ilan mgr created & sent to Bar-Ilan; ALSO shared with barilan.mgr to test multi-listener deduplication!)
      await setDoc(
        doc(adminDb, 'samples', 's_barilan_mgr_created_own_lab'),
        baseSampleFixture({
          internalId: 'P002',
          createdByUid: 'uid-barilan-mgr',
          createdByEmail: 'barilan.mgr@gmail.com',
          additionalCollectorEmail: 'barilan.mgr@gmail.com',
          lab: LAB_BAR_ILAN_EM, // Em-dash variant!
        })
      );
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_barilan_mgr_created_own_lab'),
        internalLabFixture('s_barilan_mgr_created_own_lab', 'P002', LAB_BAR_ILAN_EM)
      );

      // 4. s_barilan_mgr_created_other_lab: Table #6 Row 2 (Bar-Ilan mgr created & sent to Eden!)
      await setDoc(
        doc(adminDb, 'samples', 's_barilan_mgr_created_other_lab'),
        baseSampleFixture({
          internalId: 'B002',
          pathogen: 'Botrytis cinerea',
          createdByUid: 'uid-barilan-mgr',
          createdByEmail: 'barilan.mgr@gmail.com',
          lab: LAB_EDEN,
        })
      );
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_barilan_mgr_created_other_lab'),
        internalLabFixture('s_barilan_mgr_created_other_lab', 'B002', LAB_EDEN)
      );

      // 5. s_shared_with_barilan_mgr_other_lab: Table #6 Row 5 (Created by sampler2, shared with Bar-Ilan mgr, sent to Eden!)
      await setDoc(
        doc(adminDb, 'samples', 's_shared_with_barilan_mgr_other_lab'),
        baseSampleFixture({
          internalId: 'B003',
          pathogen: 'Botrytis cinerea',
          createdByUid: 'uid-sampler-2',
          createdByEmail: 'sampler2@gmail.com',
          additionalCollectorEmail: 'barilan.mgr@gmail.com',
          lab: LAB_EDEN_EN, // En-dash variant!
        })
      );
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_shared_with_barilan_mgr_other_lab'),
        internalLabFixture('s_shared_with_barilan_mgr_other_lab', 'B003', LAB_EDEN_EN)
      );

      // 6. s_foreign_eden_only: Table #6 Row 6 (Created by sampler2, not shared, sent to Eden)
      await setDoc(
        doc(adminDb, 'samples', 's_foreign_eden_only'),
        baseSampleFixture({
          internalId: 'B004',
          pathogen: 'Botrytis cinerea',
          createdByUid: 'uid-sampler-2',
          createdByEmail: 'sampler2@gmail.com',
          lab: LAB_EDEN,
        })
      );
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_foreign_eden_only'),
        internalLabFixture('s_foreign_eden_only', 'B004', LAB_EDEN)
      );

      // 7. s_retroactive_future_user: Shared BEFORE `future.sampler@gmail.com` was added to whitelist!
      //    Also simulates a historical sample missing optional fields (`createdByUid` absent, `variety` absent, `municipality` absent).
      await setDoc(doc(adminDb, 'samples', 's_retroactive_future_user'), {
        internalId: 'P003',
        collectorName: 'דוגם היסטורי',
        collectorPhone: '',
        collectorEmail: '',
        additionalCollectorEmail: 'future.sampler@gmail.com',
        date: '2026-06-15T00:00:00.000Z',
        region: 'ערבה',
        crop: 'פלפל',
        cultivationSystem: 'חממה',
        pathogen: 'Podosphaera xanthii',
        coordinates: { lat: 30.5, lng: 35.1 },
        status: 'תוצאות הוזנו',
        isArchived: false,
        lab: LAB_BAR_ILAN_EN, // En-dash variant!
        pesticideHistory: [],
        results: [],
      });
      await setDoc(
        doc(adminDb, 'sample_lab_internal', 's_retroactive_future_user'),
        internalLabFixture('s_retroactive_future_user', 'P003', LAB_BAR_ILAN_EN)
      );

      // Seed a public_map_samples projection doc
      await setDoc(doc(adminDb, 'public_map_samples', 's_foreign_eden_only'), {
        internalId: 'B004',
        date: '2026-12-01T00:00:00.000Z',
        region: 'מישור החוף',
        crop: 'מלפפון',
        pathogen: 'Botrytis cinerea',
        coordinates: { lat: 32.06, lng: 34.84 },
        labStatus: 'פעילה',
        isArchived: false,
        results: [],
      });
    });

    console.log('\n=== RUNNING FIRESTORE EMULATOR SECURITY & QUERY SUITE ===\n');

    // -------------------------------------------------------------------------
    // GROUP 1: Google Provider, Email Verification, Circular Disclaimer Bootstrap & Fail-Closed
    // -------------------------------------------------------------------------
    await step('1.1 Guest (unauthenticated) can read public_map_samples & disclaimer_config, but CANNOT read samples or sample_lab_internal', async () => {
      const guestDb = testEnv.unauthenticatedContext().firestore();
      await assertSucceeds(getDocs(collection(guestDb, 'public_map_samples')));
      await assertSucceeds(getDoc(doc(guestDb, 'disclaimer_config', 'current')));
      await assertFails(getDoc(doc(guestDb, 'samples', 's_sampler1_own_barilan')));
      await assertFails(getDocs(collection(guestDb, 'samples')));
      await assertFails(getDoc(doc(guestDb, 'sample_lab_internal', 's_sampler1_own_barilan')));
    });

    await step('1.2 Non-Google sign_in_provider (e.g. password) is STRICTLY BLOCKED even if whitelisted & email_verified', async () => {
      const pwDb = testEnv
        .authenticatedContext('uid-sampler-1', passwordToken('sampler1@gmail.com'))
        .firestore();
      await assertFails(
        getDocs(query(collection(pwDb, 'samples'), where('createdByUid', '==', 'uid-sampler-1')))
      );
      await assertFails(getDoc(doc(pwDb, 'whitelist', 'sampler1@gmail.com')));
    });

    await step('1.3 Unverified Google email (email_verified == false) is STRICTLY BLOCKED', async () => {
      const unvDb = testEnv
        .authenticatedContext('uid-sampler-1', unverifiedGoogleToken('sampler1@gmail.com'))
        .firestore();
      await assertFails(
        getDocs(query(collection(unvDb, 'samples'), where('createdByUid', '==', 'uid-sampler-1')))
      );
    });

    await step('1.4 Unwhitelisted Google user, invalid role, or unassigned Lab Manager fails closed', async () => {
      const strangerDb = testEnv
        .authenticatedContext('uid-unwhitelisted', googleToken('stranger@gmail.com'))
        .firestore();
      await assertFails(
        getDocs(query(collection(strangerDb, 'samples'), where('createdByUid', '==', 'uid-unwhitelisted')))
      );

      const badRoleDb = testEnv
        .authenticatedContext('uid-badrole', googleToken('badrole@gmail.com'))
        .firestore();
      await assertFails(
        getDocs(query(collection(badRoleDb, 'samples'), where('createdByUid', '==', 'uid-badrole')))
      );

      const unassignedMgrDb = testEnv
        .authenticatedContext('uid-unassigned-mgr', googleToken('unassigned.mgr@gmail.com'))
        .firestore();
      await assertFails(
        getDocs(query(collection(unassignedMgrDb, 'samples'), where('lab', 'in', BAR_ILAN_VARIANTS)))
      );
    });

    await step('1.5 No circular lockout: brand-new whitelisted Google user BEFORE accepting disclaimer CAN read own whitelist, sync own users doc, and atomically accept disclaimer', async () => {
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'whitelist', 'newuser@gmail.com'), {
          role: 'sampler',
          fullName: 'משתמש חדש',
        });
      });

      const newDb = testEnv
        .authenticatedContext('uid-new-user', googleToken('newuser@gmail.com', 'משתמש חדש'))
        .firestore();

      // Pre-acceptance: blocked from reading samples
      await assertFails(
        getDocs(query(collection(newDb, 'samples'), where('createdByUid', '==', 'uid-new-user')))
      );

      // Pre-acceptance: CAN read own whitelist, own acceptance check, and write own users/{uid}
      const wlSnap = await assertSucceeds(getDoc(doc(newDb, 'whitelist', 'newuser@gmail.com')));
      assert.equal(wlSnap.data().role, 'sampler');
      await assertSucceeds(getDoc(doc(newDb, 'disclaimer_acceptances', 'uid-new-user_1.0')));
      await assertSucceeds(
        setDoc(doc(newDb, 'users', 'uid-new-user'), {
          email: 'newuser@gmail.com',
          role: 'sampler',
          assignedLab: null,
          lastLogin: new Date().toISOString(),
        })
      );

      // Pre-acceptance: CAN atomically create disclaimer_acceptances + activity_logs
      const batch = writeBatch(newDb);
      const accId = 'uid-new-user_1.0';
      batch.set(doc(newDb, 'disclaimer_acceptances', accId), {
        acceptanceId: accId,
        userId: 'uid-new-user',
        userEmail: 'newuser@gmail.com',
        userName: 'משתמש חדש',
        disclaimerVersion: '1.0',
        acceptedAt: serverTimestamp(),
        accepted: true,
        acceptanceSource: 'registered_user',
      });
      batch.set(doc(newDb, 'activity_logs', `disclaimer_accept_${accId}`), {
        eventId: `disclaimer_accept_${accId}`,
        timestamp: new Date().toISOString(),
        serverTimestamp: serverTimestamp(),
        userId: 'uid-new-user',
        userEmail: 'newuser@gmail.com',
        userName: 'משתמש חדש',
        action: 'DISCLAIMER_ACCEPTED',
        details: {
          acceptanceId: accId,
          disclaimerVersion: '1.0',
        },
      });
      await assertSucceeds(batch.commit());

      // Post-acceptance: immediately allowed to run own sample query!
      await assertSucceeds(
        getDocs(query(collection(newDb, 'samples'), where('createdByUid', '==', 'uid-new-user')))
      );
    });

    // -------------------------------------------------------------------------
    // GROUP 2: Regular Sampler Queries, Internal Lab Protection & Retroactive Sharing
    // -------------------------------------------------------------------------
    await step('2.1 Regular Sampler exact Frontend queries succeed for createdByUid & additionalCollectorEmail, and fail on collection-wide or lab queries', async () => {
      const s1Db = testEnv
        .authenticatedContext('uid-sampler-1', googleToken('sampler1@gmail.com', 'דוגם א'))
        .firestore();

      const ownSnap = await assertSucceeds(
        getDocs(query(collection(s1Db, 'samples'), where('createdByUid', '==', 'uid-sampler-1')))
      );
      assert.deepEqual(
        ownSnap.docs.map((d) => d.id),
        ['s_sampler1_own_barilan']
      );

      const sharedSnap = await assertSucceeds(
        getDocs(
          query(collection(s1Db, 'samples'), where('additionalCollectorEmail', '==', 'sampler1@gmail.com'))
        )
      );
      assert.deepEqual(
        sharedSnap.docs.map((d) => d.id),
        ['s_shared_with_sampler1_eden']
      );

      // Blocked from un-scoped collection read, lab read, or reading sampler2's unshared sample
      await assertFails(getDocs(collection(s1Db, 'samples')));
      await assertFails(
        getDocs(query(collection(s1Db, 'samples'), where('lab', 'in', BAR_ILAN_VARIANTS)))
      );
      await assertFails(getDoc(doc(s1Db, 'samples', 's_foreign_eden_only')));
    });

    await step('2.2 Internal Lab Data Protection: Regular Sampler CANNOT read sample_lab_internal EVEN FOR THEIR OWN SAMPLE!', async () => {
      const s1Db = testEnv
        .authenticatedContext('uid-sampler-1', googleToken('sampler1@gmail.com', 'דוגם א'))
        .firestore();

      // Can read base sample doc (which has NO fieldTrials, NO history, NO lastLockToken)
      const baseDoc = await assertSucceeds(getDoc(doc(s1Db, 'samples', 's_sampler1_own_barilan')));
      assert.equal('fieldTrials' in baseDoc.data(), false);
      assert.equal('lastLockToken' in baseDoc.data(), false);

      // Strictly blocked at Firestore Rules level from reading protected internal lab doc!
      await assertFails(getDoc(doc(s1Db, 'sample_lab_internal', 's_sampler1_own_barilan')));
      await assertFails(getDocs(collection(s1Db, 'sample_lab_internal')));
    });

    await step('2.3 Retroactive Sharing: Sample shared BEFORE user registered becomes readable ONLY AFTER user is added to whitelist & signs in with verified Google email (including historical docs missing optional fields)', async () => {
      const futureDb = testEnv
        .authenticatedContext('uid-future', googleToken('future.sampler@gmail.com', 'דוגם עתידי'))
        .firestore();

      // Before whitelist registration -> BLOCKED even if disclaimer exists
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'disclaimer_acceptances', 'uid-future_1.0'), {
          acceptanceId: 'uid-future_1.0',
          userId: 'uid-future',
          userEmail: 'future.sampler@gmail.com',
          userName: 'דוגם עתידי',
          disclaimerVersion: '1.0',
          accepted: true,
          acceptanceSource: 'registered_user',
          acceptedAt: new Date(),
        });
      });
      await assertFails(
        getDocs(
          query(
            collection(futureDb, 'samples'),
            where('additionalCollectorEmail', '==', 'future.sampler@gmail.com')
          )
        )
      );

      // Now System Admin adds `future.sampler@gmail.com` to whitelist
      await testEnv.withSecurityRulesDisabled(async (ctx) => {
        await setDoc(doc(ctx.firestore(), 'whitelist', 'future.sampler@gmail.com'), {
          role: 'sampler',
        });
      });

      // Immediately unlocks retroactive read of the historical sample (even though createdByUid is missing on that legacy doc)!
      const retroSnap = await assertSucceeds(
        getDocs(
          query(
            collection(futureDb, 'samples'),
            where('additionalCollectorEmail', '==', 'future.sampler@gmail.com')
          )
        )
      );
      assert.deepEqual(
        retroSnap.docs.map((d) => d.id),
        ['s_retroactive_future_user']
      );
    });

    // -------------------------------------------------------------------------
    // GROUP 3: Lab Manager Dual-Role Matrix (Table #6), Lab Dash Variants & Cross-Lab Read-Only Enforcement
    // -------------------------------------------------------------------------
    await step('3.1 Lab Manager (Bar-Ilan) runs all 3 Frontend queries (lab variants + createdByUid + additionalCollectorEmail), deduplicating overlapping docs and reading internal docs ONLY for Bar-Ilan', async () => {
      const biDb = testEnv
        .authenticatedContext('uid-barilan-mgr', googleToken('barilan.mgr@gmail.com', 'יריב'))
        .firestore();

      const [qLab, qCreated, qShared, qInternal] = await Promise.all([
        assertSucceeds(getDocs(query(collection(biDb, 'samples'), where('lab', 'in', BAR_ILAN_VARIANTS)))),
        assertSucceeds(getDocs(query(collection(biDb, 'samples'), where('createdByUid', '==', 'uid-barilan-mgr')))),
        assertSucceeds(
          getDocs(
            query(
              collection(biDb, 'samples'),
              where('additionalCollectorEmail', '==', 'barilan.mgr@gmail.com')
            )
          )
        ),
        assertSucceeds(
          getDocs(query(collection(biDb, 'sample_lab_internal'), where('lab', 'in', BAR_ILAN_VARIANTS)))
        ),
      ]);

      // Verify all 3 dash variants (' - ', ' — ', ' – ') of Bar-Ilan matched!
      assert.equal(qLab.docs.length, 3);
      // `s_barilan_mgr_created_own_lab` matched ALL THREE queries -> Map deduplication yields 5 unique docs!
      const dedupedIds = new Set([
        ...qLab.docs.map((d) => d.id),
        ...qCreated.docs.map((d) => d.id),
        ...qShared.docs.map((d) => d.id),
      ]);
      assert.deepEqual(
        [...dedupedIds].sort(),
        [
          's_barilan_mgr_created_other_lab', // Row 2: Created & sent to Eden
          's_barilan_mgr_created_own_lab', // Row 1: Created & sent to Bar-Ilan
          's_retroactive_future_user', // Row 3: Other created & sent to Bar-Ilan (en-dash)
          's_sampler1_own_barilan', // Row 3: Other created & sent to Bar-Ilan (hyphen)
          's_shared_with_barilan_mgr_other_lab', // Row 5: Shared & sent to Eden
        ]
      );
      assert.equal(dedupedIds.has('s_foreign_eden_only'), false); // Row 6: Blocked!
      await assertFails(getDoc(doc(biDb, 'samples', 's_foreign_eden_only')));

      // Internal lab metadata: can read Bar-Ilan internal docs, CANNOT read Eden internal docs EVEN FOR SAMPLES BAR-ILAN MGR CREATED!
      assert.equal(qInternal.docs.length, 3);
      await assertFails(getDoc(doc(biDb, 'sample_lab_internal', 's_barilan_mgr_created_other_lab')));
      await assertFails(getDoc(doc(biDb, 'sample_lab_internal', 's_shared_with_barilan_mgr_other_lab')));
    });

    await step('3.2 Read-Only Enforcement (Table #6 Rows 2 & 5): Lab Manager CAN edit results in own lab, but is STRICTLY BLOCKED in Firestore Rules from editing samples they created or were shared on in ANOTHER lab', async () => {
      const biDb = testEnv
        .authenticatedContext('uid-barilan-mgr', googleToken('barilan.mgr@gmail.com', 'יריב'))
        .firestore();

      // Allowed to update status & results in own lab (Bar-Ilan)
      await assertSucceeds(
        updateDoc(doc(biDb, 'samples', 's_sampler1_own_barilan'), {
          status: 'התקבל במעבדה',
        })
      );

      // BLOCKED from updating status or results on sample THEY CREATED in Eden lab!
      await assertFails(
        updateDoc(doc(biDb, 'samples', 's_barilan_mgr_created_other_lab'), {
          status: 'התקבל במעבדה',
        })
      );
      await assertFails(
        updateDoc(doc(biDb, 'samples', 's_barilan_mgr_created_other_lab'), {
          results: [{ id: 't1', material: 'Azoxystrobin', dosage: '500', category: 'R (עמיד)' }],
          resultsRevision: 1,
        })
      );

      // BLOCKED from updating sample SHARED WITH THEM in Eden lab!
      await assertFails(
        updateDoc(doc(biDb, 'samples', 's_shared_with_barilan_mgr_other_lab'), {
          status: 'התקבל במעבדה',
        })
      );

      // BLOCKED from reassigning `lab` or deleting even in their own lab (System Admin only!)
      await assertFails(
        updateDoc(doc(biDb, 'samples', 's_sampler1_own_barilan'), {
          lab: LAB_EDEN,
        })
      );
      await assertFails(deleteDoc(doc(biDb, 'samples', 's_sampler1_own_barilan')));
    });

    // -------------------------------------------------------------------------
    // GROUP 4: Atomic Sample Series Counters & Initial Public Map Sync (Requirements #5 & #6)
    // -------------------------------------------------------------------------
    await step('4.1 Atomic Counter: Non-admin CANNOT initialize or jump counter; cannot advance counter without creating matching sample; cannot create sample with forged internalId', async () => {
      const s1Db = testEnv
        .authenticatedContext('uid-sampler-1', googleToken('sampler1@gmail.com', 'דוגם א'))
        .firestore();

      // Cannot advance counter standalone without creating the sample doc
      await assertFails(
        updateDoc(doc(s1Db, 'sample_counters', 'B'), {
          prefix: 'B',
          lastNumber: 6,
          lastSampleId: 'non_existent_doc',
          lastInternalId: 'B006',
          updatedAt: serverTimestamp(),
          updatedByUid: 'uid-sampler-1',
        })
      );

      // Cannot create sample directly without advancing counter (e.g. forged duplicate 'B001' or 'B999')
      await assertFails(
        setDoc(
          doc(s1Db, 'samples', 'forged_sample_1'),
          baseSampleFixture({
            internalId: 'B001',
            pathogen: 'Botrytis cinerea',
            createdByUid: 'uid-sampler-1',
            createdByEmail: 'sampler1@gmail.com',
            lab: LAB_EDEN,
          })
        )
      );

      // Cannot overwrite an existing public_map_samples record of another sample!
      await assertFails(
        setDoc(doc(s1Db, 'public_map_samples', 's_foreign_eden_only'), {
          internalId: 'B004',
          date: '2026-12-01T00:00:00.000Z',
          region: 'מישור החוף',
          crop: 'מלפפון',
          pathogen: 'Botrytis cinerea',
          coordinates: { lat: 32.06, lng: 34.84 },
          labStatus: 'פעילה',
          isArchived: false,
          results: [],
        })
      );
    });

    await step('4.2 Atomic Sample Creation + Parallel Concurrency + Failed Transaction Rollback: Two samplers creating Botrytis samples concurrently get unique monotonic IDs B006 and B007, and a failed sample write leaves counter untouched', async () => {
      const s1Db = testEnv
        .authenticatedContext('uid-sampler-1', googleToken('sampler1@gmail.com', 'דוגם א'))
        .firestore();
      const s2Db = testEnv
        .authenticatedContext('uid-sampler-2', googleToken('sampler2@gmail.com', 'דוגם ב'))
        .firestore();

      async function txCreateBotrytisSample(dbInst, uid, email, extraSampleProps = {}) {
        const cRef = doc(dbInst, 'sample_counters', 'B');
        for (let attempt = 1; attempt <= 6; attempt++) {
          let observedPrev = -1;
          try {
            return await runTransaction(dbInst, async (tx) => {
              const newRef = doc(collection(dbInst, 'samples'));
              const cSnap = await tx.get(cRef);
              observedPrev = cSnap.data().lastNumber;
              const nextNum = observedPrev + 1;
              const nextInternalId = `B00${nextNum}`;

              const cleanSample = baseSampleFixture({
                internalId: nextInternalId,
                pathogen: 'Botrytis cinerea',
                createdByUid: uid,
                createdByEmail: email,
                additionalCollectorEmail: 'unregistered.partner@gmail.com', // Unregistered partner allowed!
                lab: LAB_EDEN,
                ...extraSampleProps,
              });

              tx.update(cRef, {
                prefix: 'B',
                lastNumber: nextNum,
                lastSampleId: newRef.id,
                lastInternalId: nextInternalId,
                updatedAt: serverTimestamp(),
                updatedByUid: uid,
              });
              tx.set(newRef, cleanSample);
              tx.set(doc(dbInst, 'sample_lab_internal', newRef.id), {
                sampleId: newRef.id,
                internalId: nextInternalId,
                lab: LAB_EDEN,
                history: [{ id: 'ev-1', timestamp: new Date().toISOString(), type: 'CREATED', user: email, description: 'דגימה נוצרה' }],
                fieldTrials: [],
                cancelledResults: [],
                fullActiveResults: [],
                isolates: [],
                resultsRevision: 0,
                testServerMeta: {},
                lastLockToken: null,
                editSource: null,
                updatedAt: serverTimestamp(),
              });
              tx.set(doc(dbInst, 'public_map_samples', newRef.id), {
                internalId: nextInternalId,
                date: cleanSample.date,
                region: cleanSample.region,
                crop: cleanSample.crop,
                pathogen: cleanSample.pathogen,
                coordinates: cleanSample.coordinates,
                labStatus: 'פעילה',
                isArchived: false,
                results: [],
              });
              return nextInternalId;
            });
          } catch (err) {
            if (attempt < 6 && observedPrev >= 0 && (err?.code === 'permission-denied' || err?.code === 'aborted')) {
              const liveSnap = await getDoc(cRef);
              if (liveSnap.exists() && liveSnap.data().lastNumber > observedPrev) {
                continue;
              }
            }
            throw err;
          }
        }
      }

      // 1. Sequential valid creation allocates B006
      const idSingle = await assertSucceeds(
        txCreateBotrytisSample(s1Db, 'uid-sampler-1', 'sampler1@gmail.com')
      );
      assert.equal(idSingle, 'B006');

      // 2. Run two transactions IN PARALLEL -> must allocate distinct B007 and B008!
      const [idA, idB] = await assertSucceeds(
        Promise.all([
          txCreateBotrytisSample(s1Db, 'uid-sampler-1', 'sampler1@gmail.com'),
          txCreateBotrytisSample(s2Db, 'uid-sampler-2', 'sampler2@gmail.com'),
        ])
      );
      assert.deepEqual([idA, idB].sort(), ['B007', 'B008']);

      // 3. Failed sample creation (e.g. invalid non-gmail additionalCollectorEmail or forbidden `fieldTrials` on sample)
      //    must abort the entire transaction and leave `sample_counters/B` at 8!
      await assertFails(
        txCreateBotrytisSample(s1Db, 'uid-sampler-1', 'sampler1@gmail.com', {
          additionalCollectorEmail: 'not-a-gmail@yahoo.com',
        })
      );
      await assertFails(
        txCreateBotrytisSample(s1Db, 'uid-sampler-1', 'sampler1@gmail.com', {
          fieldTrials: [{ id: 'illegal-on-sample' }],
        })
      );

      const counterAfterFail = await getDoc(doc(s1Db, 'sample_counters', 'B'));
      assert.equal(counterAfterFail.data().lastNumber, 8);
    });

    // -------------------------------------------------------------------------
    // GROUP 5: Live Session Revocation, Lab Reassignment & Co-Sampler Unsharing (Requirement #7)
    // -------------------------------------------------------------------------
    await step('5.1 Live Co-Sampler Unsharing: Removing additionalCollectorEmail removes sample from co-sampler unless they still qualify for another reason (e.g. assigned lab)', async () => {
      const s1Db = testEnv
        .authenticatedContext('uid-sampler-1', googleToken('sampler1@gmail.com', 'דוגם א'))
        .firestore();
      const biDb = testEnv
        .authenticatedContext('uid-barilan-mgr', googleToken('barilan.mgr@gmail.com', 'יריב'))
        .firestore();
      const sysDb = testEnv
        .authenticatedContext('uid-sysadmin', googleToken('sysadmin@gmail.com', 'אדמין'))
        .firestore();

      // Initially sampler1 sees `s_shared_with_sampler1_eden`
      let s1Shared = await getDocs(
        query(collection(s1Db, 'samples'), where('additionalCollectorEmail', '==', 'sampler1@gmail.com'))
      );
      assert.equal(s1Shared.docs.length, 1);

      // System Admin removes sharing from `s_shared_with_sampler1_eden` AND from `s_barilan_mgr_created_own_lab`
      await assertSucceeds(
        updateDoc(doc(sysDb, 'samples', 's_shared_with_sampler1_eden'), {
          additionalCollectorEmail: '',
        })
      );
      await assertSucceeds(
        updateDoc(doc(sysDb, 'samples', 's_barilan_mgr_created_own_lab'), {
          additionalCollectorEmail: '',
        })
      );

      // sampler1 immediately loses access to `s_shared_with_sampler1_eden`!
      s1Shared = await getDocs(
        query(collection(s1Db, 'samples'), where('additionalCollectorEmail', '==', 'sampler1@gmail.com'))
      );
      assert.equal(s1Shared.docs.length, 0);
      await assertFails(getDoc(doc(s1Db, 'samples', 's_shared_with_sampler1_eden')));

      // Meanwhile, `barilan.mgr` STILL sees `s_barilan_mgr_created_own_lab` (because it is in Bar-Ilan AND they created it), with 0 duplicates!
      const biLabSnap = await assertSucceeds(
        getDocs(query(collection(biDb, 'samples'), where('lab', 'in', BAR_ILAN_VARIANTS)))
      );
      assert.equal(
        biLabSnap.docs.some((d) => d.id === 's_barilan_mgr_created_own_lab'),
        true
      );
    });

    await step('5.2 Live Lab Reassignment & Live Whitelist Removal while connected: immediately blocks previously authorized user', async () => {
      const biDb = testEnv
        .authenticatedContext('uid-barilan-mgr', googleToken('barilan.mgr@gmail.com', 'יריב'))
        .firestore();
      const edenDb = testEnv
        .authenticatedContext('uid-eden-mgr', googleToken('eden.mgr@gmail.com', 'נדב'))
        .firestore();
      const sysDb = testEnv
        .authenticatedContext('uid-sysadmin', googleToken('sysadmin@gmail.com', 'אדמין'))
        .firestore();

      // 1. System Admin reassigns `s_sampler1_own_barilan` from Bar-Ilan to Eden
      const batch = writeBatch(sysDb);
      batch.update(doc(sysDb, 'samples', 's_sampler1_own_barilan'), { lab: LAB_EDEN });
      batch.update(doc(sysDb, 'sample_lab_internal', 's_sampler1_own_barilan'), { lab: LAB_EDEN });
      await assertSucceeds(batch.commit());

      // Bar-Ilan manager immediately loses read & write access to it; Eden manager immediately gains access!
      await assertFails(getDoc(doc(biDb, 'samples', 's_sampler1_own_barilan')));
      await assertFails(getDoc(doc(biDb, 'sample_lab_internal', 's_sampler1_own_barilan')));
      await assertSucceeds(getDoc(doc(edenDb, 'samples', 's_sampler1_own_barilan')));
      await assertSucceeds(getDoc(doc(edenDb, 'sample_lab_internal', 's_sampler1_own_barilan')));

      // 2. System Admin removes `sampler2@gmail.com` from whitelist while connected
      const s2Db = testEnv
        .authenticatedContext('uid-sampler-2', googleToken('sampler2@gmail.com', 'דוגם ב'))
        .firestore();
      await assertSucceeds(
        getDocs(query(collection(s2Db, 'samples'), where('createdByUid', '==', 'uid-sampler-2')))
      );

      await assertSucceeds(deleteDoc(doc(sysDb, 'whitelist', 'sampler2@gmail.com')));

      // sampler2's active session is immediately denied on both queries and single-doc reads!
      await assertFails(
        getDocs(query(collection(s2Db, 'samples'), where('createdByUid', '==', 'uid-sampler-2')))
      );
      await assertFails(getDoc(doc(s2Db, 'samples', 's_foreign_eden_only')));
    });

    await step('5.3 System Admin full queries (`samples`, `sample_lab_internal`, `whitelist`, `activity_logs`) succeed cleanly', async () => {
      const sysDb = testEnv
        .authenticatedContext('uid-sysadmin', googleToken('sysadmin@gmail.com', 'אדמין'))
        .firestore();

      const allSamples = await assertSucceeds(
        getDocs(query(collection(sysDb, 'samples'), orderBy('date', 'desc')))
      );
      assert.equal(allSamples.docs.length >= 9, true);
      await assertSucceeds(getDocs(collection(sysDb, 'sample_lab_internal')));
      await assertSucceeds(getDocs(collection(sysDb, 'whitelist')));
      await assertSucceeds(getDocs(collection(sysDb, 'activity_logs')));
    });

    await step('5.4 Lab Matrix Lock, Matrix Batch Save & Manual Save Coordination (`canAccessMatrix`, `lab_locks`, `sample_lab_internal`)', async () => {
      const biDb = testEnv
        .authenticatedContext('uid-barilan-mgr', googleToken('barilan.mgr@gmail.com', 'יריב'))
        .firestore();
      const edenDb = testEnv
        .authenticatedContext('uid-eden-mgr', googleToken('eden.mgr@gmail.com', 'נדב'))
        .firestore();

      // 1. Eden manager has `canAccessMatrix: false` -> blocked from acquiring matrix lock!
      await assertFails(
        setDoc(doc(edenDb, 'lab_locks', 'eden'), {
          labKey: 'eden',
          labName: LAB_EDEN,
          isActive: true,
          holderUid: 'uid-eden-mgr',
          holderEmail: 'eden.mgr@gmail.com',
          holderName: 'נדב',
          lockToken: 'tok-eden-1',
          acquiredAt: serverTimestamp(),
          heartbeatAt: serverTimestamp(),
        })
      );

      // 2. Bar-Ilan manager (`canAccessMatrix: true`) acquires `lab_locks/bar_ilan`
      await assertSucceeds(
        setDoc(doc(biDb, 'lab_locks', 'bar_ilan'), {
          labKey: 'bar_ilan',
          labName: LAB_BAR_ILAN,
          isActive: true,
          holderUid: 'uid-barilan-mgr',
          holderEmail: 'barilan.mgr@gmail.com',
          holderName: 'יריב',
          lockToken: 'tok-bi-valid-1',
          acquiredAt: serverTimestamp(),
          heartbeatAt: serverTimestamp(),
        })
      );

      // 3. While lock is active, manual result edit (without MATRIX editSource + valid lockToken) is blocked!
      await assertFails(
        updateDoc(doc(biDb, 'samples', 's_barilan_mgr_created_own_lab'), {
          results: [{ id: 't1', material: 'Switch', dosage: '10', unit: 'ppm', category: 'רגיש (S)', date: '2026-12-17', published: true }],
          resultsRevision: 1,
        })
      );

      // 4. Matrix write with WRONG lockToken in `sample_lab_internal` is blocked!
      await assertFails(
        runTransaction(biDb, async (tx) => {
          const sRef = doc(biDb, 'samples', 's_barilan_mgr_created_own_lab');
          const iRef = doc(biDb, 'sample_lab_internal', 's_barilan_mgr_created_own_lab');
          const sSnap = await tx.get(sRef);
          const iSnap = await tx.get(iRef);
          tx.update(sRef, {
            results: [{ id: 't1', material: 'Switch', dosage: '10', unit: 'ppm', category: 'רגיש (S)', date: '2026-12-17', published: true }],
            resultsRevision: (sSnap.data().resultsRevision ?? 0) + 1,
          });
          tx.update(iRef, {
            ...iSnap.data(),
            editSource: 'MATRIX',
            lastLockToken: 'tok-WRONG',
            resultsRevision: (sSnap.data().resultsRevision ?? 0) + 1,
            updatedAt: serverTimestamp(),
          });
        })
      );

      // 5. Full atomic Matrix Batch Save transaction (`samples` + `sample_lab_internal` + `public_map_samples` + `lab_save_batches` + `lab_audit_events` + `lab_locks` heartbeat) SUCCEEDS!
      await assertSucceeds(
        runTransaction(biDb, async (tx) => {
          const sRef = doc(biDb, 'samples', 's_barilan_mgr_created_own_lab');
          const iRef = doc(biDb, 'sample_lab_internal', 's_barilan_mgr_created_own_lab');
          const pRef = doc(biDb, 'public_map_samples', 's_barilan_mgr_created_own_lab');
          const lockRef = doc(biDb, 'lab_locks', 'bar_ilan');
          const sSnap = await tx.get(sRef);
          const iSnap = await tx.get(iRef);
          const sData = sSnap.data();
          const nextRev = (sData.resultsRevision ?? 0) + 1;
          const publishedResults = [
            { id: 't1', material: 'Switch', dosage: '10', unit: 'ppm', category: 'רגיש (S)', date: '2026-12-17', published: true },
          ];

          tx.update(sRef, {
            status: 'בבדיקה',
            results: publishedResults,
            resultsRevision: nextRev,
          });
          tx.update(iRef, {
            ...iSnap.data(),
            fullActiveResults: [
              { ...publishedResults[0], createdByEmail: 'barilan.mgr@gmail.com', createdByUid: 'uid-barilan-mgr' },
            ],
            resultsRevision: nextRev,
            editSource: 'MATRIX',
            lastLockToken: 'tok-bi-valid-1',
            updatedAt: serverTimestamp(),
            history: [
              ...iSnap.data().history,
              { id: 'ev-2', timestamp: '2026-12-17T12:00:00Z', type: 'RESULT_ADDED', user: 'יריב', description: 'שמירת מטריצה' },
            ],
          });
          tx.set(pRef, {
            internalId: sData.internalId,
            date: sData.date,
            region: sData.region,
            crop: sData.crop,
            pathogen: sData.pathogen,
            coordinates: sData.coordinates,
            labStatus: 'פעילה',
            isArchived: false,
            results: [{ id: 't1', material: 'Switch', dosage: '10', unit: 'ppm', category: 'רגיש (S)', date: '2026-12-17' }],
          });
          tx.set(doc(biDb, 'lab_save_batches', 'batch-test-1'), {
            id: 'batch-test-1',
            labKey: 'bar_ilan',
            lab: LAB_BAR_ILAN,
            actorUid: 'uid-barilan-mgr',
            status: 'COMPLETED',
            serverTimestamp: serverTimestamp(),
          });
          tx.set(doc(biDb, 'lab_audit_events', 'aud-test-1'), {
            id: 'aud-test-1',
            labKey: 'bar_ilan',
            lab: LAB_BAR_ILAN,
            actorUid: 'uid-barilan-mgr',
            actionType: 'BATCH_SAVED',
            serverTimestamp: serverTimestamp(),
          });
          tx.update(lockRef, {
            labKey: 'bar_ilan',
            holderUid: 'uid-barilan-mgr',
            isActive: true,
            heartbeatAt: serverTimestamp(),
          });
        })
      );

      // 6. Release lock -> manual save (`addResult`) succeeds again!
      await assertSucceeds(
        updateDoc(doc(biDb, 'lab_locks', 'bar_ilan'), {
          labKey: 'bar_ilan',
          holderUid: 'uid-barilan-mgr',
          isActive: false,
          heartbeatAt: serverTimestamp(),
        })
      );
      await assertSucceeds(
        updateDoc(doc(biDb, 'samples', 's_barilan_mgr_created_own_lab'), {
          status: 'הושלם',
        })
      );
    });

    console.log(`\n✅ ALL ${passed} FIRESTORE EMULATOR SECURITY & QUERY TESTS PASSED!\n`);
  } finally {
    await testEnv.cleanup();
  }
}

runAllTests().catch((err) => {
  console.error('\n❌ SECURITY RULES TEST SUITE FAILED:', err);
  process.exit(1);
});
