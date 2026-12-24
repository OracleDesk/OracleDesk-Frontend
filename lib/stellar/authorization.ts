import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { CONTRACTS } from "./config";

export const MAX_AUTH_EXPIRATION_LEDGERS = 120;

export type InvocationNode =
  | { kind: "call"; contract: string; fn: string; args: xdr.ScVal[]; children: InvocationNode[] }
  | { kind: "create"; children: InvocationNode[] };

export type AuthKind = "buy" | "sell" | "redeem" | "usdc-transfer" | "extend-ttl" | "restore";

export type AuthViolationCode =
  | "AUTH_UNEXPECTED_ROOT"
  | "AUTH_UNEXPECTED_CHILD"
  | "AUTH_MISSING_CHILD"
  | "AUTH_ARG_MISMATCH"
  | "AUTH_FOREIGN_SIGNER"
  | "AUTH_EXPIRATION_TOO_FAR"
  | "AUTH_CREATE_CONTRACT"
  | "AUTH_ENVELOPE_DIVERGES"
  | "AUTH_TOO_MANY_ENTRIES";

export interface AuthViolation {
  code: AuthViolationCode;
  path: string;
  detail: string;
}

export interface AuthReportEntry {
  credentials: "source" | "address";
  signer: string;
  tree: InvocationNode;
}

export interface AuthReport {
  ok: boolean;
  entries: AuthReportEntry[];
  violations: AuthViolation[];
}

export interface AuthTxLike {
  built?: { source: string; operations: readonly unknown[] } | null;
  simulation?: unknown;
}

export interface AuthPreparedLike {
  tx: AuthTxLike;
  kind: AuthKind;
  intent: Record<string, string>;
}

export interface AuthCtx {
  latestLedger?: number;
  source?: string;
}

type ArgRule = (value: unknown, intent: Record<string, string>) => boolean;

interface ExpectedNode {
  contract: string;
  fn: string | string[];
  args?: Record<number, ArgRule>;
  children: ExpectedNode[];
}

export function decodeAuthorizedInvocation(inv: xdr.SorobanAuthorizedInvocation): InvocationNode {
  const fn = inv.function();
  const children = (inv.subInvocations() ?? []).map(decodeAuthorizedInvocation);
  if (fn.switch().name === "sorobanAuthorizedFunctionTypeContractFn") {
    const call = fn.contractFn();
    return {
      kind: "call",
      contract: Address.fromScAddress(call.contractAddress()).toString(),
      fn: call.functionName().toString(),
      args: call.args(),
      children,
    };
  }
  return { kind: "create", children };
}

function normalizeEntry(entry: xdr.SorobanAuthorizationEntry | string): xdr.SorobanAuthorizationEntry {
  return typeof entry === "string" ? xdr.SorobanAuthorizationEntry.fromXDR(entry, "base64") : entry;
}

export function authEntriesOf(tx: AuthTxLike): xdr.SorobanAuthorizationEntry[] {
  const op = tx.built?.operations?.[0] as
    | { type?: string; auth?: readonly (xdr.SorobanAuthorizationEntry | string)[] }
    | undefined;
  if (!op || op.type !== "invokeHostFunction") return [];
  return (op.auth ?? []).map(normalizeEntry);
}

function simulationAuthOf(tx: AuthTxLike): xdr.SorobanAuthorizationEntry[] | null {
  const sim = tx.simulation as { result?: { auth?: readonly (xdr.SorobanAuthorizationEntry | string)[] } } | undefined;
  if (!sim?.result?.auth) return null;
  return sim.result.auth.map(normalizeEntry);
}

const isOneOf = (value: string, options: string | string[]) =>
  Array.isArray(options) ? options.includes(value) : value === options;

const traderOf = (intent: Record<string, string>) => intent.trader ?? intent.holder ?? intent.from ?? "";

const usdcPull: ExpectedNode = {
  contract: CONTRACTS.usdc,
  fn: "transfer",
  args: {
    0: (value, intent) => value === traderOf(intent),
    1: (value) => value === CONTRACTS.marketCore,
    2: (value, intent) => {
      try {
        return value === BigInt(intent.collateral_in ?? intent.amount ?? "0");
      } catch {
        return false;
      }
    },
  },
  children: [],
};

export const EXPECTED_AUTH: Record<AuthKind, ExpectedNode | null> = {
  buy: { contract: CONTRACTS.marketCore, fn: ["buy", "buy_v2"], children: [usdcPull] },
  sell: { contract: CONTRACTS.marketCore, fn: ["sell", "sell_v2"], children: [] },
  redeem: { contract: CONTRACTS.marketCore, fn: "redeem", children: [] },
  "usdc-transfer": {
    contract: CONTRACTS.usdc,
    fn: "transfer",
    args: {
      0: (value, intent) => value === intent.from,
      1: (value, intent) => value === intent.to,
      2: (value, intent) => {
        try {
          return value === BigInt(intent.amount ?? "0");
        } catch {
          return false;
        }
      },
    },
    children: [],
  },
  "extend-ttl": null,
  restore: null,
};

function labelOf(node: InvocationNode): string {
  return node.kind === "create" ? "create-contract" : `${node.contract}.${node.fn}`;
}

function valueOf(arg: xdr.ScVal): unknown {
  try {
    return scValToNative(arg);
  } catch {
    return undefined;
  }
}

