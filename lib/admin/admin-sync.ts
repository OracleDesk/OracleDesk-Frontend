"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { userKeys } from "@/lib/query/keys";
import { scopeKey, type UserScope } from "@/lib/query/scope";
import { useUserScope } from "@/lib/query/scope";

const CHANNEL = "oracledesk-admin-sync";
const MAX_AGE_MS = 30_000;

export interface AdminRolesChangedMessage {
  type: "admin_roles_changed";
  scopeKey: string;
  at: number;
}

export function broadcastAdminChange(scope: UserScope): void {
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(CHANNEL);
  const message: AdminRolesChangedMessage = {
    type: "admin_roles_changed",
    scopeKey: scopeKey(scope).join("|"),
    at: Date.now(),
  };
  channel.postMessage(message);
  channel.close();
}

/**
 * Invalidates admin list/role queries when another tab broadcasts a change
 * for the same scope. Mount once (useAdminPermissions).
 */
export function useAdminSync(): void {
  const queryClient = useQueryClient();
  const scope = useUserScope();

  useEffect(() => {
    if (typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(CHANNEL);
    const currentKey = scopeKey(scope).join("|");
    channel.onmessage = (event: MessageEvent<AdminRolesChangedMessage>) => {
      const msg = event.data;
      if (!msg || msg.type !== "admin_roles_changed") return;
      if (msg.scopeKey !== currentKey) return;
      if (typeof msg.at === "number" && Date.now() - msg.at > MAX_AGE_MS) return;
      void queryClient.invalidateQueries({ queryKey: userKeys.adminAdmins(scope) });
      void queryClient.invalidateQueries({ queryKey: userKeys.adminRoles(scope) });
      void queryClient.invalidateQueries({ queryKey: userKeys.adminPermissions(scope) });
    };
    return () => channel.close();
  }, [queryClient, scope]);
}
