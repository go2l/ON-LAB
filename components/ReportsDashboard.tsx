import React, { useState, useMemo } from 'react';
import { Navigate } from 'react-router-dom';
import { Sample, SensitivityTest, ResistanceCategory } from '../types';
import * as XLSX from 'xlsx';
import { formatDate } from '../utils/dateFormatter';
import { RESISTANCE_COLORS } from '../constants';
import { getActiveSensitivityTests } from '../utils/matrixEngine';
import { isSameLab, stripInvisibleBidiMarks } from '../utils/labs';
import {
    compareFracCodes,
    enforceExcelTextOnFracColumns,
    formatFracLabel,
    getAllKnownFracCodes,
    getFracCode,
    getFracDefinition,
} from '../utils/frac';
import {
    Plus,
    Trash2,
    Settings,
    Download,
    Eye,
    Filter,
    Calendar,
    FlaskConical,
    Database,
    BarChart3,
    ChevronDown,
    ChevronUp,
    RotateCcw,
} from 'lucide-react';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebaseConfig';
import { logActivity } from '../utils/logging';
import { useDisclaimer } from '../context/DisclaimerContext';
import { appendDisclaimerSheetToWorkbook } from '../utils/disclaimerExcel';
import { DISCLAIMER_EXCEL_SHEET_NAME } from '../utils/disclaimerCatalog';
import { LabConcentrationNotice } from './LabConcentrationNotice';
import { FracBadge } from './FracBadge';
import { FracSourceFootnote } from './FracSourceFootnote';
import { useAuth } from '../context/AuthContext';

interface ReportsDashboardProps {
    samples: Sample[];
    results: Record<string, SensitivityTest[]>;
}

type SheetType = 'SAMPLES_FULL' | 'FRAC_RESISTANCE' | 'LAB_RESULTS' | 'PESTICIDES' | 'SUMMARY';

interface SheetConfig {
    id: string;
    type: SheetType;
    name: string;
    isLocked?: boolean;
}

const UNCLASSIFIED_FRAC_KEY = '__UNCLASSIFIED__';
const UNCLASSIFIED_FRAC_LABEL = 'ללא סיווג FRAC';

const ORDERED_CATEGORIES: readonly ResistanceCategory[] = [
    ResistanceCategory.HS,
    ResistanceCategory.S,
    ResistanceCategory.RS,
    ResistanceCategory.T,
    ResistanceCategory.R,
];

interface MaterialBreakdownItem {
    materialName: string;
    samplesCount: number;
    totalTests: number;
    counts: Record<ResistanceCategory, number>;
}

interface FracGroupResistanceStat {
    groupKey: string;
    fracCode: string | null;
    displayGroup: string;
    materials: string[];
    samplesCount: number;
    resistantSamplesCount: number;
    totalTests: number;
    counts: Record<ResistanceCategory, number>;
    materialBreakdown: MaterialBreakdownItem[];
}

function createEmptyCategoryCounts(): Record<ResistanceCategory, number> {
    return {
        [ResistanceCategory.HS]: 0,
        [ResistanceCategory.S]: 0,
        [ResistanceCategory.RS]: 0,
        [ResistanceCategory.T]: 0,
        [ResistanceCategory.R]: 0,
    };
}

function formatPct(part: number, total: number): string {
    if (total <= 0) return '0.0';
    return ((part / total) * 100).toFixed(1);
}

// Helper to get specific dates from history
const getEventDate = (sample: Sample, type: string): string | null => {
    const event = sample.history?.find(e => e.type === type);
    return event ? formatDate(event.timestamp) : null;
};

const LAB_OPTIONS = [
    'כל המעבדות',
    'תחנת עדן - נדב ניצן',
    'בר אילן - יריב בן נעים'
];

