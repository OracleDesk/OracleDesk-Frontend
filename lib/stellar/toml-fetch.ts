export const DEFAULT_TOML_TIMEOUT_MS = 5_000;
export const MAX_TOML_BYTES = 64 * 1024;

export type TomlFetchFailure =
  | { kind: "bad-redirect"; finalUrl: string }
  | { kind: "http-error"; status: number }
  | { kind: "oversized" }
  | { kind: "timeout" }
  | { kind: "network-or-cors" };

export interface TomlFetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export function isAllowedTomlHost(host: string, domain: string): boolean {
  const normalizedHost = host.toLowerCase();
  const normalizedDomain = domain.toLowerCase();
  return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const length = Number(contentLength);
    if (Number.isFinite(length) && length > maxBytes) throw new Error("OVERSIZED");
  }

  if (response.body && typeof response.body.getReader === "function") {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          total += value.byteLength;
          if (total > maxBytes) {
            void reader.cancel();
            throw new Error("OVERSIZED");
          }
          chunks.push(value);
        }
      }
    } finally {
      reader.releaseLock();
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return new TextDecoder("utf-8").decode(merged);
  }

  const text = await response.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) throw new Error("OVERSIZED");
  return text;
}

export async function fetchTomlText(
  domain: string,
  options: TomlFetchOptions = {},
): Promise<{ ok: true; text: string; finalUrl: string } | { ok: false; failure: TomlFetchFailure }> {
  const url = `https://${domain}/.well-known/stellar.toml`;
  const controller = new AbortController();
  const abortFromCaller = () => controller.abort();
  options.signal?.addEventListener("abort", abortFromCaller, { once: true });
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TOML_TIMEOUT_MS);

  try {
    let response: Response;
    try {
      response = await (options.fetchImpl ?? fetch)(url, {
        method: "GET",
        credentials: "omit",
        redirect: "follow",
        mode: "cors",
        referrerPolicy: "no-referrer",
        signal: controller.signal,
        headers: { Accept: "text/plain, application/toml, */*;q=0.1" },
      });
    } catch {
      return {
        ok: false,
        failure: controller.signal.aborted ? { kind: "timeout" } : { kind: "network-or-cors" },
      };
    }

    if (response.type === "opaqueredirect" || response.type === "opaque") {
      return { ok: false, failure: { kind: "network-or-cors" } };
    }

    const finalUrl = response.url || url;
    let final: URL;
    try {
      final = new URL(finalUrl);
    } catch {
      return { ok: false, failure: { kind: "bad-redirect", finalUrl } };
    }
    if (final.protocol !== "https:" || !isAllowedTomlHost(final.hostname, domain)) {
      return {
        ok: false,
        failure: { kind: "bad-redirect", finalUrl: `${final.protocol}//${final.hostname}` },
      };
    }
    if (!response.ok) return { ok: false, failure: { kind: "http-error", status: response.status } };

    try {
      const text = await readBoundedText(response, options.maxBytes ?? MAX_TOML_BYTES);
      return { ok: true, text, finalUrl };
    } catch (error) {
      if (error instanceof Error && error.message === "OVERSIZED") {
        return { ok: false, failure: { kind: "oversized" } };
      }
      return { ok: false, failure: { kind: "network-or-cors" } };
    }
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abortFromCaller);
  }
}