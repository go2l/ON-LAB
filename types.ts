export type Role = 'FIELD_AGENT' | 'LAB_RESEARCHER' | 'MANAGER';

export enum Region {
  ARAVA = 'ערבה',
  JORDAN_VALLEY = 'בקעת הירדן',
  BESOR = 'חבל הבשור',
  WESTERN_NEGEV = 'נגב מערבי',
  BEIT_SHEAN = 'עמק בית שאן',
  GALILEE = 'גליל עליון',
  GOLAN = 'גולן',
  JEZREEL_VALLEY = 'עמק יזרעאל',
  COASTAL_PLAIN = 'מישור החוף',
  SHEFELAH = 'שפלה',
  CENTRAL_NEGEV = 'נגב מרכזי',
  NORTHERN_NEGEV = 'נגב צפוני',
  SHOMRON = 'שומרון',
  JUDEA = 'יהודה',
  CARMEL = 'כרמל'
}

export enum Crop {
  PEPPER = 'פלפל',
  CUCUMBER = 'מלפפון',
  TOMATO = 'עגבנייה',
  EGGPLANT = 'חציל',
  BASIL = 'בזיליקום',
  STRAWBERRY = 'תות שדה'
}

export enum Pathogen {
  BOTRYTIS = 'Botrytis cinerea',
  PODOSPHAERA = 'Podosphaera xanthii',
  ALTERNARIA = 'Alternaria alternata'
}

export enum SampleStatus {
  SENT = 'נשלחה',
  PENDING_LAB_CONFIRMATION = 'ממתינה לאישור קבלה במעבדה',
  RECEIVED_LAB = 'התקבל במעבדה',
  IN_TESTING = 'בתהליך בדיקה',
  RESULTS_ENTERED = 'תוצאות הוזנו'
}

export enum ResistanceCategory {
  HS = 'HS (רגיש מאוד)',
  S = 'S (רגיש)',
  RS = 'RS (רגישות מופחתת)',
  T = 'T (סביל)',
  R = 'R (עמיד)'
}

export enum CultivationSystem {
  GREENHOUSE = 'חממה',
  OPEN_FIELD = 'שדה פתוח',
  NET_HOUSE = 'בית רשת',
  TUNNEL = 'מנהרה',
  OTHER = 'אחר'
}

export enum ApplicationMethod {
  SPRAYING = 'ריסוס',
  DRENCHING = 'הגמעה', // Added Drenching
  DRIP = 'טפטוף',
  POWDER = 'אבקה',
  SOAKING = 'השרייה',
  OTHER = 'אחר'
}

export interface PesticideTreatment {
  id: string;
  material: string;
  date: string;
  dosage: string;
  method: ApplicationMethod;
}

export interface GeoPoint {
  lat: number;
  lng: number;
}

export interface SampleEvent {
  id: string;
  timestamp: string;
  type:
    | 'CREATED'
    | 'STATUS_CHANGE'
    | 'RESULT_ADDED'
    | 'RESULT_UPDATED'
    | 'RESULT_CANCELLED'
    | 'RESULT_RESTORED'
    | 'LAB_CONFIRMATION'
    | 'NOTE_ADDED'
    | 'PUBLISHED_TO_MAP'
    | 'UNPUBLISHED_FROM_MAP'
    | 'LAB_REASSIGNED';
  user: string;
  description: string;
}

export interface SampleIsolate {
  id: string;
  sampleId: string;
  label: string; // e.g., P004-A
  notes?: string;
  createdAt?: string;
  createdBy?: string;
}

export interface TestServerTimestampMeta {
  createdAt?: any; // Firestore serverTimestamp
  updatedAt?: any; // Firestore serverTimestamp
  cancelledAt?: any; // Firestore serverTimestamp
}