export const ReportsDashboard: React.FC<ReportsDashboardProps> = ({ samples, results }) => {
    const { isSystemAdmin, isLabManager, assignedLab, canAccessReports } = useAuth();
    const { activeDisclaimer } = useDisclaimer();

    // 1. Filters State (System Admin can view 'כל המעבדות'; Lab Manager is strictly scoped to their assignedLab!)
    const [selectedLab, setSelectedLab] = useState(() =>
        isLabManager && assignedLab ? assignedLab : 'כל המעבדות'
    );
    const [selectedPathogen, setSelectedPathogen] = useState('ALL');
    const [selectedCrop, setSelectedCrop] = useState('ALL');
    const [selectedFracFilter, setSelectedFracFilter] = useState('ALL');
    const [dateRange, setDateRange] = useState({ start: '', end: '' });
    const [expandedFracGroups, setExpandedFracGroups] = useState<Record<string, boolean>>({});

    // 2. Workbook State (includes default locked Samples sheet + FRAC Resistance report sheet)
    const [sheets, setSheets] = useState<SheetConfig[]>([
        { id: '1', type: 'SAMPLES_FULL', name: 'דגימות - פירוט מלא', isLocked: true },
        { id: '2', type: 'FRAC_RESISTANCE', name: 'עמידות לפי קבוצת FRAC' },
    ]);
    const [activeSheetId, setActiveSheetId] = useState<string>('1');

    // Available filter options from non-archived samples strictly scoped to the user's lab permission
    const nonArchivedSamples = useMemo(
        () =>
            samples.filter((s) => {
                if (s.isArchived) return false;
                if (isSystemAdmin) return true;
                if (isLabManager && assignedLab) return isSameLab(s.lab, assignedLab);
                return false;
            }),
        [samples, isSystemAdmin, isLabManager, assignedLab]
    );

    const availablePathogens = useMemo(
        () => Array.from(new Set(nonArchivedSamples.map((s) => s.pathogen).filter(Boolean))),
        [nonArchivedSamples]
    );

    const availableCrops = useMemo(
        () =>
            Array.from(
                new Set<string>(
                    nonArchivedSamples
                        .map((s) => String(s.crop || '').trim())
                        .filter(Boolean)
                )
            ).sort((a, b) => a.localeCompare(b, 'he-IL')),
        [nonArchivedSamples]
    );

    const availableFracFilterOptions = useMemo(() => {
        const codesSet = new Set<string>(getAllKnownFracCodes());
        let hasUnclassified = false;

        nonArchivedSamples.forEach((s) => {
            getActiveSensitivityTests(s.results).forEach((t) => {
                const code = getFracCode(t.material);
                if (code) codesSet.add(code);
                else hasUnclassified = true;
            });
        });

        const sortedCodes = Array.from(codesSet).sort(compareFracCodes);
        return { sortedCodes, hasUnclassified };
    }, [nonArchivedSamples]);

    const matchesFracFilter = (material: string): boolean => {
        if (selectedFracFilter === 'ALL') return true;
        const code = getFracCode(material);
        if (selectedFracFilter === UNCLASSIFIED_FRAC_KEY) {
            return code === null;
        }
        return code === selectedFracFilter;
    };

    // 3. Filter Logic (exclude archived samples from reports & preview)
    const filteredSamples = useMemo(() => {
        return nonArchivedSamples.filter(sample => {
            // Lab Filter (supports hyphen / en-dash / em-dash variants safely)
            if (
                selectedLab !== 'כל המעבדות' &&
                sample.lab !== selectedLab &&
                !isSameLab(sample.lab, selectedLab)
            ) {
                return false;
            }

            // Pathogen & Crop Filters
            if (selectedPathogen !== 'ALL' && sample.pathogen !== selectedPathogen) return false;
            if (selectedCrop !== 'ALL' && sample.crop !== selectedCrop) return false;

            // Date Filter (Sampling Date)
            if (dateRange.start && new Date(sample.date) < new Date(dateRange.start)) return false;
            if (dateRange.end && new Date(sample.date) > new Date(dateRange.end)) return false;

            // Optional FRAC Group filter: keep samples having at least one active test in that FRAC group
            if (selectedFracFilter !== 'ALL') {
                const sampleActiveTests = getActiveSensitivityTests(sample.results);
                if (!sampleActiveTests.some((t) => matchesFracFilter(t.material))) {
                    return false;
                }
            }

            return true;
        });
    }, [nonArchivedSamples, selectedLab, selectedPathogen, selectedCrop, dateRange, selectedFracFilter]);

    const defaultLabOption = isLabManager && assignedLab ? assignedLab : 'כל המעבדות';
    const availableLabOptions =
        isLabManager && assignedLab ? [assignedLab] : LAB_OPTIONS;

    const hasActiveFilters =
        selectedLab !== defaultLabOption ||
        selectedPathogen !== 'ALL' ||
        selectedCrop !== 'ALL' ||
        selectedFracFilter !== 'ALL' ||
        Boolean(dateRange.start) ||
        Boolean(dateRange.end);

    const resetAllFilters = () => {
        setSelectedLab(defaultLabOption);
        setSelectedPathogen('ALL');
        setSelectedCrop('ALL');
        setSelectedFracFilter('ALL');
        setDateRange({ start: '', end: '' });
    };

    const activeSheet = sheets.find(s => s.id === activeSheetId);

    // Compute aggregated Resistance Levels by FRAC Group
    const fracResistanceStats = useMemo<FracGroupResistanceStat[]>(() => {
        interface InternalGroupAcc {
            fracCode: string | null;
            materialsMap: Map<
                string,
                {
                    displayName: string;
                    sampleIds: Set<string>;
                    totalTests: number;
                    counts: Record<ResistanceCategory, number>;
                }
            >;
            sampleIds: Set<string>;
            resistantSampleIds: Set<string>;
            totalTests: number;
            counts: Record<ResistanceCategory, number>;
        }

        const groupsMap = new Map<string, InternalGroupAcc>();

        filteredSamples.forEach((sample) => {
            const activeTests = getActiveSensitivityTests(sample.results);
            activeTests.forEach((test) => {
                if (!matchesFracFilter(test.material)) return;

                const code = getFracCode(test.material);
                const groupKey = code ?? UNCLASSIFIED_FRAC_KEY;
                const canonicalDef = getFracDefinition(test.material);
                const displayMaterial =
                    canonicalDef?.canonicalName ||
                    stripInvisibleBidiMarks(test.material).trim() ||
                    'לא צוין';
                const matKey = displayMaterial.toLowerCase();

                if (!groupsMap.has(groupKey)) {
                    groupsMap.set(groupKey, {
                        fracCode: code,
                        materialsMap: new Map(),
                        sampleIds: new Set(),
                        resistantSampleIds: new Set(),
                        totalTests: 0,
                        counts: createEmptyCategoryCounts(),
                    });
                }

                const acc = groupsMap.get(groupKey)!;
                acc.totalTests += 1;
                acc.sampleIds.add(sample.id);
                if (test.category in acc.counts) {
                    acc.counts[test.category] += 1;
                }
                if (test.category === ResistanceCategory.R) {
                    acc.resistantSampleIds.add(sample.id);
                }

                if (!acc.materialsMap.has(matKey)) {
                    acc.materialsMap.set(matKey, {
                        displayName: displayMaterial,
                        sampleIds: new Set(),
                        totalTests: 0,
                        counts: createEmptyCategoryCounts(),
                    });
                }
                const matAcc = acc.materialsMap.get(matKey)!;
                matAcc.totalTests += 1;
                matAcc.sampleIds.add(sample.id);
                if (test.category in matAcc.counts) {
                    matAcc.counts[test.category] += 1;
                }
            });
        });

        const list: FracGroupResistanceStat[] = [];
        groupsMap.forEach((acc, groupKey) => {
            const materialBreakdown: MaterialBreakdownItem[] = Array.from(acc.materialsMap.values())
                .sort((a, b) => a.displayName.localeCompare(b.displayName, 'en'))
                .map((m) => ({
                    materialName: m.displayName,
                    samplesCount: m.sampleIds.size,
                    totalTests: m.totalTests,
                    counts: m.counts,
                }));

            list.push({
                groupKey,
                fracCode: acc.fracCode,
                displayGroup: acc.fracCode ? acc.fracCode : UNCLASSIFIED_FRAC_LABEL,
                materials: materialBreakdown.map((m) => m.materialName),
                samplesCount: acc.sampleIds.size,
                resistantSamplesCount: acc.resistantSampleIds.size,
                totalTests: acc.totalTests,
                counts: acc.counts,
                materialBreakdown,
            });
        });

        list.sort((a, b) => {
            if (a.fracCode === null && b.fracCode === null) return 0;
            if (a.fracCode === null) return 1;
            if (b.fracCode === null) return -1;
            return compareFracCodes(a.fracCode, b.fracCode);
        });

        return list;
    }, [filteredSamples, selectedFracFilter]);

    // 4. Data Generation Helpers
    const generateSheetData = (sheet: SheetConfig) => {
        // Find all unique materials AND dosages that were actually tested (active non-cancelled tests)
        const testedTestsMap = new Map<string, { material: string, dosage: string }>();
        filteredSamples.forEach(s => {
            getActiveSensitivityTests(s.results).forEach(t => {
                if (!matchesFracFilter(t.material)) return;
                const key = `${t.material}|${t.dosage}`;
                if (!testedTestsMap.has(key)) {
                    testedTestsMap.set(key, { material: t.material, dosage: t.dosage });
                }
            });
        });
        const uniqueTests = Array.from(testedTestsMap.values()).sort((a, b) => a.material.localeCompare(b.material) || a.dosage.localeCompare(b.dosage));

        switch (sheet.type) {
            case 'SAMPLES_FULL':
                return filteredSamples.map(sample => {
                    const sampleResults = getActiveSensitivityTests(sample.results).filter((t) =>
                        matchesFracFilter(t.material)
                    );
                    const worst = sampleResults.find(t => t.category === ResistanceCategory.R) ? 'R' :
                        sampleResults.find(t => t.category === ResistanceCategory.T) ? 'T' : '';

                    const row: any = {
                        'מזהה דגימה': sample.internalId,
                        'סטטוס': sample.status,
                        'סטטוס דגימה במעבדה': sample.labStatus || 'פעילה',
                        'תאריך דיגום': formatDate(sample.date),
                        'תאריך קבלה': getEventDate(sample, 'LAB_CONFIRMATION') || '-',
                        'דוגם': sample.collectorName,
                        'טלפון דוגם': sample.collectorPhone,
                        'דוא״ל דוגם': sample.collectorEmail,
                        'אזור': sample.region,
                        'יישוב': sample.municipality || '-',
                        'חלקה': sample.plotName || '-',
                        'נ.צ.': `${sample.coordinates.lat.toFixed(4)}, ${sample.coordinates.lng.toFixed(4)}`,
                        'גידול': sample.crop,
                        'זן': sample.variety || '-',
                        'שיטת גידול': sample.cultivationSystem || '-',
                        'פתוגן': sample.pathogen,
                        'מעבדה': sample.lab,
                        'מספר טיפולים': sample.pesticideHistory.length,
                        'מספר בדיקות': sampleResults.length,
                        'קטגוריית עמידות': worst
                    };

                    // Add columns for each tested material and dosage (preserving existing columns unchanged)
                    uniqueTests.forEach(testDef => {
                        const testForMat = sampleResults.find(t => t.material === testDef.material && t.dosage === testDef.dosage);
                        const colName = `${testDef.material} (${testDef.dosage} PPM)`;
                        if (testForMat) {
                            row[`${colName} - תוצאה`] = testForMat.category;
                        } else {
                            row[`${colName} - תוצאה`] = '-';
                        }
                    });

                    return row;
                });

            case 'FRAC_RESISTANCE':
                return fracResistanceStats.map((stat) => {
                    const reducedOrAbove =
                        stat.counts[ResistanceCategory.RS] +
                        stat.counts[ResistanceCategory.T] +
                        stat.counts[ResistanceCategory.R];

                    return {
                        'FRAC Group': String(stat.displayGroup),
                        'חומרים פעילים בקבוצה': stat.materials.join(', '),
                        'דגימות שנבדקו': stat.samplesCount,
                        'סה״כ בדיקות': stat.totalTests,
                        'HS - רגיש מאוד': `${stat.counts[ResistanceCategory.HS]} (${formatPct(stat.counts[ResistanceCategory.HS], stat.totalTests)}%)`,
                        'S - רגיש': `${stat.counts[ResistanceCategory.S]} (${formatPct(stat.counts[ResistanceCategory.S], stat.totalTests)}%)`,
                        'RS - רגישות מופחתת': `${stat.counts[ResistanceCategory.RS]} (${formatPct(stat.counts[ResistanceCategory.RS], stat.totalTests)}%)`,
                        'T - סביל': `${stat.counts[ResistanceCategory.T]} (${formatPct(stat.counts[ResistanceCategory.T], stat.totalTests)}%)`,
                        'R - עמיד': `${stat.counts[ResistanceCategory.R]} (${formatPct(stat.counts[ResistanceCategory.R], stat.totalTests)}%)`,
                        'שיעור עמידות R (%)': `${formatPct(stat.counts[ResistanceCategory.R], stat.totalTests)}%`,
                        'רגישות מופחתת ומעלה RS+T+R (%)': `${formatPct(reducedOrAbove, stat.totalTests)}%`,
                    };
                });

            case 'LAB_RESULTS':
                return filteredSamples.flatMap(sample => {
                    const sampleRes = getActiveSensitivityTests(sample.results).filter((t) =>
                        matchesFracFilter(t.material)
                    );
                    return sampleRes.map(test => ({
                        'מזהה דגימה': sample.internalId,
                        'חומר': test.material,
                        'FRAC Group': String(getFracCode(test.material) ?? ''),
                        'מינון (PPM)': test.dosage,
                        'קטגוריה': test.category,
                        'תאריך בדיקה': formatDate(test.date),
                        'מבצע': test.user ? test.user.split('@')[0] : '-',
                        'הערות': test.notes || '-'
                    }));
                });

            case 'PESTICIDES':
                return filteredSamples.flatMap(sample => {
                    return sample.pesticideHistory.map(p => ({
                        'מזהה דגימה': sample.internalId,
                        'תאריך טיפול': p.date,
                        'חומר': p.material,
                        'מינון': p.dosage,
                        'שיטה': p.method
                    }));
                });

            case 'SUMMARY': {
                // Creating a pivot-like summary
                const summary: any[] = [];
                const groups = new Map();

                filteredSamples.forEach(s => {
                    const key = `${s.lab}|${s.region}|${s.crop}`;
                    if (!groups.has(key)) {
                        groups.set(key, {
                            lab: s.lab,
                            region: s.region,
                            crop: s.crop,
                            total: 0,
                            resistant: 0,
                            materials: {} as Record<string, number>
                        });
                    }
                    const group = groups.get(key);
                    group.total++;

                    const sampleResults = getActiveSensitivityTests(s.results).filter((t) =>
                        matchesFracFilter(t.material)
                    );
                    let isAnyResistant = false;

                    sampleResults.forEach(test => {
                        if (test.category === ResistanceCategory.R) {
                            isAnyResistant = true;
                            const testKey = `${test.material}|${test.dosage}`;
                            group.materials[testKey] = (group.materials[testKey] || 0) + 1;
                        }
                    });

                    if (isAnyResistant) {
                        group.resistant++;
                    }
                });

                groups.forEach(g => {
                    const row: any = {
                        'מעבדה': g.lab,
                        'אזור': g.region,
                        'גידול': g.crop,
                        'סה״כ דגימות': g.total,
                        'דגימות עם עמידות': g.resistant,
                        'אחוז עמידות': `${((g.resistant / g.total) * 100).toFixed(1)}%`
                    };

                    uniqueTests.forEach(testDef => {
                        const testKey = `${testDef.material}|${testDef.dosage}`;
                        const count = g.materials[testKey] || 0;
                        const pct = g.total > 0 ? ((count / g.total) * 100).toFixed(1) : "0.0";
                        const colName = `${testDef.material} (${testDef.dosage} PPM)`;
                        row[`עמידות ל-${colName} (כמות)`] = count;
                        row[`עמידות ל-${colName} (%)`] = `${pct}%`;
                    });

                    summary.push(row);
                });
                return summary;
            }

            default:
                return [];
        }
    };

    const previewData = useMemo(() => {
        if (!activeSheet) return [];
        return generateSheetData(activeSheet);
    }, [activeSheet, filteredSamples, results, fracResistanceStats, selectedFracFilter]);

    const handleAddSheet = (type: SheetType) => {
        const nameMap: Record<SheetType, string> = {
            'SAMPLES_FULL': 'פירוט מלא',
            'FRAC_RESISTANCE': 'עמידות לפי FRAC',
            'LAB_RESULTS': 'תוצאות מעבדה',
            'PESTICIDES': 'טיפולי הדברה',
            'SUMMARY': 'סיכום מנהלים'
        };
        const existingCount = sheets.filter(s => s.type === type).length;
        const newId = Date.now().toString();
        const newSheet: SheetConfig = {
            id: newId,
            type,
            name: existingCount === 0 ? nameMap[type] : `${nameMap[type]} ${existingCount + 1}`
        };
        setSheets([...sheets, newSheet]);
        setActiveSheetId(newId);
    };

    const handleFocusOrAddFracSheet = () => {
        const existing = sheets.find((s) => s.type === 'FRAC_RESISTANCE');
        if (existing) {
            setActiveSheetId(existing.id);
        } else {
            handleAddSheet('FRAC_RESISTANCE');
        }
    };

    const handleRemoveSheet = (id: string) => {
        const sheet = sheets.find(s => s.id === id);
        if (sheet?.isLocked) return;

        const newSheets = sheets.filter(s => s.id !== id);
        setSheets(newSheets);
        if (activeSheetId === id) setActiveSheetId(newSheets[0].id);
    };

    const handleExport = async () => {
        const wb = XLSX.utils.book_new();
        wb.Workbook = { Views: [{ RTL: true }] };

        sheets.forEach(sheet => {
            const data = generateSheetData(sheet);
            const ws = XLSX.utils.json_to_sheet(data);

            // Enforce strict Excel string/text format ('@') on all 'FRAC Group' cells (Section 5)
            enforceExcelTextOnFracColumns(ws, ['FRAC Group']);

            // Set styles / RTL
            if (!ws['!views']) ws['!views'] = [];
            ws['!views'].push({ rightToLeft: true });

            // Auto-width columns (heuristic)
            if (data.length > 0) {
                const colWidths = Object.keys(data[0]).map(key => ({ wch: Math.max(key.length + 5, 15) }));
                ws['!cols'] = colWidths;
            }

            XLSX.utils.book_append_sheet(wb, ws, sheet.name.slice(0, 31));
        });

        // Always append the separate 'משמעות הנתונים' sheet without altering data tables (Section 18)
        appendDisclaimerSheetToWorkbook(wb, activeDisclaimer);

        const fileName = `ON-LAB-IL_Reports_${new Date().toISOString().split('T')[0]}.xlsx`;
        XLSX.writeFile(wb, fileName);
        await logActivity('EXPORT_DATA', {
            type: 'EXCEL',
            sheets: [...sheets.map(s => s.name), DISCLAIMER_EXCEL_SHEET_NAME],
            disclaimerVersion: activeDisclaimer.version,
        });
    };

    const handleFullBackup = async () => {
        if (!isSystemAdmin) return;

        try {
            const timestamp = new Date().toISOString();

            // 1. Fetch Samples & Protected Internal Lab Companion Docs
            const [samplesSnap, sampleLabInternalSnap, sampleCountersSnap, publicMapSnap] =
                await Promise.all([
                    getDocs(collection(db, 'samples')),
                    getDocs(collection(db, 'sample_lab_internal')),
                    getDocs(collection(db, 'sample_counters')),
                    getDocs(collection(db, 'public_map_samples')),
                ]);
            const samplesData = samplesSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            const sampleLabInternalData = sampleLabInternalSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            const sampleCountersData = sampleCountersSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            const publicMapSamplesData = publicMapSnap.docs.map(d => ({ id: d.id, ...d.data() }));

            // 2. Fetch Users
            const usersSnap = await getDocs(collection(db, 'users'));
            const usersData = usersSnap.docs.map(d => ({ id: d.id, ...d.data() }));

            // 3. Fetch Whitelist
            const whitelistSnap = await getDocs(collection(db, 'whitelist'));
            const whitelistData = whitelistSnap.docs.map(d => ({ id: d.id, ...d.data() }));

            const backupData = {
                metadata: {
                    version: '2.0',
                    exportDate: timestamp,
                    exportedBy: 'admin'
                },
                samples: samplesData,
                sample_lab_internal: sampleLabInternalData,
                sample_counters: sampleCountersData,
                public_map_samples: publicMapSamplesData,
                users: usersData,
                whitelist: whitelistData
            };

            const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `ON-LAB-IL_Full_Backup_${timestamp.split('T')[0]}.json`;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);

            await logActivity('SYSTEM_BACKUP', { type: 'JSON_FULL' });

        } catch (e) {
            console.error('Backup failed:', e);
            alert('שגיאה ביצירת גיבוי: ' + e);
        }
    };

    // Helper to extract material name from pivoted UI preview column headers without altering exported header keys
    const extractMaterialFromPreviewHeader = (headerKey: string): string | null => {
        // Matches e.g. "Azoxystrobin (500 PPM) - תוצאה" or "עמידות ל-Azoxystrobin (500 PPM) (כמות)"
        const summaryMatch = headerKey.match(/^עמידות ל-(.+?)\s*\([^)]*PPM\)/i);
        if (summaryMatch) return summaryMatch[1].trim();
        const fullMatch = headerKey.match(/^(.+?)\s*\([^)]*PPM\)\s*-\s*תוצאה$/i);
        if (fullMatch) return fullMatch[1].trim();
        return null;
    };

    const previewHeaders = useMemo(
        () => (previewData.length > 0 ? Object.keys(previewData[0]) : []),
        [previewData]
    );

    if (!canAccessReports) {
        return <Navigate to="/" replace />;
    }

    return (
        <div className="min-h-[calc(100vh-100px)] lg:h-[calc(100vh-100px)] flex flex-col lg:flex-row gap-6 p-4 md:p-6 animate-fade-in text-right font-sans" dir="rtl">

            {/* 1. LEFT PANEL: Filters */}
            <div className="w-full lg:w-1/4 bg-white rounded-[32px] p-6 shadow-sm border border-slate-100 flex flex-col gap-5">
                <div className="flex items-start justify-between gap-2">
                    <div>
                        <h2 className="text-xl font-black text-slate-800 flex items-center gap-2 mb-1">
                            <Filter className="w-5 h-5 text-blue-600" />
                            סינון נתונים
                        </h2>
                        <p className="text-xs text-slate-500">הגדרת היקף הנתונים לדו״ח</p>
                    </div>
                    {hasActiveFilters && (
                        <button
                            type="button"
                            onClick={resetAllFilters}
                            className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:text-blue-800 bg-blue-50 px-2.5 py-1 rounded-lg"
                        >
                            <RotateCcw className="w-3 h-3" />
                            נקה
                        </button>
                    )}
                </div>

                <div className="space-y-4 overflow-y-auto pr-1">
                    <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">מעבדה קולטת</label>
                        <select
                            value={isLabManager && assignedLab ? assignedLab : selectedLab}
                            onChange={(e) => setSelectedLab(e.target.value)}
                            disabled={Boolean(isLabManager && assignedLab)}
                            className="input-clean w-full text-sm py-2 disabled:opacity-75"
                        >
                            {availableLabOptions.map(opt => <option key={opt} value={opt}>{opt}</option>)}
                        </select>
                    </div>

                    <div className="space-y-1.5">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">קבוצת FRAC</label>
                        <select
                            value={selectedFracFilter}
                            onChange={(e) => setSelectedFracFilter(e.target.value)}
                            data-testid="reports-frac-filter"
                            className="input-clean w-full text-sm py-2 font-bold"
                        >
                            <option value="ALL">כל קבוצות ה-FRAC</option>
                            {availableFracFilterOptions.sortedCodes.map((code) => (
                                <option key={code} value={code}>
                                    {formatFracLabel(code)}
                                </option>
                            ))}
                            {availableFracFilterOptions.hasUnclassified && (
                                <option value={UNCLASSIFIED_FRAC_KEY}>{UNCLASSIFIED_FRAC_LABEL}</option>
                            )}
                        </select>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-1 gap-3">
                        <div className="space-y-1.5">
                            <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">פתוגן</label>
                            <select
                                value={selectedPathogen}
                                onChange={(e) => setSelectedPathogen(e.target.value)}
                                className="input-clean w-full text-xs py-2"
                            >
                                <option value="ALL">כל הפתוגנים</option>
                                {availablePathogens.map((p) => (
                                    <option key={p} value={p}>{p}</option>
                                ))}
                            </select>
                        </div>

                        <div className="space-y-1.5">
                            <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">גידול</label>
                            <select
                                value={selectedCrop}
                                onChange={(e) => setSelectedCrop(e.target.value)}
                                className="input-clean w-full text-xs py-2"
                            >
                                <option value="ALL">כל הגידולים</option>
                                {availableCrops.map((c) => (
                                    <option key={c} value={c}>{c}</option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div className="space-y-2">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">טווח תאריכי דגימה</label>
                        <div className="space-y-2">
                            <div className="relative">
                                <Calendar className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                                <input
                                    type="date"
                                    value={dateRange.start}
                                    onChange={(e) => setDateRange({ ...dateRange, start: e.target.value })}
                                    className="input-clean w-full pl-10 text-xs"
                                    placeholder="מתאריך"
                                />
                            </div>
                            <div className="relative">
                                <Calendar className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                                <input
                                    type="date"
                                    value={dateRange.end}
                                    onChange={(e) => setDateRange({ ...dateRange, end: e.target.value })}
                                    className="input-clean w-full pl-10 text-xs"
                                    placeholder="עד תאריך"
                                />
                            </div>
                        </div>
                    </div>

                    <div className="p-4 bg-blue-50 rounded-2xl border border-blue-100">
                        <div className="flex items-center justify-between gap-2 mb-1">
                            <div className="flex items-center gap-2">
                                <FlaskConical className="w-4 h-4 text-blue-600" />
                                <span className="text-sm font-bold text-blue-800">דגימות בסינון</span>
                            </div>
                            <span className="text-xs font-bold text-slate-500">
                                {fracResistanceStats.reduce((sum, g) => sum + g.totalTests, 0)} בדיקות
                            </span>
                        </div>
                        <div className="text-3xl font-black text-slate-800">{filteredSamples.length}</div>
                    </div>
                </div>
            </div>

            {/* 2. CENTER PANEL: Workbook Builder */}
            <div className="w-full lg:w-1/4 bg-white rounded-[32px] p-6 shadow-sm border border-slate-100 flex flex-col gap-5">
                <div>
                    <h2 className="text-xl font-black text-slate-800 flex items-center gap-2 mb-1">
                        <Settings className="w-5 h-5 text-blue-600" />
                        מבנה הקובץ
                    </h2>
                    <p className="text-xs text-slate-500">ניהול גליונות ותצוגת דוחות</p>
                </div>

                {/* Quick button to jump straight to FRAC Resistance Report */}
                <button
                    type="button"
                    onClick={handleFocusOrAddFracSheet}
                    data-testid="open-frac-resistance-report-btn"
                    className={`w-full px-3.5 py-2.5 rounded-2xl border text-xs font-black flex items-center justify-between gap-2 transition-all ${
                        activeSheet?.type === 'FRAC_RESISTANCE'
                            ? 'bg-slate-800 text-white border-slate-800 shadow-sm'
                            : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200'
                    }`}
                >
                    <span className="flex items-center gap-2">
                        <BarChart3 className="w-4 h-4 shrink-0" />
                        <span>דו״ח רמות עמידות לפי קבוצת FRAC</span>
                    </span>
                    <span className="text-[10px] px-2 py-0.5 rounded-md bg-white/15 font-bold">
                        {fracResistanceStats.length} קבוצות
                    </span>
                </button>

                <div className="flex-1 flex flex-col gap-4 min-h-0">
                    <div className="flex items-center justify-between">
                        <label className="text-xs font-bold text-slate-400 uppercase tracking-widest">גליונות פעילים</label>
                        <div className="relative group">
                            <button
                                type="button"
                                className="p-1.5 bg-blue-50 text-blue-600 rounded-lg hover:bg-blue-100 transition-colors"
                                title="הוסף גיליון לדו״ח"
                            >
                                <Plus className="w-4 h-4" />
                            </button>
                            {/* Dropdown Menu */}
                            <div className="absolute left-0 top-full pt-2 w-52 hidden group-hover:block z-20">
                                <div className="bg-white rounded-xl shadow-xl border border-slate-100 p-2 space-y-0.5">
                                    <button type="button" onClick={() => handleAddSheet('FRAC_RESISTANCE')} className="w-full text-right p-2 text-xs font-bold hover:bg-slate-50 rounded-lg">עמידות לפי קבוצת FRAC</button>
                                    <button type="button" onClick={() => handleAddSheet('LAB_RESULTS')} className="w-full text-right p-2 text-xs font-bold hover:bg-slate-50 rounded-lg">תוצאות מעבדה (עם FRAC)</button>
                                    {isSystemAdmin && (
                                        <button type="button" onClick={() => handleAddSheet('PESTICIDES')} className="w-full text-right p-2 text-xs font-bold hover:bg-slate-50 rounded-lg">טיפולי הדברה</button>
                                    )}
                                    <button type="button" onClick={() => handleAddSheet('SUMMARY')} className="w-full text-right p-2 text-xs font-bold hover:bg-slate-50 rounded-lg">סיכום עמידויות</button>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="space-y-2 overflow-y-auto max-h-[360px]">
                        {sheets.map((sheet, idx) => (
                            <div
                                key={sheet.id}
                                onClick={() => setActiveSheetId(sheet.id)}
                                className={`flex flex-col p-3 rounded-xl border cursor-pointer transition-all ${activeSheetId === sheet.id
                                    ? 'bg-blue-50 border-blue-200 shadow-sm relative z-10'
                                    : 'bg-white border-slate-100 hover:border-blue-100'
                                    }`}
                            >
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <span className="w-5 h-5 rounded-full bg-white flex items-center justify-center text-[10px] font-bold border border-slate-200 text-slate-400">{idx + 1}</span>
                                        <input
                                            value={sheet.name}
                                            onChange={(e) => setSheets(sheets.map(s => s.id === sheet.id ? { ...s, name: e.target.value } : s))}
                                            className={`bg-transparent font-bold text-sm outline-none w-36 focus:border-b ${activeSheetId === sheet.id ? 'border-blue-300' : 'border-transparent'}`}
                                            onClick={(e) => e.stopPropagation()}
                                        />
                                    </div>
                                    {!sheet.isLocked && (
                                        <button
                                            type="button"
                                            onClick={(e) => { e.stopPropagation(); handleRemoveSheet(sheet.id); }}
                                            className="text-slate-300 hover:text-red-500 p-1"
                                        >
                                            <Trash2 className="w-3.5 h-3.5" />
                                        </button>
                                    )}
                                </div>
                                <div className="mt-2 text-[10px] text-slate-400 pr-7">
                                    {sheet.type === 'SAMPLES_FULL' && 'שורות: דגימות (חובה)'}
                                    {sheet.type === 'FRAC_RESISTANCE' && 'התפלגות רמות עמידות לפי קבוצת FRAC'}
                                    {sheet.type === 'LAB_RESULTS' && 'שורות: בדיקות מעבדה + עמודת FRAC Group'}
                                    {sheet.type === 'PESTICIDES' && 'שורות: טיפולי הדברה'}
                                    {sheet.type === 'SUMMARY' && 'טבלת ציר מסכמת'}
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="mt-auto">
                        <button
                            type="button"
                            onClick={handleExport}
                            className="w-full bg-green-600 hover:bg-green-700 text-white font-black py-4 rounded-2xl shadow-lg shadow-green-100 flex items-center justify-center gap-3 transition-transform active:scale-95"
                        >
                            <Download className="w-5 h-5" />
                            הורדת קובץ Excel
                        </button>
                        <p className="text-center text-[10px] text-slate-400 mt-3 font-medium">קובץ מאובטח • פורמט 2026</p>

                        {isSystemAdmin && (
                            <div className="mt-5 pt-5 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={handleFullBackup}
                                    className="w-full bg-slate-800 hover:bg-slate-900 text-white font-bold py-3 rounded-2xl shadow-lg flex items-center justify-center gap-3 transition-transform active:scale-95 text-sm"
                                >
                                    <Database className="w-4 h-4" />
                                    גיבוי מערכת מלא (JSON)
                                </button>
                                <p className="text-center text-[10px] text-slate-300 mt-2">מיועד למנהל המערכת בלבד</p>
                            </div>
                        )}
                    </div>
                </div>
            </div>

            {/* 3. RIGHT PANEL: Live Preview & Visual FRAC Resistance Breakdown */}
            <div className="flex-1 bg-white rounded-[32px] p-6 shadow-sm border border-slate-100 flex flex-col overflow-hidden min-w-0">
                <div className="flex items-center justify-between gap-3 mb-4 flex-wrap">
                    <div className="flex items-center gap-3">
                        <div className="p-2 bg-slate-50 rounded-xl">
                            <Eye className="w-5 h-5 text-blue-600" />
                        </div>
                        <div>
                            <h3 className="font-bold text-slate-800">
                                {activeSheet?.type === 'FRAC_RESISTANCE'
                                    ? 'פילוח רמות עמידות לפי קבוצת FRAC'
                                    : 'תצוגה מקדימה'}
                            </h3>
                            <p className="text-xs text-slate-500">
                                גליון פעיל: {activeSheet?.name} (עד 50 שורות) • בקובץ האקסל מצורף אוטומטית גיליון „{DISCLAIMER_EXCEL_SHEET_NAME}”
                            </p>
                        </div>
                    </div>
                </div>

                <LabConcentrationNotice className="mb-4" />

                <div className="flex-1 overflow-auto space-y-4 min-h-0">
                    {/* Interactive Visual Distribution Panel when viewing FRAC_RESISTANCE */}
                    {activeSheet?.type === 'FRAC_RESISTANCE' && fracResistanceStats.length > 0 && (
                        <div
                            data-testid="frac-resistance-visual-panel"
                            className="border border-slate-200 rounded-2xl p-4 bg-slate-50/60 space-y-4"
                        >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-200/80">
                                <div className="flex items-center gap-2">
                                    <BarChart3 className="w-4 h-4 text-slate-700" />
                                    <h4 className="text-xs md:text-sm font-black text-slate-800">
                                        התפלגות רמות רגישות ועמידות לכל קבוצת FRAC
                                    </h4>
                                </div>
                                {/* Resistance Levels Legend */}
                                <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-bold text-slate-600">
                                    {ORDERED_CATEGORIES.map((cat) => (
                                        <span key={cat} className="inline-flex items-center gap-1">
                                            <span
                                                className="w-2.5 h-2.5 rounded-full inline-block shrink-0"
                                                style={{ backgroundColor: RESISTANCE_COLORS[cat] }}
                                            />
                                            <span>{cat.split(' ')[0]}</span>
                                        </span>
                                    ))}
                                </div>
                            </div>

                            <div className="space-y-3">
                                {fracResistanceStats.map((stat) => {
                                    const isExpanded = Boolean(expandedFracGroups[stat.groupKey]);
                                    const canExpandMaterials = stat.materialBreakdown.length > 0;
                                    const rPct = formatPct(stat.counts[ResistanceCategory.R], stat.totalTests);
                                    const reducedOrAboveCount =
                                        stat.counts[ResistanceCategory.RS] +
                                        stat.counts[ResistanceCategory.T] +
                                        stat.counts[ResistanceCategory.R];
                                    const reducedPct = formatPct(reducedOrAboveCount, stat.totalTests);

                                    return (
                                        <div
                                            key={stat.groupKey}
                                            className="bg-white border border-slate-200 rounded-xl p-3.5 space-y-2.5 shadow-2xs"
                                        >
                                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                                    {stat.fracCode ? (
                                                        <FracBadge fracCode={stat.fracCode} size="sm" />
                                                    ) : (
                                                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-500 border border-slate-200">
                                                            {UNCLASSIFIED_FRAC_LABEL}
                                                        </span>
                                                    )}
                                                    <span
                                                        dir="ltr"
                                                        className="text-xs font-black text-slate-800 break-words"
                                                    >
                                                        {stat.materials.join(', ')}
                                                    </span>
                                                </div>

                                                <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold shrink-0">
                                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-600">
                                                        {stat.samplesCount} דגימות • {stat.totalTests} בדיקות
                                                    </span>
                                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                                                        עמידות R: {rPct}%
                                                    </span>
                                                    <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                                                        RS+T+R: {reducedPct}%
                                                    </span>
                                                    {canExpandMaterials && (
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                setExpandedFracGroups((prev) => ({
                                                                    ...prev,
                                                                    [stat.groupKey]: !prev[stat.groupKey],
                                                                }))
                                                            }
                                                            className="inline-flex items-center gap-1 text-blue-600 hover:text-blue-800 px-1.5 py-0.5 rounded hover:bg-blue-50"
                                                        >
                                                            <span>פירוט חומרים ({stat.materialBreakdown.length})</span>
                                                            {isExpanded ? (
                                                                <ChevronUp className="w-3.5 h-3.5" />
                                                            ) : (
                                                                <ChevronDown className="w-3.5 h-3.5" />
                                                            )}
                                                        </button>
                                                    )}
                                                </div>
                                            </div>

                                            {/* 100% Stacked Resistance Distribution Bar */}
                                            <div className="w-full h-3.5 rounded-full bg-slate-100 overflow-hidden flex border border-slate-200/70">
                                                {ORDERED_CATEGORIES.map((cat) => {
                                                    const cnt = stat.counts[cat];
                                                    if (cnt <= 0) return null;
                                                    const widthPct = (cnt / stat.totalTests) * 100;
                                                    return (
                                                        <div
                                                            key={cat}
                                                            style={{
                                                                width: `${widthPct}%`,
                                                                backgroundColor: RESISTANCE_COLORS[cat],
                                                            }}
                                                            title={`${cat}: ${cnt} בדיקות (${formatPct(cnt, stat.totalTests)}%)`}
                                                            className="h-full transition-all first:rounded-r-full last:rounded-l-full"
                                                        />
                                                    );
                                                })}
                                            </div>

                                            {/* Counts breakdown chips */}
                                            <div className="flex flex-wrap items-center gap-2 text-[11px]">
                                                {ORDERED_CATEGORIES.map((cat) => {
                                                    const cnt = stat.counts[cat];
                                                    const shortCode = cat.split(' ')[0];
                                                    return (
                                                        <span
                                                            key={cat}
                                                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-50 border border-slate-200/80 text-slate-700 font-semibold"
                                                        >
                                                            <span
                                                                className="w-2 h-2 rounded-full inline-block"
                                                                style={{ backgroundColor: RESISTANCE_COLORS[cat] }}
                                                            />
                                                            <span dir="ltr" className="font-bold">
                                                                {shortCode}: {cnt} ({formatPct(cnt, stat.totalTests)}%)
                                                            </span>
                                                        </span>
                                                    );
                                                })}
                                            </div>

                                            {/* Expandable Per-Material Breakdown inside this FRAC Group */}
                                            {isExpanded && (
                                                <div className="mt-2 pt-2.5 border-t border-slate-100 space-y-2">
                                                    {stat.materialBreakdown.map((mItem) => (
                                                        <div
                                                            key={mItem.materialName}
                                                            className="bg-slate-50/80 rounded-lg px-3 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px]"
                                                        >
                                                            <div className="flex flex-wrap items-center gap-1.5">
                                                                <span dir="ltr" className="font-black text-slate-800">
                                                                    {mItem.materialName}
                                                                </span>
                                                                <FracBadge material={mItem.materialName} size="xs" />
                                                                <span className="text-slate-500 font-medium">
                                                                    ({mItem.samplesCount} דגימות • {mItem.totalTests} בדיקות)
                                                                </span>
                                                            </div>
                                                            <div className="flex flex-wrap items-center gap-1.5" dir="ltr">
                                                                {ORDERED_CATEGORIES.map((cat) => {
                                                                    const cVal = mItem.counts[cat];
                                                                    if (cVal === 0) return null;
                                                                    return (
                                                                        <span
                                                                            key={cat}
                                                                            className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-bold text-slate-700"
                                                                        >
                                                                            {cat.split(' ')[0]}: {cVal} ({formatPct(cVal, mItem.totalTests)}%)
                                                                        </span>
                                                                    );
                                                                })}
                                                            </div>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Tabular Preview */}
                    <div className="overflow-auto border border-slate-100 rounded-2xl bg-slate-50/50">
                        <table className="w-full text-right bg-white text-sm">
                            <thead className="bg-slate-50 sticky top-0 z-10 shadow-sm">
                                <tr>
                                    {previewHeaders.map(key => {
                                        const headerMat = extractMaterialFromPreviewHeader(key);
                                        return (
                                            <th key={key} className="px-4 py-3 text-xs font-black text-slate-500 uppercase whitespace-nowrap border-b border-slate-200">
                                                <span className="inline-flex items-center gap-1.5">
                                                    <span>{key}</span>
                                                    {headerMat && <FracBadge material={headerMat} size="xs" />}
                                                </span>
                                            </th>
                                        );
                                    })}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-50">
                                {previewData.length > 0 ? (
                                    previewData.slice(0, 50).map((row, idx) => (
                                        <tr key={idx} className="hover:bg-blue-50/30 transition-colors">
                                            {previewHeaders.map((colKey, i) => {
                                                const val = (row as Record<string, any>)[colKey];
                                                const isMaterialCol =
                                                    colKey === 'חומר' && activeSheet?.type === 'LAB_RESULTS';
                                                const isFracGroupCol = colKey === 'FRAC Group';

                                                return (
                                                    <td
                                                        key={i}
                                                        className="px-4 py-2.5 text-xs text-slate-600 border-l border-slate-50 last:border-0 whitespace-nowrap max-w-[260px]"
                                                        title={String(val ?? '')}
                                                    >
                                                        {isMaterialCol ? (
                                                            <span className="inline-flex items-center gap-1.5">
                                                                <span dir="auto" className="font-bold text-slate-800">{val}</span>
                                                                <FracBadge material={String(val || '')} size="xs" />
                                                            </span>
                                                        ) : isFracGroupCol ? (
                                                            val && val !== UNCLASSIFIED_FRAC_LABEL ? (
                                                                <FracBadge fracCode={String(val)} size="xs" />
                                                            ) : (
                                                                <span className="text-slate-400">{val || '-'}</span>
                                                            )
                                                        ) : (
                                                            <span className="truncate block">{val}</span>
                                                        )}
                                                    </td>
                                                );
                                            })}
                                        </tr>
                                    ))
                                ) : (
                                    <tr>
                                        <td className="p-12 text-center text-slate-400 font-medium">
                                            {filteredSamples.length === 0
                                                ? 'אין דגימות התואמות את הסינון'
                                                : activeSheet?.type === 'FRAC_RESISTANCE' || activeSheet?.type === 'LAB_RESULTS'
                                                ? 'אין תוצאות בדיקה פעילות בדגימות שבסינון'
                                                : 'טוען נתונים...'}
                                        </td>
                                    </tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>

                <FracSourceFootnote className="mt-3 pt-2.5 border-t border-slate-100 shrink-0" />
            </div>
        </div>
    );
};
