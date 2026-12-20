"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { getLeaderboard, getWalletStats, type LeaderboardParams } from "@/lib/api/leaderboard";
import { publicKeys } from "@/lib/query/keys";

/** Matches the backend shared cache maxAge of 15s. */
export function useLeaderboard(params: LeaderboardParams = {}) {
  return useQuery({
    queryKey: publicKeys.leaderboard(params as Record<string, unknown>),
    queryFn: () => getLeaderboard(params),
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });
}

export function useWalletStats(address: string | null | undefined) {
  return useQuery({
    queryKey: publicKeys.walletStats(address ?? ""),
    queryFn: () => getWalletStats(address!),
    enabled: Boolean(address),
    staleTime: 15_000,
    placeholderData: keepPreviousData,
  });
}
