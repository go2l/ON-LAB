import { DisclaimerVersionDefinition } from '../types';

/**
 * Central Single Source of Truth for the ON-LAB-IL Disclaimer & Versioning Mechanism.
 *
 * IMPORTANT:
 * - All UI components (Home card, Modal, Footer, Legend, Lab Results screens) and
 *   Excel exports MUST consume text exclusively from this module.
 * - Never modify the text of an existing published version retroactively;
 *   any future wording change requires adding a new version entry and marking
 *   the previous version as 'historical'.
 */

export const DISCLAIMER_SYSTEM_NAME = 'ON-LAB-IL';

export const DISCLAIMER_SHORT_CARD_TITLE = 'הבהרה בדבר משמעות הנתונים';

export const DISCLAIMER_SHORT_CARD_TEXT =
  'הנתונים המוצגים במערכת נועדו לצורכי מחקר וניטור. תוצאות הבדיקות משקפות את תגובת התבדידים בתנאי הבדיקה ואינן מהוות המלצה לשימוש בתכשירי הדברה או קביעה בדבר יעילותם בתנאי שדה.';

export const DISCLAIMER_SHORT_CARD_LINK_LABEL = 'לקריאת ההבהרה המלאה';

export const DISCLAIMER_FOOTER_LINK_LABEL = 'הבהרה בדבר מטרת המיזם ומשמעות הנתונים';

export const DISCLAIMER_FOOTER_FUNDING_TEXT =
  'המיזם ממומן במסגרת קרן התמיכה במו״פים של המדען הראשי של משרד החקלאות וביטחון המזון וקרן קיימת לישראל.';

export const DISCLAIMER_CHECKBOX_LABEL =
  'קראתי והבנתי את ההבהרה בדבר מטרת המיזם ומשמעות הנתונים.';

export const DISCLAIMER_CONFIRM_BUTTON_LABEL = 'אישור והמשך לאתר';

export const DISCLAIMER_LEGEND_CLARIFICATION =
  'הסיווגים מתייחסים לתגובת התבדידים בתנאי הבדיקה.';

export const DISCLAIMER_LAB_CONCENTRATIONS_CLARIFICATION =
  'הריכוזים המוצגים הם ריכוזי הבדיקה במעבדה ואינם מהווים המלצה ליישום בשדה.';

export const DISCLAIMER_EXCEL_SHEET_NAME = 'משמעות הנתונים';

/**
 * Verbatim paragraphs of Version 1.0 (Section 4 — zero alterations, omissions, or rewording).
 */
const V1_0_TITLE = 'הבהרה בדבר מטרת המיזם ומשמעות הנתונים';

const V1_0_PARAGRAPHS: readonly string[] = Object.freeze([
  'המיזם נועד לאפיין את פרופיל הרגישות והעמידות לחומרים פעילים באוכלוסיות גורמי מחלה בגידולים חקלאיים מאזורי גידול שונים בישראל. מטרתו לסייע בניטור שינויים ברגישות, בניהול עמידות ובשימור יעילותם של אמצעי ההדברה לטובת חקלאות ישראל.',
  'הנתונים מבוססים על בדיקות של תבדידים שנאספו משדות, מבתי צמיחה ומחממות. הבדיקות מבוצעות במעבדות המשתתפות באמצעות תכשירים מסחריים, בהתאם לפרוטוקולים, למינונים ולקריטריונים המפורטים לכל בדיקה. סיווגי הרגישות והעמידות מתייחסים לתגובת התבדידים בתנאי הבדיקה לפי הקריטריונים שנקבעו.',
  'מידת הייצוג של אוכלוסיית הפתוגן תלויה בהיקף הדיגום, בפיזורו ובאופן בחירת הדגימות. אין להכליל את הממצאים על כלל אוכלוסיית הפתוגן באזור מסוים מעבר למתחייב מהיקף הדיגום ומתוצאות הבדיקות.',
  'ממצא של עמידות בתבדידים שנבדקו אינו כשלעצמו קביעה כי תכשיר מסחרי אינו יעיל בתנאי שדה. בדומה לכך, ממצא של רגישות אינו מבטיח יעילות הדברה בשדה. אין להסיק מהנתונים מעבר לצירוף הפתוגן, החומר, התבדידים והתנאים שנבדקו, או לפרשם כקביעה גורפת בדבר יעילותו או אי־יעילותו של תכשיר מסחרי.',
  'אזכור חומרים פעילים, תכשירים ושמות מסחריים נועד לזיהוי ולתיעוד מדעי. אין בו משום חסות, העדפה מסחרית או המלצה לרכישה. המידע אינו מחליף שיקול דעת מקצועי של המגדל, מדריך הגידול או הפקח, המותאם לתנאי הגידול.',
  'כל שימוש ממשקי בתכשיר ייעשה בהתאם לרישום ולהוראות התווית התקפים, תוך הקפדה על רוטציה בין חומרים פעילים בעלי מנגנוני פעולה שונים, בהתאם להנחיות הפיקוח המקצועי ולסיווג קבוצות הפעולה לפי קודי FRAC.',
  'המיזם, הגופים והמעבדות המשתתפים בו ואנשי המקצוע הפועלים במסגרתו פועלים להצגת מידע מדויק ואמין. עם זאת, אין הם מתחייבים כי המידע שלם, חף משגיאות או מעודכן בכל עת, או כי השימוש בו ימנע התפתחות עמידות, יפחית את שכיחותה או יבטיח הצלחה או אי-הצלחה בהדברה. גורמים אלה אינם נושאים באחריות לאובדן או לנזק הנובעים משימוש במידע או מהסתמכות עליו.',
  'המיזם ממומן במסגרת קרן התמיכה במו״פים של המדען הראשי של משרד החקלאות וביטחון המזון וקרן קיימת לישראל.',
]);

