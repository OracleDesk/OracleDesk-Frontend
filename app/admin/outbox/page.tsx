"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { RequireWallet } from "@/components/require-wallet";
import { useAdminPermissions } from "@/lib/admin/useAdminPermissions";
import { useWallet } from "@/lib/contexts/WalletContext";
import { ApiError } from "@/lib/api/client";
import {
  OUTBOX_STATUSES,
  abandonOutboxRow,
  getOutboxRow,
  listOutbox,
  recoverOutboxRow,
  rerunOutboxHandler,
  type OutboxDetail,
  type OutboxFilter,
  type OutboxStatus,
  type OutboxSummary,
} from "@/lib/api/outbox-admin";

export default function OutboxPage() {
  return (
    <RequireWallet
      title="Restricted Access"
      description="The chain-write outbox console requires a secure wallet connection."
    >
      <React.Suspense fallback={<main className="flex-grow p-gutter"><p className="animate-pulse text-on-surface-variant">Loading…</p></main>}>
        <OutboxContent />
      </React.Suspense>
    </RequireWallet>
  );
}

function isUnavailable(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.code === "HTTP_404" || error.code === "NOT_FOUND")
  );
}

function OutboxContent() {
  const router = useRouter();
  const params = useSearchParams();
  const { address } = useWallet();
  const { can, isLoading: permissionsLoading } = useAdminPermissions();
  const selectedId = params.get("id");

  const [rows, setRows] = useState<OutboxSummary[]>([]);
  const [detail, setDetail] = useState<OutboxDetail | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmId, setConfirmId] = useState("");
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<OutboxStatus[]>([]);
  const [kind, setKind] = useState("");
  const [refId, setRefId] = useState("");
  const [hash, setHash] = useState("");
  const [unhandled, setUnhandled] = useState(false);
  const [page, setPage] = useState(1);

  const loadList = useCallback(async () => {
    if (unavailable) return;
    setLoading(true);
    setError(null);
    try {
      const filter: OutboxFilter = {
        status: statusFilter.length ? statusFilter : undefined,
        kind: kind || undefined,
        refId: refId || undefined,
        hash: hash || undefined,
        unhandled: unhandled || undefined,
        page,
        limit: 20,
      };
      const { rows: next } = await listOutbox(filter);
      setRows(next);
    } catch (cause) {
      if (isUnavailable(cause)) {
        setUnavailable(true);
        setRows([]);
      } else {
        setError(cause instanceof Error ? cause.message : "Failed to load outbox rows.");
      }
    } finally {
      setLoading(false);
    }
  }, [unavailable, statusFilter, kind, refId, hash, unhandled, page]);

  useEffect(() => {
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!selectedId || unavailable) {
      setDetail(null);
      return;
    }
    let live = true;
    void (async () => {
      try {
        const row = await getOutboxRow(selectedId);
        if (live) setDetail(row);
      } catch (cause) {
        if (live) setError(cause instanceof Error ? cause.message : "Failed to load row detail.");
      }
    })();
    return () => {
      live = false;
    };
  }, [selectedId, unavailable]);

  const runAction = async (action: "recover" | "rerun" | "abandon") => {
    if (!selectedId || !detail) return;
    setActionMsg(null);
    try {
      const trimmed = reason.trim();
      if (trimmed.length < 10 || trimmed.length > 500) {
        setActionMsg("Reason must be 10–500 characters.");
        return;
      }
      if (action === "abandon" && confirmId !== detail.id.slice(0, 8)) {
        setActionMsg("Type the first 8 characters of the row id to confirm abandon.");
        return;
      }
      const run =
        action === "recover"
          ? recoverOutboxRow
          : action === "rerun"
            ? rerunOutboxHandler
            : abandonOutboxRow;
      await run(selectedId, trimmed);
      setActionMsg("Action applied.");
      setReason("");
      setConfirmId("");
      const refreshed = await getOutboxRow(selectedId);
      setDetail(refreshed);
      void loadList();
    } catch (cause) {
      if (cause instanceof ApiError && cause.code === "OUTBOX_INVALID_STATE") {
        setActionMsg("Already applied. Refreshed the row.");
        try {
          setDetail(await getOutboxRow(selectedId));
        } catch {
          /* ignore */
        }
        return;
      }
      setActionMsg(cause instanceof Error ? cause.message : "Action failed.");
    }
  };

  if (permissionsLoading) {
    return (
      <main className="flex-grow flex items-center justify-center p-gutter">
        <p className="animate-pulse text-on-surface-variant">Resolving authorization…</p>
      </main>
    );
  }

  if (!can("chain.outbox.read")) {
    return (
      <main className="flex-grow flex items-center justify-center p-gutter">
        <div className="max-w-md w-full text-center space-y-3 bg-white p-10 rounded-xl border border-outline-variant">
          <h1 className="font-headline-md text-headline-md">Access Denied</h1>
          <p className="text-on-surface-variant">Your wallet is not authorized to read the chain-write outbox.</p>
          <p className="font-data-mono text-xs break-all text-on-surface-variant">{address}</p>
        </div>
      </main>
    );
  }

  return (
    <main className="flex-grow max-w-container-max-width mx-auto px-gutter py-12 w-full space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display-lg text-display-lg text-primary">Chain-Write Outbox</h1>
          <p className="text-sm text-on-surface-variant">
            Inspect stuck chain writes and recover, re-run the handler, or abandon provably expired envelopes.
          </p>
        </div>
        <Link href="/admin" className="text-primary underline text-sm">
          Admin Control Center
        </Link>
      </div>

      {unavailable ? (
        <div role="status" className="bg-white border border-outline-variant rounded-xl p-6 text-on-surface">
          The outbox console is not enabled on this backend.
        </div>
      ) : (
        <>
          <section className="bg-white border border-outline-variant rounded-xl p-5 space-y-3">
            <div className="flex flex-wrap gap-3 items-end">
              <label className="text-xs text-on-surface-variant space-y-1">
                <span className="block">Status</span>
                <select
                  multiple
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(
                      Array.from(e.target.selectedOptions).map((o) => o.value as OutboxStatus),
                    )
                  }
                  className="border border-outline-variant rounded px-2 py-1 min-w-[10rem]"
                >
                  {OUTBOX_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-xs text-on-surface-variant space-y-1">
                <span className="block">Kind</span>
                <input value={kind} onChange={(e) => setKind(e.target.value)} className="border border-outline-variant rounded px-2 py-1" />
              </label>
              <label className="text-xs text-on-surface-variant space-y-1">
                <span className="block">Ref id</span>
                <input value={refId} onChange={(e) => setRefId(e.target.value)} className="border border-outline-variant rounded px-2 py-1" />
              </label>
              <label className="text-xs text-on-surface-variant space-y-1">
                <span className="block">Hash</span>
                <input value={hash} onChange={(e) => setHash(e.target.value)} className="border border-outline-variant rounded px-2 py-1 w-64 font-data-mono" />
              </label>
              <label className="text-xs text-on-surface-variant flex items-center gap-2">
                <input type="checkbox" checked={unhandled} onChange={(e) => setUnhandled(e.target.checked)} />
                Unhandled
              </label>
              <button type="button" onClick={() => void loadList()} className="px-3 py-2 bg-primary text-primary-foreground rounded text-sm">
                Refresh
              </button>
            </div>
            {error && (
              <p className="text-sm text-error" role="alert">
                {error}
              </p>
            )}
            {loading && <p className="text-sm text-on-surface-variant">Loading…</p>}
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-on-surface-variant border-b border-outline-variant">
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3">Kind</th>
                    <th className="py-2 pr-3">Ref</th>
                    <th className="py-2 pr-3">Hash</th>
                    <th className="py-2 pr-3">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr
                      key={row.id}
                      className={`border-b border-outline-variant cursor-pointer ${selectedId === row.id ? "bg-primary/10" : ""}`}
                      onClick={() => router.push(`?id=${row.id}`)}
                    >
                      <td className="py-2 pr-3 font-label-caps text-xs">{row.status}</td>
                      <td className="py-2 pr-3">{row.kind}</td>
                      <td className="py-2 pr-3 font-data-mono text-xs">{row.refId ?? "—"}</td>
                      <td className="py-2 pr-3 font-data-mono text-xs">{row.hash ? row.hash.slice(0, 12) + "…" : "—"}</td>
                      <td className="py-2 pr-3 text-xs">{row.updatedAt ?? "—"}</td>
                    </tr>
                  ))}
                  {!loading && rows.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-on-surface-variant">
                        No rows match these filters.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))} className="px-3 py-1 border border-outline-variant rounded text-xs">
                Prev
              </button>
              <span className="text-xs text-on-surface-variant self-center">Page {page}</span>
              <button type="button" onClick={() => setPage((p) => p + 1)} className="px-3 py-1 border border-outline-variant rounded text-xs">
                Next
              </button>
            </div>
          </section>

          {detail && (
            <section className="bg-white border border-outline-variant rounded-xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <h2 className="font-headline-sm text-headline-sm">Row detail</h2>
                  <p className="font-data-mono text-xs break-all text-on-surface-variant">{detail.id}</p>
                </div>
                <button type="button" onClick={() => router.push("/admin/outbox")} className="text-xs underline">
                  Close
                </button>
              </div>

              <dl className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                <div>
                  <dt className="text-xs text-on-surface-variant">Status</dt>
                  <dd>{detail.status}</dd>
                </div>
                <div>
                  <dt className="text-xs text-on-surface-variant">Contract / method</dt>
                  <dd>
                    {detail.contract ?? "—"} / {detail.method ?? "—"}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-on-surface-variant">Hash</dt>
                  <dd className="font-data-mono text-xs break-all">{detail.hash ?? "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-on-surface-variant">Landed hash</dt>
                  <dd className="font-data-mono text-xs break-all">{detail.landedHash ?? "—"}</dd>
                </div>
              </dl>

              {detail.envelope && (
                <div className="text-sm">
                  <h3 className="font-label-caps text-label-caps mb-1">Decoded envelope (backend)</h3>
                  <pre className="bg-surface-container-high rounded p-3 overflow-x-auto text-xs">
                    {JSON.stringify(detail.envelope, null, 2)}
                  </pre>
                </div>
              )}

              {detail.expiry && (
                <p className="text-sm">
                  Expiry proof: <strong>{detail.expiry.decision}</strong>
                  {detail.expiry.reason ? ` — ${detail.expiry.reason}` : ""}
                </p>
              )}
              {detail.error && <p className="text-sm text-error">{detail.error}</p>}

              {can("chain.outbox.operate") && (
                <div className="border-t border-outline-variant pt-4 space-y-3">
                  <label className="block text-xs text-on-surface-variant space-y-1">
                    <span className="block">Reason (10–500 characters)</span>
                    <textarea
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      rows={3}
                      className="w-full border border-outline-variant rounded px-2 py-1"
                    />
                    <span className="block">{reason.trim().length}/500</span>
                  </label>
                  {actionMsg && (
                    <p className="text-sm" role="status">
                      {actionMsg}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void runAction("recover")}
                      disabled={!["BUILT", "SIGNED", "SUBMITTED", "PENDING"].includes(detail.status) && Boolean(detail.handledAt)}
                      className="px-3 py-2 bg-primary text-primary-foreground rounded text-sm"
                    >
                      Recover now
                    </button>
                    <button
                      type="button"
                      onClick={() => void runAction("rerun")}
                      disabled={!["SUCCESS", "FAILED", "EXPIRED"].includes(detail.status)}
                      className="px-3 py-2 border border-primary text-primary rounded text-sm"
                    >
                      Re-run handler
                    </button>
                    <button
                      type="button"
                      onClick={() => void runAction("abandon")}
                      disabled={
                        !["SIGNED", "SUBMITTED", "PENDING"].includes(detail.status) ||
                        detail.expiry?.decision !== "EXPIRED"
                      }
                      className="px-3 py-2 border border-error text-error rounded text-sm"
                    >
                      Abandon
                    </button>
                  </div>
                  {["SIGNED", "SUBMITTED", "PENDING"].includes(detail.status) && (
                    <label className="block text-xs text-on-surface-variant space-y-1">
                      <span className="block">
                        Type first 8 chars of row id to confirm abandon ({detail.id.slice(0, 8)})
                      </span>
                      <input
                        value={confirmId}
                        onChange={(e) => setConfirmId(e.target.value)}
                        className="border border-outline-variant rounded px-2 py-1 font-data-mono"
                      />
                    </label>
                  )}
                </div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