export interface Sample {
  id: string;
  internalId: string;
  collectorName: string;
  collectorPhone: string;
  collectorEmail: string;
  additionalCollectorEmail?: string | null;
  createdByUid?: string | null;
  createdByEmail?: string | null;
  date: string; // ISO string
  region: Region;
  crop: string; // Changed from enum to string for flexibility
  variety: string;
  cultivationSystem: string; // Changed from enum to string for flexibility
  pathogen: Pathogen;
  coordinates: GeoPoint;
  status: SampleStatus;
  isArchived?: boolean; // New flag for archive visibility
  notes?: string;
  imageUrl?: string;
  municipality?: string;
  plotName?: string;
  lab?: string;
  priority?: string;
  pesticideHistory: PesticideTreatment[];
  history: SampleEvent[]; // New history audit trail
  results?: SensitivityTest[]; // Integrated lab results provided by Firestore
  labStatus?: 'פעילה' | 'בשימור' | 'נהרסה' | 'לא רלוונטי';
  fieldTrials?: FieldTrialTest[];
  // Optional backward-compatible extensions for Lab Matrix & Concurrency:
  isolates?: SampleIsolate[];
  resultsRevision?: number;
  testServerMeta?: Record<string, TestServerTimestampMeta>;
  lastLockToken?: string | null;
  editSource?: 'MATRIX' | 'MANUAL_FORM' | null;
}

/**
 * Lab-internal protected companion document (`sample_lab_internal/{sampleId}`).
 * Read/write restricted strictly at the Firestore Rules level to System Admin
 * and the Lab Manager of the sample's assigned lab (`isLabManagerForLab(lab)`).
 * NEVER downloaded by field samplers or managers of other labs.
 */
export interface SampleLabInternalDoc {
  sampleId: string;
  internalId: string;
  lab: string;
  history: SampleEvent[];
  fieldTrials: FieldTrialTest[];
  cancelledResults: SensitivityTest[];
  isolates: SampleIsolate[];
  resultsRevision: number;
  testServerMeta: Record<string, TestServerTimestampMeta>;
  lastLockToken: string | null;
  editSource: 'MATRIX' | 'MANUAL_FORM' | null;
  updatedAt?: any;
}

/**
 * Atomic per-series sample ID counter (`sample_counters/{prefix}` where prefix in 'B' | 'P' | 'A').
 * Guarantees monotonic unique `internalId` allocation without exposing all `samples` to samplers.
 */
export interface SampleSeriesCounterDoc {
  prefix: 'B' | 'P' | 'A';
  lastNumber: number;
  lastSampleId: string | null;
  lastInternalId: string | null;
  updatedAt: any;
  updatedByUid: string;
}

export interface Isolate {
  id: string;
  sampleId: string;
  labId: string; // e.g., LAB-001
  creationDate: string;
}

export interface SensitivityTest {
  id: string;
  material: string;
  dosage: string;
  unit?: string; // Defaults to 'PPM' when omitted on legacy records
  category: ResistanceCategory;
  date: string; // User-entered test execution date (ISO or YYYY-MM-DD)
  user: string; // Test performer ("מבצע הבדיקה")
  notes?: string;
  published?: boolean;
  // Backward-compatible optional matrix & audit fields:
  isolateId?: string | null;
  isolateLabel?: string | null;
  roundId?: string | null;
  replicateNumber?: number | null;
  version?: number; // Defaults to 1 on legacy records
  createdByUid?: string | null;
  createdByEmail?: string | null;
  createdByName?: string | null;
  updatedByUid?: string | null;
  updatedByEmail?: string | null;
  updatedByName?: string | null;
  isCancelled?: boolean;
  cancelledReason?: string | null;
  cancelledByEmail?: string | null;
  cancelledByName?: string | null;
  lastSaveBatchId?: string | null;
}

export type LabDocKey = 'bar_ilan' | 'eden';

export interface LabEditLock {
  labKey: LabDocKey;
  lab: string;
  isActive: boolean;
  holderUid: string;
  holderEmail: string;
  holderName: string;
  sessionId: string;
  lockToken: string;
  acquiredAt: any; // Firestore Timestamp
  heartbeatAt: any; // Firestore Timestamp
  expiresAt: any; // Firestore Timestamp
  releasedReason?: string | null;
  releasedByEmail?: string | null;
}

