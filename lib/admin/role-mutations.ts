import type { BackendAdminAssignment } from "./permissions-types";
import { ApiError } from "@/lib/api/client";

export type RoleWarning = "REPLACES_EXISTING_ROLE" | "SELF_REVOKE" | "SELF_DOWNGRADE";
export type RoleBlock =
  | "LAST_SUPER_ADMIN_REVOKE"
  | "LAST_SUPER_ADMIN_REPLACE"
  | "NOT_AN_ADMIN";

export interface RolePlan {
  kind: "add" | "replace" | "noop" | "revoke";
  from?: string;
  to?: string;
  warnings: RoleWarning[];
  blocked?: RoleBlock;
}

export type RoleErrorView =
  | { kind: "last-super-admin"; message: string }
  | { kind: "not-found"; message: string }
  | { kind: "forbidden"; message: string; missing?: string[] }
  | { kind: "step-up"; message: string }
  | { kind: "in-progress"; retryAfterS?: number }
  | { kind: "other"; message: string };

function supers(admins: BackendAdminAssignment[]): BackendAdminAssignment[] {
  return admins.filter((a) => a.roleName === "super_admin");
}

export function planGrant(
  target: string,
  role: string,
  self: string | null,
  admins: BackendAdminAssignment[],
): RolePlan {
  const current = admins.find((a) => a.walletAddress === target);
  if (!current) return { kind: "add", to: role, warnings: [] };
  if (current.roleName === role) return { kind: "noop", from: role, to: role, warnings: [] };
  const warnings: RoleWarning[] = ["REPLACES_EXISTING_ROLE"];
  if (target === self) warnings.push("SELF_DOWNGRADE");
  const blocked =
    current.roleName === "super_admin" && supers(admins).length <= 1
      ? "LAST_SUPER_ADMIN_REPLACE"
      : undefined;
  return { kind: "replace", from: current.roleName, to: role, warnings, blocked };
}

export function planRevoke(
  target: string,
  self: string | null,
  admins: BackendAdminAssignment[],
): RolePlan {
  const current = admins.find((a) => a.walletAddress === target);
  if (!current) return { kind: "noop", warnings: [], blocked: "NOT_AN_ADMIN" };
  const warnings: RoleWarning[] = [];
  if (target === self) warnings.push("SELF_REVOKE");
  const blocked =
    current.roleName === "super_admin" && supers(admins).length <= 1
      ? "LAST_SUPER_ADMIN_REVOKE"
      : undefined;
  return { kind: "revoke", from: current.roleName, warnings, blocked };
}

function toRoleErrorView(err: ApiError): RoleErrorView {
  const message = err.serverMessage || err.message;
  if (err.code === "LAST_SUPER_ADMIN") return { kind: "last-super-admin", message };
  if (err.code === "ADMIN_NOT_FOUND" || err.code === "ROLE_NOT_FOUND") {
    return { kind: "not-found", message };
  }
  if (err.code === "STEP_UP_REQUIRED") return { kind: "step-up", message };
  if (err.code === "IDEMPOTENCY_IN_PROGRESS") {
    const details = (err.details ?? {}) as { retryAfter?: number };
    return { kind: "in-progress", retryAfterS: details.retryAfter };
  }
  if (err.code === "FORBIDDEN") {
    const details = (err.details ?? {}) as { missing?: string[] };
    return { kind: "forbidden", message, missing: details.missing };
  }
  return { kind: "other", message };
}

/**
 * Classifies a failed grant/revoke. A replayed result that already took effect
 * is reported as success after a fresh re-read.
 */
export async function classifyRoleError(
  err: unknown,
  plan: RolePlan,
  target: string,
  reread: () => Promise<BackendAdminAssignment[]>,
): Promise<"succeeded" | RoleErrorView> {
  if (!(err instanceof ApiError)) throw err;
  if (err.code === "ADMIN_NOT_FOUND" && plan.kind === "revoke") {
    const fresh = await reread();
    if (!fresh.some((a) => a.walletAddress === target)) return "succeeded";
  }
  if ((plan.kind === "add" || plan.kind === "replace") && err.code === "INTERNAL_ERROR") {
    const fresh = await reread();
    if (fresh.find((a) => a.walletAddress === target)?.roleName === plan.to) return "succeeded";
  }
  return toRoleErrorView(err);
}

export function roleErrorText(view: RoleErrorView): string {
  switch (view.kind) {
    case "last-super-admin":
      return view.message;
    case "not-found":
      return view.message;
    case "step-up":
      return view.message;
    case "in-progress":
      return "That change is still running. Wait a moment and check the list.";
    case "forbidden":
      return view.missing?.length
        ? `${view.message} Missing: ${view.missing.join(", ")}`
        : view.message;
    default:
      return view.message;
  }
}
