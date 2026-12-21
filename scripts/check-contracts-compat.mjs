import fs from "node:fs";
import path from "node:path";

export function buildCompatReport({ provenance, targetCommit, localFiles }) {
  const trackedFiles = Object.keys(provenance.files ?? {});
  const missingLocal = trackedFiles.filter((name) => !localFiles.includes(name));
  const driftedCommit = Boolean(
    targetCommit && provenance.contractsCommit && targetCommit !== provenance.contractsCommit,
  );

  return {
    pinnedCommit: provenance.contractsCommit ?? null,
    targetCommit: targetCommit ?? null,
    driftedCommit,
    trackedCount: trackedFiles.length,
    missingLocal,
    status: driftedCommit || missingLocal.length > 0 ? "drift_detected" : "compatible",
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = process.cwd();
  const provenancePath = path.join(root, "lib/stellar/generated/provenance.json");
  const provenance = JSON.parse(fs.readFileSync(provenancePath, "utf8"));
  const genDir = path.join(root, "lib/stellar/generated");
  const localFiles = fs.existsSync(genDir) ? fs.readdirSync(genDir) : [];
  const targetCommit = process.env.SMARTCONTRACT_DEVELOP_SHA || provenance.contractsCommit;
  const report = buildCompatReport({ provenance, targetCommit, localFiles });
  console.log(JSON.stringify(report, null, 2));
}
