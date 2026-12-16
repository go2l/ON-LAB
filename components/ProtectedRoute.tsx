import React, { useRef, useEffect } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

interface ProtectedRouteProps {
    requiredRole?: 'sampler' | 'lab_monitor' | 'reports' | 'system_admin';
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({ requiredRole }) => {
    const { user, loading, isSampler, canAccessLabMonitor, canAccessReports, isSystemAdmin } = useAuth();
    const location = useLocation();
    const authorizedLabMonitorPathRef = useRef<string | null>(null);

    const isCurrentlyAuthorized = (() => {
        if (!user) return false;
        if (!requiredRole) return true;
        if (requiredRole === 'system_admin') return isSystemAdmin;
        if (requiredRole === 'lab_monitor') return canAccessLabMonitor;
        if (requiredRole === 'reports') return canAccessReports;
        if (requiredRole === 'sampler') return isSampler;
        return false;
    })();

    useEffect(() => {
        if (requiredRole === 'lab_monitor' && isCurrentlyAuthorized) {
            authorizedLabMonitorPathRef.current = location.pathname;
        } else if (requiredRole !== 'lab_monitor') {
            authorizedLabMonitorPathRef.current = null;
        }
    }, [requiredRole, isCurrentlyAuthorized, location.pathname]);

    if (loading) {
        return (
            <div className="flex justify-center items-center h-screen">
                <div className="animate-spin rounded-full h-16 w-16 border-t-2 border-b-2 border-blue-500"></div>
            </div>
        );
    }

    if (!user) {
        return <Navigate to="/login" replace />;
    }

    if (!isCurrentlyAuthorized) {
        // Keep LabDashboard mounted if permission was revoked while the user already had that exact Lab Monitor page open,
        // so that an attempted save from the open window displays the explicit blocked-save error message clearly.
        if (
            requiredRole === 'lab_monitor' &&
            authorizedLabMonitorPathRef.current === location.pathname
        ) {
            return <Outlet />;
        }
        return <Navigate to="/" replace />;
    }

    return <Outlet />;
};
