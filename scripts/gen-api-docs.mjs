#!/usr/bin/env node
/**
 * Generates the Frontend call map and backend route coverage table in
 * `docs/api.md` between `<!-- BEGIN GENERATED:API_CALL_MAP -->` and
 * `<!-- END GENERATED:API_CALL_MAP -->` markers (issue #262).
 *
 * Uses the TypeScript compiler API (no regexes on source) to parse:
 * 1. Backend mounted routes from `--backend <path>` (`src/routes/index.ts` + route files)
 * 2. Frontend `apiClient` call sites in `lib/`, `app/`, `components/`
 *
 * Without `--backend` the routes come from the committed `docs/backend-routes.json`.
 *
 * Usage:
 *   node scripts/gen-api-docs.mjs [--backend /path/to/OracleDesk-Backend] [--write]
 *   node scripts/gen-api-docs.mjs --snapshot --backend /path/to/OracleDesk-Backend
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
export const BEGIN_MARKER = "<!-- BEGIN GENERATED:API_CALL_MAP -->";
const END_MARKER = "<!-- END GENERATED:API_CALL_MAP -->";
export { END_MARKER };

const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete"]);
const API_PREFIX = "/api/v1";
const SNAPSHOT = "docs/backend-routes.json";
/** Functions that build a backend URL from config, which the AST cannot follow. */
const ENDPOINT_BUILDERS = { vitalsEndpoint: "/telemetry/vitals" };

export function walkTs(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "node_modules" || entry.name === "generated") continue;
      out.push(...walkTs(full));
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test(?:-d)?\.tsx?$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Normalizes template expressions like `/markets/${id}/confirm` -> `/markets/:param/confirm`. */
export function normalizePathExpr(expr) {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) {
    return expr.text.split("?")[0];
  }
  if (ts.isTemplateExpression(expr)) {
    let out = expr.head.text;
    for (const span of expr.templateSpans) {
      out += ":param" + span.literal.text;
    }
    return out.split("?")[0];
  }
  if (ts.isTaggedTemplateExpression(expr)) {
    return normalizePathExpr(expr.template);
  }
  return null;
}

/** True when the expression is, or starts with a call on, the configured API base. */
function isApiBase(expr) {
  let node = expr;
  while (ts.isCallExpression(node) || ts.isPropertyAccessExpression(node)) node = node.expression;
  return ts.isIdentifier(node) && /^API_(BASE_)?URL$/.test(node.text);
}

/**
 * Router-relative path of a raw `fetch`/`sendBeacon` URL, or null when it is not
 * a backend API call (RPC, telemetry vendors). `??` resolves to its right-hand
 * default, which is what ships when nothing overrides it.
 */
function apiUrlPath(expr, initializers, seen = new Set()) {
  if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
    return apiUrlPath(expr.right, initializers, seen);
  }
  if (ts.isIdentifier(expr)) {
    const initializer = initializers.get(expr.text);
    if (!initializer || seen.has(expr.text)) return null;
    return apiUrlPath(initializer, initializers, seen.add(expr.text));
  }
  if (ts.isCallExpression(expr) && ts.isIdentifier(expr.expression)) {
    return ENDPOINT_BUILDERS[expr.expression.text] ?? null;
  }
  if (ts.isTemplateExpression(expr) && expr.head.text === "" && isApiBase(expr.templateSpans[0].expression)) {
    const [first, ...rest] = expr.templateSpans;
    return rest.reduce((out, span) => `${out}:param${span.literal.text}`, first.literal.text).split("?")[0];
  }
  const path = normalizePathExpr(expr);
  return path?.startsWith(`${API_PREFIX}/`) ? path.slice(API_PREFIX.length) : null;
}

