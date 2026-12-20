export type InboxKind = "fill" | "redeemable" | "redeemed" | "trace" | "tx-failed" | "tx-pending" | "deadline-near" | "deadline-passed" | "storage-expiring" | "position-exited";
export interface InboxItem {
  id: string; owner: string; network: string; kind: InboxKind; marketId?: string; txHash?: string; ledger?: number;
  createdAt: number; readAt: number | null; data: Record<string, string>;
}
/** Row shape stored in IndexedDB: InboxItem plus indexable flags. */
interface InboxRow extends InboxItem {
  unread: 0 | 1;
  evidence: 0 | 1;
}
export const EVIDENCE_KINDS: ReadonlySet<InboxKind> = new Set(["fill", "redeemed", "tx-failed", "redeemable"]);
const toRow = (item: InboxItem): InboxRow => ({
  ...item,
  unread: item.readAt === null ? 1 : 0,
  evidence: EVIDENCE_KINDS.has(item.kind) && (item.txHash !== undefined || item.kind === "redeemable") ? 1 : 0,
});
const fromRow = ({ unread: _u, evidence: _e, ...item }: InboxRow): InboxItem => item;

export interface RetentionPolicy { maxRead: number; maxReadAgeMs: number; maxEvidence: number }
export const DEFAULT_RETENTION: RetentionPolicy = { maxRead: 300, maxReadAgeMs: 30 * 86_400_000, maxEvidence: 2_000 };

export interface Inbox {
  readonly persistent: boolean;
  put(items: InboxItem[]): Promise<void>;
  list(opts?: { limit?: number; before?: { createdAt: number; id: string } }): Promise<InboxItem[]>;
  markRead(ids: string[]): Promise<void>;
  markAllRead(): Promise<void>;
  remove(ids: string[]): Promise<void>;
  unreadCount(): Promise<number>;
  retain(policy?: RetentionPolicy, now?: number): Promise<number>;
  getMeta(key: string): Promise<string | undefined>;
  setMeta(key: string, value: string): Promise<void>;
  close(): void;
}
const memory = new Map<string, { items: Map<string, InboxItem>; meta: Map<string, string> }>();
const newest = (items: Iterable<InboxItem>) => [...items].sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id));

function connect(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("oracledesk-inbox", 2);
    request.onupgradeneeded = (ev) => {
      const db = request.result;
      const tx = request.transaction!;
      const items = ev.oldVersion < 1
        ? db.createObjectStore("items", { keyPath: ["owner", "network", "id"] })
        : tx.objectStore("items");
      if (ev.oldVersion < 1) db.createObjectStore("meta", { keyPath: ["owner", "network", "key"] });
      for (const name of ["scope", "createdAt", "readAt"]) if (items.indexNames.contains(name)) items.deleteIndex(name);
      items.createIndex("byTime", ["owner", "network", "createdAt", "id"]);
      items.createIndex("unreadByTime", ["owner", "network", "unread", "createdAt"]);
      items.createIndex("evictable", ["owner", "network", "evidence", "unread", "createdAt"]);
      if (ev.oldVersion === 1) {
        items.openCursor().onsuccess = function () {
          const c = this.result as IDBCursorWithValue | null;
          if (!c) return;
          c.update(toRow(c.value as InboxItem));
          c.continue();
        };
      }
    };
    let blocked = false;
    request.onblocked = () => { blocked = true; reject(new Error("Inbox database is blocked")); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { if (blocked) request.result.close(); else resolve(request.result); };
  });
}

