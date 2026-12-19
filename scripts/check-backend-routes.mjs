#!/usr/bin/env node
/**
 * Offline check (issue #468): every backend call the frontend makes must have a
 * mounted route (method and path) in docs/backend-routes.json, or a reviewed
 * entry in scripts/backend-routes.allow.json.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { canonicalRouteKey, classifyCoverage, extractFrontendCalls, loadSnapshot, routeMatches } from "./gen-api-docs.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const ALLOW = "scripts/backend-routes.allow.json";

const readJson = (file) => JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
const sites = (calls) => calls.map((c) => `${c.file}:${c.line} (${c.fn})`).join(", ");

export function checkBackendRoutes(rootDir = ROOT) {
  const snapshot = loadSnapshot(rootDir);
  if (!snapshot) return { errors: ["docs/backend-routes.json is missing"], warnings: [] };
  const ref = readJson(join(rootDir, "docs/backend-ref.json"));
  const allow = readJson(join(rootDir, ALLOW));
  const errors = [];
  if (ref.commit !== snapshot.backendCommit) {
    errors.push(`docs/backend-ref.json pins ${ref.commit}, but docs/backend-routes.json is from ${snapshot.backendCommit}`);
  }

  const unresolved = [];
  const { calledButMissing } = classifyCoverage(snapshot.routes, extractFrontendCalls(rootDir, unresolved));
  const routeKeys = snapshot.routes.map((r) => canonicalRouteKey(r.method, r.path));
  const allowed = new Set(allow.map((entry) => entry.key));

  for (const { key, calls } of calledButMissing) {
    const [method, path] = key.split(" ");
    const others = routeKeys
      .map((routeKey) => routeKey.split(" "))
      .filter(([other, route]) => other !== method && route === path)
      .map(([other]) => other);
    // A wrong method is a bug, not an optional route, so the allow-list does not cover it.
    if (others.length) errors.push(`method mismatch: ${key} (backend has ${others.join(", ")}) called at ${sites(calls)}`);
    else if (!allowed.has(key)) errors.push(`no backend route: ${key} called at ${sites(calls)}`);
  }

  const missing = new Set(calledButMissing.map((m) => m.key));
  for (const entry of allow) {
    if (!entry.reason || !entry.tracking) errors.push(`${ALLOW}: ${entry.key} needs a reason and a tracking reference`);
    if (!missing.has(entry.key)) errors.push(`${ALLOW}: stale entry ${entry.key}; remove it`);
  }

  return { errors, warnings: unresolved.map((u) => `cannot read the path of a ${u.method} call at ${u.file}:${u.line}`) };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { errors, warnings } = checkBackendRoutes();
  for (const warning of warnings) console.warn(`Warning: ${warning}`);
  if (errors.length) {
    for (const error of errors) console.error(`Error: ${error}`);
    process.exit(1);
  }
  console.log("Every backend call has a mounted route or a reviewed allow-list entry.");
}
