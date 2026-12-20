import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkApiErrorCodes, extractCodesFromBackend, writeSnapshot } from "../extract-api-error-codes.mjs";

const BACKEND = fileURLToPath(new URL("./fixtures/backend-src", import.meta.url));

/** A frontend tree and a committed backend checkout built from the fixture sources. */
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "api-err-"));
  const backend = path.join(dir, "backend");
  fs.cpSync(BACKEND, backend, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", backend, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args]);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "fixture", "--no-gpg-sign");
  const write = (file, value) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), typeof value === "string" ? value : JSON.stringify(value));
  };
  write("lib/errors/.keep", "");
  write("docs/backend-ref.json", '{"commit": "old"}');
  const { codes, backendCommit } = writeSnapshot(backend, dir);
  const messages = Object.fromEntries([...Object.keys(codes), "TRACE_LOCKED", "BACKEND_UNREACHABLE", "HTTP_UNKNOWN"].map((c) => [c, "m"]));
  write("lib/i18n/messages/en.json", { errors: { api: messages } });
  return { dir, backend, backendCommit, messages, write };
}

describe("extractCodesFromBackend", () => {
  const { codes, dynamic } = extractCodesFromBackend(BACKEND);

  it("records every status of every emitted code, including code-first constructors", () => {
    assert.deepEqual(codes.COPY_TRADE_PENDING.statuses, [202]);
    assert.deepEqual(codes.IDEMPOTENCY_KEY_MISMATCH.statuses, [422]);
    assert.deepEqual(codes.EXIT_STALE_QUOTE.statuses, [409]);
    assert.deepEqual(codes.MARKET_NOT_ON_CHAIN.statuses, [400, 409]);
  });

  it("skips test files and lists codes built at runtime", () => {
    assert.equal(codes.FAKE_TEST_CODE, undefined);
    assert.equal(dynamic.length, 1);
  });
});

describe("check:api-errors", () => {
  it("writes byte-identical output and pins the scanned commit", () => {
    const { dir, backend, backendCommit } = workspace();
    const file = path.join(dir, "lib/errors/api-codes.generated.json");
    const first = fs.readFileSync(file, "utf8");
    writeSnapshot(backend, dir);
    assert.equal(fs.readFileSync(file, "utf8"), first);
    assert.match(fs.readFileSync(path.join(dir, "docs/backend-ref.json"), "utf8"), new RegExp(backendCommit));
    assert.deepEqual(checkApiErrorCodes(dir).errors, []);
  });

  it("fails on a missing message, an orphan key and a commit mismatch", () => {
    const { dir, messages, write } = workspace();
    const rest = { ...messages };
    delete rest.COPY_TRADE_PENDING;
    write("lib/i18n/messages/en.json", { errors: { api: { ...rest, ORPHAN_CODE: "m" } } });
    write("docs/backend-ref.json", '{"commit": "other"}');
    const errors = checkApiErrorCodes(dir).errors.join("\n");
    assert.match(errors, /no errors\.api message for: COPY_TRADE_PENDING/);
    assert.match(errors, /does not emit: ORPHAN_CODE/);
    assert.match(errors, /pins other/);
  });
});
