import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractFrontendCalls, writeRouteSnapshot } from "../gen-api-docs.mjs";
import { checkBackendRoutes } from "../check-backend-routes.mjs";

const FIXTURES = fileURLToPath(new URL("./fixtures/backend-routes", import.meta.url));
const ALLOWED = ["GET /auth/session", "POST /auth/upgrade"].map((key) => ({ key, reason: "r", tracking: "#1" }));

/** The fixture frontend plus a snapshot taken from a committed copy of the fixture backend. */
function workspace(allow = ALLOWED) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routes-"));
  fs.cpSync(path.join(FIXTURES, "frontend"), dir, { recursive: true });
  const backend = path.join(dir, "backend");
  fs.cpSync(path.join(FIXTURES, "backend"), backend, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", backend, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture", "--no-gpg-sign");
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), typeof value === "string" ? value : JSON.stringify(value));
  };
  write("docs/backend-ref.json", '{"commit": "old"}');
  write("scripts/backend-routes.allow.json", allow);
  const snapshot = writeRouteSnapshot(backend, dir);
  return { dir, backend, snapshot, write };
}

describe("extractFrontendCalls", () => {
  it("finds apiClient, fetch and sendBeacon calls to the API", () => {
    const unresolved = [];
    const keys = extractFrontendCalls(path.join(FIXTURES, "frontend"), unresolved).map((c) => `${c.method} ${c.path}`);
    assert.deepEqual(keys, [
      "GET /trade/copy/:param",
      "GET /leaderboard",
      "GET /auth/session",
      "PUT /trade/subscriptions",
      "POST /telemetry/vitals",
      "POST /telemetry/vitals",
      "POST /auth/upgrade",
    ]);
    assert.equal(unresolved.length, 1);
  });
});

describe("route snapshot", () => {
  it("is sorted, byte-stable and pinned, with router guards and conditional mounts", () => {
    const { dir, backend, snapshot } = workspace();
    const file = path.join(dir, "docs/backend-routes.json");
    const first = fs.readFileSync(file, "utf8");
    writeRouteSnapshot(backend, dir);
    assert.equal(fs.readFileSync(file, "utf8"), first);
    assert.match(fs.readFileSync(path.join(dir, "docs/backend-ref.json"), "utf8"), new RegExp(snapshot.backendCommit));
    const paths = snapshot.routes.map((r) => r.path);
    assert.deepEqual(paths, [...paths].sort((a, b) => a.localeCompare(b)));
    assert.ok(paths.includes("/leaderboard"));
    assert.deepEqual(snapshot.routes.find((r) => r.path === "/trade/copy/:id").middlewares, ["requireAuth"]);
    assert.equal(snapshot.routes.find((r) => r.path === "/telemetry/vitals").conditional, true);
  });
});

describe("check:backend-routes", () => {
  it("passes allow-listed gaps but never a method mismatch", () => {
    const { errors } = checkBackendRoutes(workspace().dir);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /method mismatch: PUT \/trade\/subscriptions \(backend has POST\)/);
  });

  it("names the file and line of an unlisted call", () => {
    const { errors } = checkBackendRoutes(workspace([]).dir);
    assert.ok(errors.some((e) => /no backend route: GET \/auth\/session called at lib\/api\/calls\.ts:3 \(session\)/.test(e)));
  });

  it("fails on a stale entry and on a commit mismatch", () => {
    const { dir, write } = workspace([...ALLOWED, { key: "GET /leaderboard", reason: "r", tracking: "#1" }]);
    write("docs/backend-ref.json", '{"commit": "other"}');
    const errors = checkBackendRoutes(dir).errors.join("\n");
    assert.match(errors, /stale entry GET \/leaderboard/);
    assert.match(errors, /pins other/);
  });
});
