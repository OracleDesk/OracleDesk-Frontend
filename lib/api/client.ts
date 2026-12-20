export interface ApiErrorPayload {
  code: string;
  message: string;
  details?: unknown;
}

export class ApiError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(error: ApiErrorPayload, status: number) {
    super(error.message);
    this.name = "ApiError";
    this.code = error.code;
    this.status = status;
    this.details = error.details;
  }
}

interface ApiEnvelope<T> {
  ok: boolean;
  data: T;
  error: ApiErrorPayload | null;
  meta?: unknown;
}

type QueryParams = Record<string, string | number | boolean | null | undefined>;

interface CachedResponse<T = unknown> { etag: string; data: T; meta?: unknown }
const etagEntries = new Map<string, CachedResponse>();
const MAX_ETAG_ENTRIES = 200;
let etagHits = 0;
let etagMisses = 0;

function clearEtagCache() {
  etagEntries.clear();
}

function canonicalUrl(url: string) {
  const parsed = new URL(url);
  parsed.searchParams.sort();
  return parsed.toString();
}

function etagKey(url: string) {
  // Include the active credential identity so optional-auth responses cannot
  // cross between anonymous and signed-in sessions.
  const storage = getBrowserStorage();
  const token = storage?.getItem(TOKEN_KEY) ?? "anonymous";
  const wallet = storage?.getItem(WALLET_KEY) ?? "";
  return `${token}|${wallet} GET ${canonicalUrl(url)}`;
}

function cacheEtag(key: string, value: CachedResponse) {
  etagEntries.delete(key);
  etagEntries.set(key, value);
  while (etagEntries.size > MAX_ETAG_ENTRIES) {
    const first = etagEntries.keys().next().value;
    if (first === undefined) break;
    etagEntries.delete(first);
  }
}

export function getEtagDiagnostics() {
  return { etagHits, etagMisses, etagEntries: etagEntries.size };
}

export interface ApiResponse<T> {
  data: T;
  meta?: unknown;
}

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "https://oracledesk-backend.onrender.com/api/v1";
const TOKEN_KEY = "oracledesk_token";
const USER_ID_KEY = "oracledesk_user_id";
const WALLET_KEY = "oracledesk_wallet";

function getBrowserStorage() {
  return typeof window === "undefined" ? null : window.localStorage;
}

function buildUrl(path: string, params?: QueryParams) {
  const url = new URL(path.replace(/^\//, ""), `${API_URL.replace(/\/$/, "")}/`);

  if (params) {
    Object.entries(params).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    });
  }

  return url.toString();
}

export function getStoredToken() {
  return getBrowserStorage()?.getItem(TOKEN_KEY) ?? null;
}

export function storeAuthSession(session: { token: string; userId: string; walletAddress: string }) {
  clearEtagCache();
  const storage = getBrowserStorage();
  storage?.setItem(TOKEN_KEY, session.token);
  storage?.setItem(USER_ID_KEY, session.userId);
  storage?.setItem(WALLET_KEY, session.walletAddress);
}

/** Wallet address the stored session belongs to, if any. */
export function getStoredSessionWallet() {
  const storage = getBrowserStorage();
  return storage?.getItem(TOKEN_KEY) ? storage.getItem(WALLET_KEY) : null;
}

export function clearAuthSession() {
  clearEtagCache();
  const storage = getBrowserStorage();
  storage?.removeItem(TOKEN_KEY);
  storage?.removeItem(USER_ID_KEY);
  storage?.removeItem(WALLET_KEY);
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  params?: QueryParams,
  options: { conditional?: boolean; etagRetry?: boolean } = {},
): Promise<ApiResponse<T>> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  const url = buildUrl(path, params);
  const conditional = options.conditional === true && (init.method ?? "GET").toUpperCase() === "GET";
  const key = conditional ? etagKey(url) : "";
  let cached = conditional ? etagEntries.get(key) as CachedResponse<T> | undefined : undefined;
  if (cached && !options.etagRetry) {
    etagEntries.delete(key);
    etagEntries.set(key, cached);
    headers.set("If-None-Match", cached.etag);
  }

  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }

  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      ...(conditional ? { cache: "no-store" as RequestCache } : {}),
      headers,
    });
  } catch (error) {
    // Standard browser error for network failures (including ECONNREFUSED)
    if (error instanceof TypeError && (error.message === "Failed to fetch" || error.message.includes("NetworkError"))) {
      throw new ApiError(
        {
          code: "BACKEND_UNREACHABLE",
          message: `Could not connect to the API server. Please ensure the backend is running at ${API_URL}`,
        },
        0
      );
    }
    throw error;
  }

  if (conditional && response.status === 304) {
    if (cached) {
      etagHits += 1;
      return { data: cached.data, meta: cached.meta };
    }
    if (!options.etagRetry) return request<T>(path, init, params, { ...options, etagRetry: true });
    throw new ApiError({ code: "HTTP_304", message: "The server returned 304 without a cached response" }, 304);
  }

  const envelope = (await response.json().catch(() => null)) as ApiEnvelope<T> | null;
  const apiError = envelope?.error;

  if (!response.ok || envelope?.ok === false) {
    if (apiError?.code === "TOKEN_EXPIRED") {
      clearAuthSession();
    }

    throw new ApiError(
      apiError ?? {
        code: `HTTP_${response.status}`,
        message: response.statusText || "Request failed",
      },
      response.status,
    );
  }

  const result = { data: envelope?.data as T, meta: envelope?.meta };
  const etag = response.headers.get("ETag");
  if (conditional && etag) {
    etagMisses += 1;
    cacheEtag(key, { etag, ...result });
  }
  return result;
}

export const apiClient = {
  get<T>(path: string, params?: QueryParams, options?: { conditional?: boolean }) {
    return request<T>(path, { method: "GET" }, params, options);
  },

  post<T>(path: string, body?: unknown) {
    return request<T>(path, {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },

  put<T>(path: string, body?: unknown) {
    return request<T>(path, {
      method: "PUT",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },

  patch<T>(path: string, body?: unknown) {
    return request<T>(path, {
      method: "PATCH",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  },
};
