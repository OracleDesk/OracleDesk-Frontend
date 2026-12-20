"use client";
import { useEffect } from "react";
import { marketRoomRegistry } from "./market-rooms";

export function useMarketRoom(onChainMarketId: string | null | undefined) {
  useEffect(() => {
    if (!onChainMarketId) return;
    return marketRoomRegistry.join(onChainMarketId);
  }, [onChainMarketId]);
}
