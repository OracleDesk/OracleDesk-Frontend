import test from "node:test";
import assert from "node:assert/strict";
import { buildCompatReport } from "../check-contracts-compat.mjs";

test("buildCompatReport flags commit drift and missing generated bindings", () => {
  const provenance = {
    contractsCommit: "658c61c",
    files: { "market-core.ts": "a", "treasury.ts": "b" },
  };
  const drifted = buildCompatReport({
    provenance,
    targetCommit: "e8846f8",
    localFiles: ["market-core.ts"],
  });
  assert.equal(drifted.status, "drift_detected");
  assert.equal(drifted.driftedCommit, true);
  assert.deepEqual(drifted.missingLocal, ["treasury.ts"]);

  const clean = buildCompatReport({
    provenance,
    targetCommit: "658c61c",
    localFiles: ["market-core.ts", "treasury.ts"],
  });
  assert.equal(clean.status, "compatible");
});