export interface PlannedMatrixColumn {
  material: string;
  dosage: string;
  unit: string;
}

export interface LabTestRound {
  id: string;
  lab: string;
  labKey: LabDocKey;
  name: string;
  defaultDate: string; // YYYY-MM-DD
  defaultPerformer: string;
  notes?: string;
  plannedColumns?: PlannedMatrixColumn[];
  createdAt: any; // Firestore serverTimestamp
  updatedAt: any; // Firestore serverTimestamp
  createdByUid: string;
  createdByEmail: string;
  createdByName: string;
}

export type AuditSourceType = 'MATRIX' | 'EXCEL_PASTE' | 'MANUAL_FORM' | 'ROLLBACK' | 'LOCK_MANAGER';
export type SaveExecutionStatus = 'IN_PROGRESS' | 'COMPLETED' | 'PARTIAL' | 'FAILED' | 'CONFLICT' | 'ROLLED_BACK';

export interface SavedTestDelta {
  sampleId: string;
  sampleInternalId: string;
  isolateKey: string;
  isolateLabel: string;
  testId: string;
  roundId?: string | null;
  operation: 'CREATE' | 'UPDATE' | 'CANCEL' | 'RESTORE';
  reason?: string | null;
  before: SensitivityTest | null;
  after: SensitivityTest;
  versionBefore: number;
  versionAfter: number;
}

export interface LabSaveBatch {
  id: string;
  idempotencyKey: string;
  lab: string;
  labKey: LabDocKey;
  source: AuditSourceType;
  status: SaveExecutionStatus;
  serverTimestamp: any; // Firestore serverTimestamp (enforced == request.time)
  actorUid: string;
  actorEmail: string;
  actorName: string;
  roundId?: string | null;
  summary: {
    createdCount: number;
    updatedCount: number;
    cancelledCount: number;
    restoredCount: number;
    affectedSamplesCount: number;
  };
  deltas: SavedTestDelta[];
  totalChunks: number;
  completedChunkIndices: number[];
  isEligibleForRollback: boolean;
  rolledBackByBatchId?: string | null;
  rollbackOfBatchId?: string | null;
  rollbackReason?: string | null;
  errorMessage?: string | null;
}

export type LabAuditActionType =
  | 'TEST_CREATED'
  | 'TEST_UPDATED'
  | 'TEST_CANCELLED'
  | 'TEST_RESTORED'
  | 'TEST_PUBLISHED'
  | 'TEST_UNPUBLISHED'
  | 'BATCH_SAVED'
  | 'BATCH_ROLLBACK'
  | 'SAVE_BLOCKED_OR_FAILED'
  | 'ROUND_CREATED'
  | 'ROUND_UPDATED'
  | 'ISOLATE_ADDED'
  | 'LOCK_ACQUIRED'
  | 'LOCK_RELEASED'
  | 'LOCK_EXPIRED'
  | 'LOCK_FORCE_RELEASED'
  | 'MATRIX_EXPORTED';

export interface LabAuditEvent {
  id: string;
  saveBatchId?: string | null;
  actionType: LabAuditActionType;
  serverTimestamp: any; // Firestore serverTimestamp (enforced == request.time)
  actorUid: string;
  actorEmail: string;
  actorName: string;
  lab: string;
  labKey: LabDocKey;
  sampleId?: string | null;
  sampleInternalId?: string | null;
  isolateId?: string | null;
  isolateLabel?: string | null;
  testId?: string | null;
  roundId?: string | null;
  source: AuditSourceType;
  before?: Record<string, any> | null;
  after?: Record<string, any> | null;
  versionBefore?: number | null;
  versionAfter?: number | null;
  reason?: string | null;
  executionStatus: 'SUCCESS' | 'FAILED' | 'CONFLICT' | 'PARTIAL';
  description: string;
}

export interface TestResult {
  id: string;
  isolateId: string;
  tests: SensitivityTest[]; // New structure for detailed sensitivity mapping
  summaryResistance: ResistanceCategory;
}

// Stats for dashboard
export interface ResistanceStat {
  region: string;
  resistantCount: number;
  totalCount: number;
}

