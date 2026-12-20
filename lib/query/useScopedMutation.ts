"use client";

import { useEffect, useRef } from "react";
import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useUserScope, useUserScopeStore, scopeKey, ScopeChangedError, type UserScope } from "./scope";
import type { ApiRequestOptions } from "@/lib/api/client";

/** Abort old requests, discard late results and detach the old observer's spinner. */
export function useScopedMutation<T, V>(
  run: (variables: V, options: ApiRequestOptions) => Promise<T>,
  onSuccess?: (data: T, variables: V, scope: UserScope) => void | Promise<void>,
) {
  const scope = useUserScope();
  const store = useUserScopeStore();
  const mutation = useMutation({
    mutationKey: scopeKey(scope),
    meta: { scope },
    mutationFn: async (variables: V) => {
      const ticket = store?.capture(scope);
      ticket?.assertCurrent();
      try {
        const data = await run(variables, { expectScope: scope, signal: ticket?.signal });
        ticket?.assertCurrent();
        await onSuccess?.(data, variables, scope);
        return data;
      } catch (error) {
        ticket?.assertCurrent();
        throw error;
      }
    },
  });
  const previous = useRef(scope);
  const { reset } = mutation;
  useEffect(() => {
    if (previous.current !== scope) { previous.current = scope; reset(); }
  }, [scope, reset]);
  return { ...mutation, staleScope: mutation.error instanceof ScopeChangedError };
}

export function invalidateUserScope(client: QueryClient, scope: UserScope) {
  return client.invalidateQueries({ queryKey: scopeKey(scope) });
}

/**
 * Scoped mutation with optimistic apply/rollback. `snapshot` is captured on
 * mutate; `restore` is called with that snapshot on error against the captured
 * scope (not the current one).
 */
export function useScopedOptimisticMutation<T, V, S>(opts: {
  run: (v: V, o: ApiRequestOptions) => Promise<T>;
  snapshot: (qc: QueryClient, scope: UserScope) => S;
  apply: (qc: QueryClient, scope: UserScope, v: V) => void;
  restore: (qc: QueryClient, scope: UserScope, s: S) => void;
  settle: (qc: QueryClient, scope: UserScope) => Promise<void>;
  onSuccess?: (data: T, variables: V, scope: UserScope) => void | Promise<void>;
}) {
  const scope = useUserScope();
  const store = useUserScopeStore();
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationKey: scopeKey(scope),
    meta: { scope },
    mutationFn: async (variables: V) => {
      const ticket = store?.capture(scope);
      ticket?.assertCurrent();
      try {
        const data = await opts.run(variables, { expectScope: scope, signal: ticket?.signal });
        ticket?.assertCurrent();
        await opts.onSuccess?.(data, variables, scope);
        return data;
      } catch (error) {
        ticket?.assertCurrent();
        throw error;
      }
    },
    onMutate: async (variables: V) => {
      const captured = scope;
      const snapshot = opts.snapshot(queryClient, captured);
      opts.apply(queryClient, captured, variables);
      return { snapshot, captured };
    },
    onError: (_err, _vars, context) => {
      if (context) opts.restore(queryClient, context.captured, context.snapshot);
    },
    onSettled: async (_data, _err, _vars, context) => {
      await opts.settle(queryClient, context?.captured ?? scope);
    },
  });
  const previous = useRef(scope);
  const { reset } = mutation;
  useEffect(() => {
    if (previous.current !== scope) { previous.current = scope; reset(); }
  }, [scope, reset]);
  return { ...mutation, staleScope: mutation.error instanceof ScopeChangedError };
}
