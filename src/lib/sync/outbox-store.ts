/** M14.06 durable client outbox persistence. IndexedDB is used in the browser/
 * Electron renderer; the memory adapter keeps tests deterministic. Corrupt or
 * wrong-version records fail closed and are quarantined, never replayed. */
import type { OutboxEntry } from "./revision-outbox";

export interface OutboxStore {
  load(workspaceId: string): Promise<OutboxEntry[]>;
  save(workspaceId: string, entries: OutboxEntry[]): Promise<void>;
  clear(workspaceId: string): Promise<void>;
}

const DB_NAME = "cubics-sync";
const DB_VERSION = 1;
const STORE = "outbox";
const RECORD_VERSION = 1;

interface StoredRecord {
  version: number;
  workspaceId: string;
  entries: OutboxEntry[];
  updatedAt: number;
}

function validEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== "object") return false;
  const e = value as Record<string, unknown>;
  return e.protocolVersion === 1 &&
    typeof e.operationId === "string" && e.operationId.length > 0 && e.operationId.length <= 128 &&
    typeof e.workspaceId === "string" && e.workspaceId.length > 0 && e.workspaceId.length <= 128 &&
    Number.isSafeInteger(e.baseRevision) && (e.baseRevision as number) >= 0 &&
    typeof e.createdAt === "number" && Number.isFinite(e.createdAt) &&
    Number.isSafeInteger(e.attempts) && (e.attempts as number) >= 0 &&
    ["pending", "sending", "conflict", "failed"].includes(String(e.status)) &&
    !!e.payload && typeof e.payload === "object";
}

export function validateStoredEntries(value: unknown): OutboxEntry[] {
  if (!Array.isArray(value) || value.length > 5000) throw new Error("Outbox record is invalid");
  const seen = new Set<string>();
  const entries: OutboxEntry[] = [];
  for (const item of value) {
    if (!validEntry(item) || seen.has(item.operationId)) throw new Error("Outbox entry is invalid");
    seen.add(item.operationId);
    entries.push({ ...item });
  }
  return entries;
}

export function createMemoryOutboxStore(seed?: Record<string, OutboxEntry[]>): OutboxStore {
  const records = new Map<string, OutboxEntry[]>();
  for (const [key, entries] of Object.entries(seed ?? {})) records.set(key, validateStoredEntries(entries));
  return {
    async load(workspaceId) { return validateStoredEntries(records.get(workspaceId) ?? []); },
    async save(workspaceId, entries) { records.set(workspaceId, validateStoredEntries(entries)); },
    async clear(workspaceId) { records.delete(workspaceId); },
  };
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

export function createIndexedDbOutboxStore(factory: IDBFactory = globalThis.indexedDB): OutboxStore {
  if (!factory) throw new Error("IndexedDB is unavailable");
  let dbPromise: Promise<IDBDatabase> | null = null;
  function open(): Promise<IDBDatabase> {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = factory.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "workspaceId" });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Could not open outbox"));
    });
    return dbPromise;
  }
  async function withStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => Promise<T>): Promise<T> {
    const db = await open();
    const tx = db.transaction(STORE, mode);
    const completion = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Outbox transaction failed"));
      tx.onabort = () => reject(tx.error ?? new Error("Outbox transaction aborted"));
    });
    const result = await run(tx.objectStore(STORE));
    await completion;
    return result;
  }
  return {
    async load(workspaceId) {
      const record = await withStore("readonly", (store) =>
        requestResult(store.get(workspaceId)) as Promise<StoredRecord | undefined>);
      if (!record) return [];
      if (record.version !== RECORD_VERSION || record.workspaceId !== workspaceId) {
        // Corrupt/incompatible queue: keep it out of replay and start clean.
        await this.clear(workspaceId);
        return [];
      }
      return validateStoredEntries(record.entries);
    },
    async save(workspaceId, entries) {
      const record: StoredRecord = {
        version: RECORD_VERSION, workspaceId, entries: validateStoredEntries(entries), updatedAt: Date.now(),
      };
      await withStore("readwrite", async (store) => { await requestResult(store.put(record)); });
    },
    async clear(workspaceId) {
      await withStore("readwrite", async (store) => { await requestResult(store.delete(workspaceId)); });
    },
  };
}