export type TrialConclusion = 'עמיד בשטח' | 'רגיש בשטח' | 'תוצאה גבולית';

export interface FieldTrialTest {
  id: string;
  sampleId: string;
  isolateId: string;
  testDate: string;
  plantVariety: string;
  plantCount: number;
  inoculationDate: string;
  treatmentMaterial: string;
  dosage: string;
  diseaseSeverityControl: number; // %
  diseaseSeverityTreated: number; // %
  efficacyRate: number; // %
  phytotoxicity: string;
  conclusion: TrialConclusion;
  notes?: string;
  user: string;
  published?: boolean;
}

// Guidelines CMS Types
export interface GuidelinesTheme {
  fontFamily: string;
  primaryColor: string;
  backgroundColor: string;
  titleSize: number; // in pixels or custom ranges
  textSize: number;  // in pixels or custom ranges
  alignment: 'right' | 'left' | 'center';
  showShadow: boolean;
  showBorder: boolean;
}

export type BlockType = 'text' | 'title' | 'list' | 'image' | 'file' | 'link' | 'card' | 'warning' | 'embed';

export interface GuidelinesBlock {
  id: string;
  type: BlockType;
  title: string;
  content: string; // Sanitized HTML content for editable content
  isHidden: boolean;
  isCollapsed?: boolean;
  icon?: string;
  customBgColor?: string; // hex color or custom color override
  customBorderColor?: string; // hex color or custom border override
  createdAt: string; // ISO string
  createdBy: string;
  updatedAt: string; // ISO string
  updatedBy: string;
  data: {
    mediaId?: string; // Reference to the guidelines_media document
    imageTitle?: string;
    altText?: string;
    fileName?: string;
    fileSize?: string;
    fileDesc?: string;
    url?: string;
    embedType?: 'youtube' | 'google-maps' | 'google-drive';
    items?: string[]; // Used for list items
  };
}

export interface GuidelinesDocument {
  schemaVersion: number;
  theme: GuidelinesTheme;
  blocks: GuidelinesBlock[];
  draftVersion: number;
  publishedVersion: number;
  updatedAt: any; // Firestore serverTimestamp or Date/string
  updatedBy: string;
  publishedAt?: any;
  publishedBy?: string;
}

export interface GuidelinesMedia {
  id: string;
  base64: string;
  type: string; // mime type, e.g. image/jpeg, application/pdf
  fileName: string;
  fileSize: number; // bytes
  altText: string;
  createdAt: any;
  createdBy: string;
}

export interface GuidelinesRevision {
  id: string;
  type: 'published_backup';
  blocks: GuidelinesBlock[];
  theme: GuidelinesTheme;
  version: number;
  timestamp: any;
  createdBy: string;
}

export interface GuidelinesAuditEvent {
  id: string;
  action: 'draft_saved' | 'published' | 'restored' | 'media_uploaded' | 'media_deleted' | 'validation_failed';
  timestamp: any;
  user: string;
}

// ============================================================================
// Disclaimer & User Acceptance Mechanism Types
// ============================================================================

export type DisclaimerVersionStatus = 'active' | 'historical';

export interface DisclaimerVersionDefinition {
  versionId: string;
  version: string;
  title: string;
  paragraphs: readonly string[];
  fullText: string;
  createdAt: string;
  effectiveFrom: string;
  status: DisclaimerVersionStatus;
}

export interface GuestDisclaimerAcceptance {
  accepted: boolean;
  disclaimerVersion: string;
  acceptedAt: string; // Device ISO clock
}

export interface RegisteredDisclaimerAcceptance {
  acceptanceId: string;
  userId: string;
  userEmail?: string;
  userName: string;
  disclaimerVersion: string;
  acceptedAt: any; // Firestore Server Timestamp
  accepted: boolean;
  acceptanceSource: 'registered_user';
}

export type AdminDisclaimerApprovalState =
  | 'APPROVED_CURRENT'
  | 'APPROVED_PREVIOUS'
  | 'NOT_APPROVED';


