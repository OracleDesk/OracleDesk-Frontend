"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, apiClient, isAuthError } from "@/lib/api/client";
import { userKeys } from "@/lib/query/keys";
import { useUserScope } from "@/lib/query/scope";
import { useWallet } from "@/lib/contexts/WalletContext";
import {
  type AdminPermission,
  type BackendRole,
  type BackendAdminAssignment,
  isAdminIdentity,
  isDevelopmentAdminFallbackActive,
  getDevelopmentFallbackPermissions,
} from "./permissions-types";

/** Narrow states so admin surfaces can distinguish "not an admin" from a 403 or 5xx (#490). */
export type AdminAccessStatus =
  | "loading"
  | "ineligible"
  | "not-admin"
  | "granted"
  | "fallback"
  | "step-up-required"
  | "forbidden"
  | "rate-limited"
  | "unavailable";

export interface AdminPermissionsState {
  role: string | null;
  permissions: Set<AdminPermission>;
  can: (permission: AdminPermission) => boolean;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
  refetch: () => Promise<void>;
  isDevelopmentFallback: boolean;
  isEligibleAdminIdentity: boolean;
  /** Fine-grained status for the gate component to branch on (#490). */
  status: AdminAccessStatus;
  /** Epoch ms after which `rate-limited` becomes eligible for retry. */
  retryAt?: number;
  /** Server-supplied request id for support/log correlation. */
  reference?: string;
  /** `step-up-required`: how recent an auth the backend wants. */
  stepUp?: { maxAgeSeconds?: number };
}

function statusFromError(
  err: unknown,
): { status: AdminAccessStatus; retryAt?: number; reference?: string; stepUp?: { maxAgeSeconds?: number } } {
  if (isAuthError(err)) return { status: "loading" };
  if (!(err instanceof ApiError)) return { status: "unavailable" };
  const details = (err.details ?? {}) as { reauthenticate?: boolean; maxAgeSeconds?: number };
  const reference = (err as unknown as { requestId?: string }).requestId;
  if (err.status === 403 && (err.code === "STEP_UP_REQUIRED" || details.reauthenticate)) {
    return { status: "step-up-required", reference, stepUp: { maxAgeSeconds: details.maxAgeSeconds } };
  }
  if (err.status === 403) return { status: "forbidden", reference };
  if (err.status === 429) {
    return {
      status: "rate-limited",
      reference,
      retryAt: Date.now() + (err.retryAfterSeconds ?? 30) * 1000,
    };
  }
  return { status: "unavailable", reference };
}

export function useAdminPermissions(): AdminPermissionsState {
  const { address } = useWallet();
  const scope = useUserScope();
  const queryClient = useQueryClient();

  const isEligible = isAdminIdentity(address);

  // GET /admin/roles
  const rolesQuery = useQuery({
    queryKey: userKeys.adminRoles(scope),
    queryFn: async () => {
      const res = await apiClient.get<BackendRole[]>("/admin/roles", undefined, { expectScope: scope });
      return res.data;
    },
    enabled: Boolean(scope.wallet) && isEligible,
    staleTime: 60_000,
    retry: false,
  });

  // GET /admin/admins
  const adminsQuery = useQuery({
    queryKey: userKeys.adminAdmins(scope),
    queryFn: async () => {
      const res = await apiClient.get<BackendAdminAssignment[]>("/admin/admins", undefined, { expectScope: scope });
      return res.data;
    },
    enabled: Boolean(scope.wallet) && isEligible,
    staleTime: 60_000,
    retry: false,
  });

  const refetch = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: userKeys.adminRoles(scope) }),
      queryClient.invalidateQueries({ queryKey: userKeys.adminAdmins(scope) }),
    ]);
  };

  const resolved = useMemo(() => {
    // 1. Contract accounts (C...) or muxed accounts are never admins
    if (!isEligible || !address) {
      return {
        role: null,
        permissions: new Set<AdminPermission>(),
        isDevelopmentFallback: false,
      };
    }

    // 2. If development fallback is active (non-production + flag)
    if (isDevelopmentAdminFallbackActive()) {
      const fallback = getDevelopmentFallbackPermissions(address);
      if (fallback.isFallback) {
        return {
          role: fallback.role,
          permissions: fallback.permissions,
          isDevelopmentFallback: true,
        };
      }
    }

    // 3. Derive role and permissions from backend GET /admin/admins and GET /admin/roles
    const assignments = adminsQuery.data;
    const roles = rolesQuery.data;

    if (!assignments || !roles) {
      return {
        role: null,
        permissions: new Set<AdminPermission>(),
        isDevelopmentFallback: false,
      };
    }

    // Find the assignment matching the signed-in wallet
    const myAssignment = assignments.find((a) => a.walletAddress === address);
    if (!myAssignment) {
      return {
        role: null,
        permissions: new Set<AdminPermission>(),
        isDevelopmentFallback: false,
      };
    }

    const myRole = roles.find((r) => r.name === myAssignment.roleName);
    const permissions = new Set<AdminPermission>(myRole?.permissions ?? []);

    return {
      role: myAssignment.roleName,
      permissions,
      isDevelopmentFallback: false,
    };
  }, [address, isEligible, adminsQuery.data, rolesQuery.data]);

  const isLoading = isEligible && (rolesQuery.isLoading || adminsQuery.isLoading);
  const isError = Boolean(rolesQuery.error || adminsQuery.error);
  const error = (rolesQuery.error as Error) || (adminsQuery.error as Error) || null;

  const access = useMemo<Pick<AdminPermissionsState, "status" | "retryAt" | "reference" | "stepUp">>(() => {
    if (!isEligible) return { status: "ineligible" };
    if (resolved.isDevelopmentFallback) return { status: "fallback" };
    if (!scope.wallet) return { status: "loading" };
    if (rolesQuery.isLoading || adminsQuery.isLoading) return { status: "loading" };
    // A failed admins query must never collapse to "not-admin" — surface the error class instead (#490).
    if (adminsQuery.error) return statusFromError(adminsQuery.error);
    if (rolesQuery.error) return statusFromError(rolesQuery.error);
    if (!resolved.role) return { status: "not-admin" };
    return { status: "granted" };
  }, [
    isEligible,
    resolved.isDevelopmentFallback,
    resolved.role,
    scope.wallet,
    rolesQuery.isLoading,
    rolesQuery.error,
    adminsQuery.isLoading,
    adminsQuery.error,
  ]);

  const can = (permission: AdminPermission): boolean => {
    if (access.status !== "granted" && access.status !== "fallback") return false;
    return resolved.permissions.has(permission);
  };

  return {
    role: resolved.role,
    permissions: resolved.permissions,
    can,
    isLoading,
    isError,
    error,
    refetch,
    isDevelopmentFallback: resolved.isDevelopmentFallback,
    isEligibleAdminIdentity: isEligible,
    ...access,
  };
}
