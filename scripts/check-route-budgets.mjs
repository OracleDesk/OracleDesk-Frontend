#!/usr/bin/env node
/**
 * Per-route first-load JS ceiling check (issue #419).
 * Reads out/<route>.html, sums gzipped /_next/static script sizes, compares
 * against perf/route-budgets.json. Exits 1 on any overrun or missing HTML.
 */

import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "out");
const BUDGETS = path.join(ROOT, "perf", "route-budgets.json");

const gzipCache = new Map();

function gzipSize(file) {
  if (gzipCache.has(file)) return gzipCache.get(file);
  const bytes = zlib.gzipSync(fs.readFileSync(file)).length;
  gzipCache.set(file, bytes);
  return bytes;
}

function htmlPath(outDir, route) {
  const bare = route === "/" ? "index" : route.replace(/^\//, "");
  const candidates = [
    path.join(outDir, `${bare}.html`),
    path.join(outDir, bare, "index.html"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

export function firstLoadJs(outDir, route) {
  const htmlFile = htmlPath(outDir, route);
  if (!htmlFile) return null;
  const html = fs.readFileSync(htmlFile, "utf8");
  const srcs = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((m) => m[1]);
  const chunks = [];
  let bytes = 0;
  for (const src of srcs) {
    if (!src.includes("/_next/static/")) continue;
    const file = path.join(outDir, src.replace(/^\//, ""));
    if (!fs.existsSync(file)) continue;
    bytes += gzipSize(file);
    chunks.push(src);
  }
  return { bytes, chunks };
}

function main() {
  if (!fs.existsSync(BUDGETS)) {
    console.error(`Missing budgets file: ${BUDGETS}`);
    process.exit(1);
  }
  const budgets = JSON.parse(fs.readFileSync(BUDGETS, "utf8"));
  const rows = [];
  let failed = false;

  for (const [route, budget] of Object.entries(budgets)) {
    const measured = firstLoadJs(OUT, route);
    if (!measured) {
      console.error(`No HTML export for budgeted route ${route} (looked under ${OUT})`);
      failed = true;
      rows.push({ route, kb: "—", budget: budget.firstLoadKb, delta: "MISSING" });
      continue;
    }
    const kb = measured.bytes / 1024;
    const delta = kb - budget.firstLoadKb;
    rows.push({
      route,
      kb: kb.toFixed(1),
      budget: budget.firstLoadKb,
      delta: delta >= 0 ? `+${delta.toFixed(1)}` : delta.toFixed(1),
    });
    if (kb > budget.firstLoadKb) failed = true;
  }

  console.log("route\tKB\tbudget\tdelta");
  for (const r of rows) console.log(`${r.route}\t${r.kb}\t${r.budget}\t${r.delta}`);
  if (failed) {
    console.error("Route first-load JS exceeded budget.");
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` || process.argv[1]?.endsWith("check-route-budgets.mjs")) {
  main();
}
