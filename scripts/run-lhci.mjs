#!/usr/bin/env node

/**
 * Runner script that orchestrates mock backend, a static server for the
 * Next.js export in out/, and Lighthouse CI evaluation (issue #419).
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "out");

function waitForUrl(url, timeoutMs = 30000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      http
        .get(url, (res) => {
          if (res.statusCode && res.statusCode < 500) {
            resolve();
          } else {
            retry();
          }
        })
        .on("error", retry);
    };

    const retry = () => {
      if (Date.now() - start > timeoutMs) {
        reject(new Error(`Timeout waiting for ${url}`));
      } else {
        setTimeout(check, 400);
      }
    };

    check();
  });
}

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

function resolveHtml(urlPath) {
  const bare = urlPath === "/" ? "index" : urlPath.replace(/^\//, "").replace(/\/$/, "");
  const candidates = [
    path.join(OUT, `${bare}.html`),
    path.join(OUT, bare, "index.html"),
    path.join(OUT, "index.html"),
    path.join(OUT, "404.html"),
  ];
  return candidates.find((p) => fs.existsSync(p)) ?? null;
}

function startStaticServer(port) {
  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    const filePath = path.join(OUT, urlPath.replace(/^\//, ""));
    if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
      const ext = path.extname(filePath);
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
      return;
    }
    const html = resolveHtml(urlPath);
    if (html) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      fs.createReadStream(html).pipe(res);
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  });
  server.listen(port);
  return server;
}

async function runLhci(configArgs) {
  return new Promise((resolve) => {
    const lhci = spawn("npx", ["--no-install", "lhci", "autorun", ...configArgs], {
      cwd: ROOT,
      stdio: "inherit",
      env: process.env,
    });
    lhci.on("close", resolve);
  });
}

async function main() {
  console.log("🚀 Starting Lighthouse CI orchestrator...");

  console.log("📦 Launching perf mock server on port 8787...");
  const mockServer = spawn("node", ["e2e/perf/mock-server.mjs"], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, PORT: "8787" },
  });

  console.log("⚡ Serving static export from out/ on port 3000...");
  const staticServer = startStaticServer(3000);

  const cleanup = () => {
    console.log("🧹 Stopping child servers...");
    mockServer.kill("SIGTERM");
    staticServer.close();
  };

  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(143);
  });

  try {
    await waitForUrl("http://localhost:8787/health", 15000);
    console.log("✅ Mock server is ready.");

    await waitForUrl("http://localhost:3000/", 30000);
    console.log("✅ Static server is ready.");

    console.log("🔍 Executing Lighthouse CI autorun (desktop)...");
    const desktopCode = await runLhci([]);
    if (desktopCode !== 0) {
      cleanup();
      console.error(`❌ Desktop Lighthouse CI failed with exit code ${desktopCode}`);
      process.exit(desktopCode || 1);
    }

    console.log("📱 Executing Lighthouse CI autorun (mobile)...");
    const mobileCode = await runLhci(["--config=lighthouserc.mobile.json"]);
    cleanup();

    if (mobileCode !== 0) {
      console.error(`❌ Mobile Lighthouse CI failed with exit code ${mobileCode}`);
      process.exit(mobileCode || 1);
    }
    console.log("🎉 Lighthouse CI assertions passed successfully!");
    process.exit(0);
  } catch (err) {
    cleanup();
    console.error("❌ Orchestration error:", err);
    process.exit(1);
  }
}

main();
