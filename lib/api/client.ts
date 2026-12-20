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

export interface ApiResponse<T> {
  data: T;
  meta?: unknown;
}

export interface ApiRequestOptions {
  /** Use the in-memory, session-scoped ETag cache for this GET. */
  conditional?: boolean;
}

interface CachedResponse<T> extends ApiResponse<T> {
  etag: string;
  storedAt: number;
}

/** Small LRU for validated GET responses. Cache keys never contain bearer tokens. */
export class EtagCache {
  private readonly entries = new Map<string, CachedResponse<unknown>>();
  hits = 0;
  misses = 0;
  generation = 0;

  get<T>(key: string) {
    const entry = this.entries.get(key) as CachedResponse<T> | undefined;
    if (!entry) return undefined;
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }

  set<T>(key: string, entry: CachedResponse<T>) {
    this.entries.delete(key);
    this.entries.set(key, entry);
    while (this.entries.size > 200) this.entries.delete(this.entries.keys().next().value!);
  }

  clear() {
    this.entries.clear();
    this.generation += 1;
  }

  stats() { return { etagHits: this.hits, etagMisses: this.misses, size: this.entries.size }; }
}

export const etagCache = new EtagCache();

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
  const storage = getBrowserStorage();
  etagCache.clear();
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
  const storage = getBrowserStorage();
  etagCache.clear();
  storage?.removeItem(TOKEN_KEY);
  storage?.removeItem(USER_ID_KEY);
  storage?.removeItem(WALLET_KEY);
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  params?: QueryParams,
  options: ApiRequestOptions & { etagRetry?: boolean } = {},
): Promise<ApiResponse<T>> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  const conditional = options.conditional === true && (init.method ?? "GET").toUpperCase() === "GET";
  const url = buildUrl(path, params);
  const canonicalUrl = (() => {
    const parsed = new URL(url);
    parsed.searchParams.sort();
    return parsed.toString();
  })();
  const scope = token ? `auth:${getBrowserStorage()?.getItem(USER_ID_KEY) ?? getBrowserStorage()?.getItem(WALLET_KEY) ?? "session"}` : "anonymous";
  const cacheKey = `${scope} GET ${canonicalUrl}`;
  const cached = conditional ? etagCache.get<T>(cacheKey) : undefined;
  const cacheGeneration = etagCache.generation;
  if (cached && !options.etagRetry) headers.set("If-None-Match", cached.etag);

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

  if (conditional && cacheGeneration !== etagCache.generation) {
    throw new ApiError({ code: "SESSION_CHANGED", message: "Your session changed while the request was in progress." }, 0);
  }

  if (conditional && response.status === 304) {
    if (cached) {
      etagCache.hits += 1;
      return { data: cached.data, meta: cached.meta };
    }
    if (!options.etagRetry) return request<T>(path, init, params, { ...options, etagRetry: true });
    throw new ApiError({ code: "INVALID_RESPONSE", message: "The API returned 304 without a cached response." }, 304);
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

  const result = {
    data: envelope?.data as T,
    meta: envelope?.meta,
  };
  const etag = conditional && response.status === 200 ? response.headers.get("ETag") : null;
  if (etag) {
    etagCache.misses += 1;
    etagCache.set(cacheKey, { ...result, etag, storedAt: Date.now() });
  }
  return result;
}

export const apiClient = {
  get<T>(path: string, params?: QueryParams, options?: ApiRequestOptions) {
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