function checkExpectedNode(
  node: InvocationNode,
  expected: ExpectedNode,
  path: string,
  intent: Record<string, string>,
  violations: AuthViolation[],
): void {
  if (node.kind === "create") {
    violations.push({ code: "AUTH_CREATE_CONTRACT", path, detail: "Create-contract authorization is never expected." });
    return;
  }
  if (node.contract !== expected.contract || !isOneOf(node.fn, expected.fn)) {
    violations.push({
      code: path.includes(" > ") ? "AUTH_UNEXPECTED_CHILD" : "AUTH_UNEXPECTED_ROOT",
      path,
      detail: `Expected ${expected.contract}.${Array.isArray(expected.fn) ? expected.fn.join("|") : expected.fn}.`,
    });
    return;
  }
  for (const [index, rule] of Object.entries(expected.args ?? {})) {
    const position = Number(index);
    if (position >= node.args.length || !rule(valueOf(node.args[position]), intent)) {
      violations.push({
        code: "AUTH_ARG_MISMATCH",
        path: `${path}[${position}]`,
        detail: `Argument ${position} does not match the reviewed intent.`,
      });
    }
  }
}

export function checkAuthorization(prepared: AuthPreparedLike, ctx: AuthCtx = {}): AuthReport {
  const violations: AuthViolation[] = [];
  const entries = authEntriesOf(prepared.tx);
  const simulated = simulationAuthOf(prepared.tx);
  if (entries.length === 0 && simulated && simulated.length > 0) entries.push(...simulated);
  if (entries.length > 0 && simulated && simulated.length > 0) {
    const builtRoots = authEntriesOf(prepared.tx).map((e) => e.rootInvocation().toXDR("base64"));
    const simRoots = simulated.map((e) => e.rootInvocation().toXDR("base64"));
    if (builtRoots.join("|") !== simRoots.join("|")) {
      violations.push({
        code: "AUTH_ENVELOPE_DIVERGES",
        path: "authorization",
        detail: "The envelope authorization does not match the simulation.",
      });
    }
  }

  const expected = EXPECTED_AUTH[prepared.kind];
  if (expected === null) {
    if (entries.length > 0) {
      violations.push({
        code: "AUTH_UNEXPECTED_ROOT",
        path: "authorization",
        detail: "This operation does not carry Soroban authorization entries.",
      });
    }
    return { ok: violations.length === 0, entries: [], violations };
  }
  if (entries.length === 0) return { ok: violations.length === 0, entries: [], violations };
  if (entries.length > 1) {
    violations.push({
      code: "AUTH_TOO_MANY_ENTRIES",
      path: "authorization",
      detail: "More than one authorization entry was returned.",
    });
  }

  const reportEntries: AuthReportEntry[] = [];
  const latest = ctx.latestLedger ?? 0;
  const source = ctx.source ?? prepared.tx.built?.source ?? "";
  const allowedSigner = traderOf(prepared.intent);

  for (const entry of entries) {
    const credentials = entry.credentials();
    const switchName = credentials.switch().name;
    let signer = source;
    if (switchName === "sorobanCredentialsSourceAccount") {
      if (source !== allowedSigner) {
        violations.push({
          code: "AUTH_FOREIGN_SIGNER",
          path: "authorization.source",
          detail: "Source-account authorization is for a different account than the trader.",
        });
      }
    } else if (switchName === "sorobanCredentialsAddress") {
      const addressCredentials = credentials.address();
      try {
        signer = Address.fromScAddress(addressCredentials.address()).toString();
      } catch {
        signer = "";
      }
      if (signer !== allowedSigner) {
        violations.push({
          code: "AUTH_FOREIGN_SIGNER",
          path: "authorization.address",
          detail: "Address authorization is for a different account than the trader.",
        });
      }
      let expiration: number;
      try {
        expiration = Number(addressCredentials.signatureExpirationLedger());
      } catch {
        expiration = 0;
      }
      if (expiration > latest + MAX_AUTH_EXPIRATION_LEDGERS) {
        violations.push({
          code: "AUTH_EXPIRATION_TOO_FAR",
          path: "authorization.address.expiration",
          detail: "The authorization signature stays valid too long.",
        });
      }
    } else {
      violations.push({
        code: "AUTH_FOREIGN_SIGNER",
        path: "authorization.credentials",
        detail: "Unrecognized authorization credentials.",
      });
    }

    const tree = decodeAuthorizedInvocation(entry.rootInvocation());
    reportEntries.push({ credentials: switchName === "sorobanCredentialsSourceAccount" ? "source" : "address", signer, tree });
    const rootPath = labelOf(tree);
    checkExpectedNode(tree, expected, rootPath, prepared.intent, violations);
    for (let i = 0; i < tree.children.length; i++) {
      const child = tree.children[i];
      const childExpected = expected.children[i];
      if (!childExpected) {
        violations.push({
          code: "AUTH_UNEXPECTED_CHILD",
          path: `${rootPath} > ${labelOf(child)}`,
          detail: "An extra sub-invocation is authorized.",
        });
        continue;
      }
      checkExpectedNode(child, childExpected, `${rootPath} > ${labelOf(child)}`, prepared.intent, violations);
    }
    if (tree.children.length < expected.children.length) {
      violations.push({
        code: "AUTH_MISSING_CHILD",
        path: rootPath,
        detail: "An expected sub-invocation is missing.",
      });
    }
  }

  return { ok: violations.length === 0, entries: reportEntries, violations };
}
