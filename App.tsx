import React from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { Layout } from './components/Layout';
import { FieldIntake } from './components/FieldIntake';
import { LabDashboard } from './components/LabDashboard';
import { SampleList } from './components/SampleList';
import { BioshieldProvider, useBioshield } from './context/BioshieldContext';
import { ReportsDashboard } from './components/ReportsDashboard';
import { GuidelinesPage } from './components/GuidelinesPage';
import { AuthProvider } from './context/AuthContext';
import { DisclaimerProvider, useDisclaimer } from './context/DisclaimerContext';
import { DisclaimerModal } from './components/DisclaimerModal';
import { LoginPage } from './components/LoginPage';
import { ProtectedRoute } from './components/ProtectedRoute';
import { UsersManagement } from './components/UsersManagement';
import { ActivityLogPage } from './components/ActivityLogPage';

// Lazy load Map component
const ManagerDashboard = React.lazy(() =>
  import('./components/ManagerDashboard').then(module => ({ default: module.ManagerDashboard }))
);

function AppRoutes() {
  const {
    samples,
    results,
    publicMapSamples,
    publicMapResults,
    addSample,
    updateStatus,
    addResult
  } = useBioshield();
  const { isCheckingAcceptance, hasAcceptedCurrentVersion } = useDisclaimer();

  return (
    <Router>
      <Layout>
        <div className="h-full">
          {isCheckingAcceptance ? (
            <div
              className="flex flex-col justify-center items-center min-h-[60vh] gap-4"
              dir="rtl"
              data-testid="disclaimer-checking-loader"
            >
              <div className="animate-spin rounded-full h-12 w-12 border-4 border-blue-600 border-t-transparent"></div>
              <p className="text-sm font-bold text-slate-600">
                מאמת הרשאות ומצב אישור הבהרה...
              </p>
            </div>
          ) : !hasAcceptedCurrentVersion ? (
            <div
              className="flex flex-col justify-center items-center min-h-[60vh] text-center px-4"
              dir="rtl"
              data-testid="disclaimer-gate-placeholder"
            >
              <div className="bg-white border border-slate-200 rounded-2xl p-8 max-w-md shadow-sm">
                <h2 className="text-lg font-extrabold text-slate-800 mb-2">
                  נדרש אישור הבהרה להמשך צפייה באתר
                </h2>
                <p className="text-sm text-slate-500 leading-relaxed">
                  לפני הצפייה במפה, בתוצאות הבדיקות ובמידע שבמערכת ON-LAB-IL, יש לקרוא ולאשר את נוסח ההבהרה בחלונית הפתוחה.
                </p>
              </div>
            </div>
          ) : (
            <Routes>
              {/* Public Routes */}
              <Route path="/" element={
                <React.Suspense fallback={
                  <div className="flex justify-center items-center h-full">
                    <div className="animate-spin rounded-full h-16 w-16 border-t-2 border-b-2 border-blue-500"></div>
                  </div>
                }>
                  <ManagerDashboard samples={publicMapSamples} results={publicMapResults} />
                </React.Suspense>
              } />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/guidelines" element={<GuidelinesPage onBack={() => window.history.back()} />} />

              {/* Sampler Routes (accessible to sampler, lab_admin, system_admin) */}
              <Route element={<ProtectedRoute requiredRole="sampler" />}>
                <Route path="/add-sample" element={<FieldIntake onSave={addSample} />} />
                <Route path="/sample-list" element={<SampleList samples={samples} />} />
              </Route>

              {/* Reports & Maps Route (accessible to lab_admin and system_admin; blocked for samplers) */}
              <Route element={<ProtectedRoute requiredRole="reports" />}>
                <Route path="/reports" element={<ReportsDashboard samples={samples} results={results} />} />
              </Route>

              {/* Lab Monitor Routes (accessible to lab_admin for their assigned lab, and system_admin for all labs) */}
              <Route element={<ProtectedRoute requiredRole="lab_monitor" />}>
                <Route path="/lab-monitor" element={
                  <LabDashboard
                    samples={samples}
                    onUpdateStatus={updateStatus}
                    onSaveResult={addResult}
                  />
                } />
                <Route path="/lab-monitor/:sampleId" element={
                  <LabDashboard
                    samples={samples}
                    onUpdateStatus={updateStatus}
                    onSaveResult={addResult}
                  />
                } />
              </Route>

              {/* System Admin Only Routes */}
              <Route element={<ProtectedRoute requiredRole="system_admin" />}>
                <Route path="/users" element={<UsersManagement />} />
                <Route path="/admin/logs" element={<ActivityLogPage />} />
              </Route>

              {/* Catch all - Redirect to Home */}
              <Route path="*" element={<Navigate to="/" replace />} />

            </Routes>
          )}
        </div>
        <DisclaimerModal />
      </Layout>
    </Router>
  );
}

function App() {
  return (
    <AuthProvider>
      <DisclaimerProvider>
        <BioshieldProvider>
          <AppRoutes />
        </BioshieldProvider>
      </DisclaimerProvider>
    </AuthProvider>
  );
}

export default App;
