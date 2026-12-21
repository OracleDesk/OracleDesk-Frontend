import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { FILES } from "../lib/files.mjs";

const scripts = fileURLToPath(new URL("../", import.meta.url));

test("binding sync writes one spec bundle and refuses local hand edits", (context) => {
  const root = mkdtempSync(join(tmpdir(), "binding-sync-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));

  const script = join(root, "scripts", "sync-bindings.mjs");
  const contractRoot = join(root, "contracts");
  const source = join(contractRoot, "oracledesk-stellar");
  mkdirSync(join(root, "scripts", "lib"), { recursive: true });
  copyFileSync(join(scripts, "sync-bindings.mjs"), script);
  copyFileSync(join(scripts, "lib", "files.mjs"), join(root, "scripts", "lib", "files.mjs"));

  for (const [path] of FILES) {
    const destination = join(source, path);
    mkdirSync(dirname(destination), { recursive: true });
    const contents = path.endsWith("testnet.json")
      ? JSON.stringify({ contracts: {}, deployer: "deployer", agent: "agent" })
      : path.endsWith(".json") ? "{}" : "const spec = new ContractSpec([\"AA==\"]);\n";
    writeFileSync(destination, contents);
  }

  const run = (command, args, cwd) => spawnSync(command, args, { cwd, encoding: "utf8" });
  for (const args of [["init"], ["add", "."], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.com", "commit", "-m", "Fixture"]]) {
    const result = run("git", args, contractRoot);
    assert.equal(result.status, 0, result.stderr);
  }
  const sync = (...args) => run(process.execPath, [script, ...args], root);
  const first = sync();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(first.stdout.match(/capability-specs\.json/g)?.length, 1);
  assert.equal(sync("--check").status, 0);

  const binding = join(root, "lib", "stellar", "generated", "market-core.ts");
  const edited = readFileSync(binding, "utf8") + "// local hand edit\n";
  writeFileSync(binding, edited);
  const rejected = sync();
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /Generated binding has local edits/);
  assert.equal(readFileSync(binding, "utf8"), edited);
});
