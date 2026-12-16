import React, { useState, useEffect, useMemo } from 'react';
import { collection, getDocs, doc, setDoc, deleteDoc, deleteField } from 'firebase/firestore';
import { useNavigate } from 'react-router-dom';
import { db } from '../firebaseConfig';
import {
    Trash2,
    UserPlus,
    Shield,
    Check,
    AlertCircle,
    RefreshCw,
    Edit2,
    Phone,
    Briefcase,
    Building2,
    User,
    Search,
    X,
    Lock,
    CheckCircle2,
    Beaker,
    AlertTriangle,
    ShieldAlert
} from 'lucide-react';
import { logActivity } from '../utils/logging';
import { useAuth } from '../context/AuthContext';
import {
    LAB_OPTIONS_LIST,
    LabIdentifier,
    formatLabDisplayName,
    normalizeLabName
} from '../utils/labs';
import { AdminDisclaimerAcceptancesSection } from './AdminDisclaimerAcceptancesSection';
import { IS_LOCAL_TEST_SANDBOX, getSandboxState } from '../utils/devTestSandbox';

export type ManagedRole = 'sampler' | 'lab_admin' | 'system_admin';

export interface WhitelistedUser {
    email: string; // Document ID (lowercase)
    role: ManagedRole;
    isOwner?: boolean;
    canAccessMatrix?: boolean;
    assignedLab?: LabIdentifier | null;
    rawAssignedLab?: string | null;
    fullName?: string;
    occupation?: string;
    company?: string;
    phone?: string;
    createdAt?: string;
    updatedAt?: string;
}

