import { describe, expect, it } from "vitest";
import { connectOrigins } from "../connect-origins.mjs";

const config = {
  apiUrl: "https://api.example.com/api/v1",
  rpcUrls: ["https://rpc-a.example/rpc", "https://rpc-b.example"],
  ipfsGateways: ["https://gateway-a.example/ipfs", "https://ipfs.io/ipfs", "https://gateway-c.example/ipfs"],
  trustlessGateways: ["https://ipfs.io", "https://trustless.example", "https://gateway-b.example"],
  x402Url: "",
  tomlDomains: ["centre.io"],
  walletConnect: false,
  dev: false,
};

describe("connectOrigins", () => {
  it("includes origins only, de-duplicates overlaps, and conditionally adds WalletConnect and dev origins", () => {
    const sources = connectOrigins(config);
    expect(sources).toContain("https://rpc-a.example");
    expect(sources).toContain("https://rpc-b.example");
    expect(sources).toContain("https://centre.io");
    expect(sources.filter((source) => source === "https://ipfs.io")).toHaveLength(1);
    expect(sources).not.toContain("https://relay.walletconnect.org");
    expect(sources).not.toContain("ws://localhost:*");
    expect(connectOrigins({ ...config, walletConnect: true })).toContain("https://relay.walletconnect.org");
    expect(connectOrigins({ ...config, dev: true })).toContain("ws://localhost:*");
  });

  it("sorts output deterministically regardless of input order", () => {
    const shuffled = {
      ...config,
      rpcUrls: [...config.rpcUrls].reverse(),
      ipfsGateways: [...config.ipfsGateways].reverse(),
      trustlessGateways: [...config.trustlessGateways].reverse(),
    };
    expect(connectOrigins(shuffled)).toEqual(connectOrigins(config));
  });
});
