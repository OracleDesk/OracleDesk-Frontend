import { afterEach, describe, expect, it, vi } from "vitest";

describe("Next.js security reporting headers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("defines the report-to endpoint whenever CSP reporting is enabled", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.com/api/v1");
    vi.stubEnv("NEXT_PUBLIC_CSP_REPORT_URL", "https://csp.example.com/report");
    vi.stubEnv("NEXT_PUBLIC_CSP_ENFORCE", "1");
    vi.resetModules();

    const { default: config } = await import("../../../next.config");
    const routes = await config.headers?.();
    const headers = routes?.flatMap((route) => route.headers) ?? [];
    const csp = headers.find((header) => header.key === "Content-Security-Policy");
    const reporting = headers.find((header) => header.key === "Reporting-Endpoints");

    expect(csp?.value).toContain("report-to csp-endpoint");
    expect(reporting?.value).toBe('csp-endpoint="https://csp.example.com/report"');
  });
});
