import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './api/client';
import { ToastProvider } from './components/ui';
import { AppLayout } from './layouts/AppLayout';
import { ForgotPasswordPage, LoginPage, RegisterPage, ResetPasswordPage, VerifyEmailPage } from './pages/auth/Auth';
import { OnboardingPage } from './pages/Onboarding';
import { DashboardPage } from './pages/Dashboard';
import { BeneficiariesPage, BeneficiaryDetailPage, WalletDetailPage, WalletsPage } from './pages/Destinations';
import { RuleBuilderPage, RuleDetailPage, RulesPage } from './pages/Rules';
import { NotificationsPage, SplitDetailPage, SplitsPage, TransactionDetailPage, TransactionsPage } from './pages/Activity';
import { SettingsPage } from './pages/Settings';
import {
  AdminAuditPage,
  AdminLayout,
  AdminLoginPage,
  AdminNewPayInPage,
  AdminOverviewPage,
  AdminPayInDetailPage,
  AdminPayInsPage,
  AdminReconciliationPage,
  AdminSalaryReceiptsPage,
  AdminSettingsPage,
  AdminSplitPage,
  AdminUserDetailPage,
  AdminUsersPage,
} from './pages/admin/Admin';
import './styles.css';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Don't hammer the API on client errors; retry transient failures once.
      retry: (count, err) => !(err instanceof ApiError && err.status >= 400 && err.status < 500) && count < 1,
      refetchOnWindowFocus: true,
    },
  },
});

/** Move focus to the main region and announce the new page on route change (WCAG 2.4.3). */
function RouteFocus() {
  const { pathname } = useLocation();
  useEffect(() => {
    const main = document.getElementById('main');
    main?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [pathname]);
  return null;
}

function NotFound() {
  return (
    <div className="center-screen">
      <div style={{ textAlign: 'center' }}>
        <h1>Page not found</h1>
        <p className="muted mt-1">The page you’re looking for doesn’t exist or has moved.</p>
        <Link className="btn btn-primary mt-3" to="/dashboard">Go to dashboard</Link>
      </div>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
          <RouteFocus />
          <Routes>
            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterPage />} />
            <Route path="/verify-email" element={<VerifyEmailPage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route element={<AppLayout />}>
              <Route path="/onboarding" element={<OnboardingPage />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/rules" element={<RulesPage />} />
              <Route path="/rules/new" element={<RuleBuilderPage />} />
              <Route path="/rules/:id" element={<RuleDetailPage />} />
              <Route path="/rules/:id/edit" element={<RuleBuilderPage />} />
              <Route path="/splits" element={<SplitsPage />} />
              <Route path="/splits/:id" element={<SplitDetailPage />} />
              <Route path="/wallets" element={<WalletsPage />} />
              <Route path="/wallets/:id" element={<WalletDetailPage />} />
              <Route path="/beneficiaries" element={<BeneficiariesPage />} />
              <Route path="/beneficiaries/:id" element={<BeneficiaryDetailPage />} />
              <Route path="/transactions" element={<TransactionsPage />} />
              <Route path="/transactions/:id" element={<TransactionDetailPage />} />
              <Route path="/notifications" element={<NotificationsPage />} />
              <Route path="/settings" element={<SettingsPage />} />
            </Route>
            <Route path="/admin/login" element={<AdminLoginPage />} />
            <Route path="/admin/forgot-password" element={<ForgotPasswordPage admin />} />
            <Route path="/admin/reset-password" element={<ResetPasswordPage admin />} />
            <Route path="/admin" element={<AdminLayout />}>
              <Route index element={<AdminOverviewPage />} />
              <Route path="users" element={<AdminUsersPage />} />
              <Route path="users/:id" element={<AdminUserDetailPage />} />
              <Route path="salary-receipts" element={<AdminSalaryReceiptsPage />} />
              <Route path="payins" element={<AdminPayInsPage />} />
              <Route path="payins/new" element={<AdminNewPayInPage />} />
              <Route path="payins/:ref" element={<AdminPayInDetailPage />} />
              <Route path="splits/:id" element={<AdminSplitPage />} />
              <Route path="reconciliation" element={<AdminReconciliationPage />} />
              <Route path="audit" element={<AdminAuditPage />} />
              <Route path="settings" element={<AdminSettingsPage />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
