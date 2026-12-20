#!/usr/bin/env node
/**
 * Extracts push.* message keys from every locale catalog into
 * .next/static/sw/messages-<buildId>.json for the service worker.
 * Fails the build if a push.* message contains ICU plural/select.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const messagesDir = join(root, "lib", "i18n", "messages");
const outDir = join(root, ".next", "static", "sw");

function collectPushKeys(obj, prefix = "") {
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") {
      if (key.startsWith("push.")) {
        if (/\{[a-zA-Z_]+,\s*(plural|select)\b/.test(v)) {
          console.error(`build-sw-messages: push.* messages must not use ICU plural/select: ${key}`);
          process.exit(1);
        }
        out[key] = v;
      }
    } else if (v && typeof v === "object") {
      Object.assign(out, collectPushKeys(v, key));
    }
  }
  return out;
}

const buildId = process.env.BUILD_ID || "dev";
const locales = ["en", "en-XA"];
const result = {};
for (const locale of locales) {
  const path = join(messagesDir, `${locale}.json`);
  if (!existsSync(path)) continue;
  const catalog = JSON.parse(readFileSync(path, "utf8"));
  result[locale] = collectPushKeys(catalog);
}

mkdirSync(outDir, { recursive: true });
const outPath = join(outDir, `messages-${buildId}.json`);
writeFileSync(outPath, JSON.stringify(result, null, 2));
console.log(`build-sw-messages: wrote ${outPath}`);
