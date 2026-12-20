import type { ProvenanceLink } from "@/lib/api/markets";

export type Agreement = "agree" | "backend-overclaims" | "backend-underclaims" | "backend-only";
export type LocalStatus = "verified" | "mismatch" | "not-checked" | "unavailable";

export interface LocalEvidence {
  questionHashHex: string | null;
  resolutionHashHex: string | null;
  questionVerified: boolean | null;
  resolutionStatus: "verified" | "mismatch" | "unconfigured" | "no-spec" | "unsupported" | null;
  creationTx: { hash: string; marketCreated: boolean; marketId: string | null } | null;
}

export interface ReconciledLink {
  name: string;
  backend: ProvenanceLink;
  localStatus: LocalStatus;
  agreement: Agreement;
  detail?: string;
}

function finish(link: ProvenanceLink, localStatus: LocalStatus): ReconciledLink {
  const backendVerified = link.status === "VERIFIED";
  const backendNotClaiming = link.status === "MISMATCH" || link.status === "UNAVAILABLE" || link.status === "NOT_APPLICABLE";
  let agreement: Agreement;
  if (localStatus === "not-checked") agreement = "backend-only";
  else if (backendVerified && localStatus === "mismatch") agreement = "backend-overclaims";
  else if (backendNotClaiming && localStatus === "verified") agreement = "backend-underclaims";
  else agreement = "agree";
  return { name: link.name, backend: link, localStatus, agreement };
}

function fromResolution(
  status: LocalEvidence["resolutionStatus"],
  backendExpected: string | undefined,
): LocalStatus {
  if (status === null || status === "unsupported" || status === "unconfigured" || status === "no-spec") return "not-checked";
  if (status === "mismatch") return "mismatch";
  return "verified";
}

function fromQuestion(verified: boolean | null): LocalStatus {
  if (verified === null) return "unavailable";
  return verified ? "verified" : "mismatch";
}

function fromCreation(
  tx: LocalEvidence["creationTx"],
): LocalStatus {
  if (!tx) return "unavailable";
  return tx.marketCreated ? "verified" : "mismatch";
}

export function reconcileLink(link: ProvenanceLink, local: LocalEvidence): ReconciledLink {
  switch (link.name) {
    case "question_commitment": {
      const exp = link.expected?.questionHash?.toLowerCase() ?? null;
      const ok = local.questionHashHex !== null && exp !== null && exp === local.questionHashHex;
      return finish(link, local.questionHashHex === null ? "unavailable" : ok ? "verified" : "mismatch");
    }
    case "resolution_commitment":
      return finish(link, fromResolution(local.resolutionStatus, link.expected?.resolutionHash));
    case "question_document":
      return finish(link, fromQuestion(local.questionVerified));
    case "creation_transaction":
      return finish(link, fromCreation(local.creationTx));
    default:
      return { name: link.name, backend: link, localStatus: "not-checked", agreement: "backend-only" };
  }
}

export function reconcileProvenance(
  links: readonly ProvenanceLink[],
  local: LocalEvidence,
): ReconciledLink[] {
  return links.map(link => reconcileLink(link, local));
}