export const UsersManagement: React.FC = () => {
    const { user, isSystemAdmin } = useAuth();
    const currentUserEmail = user?.email?.trim().toLowerCase() || '';
    const navigate = useNavigate();

    const [users, setUsers] = useState<WhitelistedUser[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [successMessage, setSuccessMessage] = useState<string | null>(null);

    // Filter & Search state
    const [searchQuery, setSearchQuery] = useState('');
    const [roleFilter, setRoleFilter] = useState<'ALL' | ManagedRole>('ALL');

    // Add Form state
    const [newEmail, setNewEmail] = useState('');
    const [newRole, setNewRole] = useState<ManagedRole>('sampler');
    const [newAssignedLab, setNewAssignedLab] = useState<LabIdentifier | ''>('');
    const [newFullName, setNewFullName] = useState('');
    const [newOccupation, setNewOccupation] = useState('');
    const [newCompany, setNewCompany] = useState('');
    const [newPhone, setNewPhone] = useState('');
    const [isSubmitting, setIsSubmitting] = useState(false);

    // Edit Modal state
    const [editingUser, setEditingUser] = useState<WhitelistedUser | null>(null);
    const [editRole, setEditRole] = useState<ManagedRole>('sampler');
    const [editAssignedLab, setEditAssignedLab] = useState<LabIdentifier | ''>('');
    const [editError, setEditError] = useState('');
    const [editFullName, setEditFullName] = useState('');
    const [editOccupation, setEditOccupation] = useState('');
    const [editCompany, setEditCompany] = useState('');
    const [editPhone, setEditPhone] = useState('');
    const [isSavingEdit, setIsSavingEdit] = useState(false);

    const getEffectiveRole = (u: Pick<WhitelistedUser, 'role' | 'isOwner'>): ManagedRole => {
        if (u.isOwner) return 'system_admin';
        return u.role;
    };

    // Fetch users from Firestore
    const fetchUsers = async () => {
        setLoading(true);
        setError('');
        try {
            if (IS_LOCAL_TEST_SANDBOX) {
                const s = getSandboxState();
                const userList: WhitelistedUser[] = Object.values(s.whitelist).map((data) => {
                    const emailId = data.email.toLowerCase();
                    const isProtectedOwner = Boolean(data.isOwner);
                    const effectiveRole: ManagedRole = isProtectedOwner ? 'system_admin' : data.role;
                    const normalizedLab = normalizeLabName(data.assignedLab);
                    return {
                        email: emailId,
                        role: effectiveRole,
                        isOwner: isProtectedOwner,
                        canAccessMatrix: Boolean(data.canAccessMatrix),
                        assignedLab: effectiveRole === 'lab_admin' ? normalizedLab : null,
                        rawAssignedLab: data.assignedLab || null,
                        fullName: data.fullName || '',
                        occupation: data.occupation || '',
                        company: data.company || '',
                        phone: data.phone || '',
                        createdAt: data.createdAt,
                        updatedAt: data.updatedAt,
                    };
                });
                userList.sort((a, b) =>
                    (a.fullName || a.email).localeCompare(b.fullName || b.email, 'he-IL')
                );
                setUsers(userList);
                setLoading(false);
                return;
            }

            const querySnapshot = await getDocs(collection(db, 'whitelist'));
            const userList: WhitelistedUser[] = [];
            querySnapshot.forEach((docSnap) => {
                const data = docSnap.data();
                const isProtectedOwner = data.isOwner === true;
                const rawRole = (data.role as ManagedRole) || 'sampler';
                const effectiveRole: ManagedRole = isProtectedOwner ? 'system_admin' : rawRole;
                const normalizedLab = normalizeLabName(data.assignedLab);

                userList.push({
                    email: docSnap.id,
                    role: effectiveRole,
                    isOwner: isProtectedOwner,
                    canAccessMatrix: data.canAccessMatrix === true,
                    assignedLab: effectiveRole === 'lab_admin' ? normalizedLab : null,
                    rawAssignedLab: data.assignedLab || null,
                    fullName: data.fullName || '',
                    occupation: data.occupation || '',
                    company: data.company || '',
                    phone: data.phone || '',
                    createdAt: data.createdAt,
                    updatedAt: data.updatedAt
                });
            });
            userList.sort((a, b) => (a.fullName || a.email).localeCompare(b.fullName || b.email, 'he-IL'));
            setUsers(userList);
        } catch (err: any) {
            console.error('Error fetching users:', err);
            setError('שגיאה בטעינת משתמשים: ' + (err.message || 'אנא נסה שנית'));
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (isSystemAdmin) {
            fetchUsers();
        }
    }, [isSystemAdmin]);

    if (!isSystemAdmin) {
        return (
            <div className="max-w-xl mx-auto p-10 mt-10 bg-red-50 border border-red-200 rounded-3xl text-center" dir="rtl">
                <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
                <h2 className="text-xl font-black text-red-800 mb-2">אין הרשאת גישה</h2>
                <p className="text-sm text-red-700">מסך ניהול המשתמשים ושיוכי המעבדות פתוח למנהל המערכת בלבד.</p>
            </div>
        );
    }

    const showSuccess = (msg: string) => {
        setSuccessMessage(msg);
        setTimeout(() => setSuccessMessage(null), 4500);
    };

    const handleAddUser = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');

        if (!newEmail.trim()) return;

        const normalizedLab = newRole === 'lab_admin' ? normalizeLabName(newAssignedLab) : null;
        if (newRole === 'lab_admin' && !normalizedLab) {
            setError('חובה לבחור „מעבדה משויכת” בעת הענקת תפקיד מנהל מעבדה.');
            return;
        }

        const emailKey = newEmail.trim().toLowerCase();
        if (users.some(u => u.email.toLowerCase() === emailKey)) {
            setError('משתמש זה כבר קיים ברשימת המשתמשים. לעדכון הרשאות או פרטים יש להשתמש בכפתור העריכה.');
            return;
        }

        setIsSubmitting(true);

        try {
            const finalRole: ManagedRole = newRole;
            const userData: Record<string, any> = {
                role: finalRole,
                assignedLab: finalRole === 'lab_admin' ? normalizedLab : null,
                fullName: newFullName.trim(),
                occupation: newOccupation.trim(),
                company: newCompany.trim(),
                phone: newPhone.trim(),
                createdAt: new Date().toISOString()
            };

            await setDoc(doc(db, 'whitelist', emailKey), userData);

            await logActivity('ADD_USER', {
                email: emailKey,
                role: finalRole,
                assignedLab: userData.assignedLab,
                fullName: userData.fullName,
                occupation: userData.occupation,
                company: userData.company,
                phone: userData.phone
            });

            await fetchUsers();

            setNewEmail('');
            setNewRole('sampler');
            setNewAssignedLab('');
            setNewFullName('');
            setNewOccupation('');
            setNewCompany('');
            setNewPhone('');

            showSuccess(
                `המשתמש ${emailKey} נוסף בהצלחה${
                    finalRole === 'lab_admin' && normalizedLab
                        ? ` כמנהל מעבדה (${formatLabDisplayName(normalizedLab)})`
                        : ''
                }!`
            );
        } catch (err: any) {
            console.error('Error adding user:', err);
            setError('שגיאה בהוספת משתמש: ' + (err.message || err));
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleOpenEdit = (targetUser: WhitelistedUser) => {
        const effRole = getEffectiveRole(targetUser);
        setEditingUser(targetUser);
        setEditRole(effRole);
        setEditAssignedLab(effRole === 'lab_admin' ? (targetUser.assignedLab || '') : '');
        setEditError('');
        setEditFullName(targetUser.fullName || '');
        setEditOccupation(targetUser.occupation || '');
        setEditCompany(targetUser.company || '');
        setEditPhone(targetUser.phone || '');
    };

    const handleSaveEdit = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!editingUser) return;
        setEditError('');

        const isOwnerAccount = Boolean(editingUser.isOwner);
        const finalRole: ManagedRole = isOwnerAccount ? 'system_admin' : editRole;
        const normalizedLab = finalRole === 'lab_admin' ? normalizeLabName(editAssignedLab) : null;

        if (finalRole === 'lab_admin' && !normalizedLab) {
            setEditError('חובה לבחור „מעבדה משויכת” עבור מנהל מעבדה.');
            return;
        }

        setIsSavingEdit(true);
        const emailKey = editingUser.email;

        try {
            const updatedData: Record<string, any> = {
                role: finalRole,
                assignedLab: finalRole === 'lab_admin' ? normalizedLab : deleteField(),
                fullName: editFullName.trim(),
                occupation: editOccupation.trim(),
                company: editCompany.trim(),
                phone: editPhone.trim(),
                updatedAt: new Date().toISOString()
            };

            await setDoc(doc(db, 'whitelist', emailKey), updatedData, { merge: true });

            const permissionChanged =
                editingUser.role !== finalRole ||
                (editingUser.assignedLab || null) !== (normalizedLab || null);

            await logActivity(permissionChanged ? 'UPDATE_USER_PERMISSIONS' : 'UPDATE_USER', {
                email: emailKey,
                previousRole: editingUser.role,
                role: finalRole,
                previousAssignedLab: editingUser.assignedLab || editingUser.rawAssignedLab || null,
                assignedLab: normalizedLab || null,
                fullName: updatedData.fullName,
                occupation: updatedData.occupation,
                company: updatedData.company,
                phone: updatedData.phone
            });

            setUsers(prev =>
                prev.map(u =>
                    u.email === emailKey
                        ? {
                              ...u,
                              role: finalRole,
                              assignedLab: normalizedLab,
                              rawAssignedLab: normalizedLab,
                              fullName: updatedData.fullName,
                              occupation: updatedData.occupation,
                              company: updatedData.company,
                              phone: updatedData.phone,
                              updatedAt: updatedData.updatedAt
                          }
                        : u
                )
            );

            setEditingUser(null);
            showSuccess(`הרשאות ופרטי המשתמש ${emailKey} עודכנו בהצלחה!`);
        } catch (err: any) {
            console.error('Error updating user:', err);
            setEditError('שגיאה בעדכון משתמש: ' + (err.message || err));
        } finally {
            setIsSavingEdit(false);
        }
    };

    const handleDeleteUser = async (targetUser: WhitelistedUser) => {
        if (targetUser.isOwner || targetUser.email.toLowerCase() === currentUserEmail) return;
        if (
            !window.confirm(
                `האם אתה בטוח שברצונך להסיר את הגישה למשתמש ${targetUser.email}?\nנתונים והיסטוריה שהמשתמש הזין בעבר יישמרו במלואם.`
            )
        ) {
            return;
        }

        try {
            await deleteDoc(doc(db, 'whitelist', targetUser.email));
            await logActivity('DELETE_USER', {
                email: targetUser.email,
                previousRole: targetUser.role,
                previousAssignedLab: targetUser.assignedLab || null
            });
            setUsers(prev => prev.filter(u => u.email !== targetUser.email));
            showSuccess(`הרשאת הגישה של ${targetUser.email} הוסרה (היסטוריית הנתונים שהזין נשמרה).`);
        } catch (err: any) {
            console.error('Error deleting user:', err);
            setError('שגיאה בהסרת משתמש: ' + (err.message || err));
        }
    };

    const unassignedLabManagersCount = useMemo(
        () => users.filter(u => u.role === 'lab_admin' && !u.assignedLab).length,
        [users]
    );

    const filteredUsers = useMemo(() => {
        return users.filter(u => {
            const matchesRole = roleFilter === 'ALL' || u.role === roleFilter;
            const q = searchQuery.toLowerCase().trim();
            const labText = u.assignedLab ? formatLabDisplayName(u.assignedLab).toLowerCase() : '';
            const matchesSearch =
                !q ||
                u.email.toLowerCase().includes(q) ||
                (u.fullName && u.fullName.toLowerCase().includes(q)) ||
                (u.occupation && u.occupation.toLowerCase().includes(q)) ||
                (u.company && u.company.toLowerCase().includes(q)) ||
                (u.phone && u.phone.includes(q)) ||
                labText.includes(q);
            return matchesRole && matchesSearch;
        });
    }, [users, roleFilter, searchQuery]);

    const renderRoleBadge = (u: WhitelistedUser) => {
        if (u.role === 'system_admin') {
            return (
                <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-bold bg-red-50 text-red-700 border border-red-200 gap-1">
                    <Shield className="w-3 h-3" />
                    מנהל מערכת
                </span>
            );
        }

        if (u.role === 'lab_admin') {
            return (
                <div className="flex flex-col items-start gap-1.5">
                    <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-bold bg-indigo-50 text-indigo-700 border border-indigo-200 gap-1">
                        <Beaker className="w-3 h-3" />
                        מנהל מעבדה
                    </span>
                    {u.assignedLab ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold bg-blue-50 text-blue-800 border border-blue-100">
                            {formatLabDisplayName(u.assignedLab)}
                        </span>
                    ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                            <AlertTriangle className="w-3 h-3 text-amber-600" />
                            טרם שויכה מעבדה
                        </span>
                    )}
                </div>
            );
        }

        return (
            <span className="inline-flex items-center px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 gap-1">
                <Check className="w-3 h-3" />
                דוגם שטח
            </span>
        );
    };

    return (
        <div className="max-w-6xl mx-auto p-6 space-y-8 animate-fade-in" dir="rtl">
            {/* Header Card */}
            <div className="bg-white border border-slate-200 rounded-[32px] p-6 md:p-8 shadow-sm">
                <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 mb-6">
                    <div>
                        <h2 className="text-2xl font-black text-slate-800 flex items-center gap-3">
                            <Shield className="w-7 h-7 text-blue-600" />
                            ניהול משתמשים, תפקידים ושיוך מעבדות
                        </h2>
                        <p className="text-slate-500 text-sm mt-1">
                            הגדרת דוגמי שטח, מנהלי מעבדה (לפי מעבדה משויכת) ומנהלי מערכת
                        </p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={() => navigate('/admin/logs')}
                            className="flex items-center gap-2 px-4 py-2 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-700 transition-colors border border-slate-200 text-sm font-bold"
                        >
                            <ShieldAlert className="w-4 h-4 text-blue-600" />
                            <span>יומן פעולות</span>
                        </button>
                        <button
                            type="button"
                            onClick={fetchUsers}
                            className="flex items-center gap-2 px-4 py-2 bg-slate-50 hover:bg-slate-100 rounded-xl text-slate-600 transition-colors border border-slate-200 text-sm font-bold"
                            title="רענן רשימה"
                        >
                            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin text-blue-600' : ''}`} />
                            <span>רענן נתונים</span>
                        </button>
                    </div>
                </div>

                {/* Unassigned Lab Managers Notice */}
                {unassignedLabManagersCount > 0 && (
                    <div className="bg-amber-50 border border-amber-200 rounded-2xl p-4 flex items-start gap-3 text-amber-900 text-xs md:text-sm font-medium mb-6">
                        <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
                        <div>
                            <span className="font-bold">שים לב:</span> קיימים {unassignedLabManagersCount} משתמשים בתפקיד „מנהל מעבדה” שטרם הוגדרה עבורם מעבדה משויכת. עד להשלמת השיוך בלחיצה על כפתור העריכה, לא תוצג להם גישה לדגימות במסך „מעקב מעבדה”.
                        </div>
                    </div>
                )}

                {/* Privacy Badge */}
                <div className="bg-slate-50 border border-slate-200 rounded-2xl p-4 flex items-center gap-3 text-slate-700 text-xs md:text-sm font-medium mb-6">
                    <Lock className="w-5 h-5 text-blue-600 shrink-0" />
                    <div>
                        <span className="font-bold">הרשאות מנהל מערכת בלבד:</span> רק מנהל המערכת מורשה להעניק תפקידים ולקבוע או לשנות את המעבדה המשויכת לכל מנהל מעבדה. כל שינוי מתועד ביומן הפעולות.
                    </div>
                </div>

                {/* Success Banner */}
                {successMessage && (
                    <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex items-center gap-3 text-emerald-800 text-sm font-bold mb-6 animate-fade-in">
                        <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                        <span>{successMessage}</span>
                    </div>
                )}

                {/* Error Banner */}
                {error && (
                    <div className="bg-red-50 text-red-600 p-4 rounded-2xl flex items-center gap-3 mb-6 border border-red-200 text-sm font-bold">
                        <AlertCircle className="w-5 h-5 text-red-600 shrink-0" />
                        <span>{error}</span>
                    </div>
                )}

                {/* ADD USER FORM */}
                <div className="bg-slate-50/80 p-6 rounded-2xl border border-slate-200/80 mb-8">
                    <h3 className="font-bold text-slate-800 mb-4 flex items-center text-base">
                        <UserPlus className="w-5 h-5 ml-2 text-blue-600" />
                        הוספת משתמש חדש והגדרת הרשאות
                    </h3>

                    <form onSubmit={handleAddUser} className="space-y-4">
                        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                            {/* Email */}
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">
                                    כתובת אימייל (Google Account) <span className="text-red-500">*</span>
                                </label>
                                <input
                                    type="email"
                                    required
                                    value={newEmail}
                                    onChange={(e) => setNewEmail(e.target.value)}
                                    placeholder="name@gmail.com"
                                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white"
                                />
                            </div>

                            {/* Role */}
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">
                                    תפקיד והרשאה <span className="text-red-500">*</span>
                                </label>
                                <select
                                    value={newRole}
                                    onChange={(e) => {
                                        const nextRole = e.target.value as ManagedRole;
                                        setNewRole(nextRole);
                                        if (nextRole !== 'lab_admin') {
                                            setNewAssignedLab('');
                                        }
                                    }}
                                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white font-medium"
                                >
                                    <option value="sampler">דוגם שטח</option>
                                    <option value="lab_admin">מנהל מעבדה</option>
                                    <option value="system_admin">מנהל מערכת</option>
                                </select>
                            </div>

                            {/* Assigned Lab - Required when role is lab_admin */}
                            {newRole === 'lab_admin' && (
                                <div className="animate-fade-in">
                                    <label className="block text-xs font-bold text-indigo-700 mb-1">
                                        מעבדה משויכת <span className="text-red-500">*</span>
                                    </label>
                                    <select
                                        required
                                        value={newAssignedLab}
                                        onChange={(e) => setNewAssignedLab(e.target.value as LabIdentifier | '')}
                                        className="w-full px-4 py-2.5 rounded-xl border-2 border-indigo-200 focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 outline-none transition-all text-sm bg-white font-bold text-slate-800"
                                    >
                                        <option value="">בחר מעבדה משויכת...</option>
                                        {LAB_OPTIONS_LIST.map((opt) => (
                                            <option key={opt.value} value={opt.value}>
                                                {opt.label}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                            )}

                            {/* Full Name */}
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">
                                    שם מלא
                                </label>
                                <div className="relative">
                                    <User className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        value={newFullName}
                                        onChange={(e) => setNewFullName(e.target.value)}
                                        placeholder="ישראל ישראלי"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white"
                                    />
                                </div>
                            </div>

                            {/* Occupation */}
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">
                                    עיסוק / תפקיד מקצועי
                                </label>
                                <div className="relative">
                                    <Briefcase className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        value={newOccupation}
                                        onChange={(e) => setNewOccupation(e.target.value)}
                                        placeholder="לדוגמה: אגרונום, חוקר, מדריך"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white"
                                    />
                                </div>
                            </div>

                            {/* Company */}
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">
                                    חברה / ארגון / מעסיק
                                </label>
                                <div className="relative">
                                    <Building2 className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        value={newCompany}
                                        onChange={(e) => setNewCompany(e.target.value)}
                                        placeholder="לדוגמה: שה״מ, משרד החקלאות, מו״פ"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white"
                                    />
                                </div>
                            </div>

                            {/* Phone */}
                            <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">
                                    מספר טלפון
                                </label>
                                <div className="relative">
                                    <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="tel"
                                        value={newPhone}
                                        onChange={(e) => setNewPhone(e.target.value)}
                                        placeholder="050-1234567"
                                        dir="ltr"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white text-right"
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="flex justify-end pt-2">
                            <button
                                type="submit"
                                disabled={isSubmitting}
                                className="flex items-center justify-center gap-2 px-6 py-2.5 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 transition-all disabled:opacity-50 shadow-md shadow-blue-200 text-sm"
                            >
                                <UserPlus className="w-4 h-4" />
                                <span>{isSubmitting ? 'מוסיף משתמש...' : 'הוסף משתמש'}</span>
                            </button>
                        </div>
                    </form>
                </div>

                {/* Filter and Search Bar */}
                <div className="flex flex-col lg:flex-row justify-between items-stretch lg:items-center gap-4 mb-6">
                    {/* Search */}
                    <div className="relative flex-1 max-w-md">
                        <Search className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                        <input
                            type="text"
                            value={searchQuery}
                            onChange={(e) => setSearchQuery(e.target.value)}
                            placeholder="חיפוש לפי שם, אימייל, מעבדה, חברה או טלפון..."
                            className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white"
                        />
                        {searchQuery && (
                            <button
                                onClick={() => setSearchQuery('')}
                                className="absolute left-3 top-2.5 text-slate-400 hover:text-slate-600"
                            >
                                <X className="w-4 h-4" />
                            </button>
                        )}
                    </div>

                    {/* Role Filter Tabs */}
                    <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-xl">
                        <button
                            onClick={() => setRoleFilter('ALL')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                roleFilter === 'ALL'
                                    ? 'bg-white text-slate-800 shadow-sm'
                                    : 'text-slate-500 hover:text-slate-800'
                            }`}
                        >
                            הכל ({users.length})
                        </button>
                        <button
                            onClick={() => setRoleFilter('system_admin')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                roleFilter === 'system_admin'
                                    ? 'bg-white text-red-700 shadow-sm'
                                    : 'text-slate-500 hover:text-slate-800'
                            }`}
                        >
                            מנהלי מערכת ({users.filter(u => u.role === 'system_admin').length})
                        </button>
                        <button
                            onClick={() => setRoleFilter('lab_admin')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                roleFilter === 'lab_admin'
                                    ? 'bg-white text-indigo-700 shadow-sm'
                                    : 'text-slate-500 hover:text-slate-800'
                            }`}
                        >
                            מנהלי מעבדה ({users.filter(u => u.role === 'lab_admin').length})
                        </button>
                        <button
                            onClick={() => setRoleFilter('sampler')}
                            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                                roleFilter === 'sampler'
                                    ? 'bg-white text-green-700 shadow-sm'
                                    : 'text-slate-500 hover:text-slate-800'
                            }`}
                        >
                            דוגמים ({users.filter(u => u.role === 'sampler').length})
                        </button>
                    </div>
                </div>

                {/* USERS TABLE */}
                <div className="overflow-x-auto rounded-2xl border border-slate-200">
                    <table className="w-full text-sm text-right">
                        <thead className="bg-slate-50 text-slate-500 font-bold uppercase text-xs">
                            <tr>
                                <th className="px-6 py-4">משתמש</th>
                                <th className="px-6 py-4">תפקיד ומעבדה משויכת</th>
                                <th className="px-6 py-4">עיסוק</th>
                                <th className="px-6 py-4">חברה / ארגון</th>
                                <th className="px-6 py-4">טלפון</th>
                                <th className="px-6 py-4 text-center">פעולות</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                            {filteredUsers.length === 0 && !loading ? (
                                <tr>
                                    <td colSpan={6} className="px-6 py-12 text-center text-slate-400">
                                        לא נמצאו משתמשים התואמים את הסינון
                                    </td>
                                </tr>
                            ) : (
                                filteredUsers.map((u) => (
                                    <tr key={u.email} className="hover:bg-slate-50/80 transition-colors group">
                                        {/* User Identity */}
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-2">
                                                <div className="w-8 h-8 rounded-full bg-blue-50 border border-blue-100 flex items-center justify-center text-blue-600 font-black text-xs shrink-0">
                                                    {(u.fullName?.[0] || u.email[0]).toUpperCase()}
                                                </div>
                                                <div>
                                                    <div className="font-bold text-slate-800 flex items-center gap-1.5">
                                                        <span>{u.fullName || u.email.split('@')[0]}</span>
                                                        {u.isOwner && (
                                                            <span className="text-[10px] bg-yellow-100 text-yellow-800 px-2 py-0.5 rounded-full font-bold border border-yellow-200">
                                                                בעלים
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="text-xs text-slate-400 font-mono" dir="ltr">
                                                        {u.email}
                                                    </div>
                                                </div>
                                            </div>
                                        </td>

                                        {/* Role & Assigned Lab Badge */}
                                        <td className="px-6 py-4">
                                            {renderRoleBadge(u)}
                                        </td>

                                        {/* Occupation */}
                                        <td className="px-6 py-4 text-slate-600">
                                            {u.occupation ? (
                                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                                    <Briefcase className="w-3.5 h-3.5 text-slate-400" />
                                                    <span>{u.occupation}</span>
                                                </div>
                                            ) : (
                                                <span className="text-slate-300 text-xs">-</span>
                                            )}
                                        </td>

                                        {/* Company */}
                                        <td className="px-6 py-4 text-slate-600">
                                            {u.company ? (
                                                <div className="flex items-center gap-1.5 text-xs font-medium">
                                                    <Building2 className="w-3.5 h-3.5 text-slate-400" />
                                                    <span>{u.company}</span>
                                                </div>
                                            ) : (
                                                <span className="text-slate-300 text-xs">-</span>
                                            )}
                                        </td>

                                        {/* Phone */}
                                        <td className="px-6 py-4 text-slate-600">
                                            {u.phone ? (
                                                <a
                                                    href={`tel:${u.phone}`}
                                                    className="inline-flex items-center gap-1 text-xs text-blue-600 hover:text-blue-800 font-mono hover:underline"
                                                    dir="ltr"
                                                >
                                                    <Phone className="w-3 h-3 text-blue-500" />
                                                    {u.phone}
                                                </a>
                                            ) : (
                                                <span className="text-slate-300 text-xs">-</span>
                                            )}
                                        </td>

                                        {/* Actions */}
                                        <td className="px-6 py-4">
                                            <div className="flex items-center justify-center gap-1">
                                                <button
                                                    onClick={() => handleOpenEdit(u)}
                                                    className="p-2 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-xl transition-all"
                                                    title="ערוך תפקיד, שיוך מעבדה ופרטי משתמש"
                                                >
                                                    <Edit2 className="w-4 h-4" />
                                                </button>

                                                {!u.isOwner && u.email.toLowerCase() !== currentUserEmail && (
                                                    <button
                                                        onClick={() => handleDeleteUser(u)}
                                                        className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-xl transition-all"
                                                        title="הסר הרשאת משתמש מהמערכת"
                                                    >
                                                        <Trash2 className="w-4 h-4" />
                                                    </button>
                                                )}
                                            </div>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>

                {loading && (
                    <div className="flex justify-center py-12">
                        <div className="w-8 h-8 border-4 border-blue-600 border-t-transparent rounded-full animate-spin"></div>
                    </div>
                )}
            </div>

            {/* READ-ONLY DISCLAIMER ACCEPTANCES TRACKING SECTION (Section 15) */}
            <AdminDisclaimerAcceptancesSection
                registeredUsers={users}
                parentLoading={loading}
            />

            {/* EDIT USER MODAL */}
            {editingUser && (
                <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-fade-in">
                    <div className="bg-white rounded-3xl max-w-lg w-full p-6 shadow-2xl border border-slate-100 space-y-6 max-h-[92vh] overflow-y-auto" dir="rtl">
                        {/* Modal Header */}
                        <div className="flex justify-between items-start border-b border-slate-100 pb-4">
                            <div>
                                <h3 className="text-lg font-black text-slate-800 flex items-center gap-2">
                                    <Edit2 className="w-5 h-5 text-blue-600" />
                                    עריכת הרשאות ופרטי משתמש
                                </h3>
                                <p className="text-xs text-slate-400 mt-0.5 font-mono" dir="ltr">
                                    {editingUser.email}
                                </p>
                            </div>
                            <button
                                onClick={() => setEditingUser(null)}
                                className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        {editError && (
                            <div className="bg-red-50 border border-red-200 text-red-700 p-3 rounded-xl text-xs font-bold flex items-center gap-2">
                                <AlertCircle className="w-4 h-4 shrink-0" />
                                <span>{editError}</span>
                            </div>
                        )}

                        {/* Modal Form */}
                        <form onSubmit={handleSaveEdit} className="space-y-4">
                            {/* Email (Readonly) */}
                            <div>
                                <label className="block text-xs font-bold text-slate-500 mb-1">
                                    כתובת אימייל (נעול לשינוי)
                                </label>
                                <div className="relative">
                                    <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        disabled
                                        value={editingUser.email}
                                        dir="ltr"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 bg-slate-100 text-slate-500 text-sm font-mono cursor-not-allowed"
                                    />
                                </div>
                            </div>

                            {/* Role */}
                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">
                                    תפקיד במערכת <span className="text-red-500">*</span>
                                </label>
                                <select
                                    disabled={Boolean(editingUser.isOwner)}
                                    value={editRole}
                                    onChange={(e) => {
                                        const nextRole = e.target.value as ManagedRole;
                                        setEditRole(nextRole);
                                        setEditError('');
                                        if (nextRole !== 'lab_admin') {
                                            setEditAssignedLab('');
                                        }
                                    }}
                                    className="w-full px-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm bg-white font-medium disabled:bg-slate-100 disabled:cursor-not-allowed"
                                >
                                    <option value="sampler">דוגם שטח</option>
                                    <option value="lab_admin">מנהל מעבדה</option>
                                    <option value="system_admin">מנהל מערכת</option>
                                </select>
                                {editingUser.isOwner && (
                                    <p className="text-[11px] text-slate-400 mt-1">חשבון הבעלים מוגדר תמיד כמנהל מערכת.</p>
                                )}
                            </div>

                            {/* Mandatory Assigned Lab when role === lab_admin */}
                            {editRole === 'lab_admin' && (
                                <div className="bg-indigo-50/60 p-4 rounded-2xl border border-indigo-100 space-y-2 animate-fade-in">
                                    <label className="block text-xs font-bold text-indigo-900">
                                        מעבדה משויכת <span className="text-red-500">*</span>
                                    </label>
                                    <select
                                        required
                                        value={editAssignedLab}
                                        onChange={(e) => {
                                            setEditAssignedLab(e.target.value as LabIdentifier | '');
                                            setEditError('');
                                        }}
                                        className="w-full px-4 py-2.5 rounded-xl border border-indigo-200 focus:ring-2 focus:ring-indigo-200 focus:border-indigo-500 outline-none transition-all text-sm bg-white font-bold text-slate-800"
                                    >
                                        <option value="">בחר מעבדה משויכת...</option>
                                        {LAB_OPTIONS_LIST.map((opt) => (
                                            <option key={opt.value} value={opt.value}>
                                                {opt.label}
                                            </option>
                                        ))}
                                    </select>
                                    <p className="text-[11px] text-indigo-700">
                                        המשתמש יוכל לצפות ולערוך במסך „מעקב מעבדה” רק דגימות שיועדו למעבדה זו.
                                    </p>
                                </div>
                            )}

                            {/* Full Name */}
                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">
                                    שם מלא
                                </label>
                                <div className="relative">
                                    <User className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        value={editFullName}
                                        onChange={(e) => setEditFullName(e.target.value)}
                                        placeholder="שם פרטי ומשפחה"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm"
                                    />
                                </div>
                            </div>

                            {/* Occupation */}
                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">
                                    עיסוק / תפקיד מקצועי
                                </label>
                                <div className="relative">
                                    <Briefcase className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        value={editOccupation}
                                        onChange={(e) => setEditOccupation(e.target.value)}
                                        placeholder="לדוגמה: אגרונום שטח, חוקר מעבדה"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm"
                                    />
                                </div>
                            </div>

                            {/* Company */}
                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">
                                    חברה / ארגון
                                </label>
                                <div className="relative">
                                    <Building2 className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="text"
                                        value={editCompany}
                                        onChange={(e) => setEditCompany(e.target.value)}
                                        placeholder="לדוגמה: משרד החקלאות, שה״מ"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm"
                                    />
                                </div>
                            </div>

                            {/* Phone */}
                            <div>
                                <label className="block text-xs font-bold text-slate-700 mb-1">
                                    מספר טלפון
                                </label>
                                <div className="relative">
                                    <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-3" />
                                    <input
                                        type="tel"
                                        value={editPhone}
                                        onChange={(e) => setEditPhone(e.target.value)}
                                        placeholder="050-1234567"
                                        dir="ltr"
                                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-slate-200 focus:ring-2 focus:ring-blue-100 focus:border-blue-500 outline-none transition-all text-sm text-right"
                                    />
                                </div>
                            </div>

                            {/* Modal Actions */}
                            <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
                                <button
                                    type="button"
                                    onClick={() => setEditingUser(null)}
                                    className="px-4 py-2 rounded-xl text-slate-600 hover:bg-slate-100 text-sm font-bold transition-colors"
                                >
                                    ביטול
                                </button>
                                <button
                                    type="submit"
                                    disabled={isSavingEdit}
                                    className="flex items-center gap-2 px-6 py-2 bg-blue-600 text-white rounded-xl text-sm font-bold hover:bg-blue-700 transition-all shadow-md shadow-blue-200 disabled:opacity-50"
                                >
                                    {isSavingEdit ? (
                                        <>
                                            <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                                            <span>שומר שינויים...</span>
                                        </>
                                    ) : (
                                        <>
                                            <Check className="w-4 h-4" />
                                            <span>שמור שינויים</span>
                                        </>
                                    )}
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    );
};