export const DISCLAIMER_V1_0: DisclaimerVersionDefinition = Object.freeze({
  versionId: 'v1.0',
  version: '1.0',
  title: V1_0_TITLE,
  paragraphs: V1_0_PARAGRAPHS,
  fullText: V1_0_PARAGRAPHS.join('\n\n'),
  createdAt: '2026-12-16T00:00:00.000Z',
  effectiveFrom: '2026-12-16T00:00:00.000Z',
  status: 'active',
});

export const BUILTIN_DISCLAIMER_VERSIONS: Readonly<Record<string, DisclaimerVersionDefinition>> =
  Object.freeze({
    '1.0': DISCLAIMER_V1_0,
  });

export const DEFAULT_ACTIVE_DISCLAIMER_VERSION = '1.0';

export function getBuiltInActiveDisclaimer(): DisclaimerVersionDefinition {
  return DISCLAIMER_V1_0;
}

export function resolveDisclaimerVersion(
  version: string,
  remoteCatalog?: Record<string, DisclaimerVersionDefinition>
): DisclaimerVersionDefinition | null {
  if (remoteCatalog && remoteCatalog[version]) {
    return remoteCatalog[version];
  }
  return BUILTIN_DISCLAIMER_VERSIONS[version] || null;
}

/**
 * Formats any Firestore Timestamp, Date, ISO string, or epoch ms to Israel timezone
 * in 'DD/MM/YYYY, HH:mm' format (e.g. '16/12/2026, 09:00') without mutating raw server values.
 */
export function formatIsraelDateTime(
  ts: any,
  options: { includeSeconds?: boolean } = {}
): string {
  if (!ts) return '—';
  let date: Date | null = null;

  if (typeof ts?.toDate === 'function') {
    date = ts.toDate();
  } else if (typeof ts === 'object' && typeof ts?.seconds === 'number') {
    date = new Date(ts.seconds * 1000);
  } else if (ts instanceof Date) {
    date = ts;
  } else if (typeof ts === 'string' || typeof ts === 'number') {
    date = new Date(ts);
  }

  if (!date || isNaN(date.getTime())) return '—';

  const formatOptions: Intl.DateTimeFormatOptions = {
    timeZone: 'Asia/Jerusalem',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  };

  if (options.includeSeconds) {
    formatOptions.second = '2-digit';
  }

  const parts = new Intl.DateTimeFormat('en-GB', formatOptions).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';

  const base = `${get('day')}/${get('month')}/${get('year')}, ${get('hour')}:${get('minute')}`;
  return options.includeSeconds ? `${base}:${get('second')}` : base;
}

/**
 * Converts a Firestore Timestamp / Date / ISO string to epoch milliseconds for sorting.
 */
export function timestampToMillis(ts: any): number {
  if (!ts) return 0;
  if (typeof ts?.toMillis === 'function') return ts.toMillis();
  if (typeof ts?.toDate === 'function') return ts.toDate().getTime();
  if (typeof ts === 'object' && typeof ts?.seconds === 'number') {
    return ts.seconds * 1000 + Math.floor((ts.nanoseconds || 0) / 1e6);
  }
  const d = new Date(ts);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