/** `method` of a fetch init object; GET when absent. */
function fetchMethod(init) {
  if (init && ts.isObjectLiteralExpression(init)) {
    for (const prop of init.properties) {
      if (ts.isPropertyAssignment(prop) && prop.name.getText() === "method" && ts.isStringLiteralLike(prop.initializer)) {
        return prop.initializer.text.toUpperCase();
      }
    }
  }
  return "GET";
}

/** A `fetch` or `navigator.sendBeacon` call to the backend, or null. */
function rawApiCall(node, initializers) {
  if (!ts.isCallExpression(node) || !node.arguments.length) return null;
  const callee = node.expression;
  const isFetch = ts.isIdentifier(callee) && callee.text === "fetch";
  const isBeacon = ts.isPropertyAccessExpression(callee) && callee.name.text === "sendBeacon" &&
    ts.isIdentifier(callee.expression) && callee.expression.text === "navigator";
  if (!isFetch && !isBeacon) return null;
  const path = apiUrlPath(node.arguments[0], initializers);
  return path && { method: isBeacon ? "POST" : fetchMethod(node.arguments[1]), path, via: isBeacon ? "sendBeacon" : "fetch" };
}

/** Canonicalizes `:foo` and `*` segments to `:param` for route matching. */
export function canonicalRouteKey(method, path) {
  const normPath = path
    .replace(/\/+/g, "/")
    .replace(/\/$/, "")
    .replace(/:[^/]+|\*[^/]*/g, ":param") || "/";
  return `${method.toUpperCase()} ${normPath}`;
}

function enclosingFunctionName(node) {
  let cur = node.parent;
  while (cur) {
    if ((ts.isFunctionDeclaration(cur) || ts.isMethodDeclaration(cur)) && cur.name) {
      return cur.name.getText();
    }
    if (ts.isVariableDeclaration(cur) && ts.isIdentifier(cur.name)) {
      return cur.name.text;
    }
    cur = cur.parent;
  }
  return "<module>";
}

/**
 * Extracts the frontend's backend calls: `apiClient.<method>(path, ...)`, and raw
 * `fetch`/`sendBeacon` calls to the API. `apiClient` paths that cannot be read are
 * appended to `unresolved`.
 */
export function extractFrontendCalls(rootDir = ROOT, unresolved = []) {
  const dirs = ["lib", "app", "components"].map((d) => join(rootDir, d));
  const files = dirs.flatMap((d) => walkTs(d));
  const calls = [];

  for (const file of files) {
    const relPath = relative(rootDir, file).split(sep).join("/");
    const text = readFileSync(file, "utf8");
    const sf = ts.createSourceFile(
      relPath,
      text,
      ts.ScriptTarget.Latest,
      true,
      relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );

    // Track local string variables like `const path = ...`
    const stringVars = new Map();
    const initializers = new Map();
    function collectStrings(node) {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        initializers.set(node.name.text, node.initializer);
      }
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const p = normalizePathExpr(node.initializer);
        if (p) stringVars.set(node.name.text, p);
      }
      ts.forEachChild(node, collectStrings);
    }
    collectStrings(sf);

    function record(node, call) {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      calls.push({ fn: enclosingFunctionName(node), file: relPath, line: line + 1, ...call });
    }

    function visit(node) {
      const raw = rawApiCall(node, initializers);
      if (raw) record(node, raw);
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) &&
        node.expression.expression.text === "apiClient" &&
        HTTP_METHODS.has(node.expression.name.text) &&
        node.arguments.length >= 1
      ) {
        const method = node.expression.name.text.toUpperCase();
        const arg0 = node.arguments[0];
        let path = normalizePathExpr(arg0);
        if (!path && ts.isIdentifier(arg0)) {
          path = stringVars.get(arg0.text) ?? null;
        }
        if (path && path.startsWith("/")) {
          record(node, { method, path });
        } else {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          unresolved.push({ file: relPath, line: line + 1, method });
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(sf);
  }

  return calls.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
}

