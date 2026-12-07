import { useQuery } from '@tanstack/react-query';
import { ApiError, get } from './client';

export interface Me {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  emailVerified: boolean;
  country: string | null;
  phone: string | null;
  timezone: string;
  expectedSalaryDay: number | null;
  expectedSalaryAmount: number | null;
  kycStatus: string;
  notificationPrefs: Record<string, boolean>;
  createdAt: string;
}

/** Current user, or null when signed out. */
export function useMe() {
  return useQuery<Me | null>({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await get<Me>('/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
    staleTime: 30_000,
  });
}

export function useMeta() {
  return useQuery<{
    countries: { code: string; name: string; dialCode: string; kyc: boolean }[];
    walletCategories: string[];
    beneficiaryCategories: string[];
    passwordRules: string;
    providers: { payments: string; paymentsSimulated: boolean; email: string };
    limits: { unverified: { maxPerTransfer: number; dailyTransferLimit: number }; verified: { maxPerTransfer: number; dailyTransferLimit: number } };
  }>({ queryKey: ['meta'], queryFn: () => get('/meta'), staleTime: Infinity });
}

export interface AdminMe {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
}
export function useAdminMe() {
  return useQuery<AdminMe | null>({
    queryKey: ['admin-me'],
    queryFn: async () => {
      try {
        return await get<AdminMe>('/admin/me');
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) return null;
        throw e;
      }
    },
  });
}
