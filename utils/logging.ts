import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { db, auth } from '../firebaseConfig';
import { onAuthStateChanged } from 'firebase/auth';
import { IS_LOCAL_TEST_SANDBOX, getSandboxState } from './devTestSandbox';

export interface LogEntry {
    id?: string;
    eventId?: string;
    timestamp: string;
    serverTimestamp?: any;
    actorUid?: string;
    userId: string;
    userEmail?: string;
    userName?: string;
    action: string;
    details: Record<string, any>;
    ip?: string; // Best effort, often not available in client-side only
    userAgent?: string;
}

export const logActivity = async (
    action: string,
    details: Record<string, any> = {}
) => {
    try {
        if (IS_LOCAL_TEST_SANDBOX) {
            const s = getSandboxState();
            if (!s.currentUser) return;
            s.logs.unshift({
                id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                timestamp: new Date().toISOString(),
                userId: s.currentUser.email || s.currentUser.uid,
                userName: s.currentUser.displayName || 'Unknown',
                action,
                details,
                userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'web',
            });
            return;
        }

        let user = auth.currentUser;

        // If user is null, wait a brief moment for auth state to resolve (handles race conditions on login/reload)
        if (!user) {
            user = await new Promise((resolve) => {
                const unsubscribe = onAuthStateChanged(auth, (u) => {
                    unsubscribe();
                    resolve(u);
                });
                // Timeout after 2 seconds
                setTimeout(() => {
                    unsubscribe(); // Ensure we don't leak if already resolved
                    resolve(null);
                }, 2000);
            });
        }

        if (!user) {
            // Guests do not write to Firestore activity_logs (avoids unnecessary Firebase calls & unverified logs)
            return;
        }

        const entry: Omit<LogEntry, 'id'> = {
            timestamp: new Date().toISOString(),
            serverTimestamp: serverTimestamp(),
            actorUid: user.uid,
            userId: user.email || user.uid,
            userEmail: user.email ? user.email.toLowerCase() : '',
            userName: user.displayName || user.email || 'Unknown',
            action,
            details,
            userAgent: navigator.userAgent
        };

        // Await the write to ensure it's persisted before continuing
        // This prevents race conditions where page navigation cuts off the request
        await addDoc(collection(db, 'activity_logs'), entry);

        console.log(`[ActivityLog] ${action}`, details);
    } catch (e: any) {
        console.error('Error logging activity:', e);
        // We do strictly throw here to avoid breaking the user flow if logging fails,
        // but in high-security contexts you might WANT to throw.
    }
};