function summarizeMiddleware(expr, sf) {
  const text = expr.getText(sf).trim();
  if (
    text.startsWith("requireAuth") ||
    text.startsWith("requirePermission") ||
    text.startsWith("requireStepUp") ||
    text.startsWith("idempotent") ||
    text.toLowerCase().includes("ratelimit") ||
    text.toLowerCase().includes("limiter")
  ) {
    return text;
  }
  return null;
}

/** Calls such as `router.use(requireAuth)` that guard every route of a sub-router. */
function routerMiddlewares(sf) {
  const found = [];
  function visit(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "use" &&
      node.expression.expression.getText(sf) === "router"
    ) {
      found.push(...node.arguments.map((a) => summarizeMiddleware(a, sf)).filter(Boolean));
    }
    ts.forEachChild(node, visit);
  }
  visit(sf);
  return found;
}

/** Mounted only when an `if` around it holds, typically an env flag. */
function isConditional(node) {
  for (let cur = node.parent; cur; cur = cur.parent) if (ts.isIfStatement(cur)) return true;
  return false;
}

/**
 * Extracts mounted Express routes from a backend checkout's `src/routes/index.ts`
 * and its imported route modules using the TypeScript compiler API.
 */
export function extractBackendRoutes(backendDir) {
  const indexFile = join(backendDir, "src/routes/index.ts");
  if (!existsSync(indexFile)) {
    throw new Error(`Backend routes index not found at ${indexFile}`);
  }
  const indexText = readFileSync(indexFile, "utf8");
  const indexSf = ts.createSourceFile("src/routes/index.ts", indexText, ts.ScriptTarget.Latest, true);
  // Only `router.use` mounts count: `app.ts` mounts the same router again under /internal.

  // Map imported identifier -> resolved file path
  const imports = new Map();
  for (const stmt of indexSf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier) && stmt.importClause) {
      const spec = stmt.moduleSpecifier.text;
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(indexFile), spec);
      const candidates = [base, `${base}.ts`, join(base, "index.ts")];
      const target = candidates.find((c) => existsSync(c));
      if (!target) continue;
      if (stmt.importClause.name) {
        imports.set(stmt.importClause.name.text, target);
      }
      if (stmt.importClause.namedBindings && ts.isNamedImports(stmt.importClause.namedBindings)) {
        for (const el of stmt.importClause.namedBindings.elements) {
          imports.set(el.name.text, target);
        }
      }
    }
  }

  // Find `router.use("/prefix", ...middlewares, groupRouter)`
  const mounts = [];
  function visitIndex(node) {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "use" &&
      node.arguments.length >= 2
    ) {
      const prefix = normalizePathExpr(node.arguments[0]);
      if (prefix && prefix.startsWith("/")) {
        const lastArg = node.arguments[node.arguments.length - 1];
        if (ts.isIdentifier(lastArg) && imports.has(lastArg.text)) {
          const mountMiddlewares = node.arguments
            .slice(1, -1)
            .map((a) => summarizeMiddleware(a, indexSf))
            .filter(Boolean);
          mounts.push({ prefix, file: imports.get(lastArg.text), middlewares: mountMiddlewares, conditional: isConditional(node) });
        }
      }
    }
    ts.forEachChild(node, visitIndex);
  }
  visitIndex(indexSf);

  const routes = [];
  for (const mount of mounts) {
    const modText = readFileSync(mount.file, "utf8");
    const modSf = ts.createSourceFile(mount.file, modText, ts.ScriptTarget.Latest, true);
    const file = relative(backendDir, mount.file).split(sep).join("/");
    const guards = routerMiddlewares(modSf);
    function visitMod(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        HTTP_METHODS.has(node.expression.name.text) &&
        node.arguments.length >= 2
      ) {
        const method = node.expression.name.text.toUpperCase();
        const subPath = normalizePathExpr(node.arguments[0]);
        if (subPath !== null) {
          const fullPath = `${mount.prefix === "/" ? "" : mount.prefix}${subPath === "/" ? "" : subPath}` || "/";
          const localMiddlewares = node.arguments
            .slice(1, -1)
            .map((a) => summarizeMiddleware(a, modSf))
            .filter(Boolean);
          routes.push({
            method,
            path: fullPath,
            file,
            middlewares: [...mount.middlewares, ...guards, ...localMiddlewares],
            ...((mount.conditional || isConditional(node)) && { conditional: true }),
          });
        }
      }
      ts.forEachChild(node, visitMod);
    }
    visitMod(modSf);
  }

  return routes.sort((a, b) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method));
}

