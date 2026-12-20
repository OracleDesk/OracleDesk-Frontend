"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { SafeText } from "@/components/safe-text";
import { getMarketProvenanceByOnChainId, type MarketProvenance, type ProvenanceLink } from "@/lib/api/markets";
import { reconcileProvenance, type LocalEvidence, type ReconciledLink } from "@/lib/provenance/reconcile";
import { ApiError } from "@/lib/api/client";

interface ProvenancePanelProps {
  onChainId: string;
  local: LocalEvidence;
}

function statusBadge(status: string): string {
  switch (status) {
    case "verified": return "bg-green-100 text-green-800";
    case "mismatch": return "bg-red-100 text-red-800";
    case "unavailable": return "bg-yellow-100 text-yellow-800";
    default: return "bg-gray-100 text-gray-600";
  }
}

function LinkRow({ link }: { link: ReconciledLink }) {
  return (
    <div className="border rounded p-3 space-y-1">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-sm">{link.name}</span>
        <span className={`text-xs px-2 py-0.5 rounded ${statusBadge(link.localStatus)}`}>
          {link.localStatus}
        </span>
        <span className="text-xs text-on-surface-variant">
          Backend reports: {link.backend.status}
        </span>
      </div>
      {link.agreement === "backend-overclaims" && (
        <p className="text-xs text-error font-medium">Backend claims verified but local check disagrees.</p>
      )}
      {link.backend.reason && (
        <p className="text-xs"><SafeText text={link.backend.reason} /></p>
      )}
      {link.backend.verifyCommand && (
        <pre className="text-xs bg-surface-container p-2 rounded overflow-x-auto"><SafeText text={link.backend.verifyCommand} /></pre>
      )}
    </div>
  );
}

export function ProvenancePanel({ onChainId, local }: ProvenancePanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [retryAt, setRetryAt] = useState(0);

  const { data, error, isLoading, refetch } = useQuery({
    queryKey: ["markets", "provenance", onChainId],
    enabled: expanded,
    staleTime: 60_000,
    retry: (n, e) => !(e instanceof ApiError && [400, 404, 429].includes(e.status)) && n < 2,
    queryFn: async () => {
      const res = await getMarketProvenanceByOnChainId(onChainId);
      return res.data;
    },
  });

  const is404 = error instanceof ApiError && error.status === 404;
  const is429 = error instanceof ApiError && error.status === 429;
  const retryAfter = error instanceof ApiError ? error.retryAfterSeconds ?? 0 : 0;

  return (
    <section className="border rounded-lg" aria-label="Market provenance">
      <button
        type="button"
        onClick={() => setExpanded(v => !v)}
        aria-expanded={expanded}
        className="w-full text-left p-3 font-medium text-sm flex justify-between items-center"
      >
        <span>Provenance</span>
        <span className="text-xs text-on-surface-variant">{expanded ? "Hide" : "Show"}</span>
      </button>
      {expanded && (
        <div className="p-3 pt-0 space-y-3">
          {isLoading && <p className="text-sm text-on-surface-variant">Loading provenance…</p>}
          {is404 && (
            <p className="text-sm text-on-surface-variant">
              Created outside the OracleDesk generator; only on-chain checks are available.
            </p>
          )}
          {is429 && (
            <div className="text-sm">
              <p className="text-error">Rate limited. Try again in {retryAfter} seconds.</p>
              <button
                type="button"
                disabled={Date.now() < retryAt}
                onClick={() => { setRetryAt(Date.now() + retryAfter * 1000); void refetch(); }}
                className="mt-2 px-3 py-1 border rounded text-xs disabled:opacity-50"
              >
                Retry
              </button>
            </div>
          )}
          {error && !is404 && !is429 && (
            <p className="text-sm text-error">Failed to load provenance.</p>
          )}
          {data && (
            <>
              {data.asOfLedger !== null && (
                <p className="text-xs text-on-surface-variant">As of ledger {data.asOfLedger}</p>
              )}
              <div className="space-y-2">
                {reconcileProvenance(data.links, local).map(link => (
                  <LinkRow key={link.name} link={link} />
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