export async function openInbox(owner: string, network: string): Promise<Inbox> {
  const scope = JSON.stringify([owner, network]);
  let fallback = memory.get(scope);
  if (!fallback) { fallback = { items: new Map(), meta: new Map() }; memory.set(scope, fallback); }
  const local = fallback;
  let db: IDBDatabase | null;
  try { db = await connect(); } catch { db = null; }
  let closed = false;
  if (db) db.onversionchange = () => { db?.close(); db = null; };
  const matches = (item: InboxItem) => item.owner === owner && item.network === network;
  function transaction<T>(storeName: string, run: (store: IDBObjectStore, result: (v: T) => void) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = db!.transaction(storeName, "readwrite");
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("Inbox transaction aborted"));
      run(tx.objectStore(storeName), v => { value = v; });
    });
  }
  function readOnly<T>(storeName: string, run: (store: IDBObjectStore, result: (v: T) => void) => void): Promise<T> {
    return new Promise((resolve, reject) => {
      const tx = db!.transaction(storeName, "readonly");
      let value: T;
      tx.oncomplete = () => resolve(value);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("Inbox transaction aborted"));
      run(tx.objectStore(storeName), v => { value = v; });
    });
  }
  async function safe<T>(action: () => Promise<T>, offline: () => T): Promise<T> {
    if (closed) throw new Error("Inbox is closed");
    if (db) {
      try { return await action(); }
      catch { db.close(); db = null; }
    }
    return offline();
  }
  const all = () => newest(local.items.values());
  const listRange = (limit: number, before?: { createdAt: number; id: string }): Promise<InboxItem[]> => {
    const upper: IDBValidKey[] = before ? [owner, network, before.createdAt, before.id] : [owner, network, Infinity, "\uFFFF"];
    const range = IDBKeyRange.bound([owner, network, -Infinity, ""], upper, false, before !== undefined);
    return readOnly<InboxItem[]>("items", (store, done) => {
      const out: InboxItem[] = [];
      store.index("byTime").openCursor(range, "prev").onsuccess = function () {
        const c = this.result as IDBCursorWithValue | null;
        if (!c || out.length >= limit) return done(out);
        out.push(fromRow(c.value as InboxRow));
        c.continue();
      };
    });
  };
  const remove = async (ids: string[]) => {
    await safe(() => transaction<void>("items", store => { ids.forEach(id => store.delete([owner, network, id])); }), () => undefined);
    ids.forEach(id => local.items.delete(id));
  };
  const markRead = async (ids: string[]) => {
    const now = Date.now();
    await safe(() => transaction<void>("items", store => {
      for (const id of ids) {
        const request = store.get([owner, network, id]);
        request.onsuccess = () => {
          const item = request.result as InboxRow | undefined;
          if (item && item.unread === 1) {
            const next = toRow({ ...fromRow(item), readAt: now });
            store.put(next);
            local.items.set(id, fromRow(next));
          }
        };
      }
    }), () => undefined);
    for (const id of ids) {
      const item = local.items.get(id);
      if (item && item.readAt === null) local.items.set(id, { ...item, readAt: now });
    }
  };
  const markAllRead = async () => {
    const now = Date.now();
    await safe(() => transaction<void>("items", store => {
      const range = IDBKeyRange.bound([owner, network, 1, -Infinity], [owner, network, 1, Infinity]);
      store.index("unreadByTime").openCursor(range).onsuccess = function () {
        const c = this.result as IDBCursorWithValue | null;
        if (!c) return;
        const next = toRow({ ...fromRow(c.value as InboxRow), readAt: now });
        c.update(next);
        local.items.set(next.id, fromRow(next));
        c.continue();
      };
    }), () => undefined);
    for (const [id, item] of local.items) if (item.readAt === null) local.items.set(id, { ...item, readAt: now });
  };
  return {
    get persistent() { return db !== null; },
    async put(items) {
      const own = items.filter(matches);
      await safe(() => transaction<void>("items", store => {
        // Deduplicate inside the transaction so two copies in one batch keep readAt.
        for (const item of new Map(own.map(item => [item.id, item])).values()) {
          const request = store.get([owner, network, item.id]);
          request.onsuccess = () => {
            const previous = request.result as InboxRow | undefined;
            const merged = { ...item, createdAt: previous?.createdAt ?? item.createdAt, readAt: previous?.readAt ?? item.readAt };
            const next = toRow(merged);
            store.put(next);
            local.items.set(item.id, fromRow(next));
          };
        }
      }), () => undefined);
      for (const item of own) {
        const previous = local.items.get(item.id);
        local.items.set(item.id, { ...item, createdAt: previous?.createdAt ?? item.createdAt, readAt: previous?.readAt ?? item.readAt });
      }
    },
    async list(opts) {
      const limit = opts?.limit ?? Infinity;
      if (!db) {
        const items = all();
        if (opts?.before) {
          const idx = items.findIndex(i => i.createdAt < opts.before!.createdAt || (i.createdAt === opts.before!.createdAt && i.id < opts.before!.id));
          return idx < 0 ? [] : items.slice(idx, idx + (limit === Infinity ? undefined : limit));
        }
        return items.slice(0, limit === Infinity ? undefined : limit);
      }
      try {
        return await listRange(limit === Infinity ? Number.MAX_SAFE_INTEGER : limit, opts?.before);
      } catch {
        db.close(); db = null;
        return all().slice(0, limit === Infinity ? undefined : limit);
      }
    },
    markRead, markAllRead, remove,
    async unreadCount() {
      if (!db) return all().filter(item => item.readAt === null).length;
      try {
        return await readOnly<number>("items", (store, done) => {
          const range = IDBKeyRange.bound([owner, network, 1, -Infinity], [owner, network, 1, Infinity]);
          const request = store.index("unreadByTime").count(range);
          request.onsuccess = () => done(request.result);
        });
      } catch {
        db.close(); db = null;
        return all().filter(item => item.readAt === null).length;
      }
    },
    async retain(policy = DEFAULT_RETENTION, now = Date.now()) {
      if (!db) {
        const items = all();
        const read = items.filter(i => i.readAt !== null);
        const keep = new Set<string>();
        const nonEvidence = read.filter(i => !EVIDENCE_KINDS.has(i.kind) || (!i.txHash && i.kind !== "redeemable"));
        const evidence = read.filter(i => EVIDENCE_KINDS.has(i.kind) && (i.txHash !== undefined || i.kind === "redeemable"));
        nonEvidence.sort((a, b) => b.createdAt - a.createdAt);
        nonEvidence.forEach((i, idx) => { if (idx < policy.maxRead && i.createdAt >= now - policy.maxReadAgeMs) keep.add(i.id); });
        evidence.sort((a, b) => b.createdAt - a.createdAt);
        evidence.slice(0, policy.maxEvidence).forEach(i => keep.add(i.id));
        const toDelete = items.filter(i => i.readAt !== null && !keep.has(i.id)).map(i => i.id);
        toDelete.forEach(id => local.items.delete(id));
        return toDelete.length;
      }
      try {
        return await transaction<number>("items", (store, done) => {
          let deleted = 0;
          // Step 1: read non-evidence rows — keep newest maxRead, drop older than maxReadAgeMs.
          const neRange = IDBKeyRange.bound([owner, network, 0, 0, -Infinity], [owner, network, 0, 0, Infinity]);
          let neCount = 0;
          store.index("evictable").openCursor(neRange, "prev").onsuccess = function () {
            const c = this.result as IDBCursorWithValue | null;
            if (!c) {
              // Step 2: read evidence rows beyond maxEvidence, oldest first.
              const evRange = IDBKeyRange.bound([owner, network, 1, 0, -Infinity], [owner, network, 1, 0, Infinity]);
              let evCount = 0;
              store.index("evictable").openCursor(evRange, "prev").onsuccess = function () {
                const e = this.result as IDBCursorWithValue | null;
                if (!e) return done(deleted);
                evCount++;
                if (evCount > policy.maxEvidence) {
                  e.delete();
                  deleted++;
                  local.items.delete((e.value as InboxRow).id);
                }
                e.continue();
              };
              return;
            }
            const row = c.value as InboxRow;
            neCount++;
            const tooOld = row.createdAt < now - policy.maxReadAgeMs;
            if (neCount > policy.maxRead || tooOld) {
              c.delete();
              deleted++;
              local.items.delete(row.id);
            }
            c.continue();
          };
        });
      } catch {
        db.close(); db = null;
        return 0;
      }
    },
    async getMeta(key) {
      return safe(() => transaction<string | undefined>("meta", (store, result) => {
        const request = store.get([owner, network, key]);
        request.onsuccess = () => { const value = request.result?.value; if (typeof value === "string") local.meta.set(key, value); result(value); };
      }), () => local.meta.get(key));
    },
    async setMeta(key, value) {
      await safe(() => transaction<void>("meta", store => { store.put({ owner, network, key, value }); }), () => undefined);
      local.meta.set(key, value);
    },
    close() { closed = true; db?.close(); db = null; },
  };
}