/** A route `:param` segment accepts any one segment of a called path. */
export function routeMatches(routeKey, callKey) {
  const route = routeKey.split("/");
  const call = callKey.split("/");
  return route.length === call.length && route.every((segment, i) => segment === ":param" || segment === call[i]);
}

export function classifyCoverage(backendRoutes, frontendCalls) {
  const backendMap = new Map();
  for (const r of backendRoutes) {
    backendMap.set(canonicalRouteKey(r.method, r.path), r);
  }

  const frontendMap = new Map();
  for (const c of frontendCalls) {
    const key = canonicalRouteKey(c.method, c.path);
    if (!frontendMap.has(key)) frontendMap.set(key, []);
    frontendMap.get(key).push(c);
  }

  const callsByRoute = new Map();
  const calledButMissing = [];
  for (const [key, calls] of frontendMap) {
    const routeKey = backendMap.has(key) ? key : [...backendMap.keys()].find((candidate) => routeMatches(candidate, key));
    if (!routeKey) calledButMissing.push({ key, calls });
    else callsByRoute.set(routeKey, [...(callsByRoute.get(routeKey) ?? []), ...calls]);
  }

  const used = [];
  const availableButUnused = [];
  for (const [key, r] of backendMap) {
    if (callsByRoute.has(key)) used.push({ route: r, calls: callsByRoute.get(key) });
    else availableButUnused.push(r);
  }

  return { used, availableButUnused, calledButMissing };
}

export function renderGeneratedSection({ backendRef, backendRoutes, frontendCalls }) {
  const lines = [
    BEGIN_MARKER,
    "",
    "Every call in the frontend (`lib/api/*.ts` and `app/`/`components/`), extracted by `scripts/gen-api-docs.mjs`:",
    "",
    "| Frontend function | File | Endpoint |",
    "|---|---|---|",
  ];

  for (const c of frontendCalls) {
    lines.push(`| \`${c.fn}\` | \`${c.file}:${c.line}\` | \`${c.method} ${c.path}\` |`);
  }

  lines.push("");
  if (backendRoutes === null) {
    lines.push(
      `> **Backend route coverage:** pending generation against the pinned checkout (\`${backendRef.repository}\` @ \`${backendRef.commit}\`). Run \`node scripts/gen-api-docs.mjs --backend /path/to/OracleDesk-Backend --write\` to populate the mounted-route coverage table.`,
    );
  } else {
    const cov = classifyCoverage(backendRoutes, frontendCalls);
    lines.push(`### Backend route coverage (\`${backendRef.repository}\` @ \`${backendRef.commit}\`)`);
    lines.push("");
    lines.push(
      `- **Used:** ${cov.used.length} · **Available but unused:** ${cov.availableButUnused.length} · **Called but missing:** ${cov.calledButMissing.length}`,
    );
    lines.push("");
    lines.push("| Status | Method & Path | Middleware | Frontend call sites |");
    lines.push("|---|---|---|---|");
    for (const item of cov.used) {
      const mw = item.route.middlewares.length ? item.route.middlewares.map((m) => `\`${m}\``).join(", ") : "—";
      const callers = item.calls.map((c) => `\`${c.fn}\``).join(", ");
      lines.push(`| used | \`${item.route.method} ${item.route.path}\` | ${mw} | ${callers} |`);
    }
    for (const r of cov.availableButUnused) {
      const mw = r.middlewares.length ? r.middlewares.map((m) => `\`${m}\``).join(", ") : "—";
      lines.push(`| available-but-unused | \`${r.method} ${r.path}\` | ${mw} | — |`);
    }
    for (const m of cov.calledButMissing) {
      const callers = m.calls.map((c) => `\`${c.fn}\` (\`${c.file}:${c.line}\`)`).join(", ");
      lines.push(`| called-but-missing | \`${m.key}\` | — | ${callers} |`);
    }
  }

  lines.push("");
  lines.push(END_MARKER);
  return lines.join("\n");
}

export function updateApiDocContent(existingDoc, generatedSection) {
  const startIdx = existingDoc.indexOf(BEGIN_MARKER);
  const endIdx = existingDoc.indexOf(END_MARKER);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    throw new Error(`docs/api.md is missing ${BEGIN_MARKER} / ${END_MARKER} markers.`);
  }
  return (
    existingDoc.slice(0, startIdx) +
    generatedSection +
    existingDoc.slice(endIdx + END_MARKER.length)
  );
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));

export function loadSnapshot(rootDir = ROOT) {
  const file = join(rootDir, SNAPSHOT);
  return existsSync(file) ? readJson(file) : null;
}

export const backendHead = (backendDir) =>
  execFileSync("git", ["-C", backendDir, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();

/** Records the scanned commit in docs/backend-ref.json, keeping the file's layout. */
export function pinBackendCommit(rootDir, commit) {
  const refPath = join(rootDir, "docs/backend-ref.json");
  const ref = readFileSync(refPath, "utf8");
  writeFileSync(refPath, ref.replace(/("commit"\s*:\s*)"[^"]*"/, `$1"${commit}"`));
}

export function writeRouteSnapshot(backendDir, rootDir = ROOT) {
  const backendCommit = backendHead(backendDir);
  const routes = extractBackendRoutes(backendDir);
  const snapshot = { backendCommit, apiPrefix: API_PREFIX, routes };
  writeFileSync(join(rootDir, SNAPSHOT), JSON.stringify(snapshot, null, 2) + "\n");
  pinBackendCommit(rootDir, backendCommit);
  return snapshot;
}

function parseCliArgs(argv) {
  let backendDir = null;
  let write = false;
  let snapshot = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--backend" && argv[i + 1]) {
      backendDir = resolve(argv[++i]);
    } else if (argv[i] === "--write") {
      write = true;
    } else if (argv[i] === "--snapshot") {
      snapshot = true;
    }
  }
  return { backendDir, write, snapshot };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { backendDir, write, snapshot } = parseCliArgs(process.argv.slice(2));
  if (snapshot) {
    if (!backendDir) throw new Error("--snapshot needs --backend <dir>");
    const { routes, backendCommit } = writeRouteSnapshot(backendDir);
    console.log(`Wrote ${routes.length} routes from backend ${backendCommit} to ${SNAPSHOT}.`);
  }
  const backendRef = JSON.parse(readFileSync(join(ROOT, "docs/backend-ref.json"), "utf8"));
  const frontendCalls = extractFrontendCalls(ROOT);
  const backendRoutes = backendDir ? extractBackendRoutes(backendDir) : (loadSnapshot()?.routes ?? null);
  const generated = renderGeneratedSection({ backendRef, backendRoutes, frontendCalls });
  const apiDocPath = join(ROOT, "docs/api.md");
  const current = readFileSync(apiDocPath, "utf8");
  const next = updateApiDocContent(current, generated);

  if (write) {
    writeFileSync(apiDocPath, next, "utf8");
    console.log(`Updated docs/api.md (${frontendCalls.length} frontend calls${backendRoutes ? `, ${backendRoutes.length} backend routes` : ", frontend-only mode"}).`);
  } else {
    process.stdout.write(generated + "\n");
  }
}
