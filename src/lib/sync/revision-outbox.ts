/** M14.03-M14.05 / M15.03-M15.05 durable operation + outbox contract.
 * Pure client-side rules; server routes still have to implement the matching
 * validation, revision allocation and idempotency storage before this module
 * is wired into the live Socket.IO workspace path.
 */
import { CUBICS_API_VERSION, type OperationEnvelope, type WorkspaceOperation } from "@/lib/cloud/contracts";

export type OutboxStatus = "pending" | "sending" | "conflict" | "failed";

export interface OutboxEntry {
  protocolVersion: typeof CUBICS_API_VERSION;
  operationId: string;
  workspaceId: string;
  baseRevision: number;
  payload: WorkspaceOperation;
  createdAt: number;
  attempts: number;
  status: OutboxStatus;
  lastError?: string;
}

export interface ServerCommit {
  revision: number;
  operationId?: string;
  payload: WorkspaceOperation;
}

export interface OutboxConflict {
  entry: OutboxEntry;
  reason: "geometry-conflict" | "url-conflict" | "create-exists" | "operation-conflict";
  serverRevision: number;
}

export interface ReconcileInput {
  workspaceId: string;
  serverRevision: number;
  outbox: OutboxEntry[];
  serverCommits: ServerCommit[];
}

export interface ReconcileResult {
  serverRevision: number;
  acknowledged: string[];
  superseded: string[];
  conflicts: OutboxConflict[];
  remaining: OutboxEntry[];
}

const ID = /^[A-Za-z0-9:_-]{3,128}$/;
const MAX_TITLE = 200;

function assertId(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !ID.test(value)) throw new TypeError(`${name} must be a bounded opaque id`);
}

function assertRevision(value: unknown): asserts value is number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw new TypeError("Revision must be a non-negative safe integer");
  }
}

export function validateOperationEnvelope<T>(envelope: OperationEnvelope<T>): void {
  if (!envelope || envelope.protocolVersion !== CUBICS_API_VERSION) throw new TypeError("Unsupported protocol version");
  assertId(envelope.operationId, "operationId");
  assertId(envelope.workspaceId, "workspaceId");
  assertRevision(envelope.baseRevision);
}

function targetId(operation: WorkspaceOperation): string | null {
  if (operation.type === "widget.create") return operation.widget.id;
  if (operation.type === "widget.geometry" || operation.type === "widget.url" || operation.type === "widget.delete") return operation.widgetId;
  return null;
}
function isHttpUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch { return false; }
}

export function validateWorkspaceOperation(operation: WorkspaceOperation): void {
  if (!operation || typeof operation !== "object") throw new TypeError("Operation payload required");
  if (operation.type === "widget.create") {
    assertId(operation.widget?.id, "widget.id");
    if (typeof operation.widget.workspaceId !== "string") throw new TypeError("widget.workspaceId required");
    if (operation.widget.kind === "personal" && operation.widget.url !== undefined) throw new TypeError("Personal widget URLs are device-only");
    if (operation.widget.url !== undefined && !isHttpUrl(operation.widget.url)) throw new TypeError("Widget URL must be http(s) without credentials");
  } else if (operation.type === "widget.geometry") {
    assertId(operation.widgetId, "widgetId");
    const g = operation.geometry;
    if (!g || !["x", "y", "width", "height", "zIndex"].every((key) =>
      typeof (g as unknown as Record<string, unknown>)[key] === "number" &&
      Number.isFinite((g as unknown as Record<string, number>)[key]))) {
      throw new TypeError("Geometry values must be finite numbers");
    }
    if (g.width < 0 || g.height < 0) throw new TypeError("Geometry size cannot be negative");
  } else if (operation.type === "widget.url") {
    assertId(operation.widgetId, "widgetId");
    if (!isHttpUrl(operation.url)) throw new TypeError("Widget URL must be http(s) without credentials");
  } else if (operation.type === "widget.delete") {
    assertId(operation.widgetId, "widgetId");
  } else if (operation.type === "workspace.rename") {
    if (typeof operation.name !== "string" || !operation.name.trim() || operation.name.length > MAX_TITLE) {
      throw new TypeError("Workspace name must be a bounded non-empty string");
    }
  } else {
    throw new TypeError("Unsupported operation type");
  }
}

export interface OutboxOptions {
  workspaceId: string;
  now?: () => number;
  createId?: () => string;
}

export function createOutbox({ workspaceId, now = Date.now, createId }: OutboxOptions) {
  assertId(workspaceId, "workspaceId");
  if (typeof now !== "function") throw new TypeError("now must be a function");
  if (createId !== undefined && typeof createId !== "function") throw new TypeError("createId must be a function");
  const nextId = createId ?? (() => {
    const c = globalThis.crypto;
    if (c?.randomUUID) return c.randomUUID();
    throw new Error("No operation id generator available");
  });
  const entries: OutboxEntry[] = [];

  function enqueue(payload: WorkspaceOperation, baseRevision: number): OutboxEntry {
    validateWorkspaceOperation(payload);
    assertRevision(baseRevision);
    const entry: OutboxEntry = {
      protocolVersion: CUBICS_API_VERSION,
      operationId: nextId(),
      workspaceId,
      baseRevision,
      payload,
      createdAt: now(),
      attempts: 0,
      status: "pending",
    };
    // Pending geometry edits for the same widget coalesce into the newest
    // intent; the discarded operation was never sent, so idempotency is intact.
    const id = targetId(payload);
    if (payload.type === "widget.geometry") {
      for (let i = entries.length - 1; i >= 0; i -= 1) {
        const old = entries[i];
        if (old.status === "pending" && old.payload.type === "widget.geometry" && old.payload.widgetId === id) {
          entries.splice(i, 1);
        }
      }
    }
    entries.push(entry);
    return { ...entry };
  }

  function list(status?: OutboxStatus): OutboxEntry[] {
    return entries.filter((entry) => status === undefined || entry.status === status).map((entry) => ({ ...entry }));
  }

  function startNext(): OutboxEntry | null {
    const next = entries.find((entry) => entry.status === "pending");
    if (!next) return null;
    next.status = "sending";
    next.attempts += 1;
    return { ...next };
  }

  function acknowledge(operationId: string): boolean {
    const index = entries.findIndex((entry) => entry.operationId === operationId);
    if (index < 0) return false;
    entries.splice(index, 1);
    return true;
  }

  function fail(operationId: string, error: string): boolean {
    const entry = entries.find((item) => item.operationId === operationId);
    if (!entry) return false;
    entry.status = "failed";
    entry.lastError = String(error).slice(0, 200);
    return true;
  }

  function retryFailed(): number {
    let count = 0;
    for (const entry of entries) {
      if (entry.status === "failed") {
        entry.status = "pending";
        entry.lastError = "";
        count += 1;
      }
    }
    return count;
  }

  function replace(next: OutboxEntry[]): void {
    entries.splice(0, entries.length, ...next);
  }

  return { workspaceId, enqueue, list, startNext, acknowledge, fail, retryFailed, replace };
}

/** Deterministic reconnect reconciliation (M14.04/M14.05/M15.05).
 * Duplicate commits are acknowledged by operation id; deviating geometry
 * updates on the same widget surface as conflicts instead of silently
 * overwriting; deletes dominate geometry; committed operations are rebased to
 * the server snapshot revision and replayed in original order.
 */
export function reconcileOutbox(input: ReconcileInput): ReconcileResult {
  assertId(input.workspaceId, "workspaceId");
  assertRevision(input.serverRevision);
  const commits = (Array.isArray(input.serverCommits) ? input.serverCommits : [])
    .filter((commit) => commit && Number.isSafeInteger(commit.revision) && commit.revision > 0)
    .slice()
    .sort((a, b) => a.revision - b.revision);
  const seenCommitIds = new Set<string>();
  for (const commit of commits) {
    if (typeof commit.operationId === "string") {
      if (seenCommitIds.has(commit.operationId)) throw new TypeError("Duplicate server commit id");
      seenCommitIds.add(commit.operationId);
    }
  }
  const acknowledged: string[] = [];
  const superseded: string[] = [];
  const conflicts: OutboxConflict[] = [];
  const remaining: OutboxEntry[] = [];
  const acknowledgedIds = new Set<string>();
  const committedOps = commits.map((commit) => commit.payload);

  for (const source of Array.isArray(input.outbox) ? input.outbox : []) {
    if (!source || typeof source.operationId !== "string" || !ID.test(source.operationId)) {
      throw new TypeError("Invalid outbox entry");
    }
    if (source.workspaceId !== input.workspaceId) throw new TypeError("Outbox workspace mismatch");
    validateWorkspaceOperation(source.payload);
    if (source.status !== "pending" && source.status !== "failed") continue;
    const entry: OutboxEntry = { ...source, payload: source.payload };
    if (seenCommitIds.has(entry.operationId) || acknowledgedIds.has(entry.operationId)) {
      acknowledged.push(entry.operationId);
      acknowledgedIds.add(entry.operationId);
      continue;
    }
    const target = targetId(entry.payload);
    const overlapping = commits.filter((commit) => commit.revision > entry.baseRevision);
    let conflict: OutboxConflict | null = null;
    let obsolete = false;
    // A server tombstone dominates pending geometry regardless of commit order.
    if (target !== null && overlapping.some((commit) =>
      commit.payload?.type === "widget.delete" && targetId(commit.payload) === target)) {
      if (entry.payload.type === "widget.delete") {
        acknowledged.push(entry.operationId);
        acknowledgedIds.add(entry.operationId);
      } else if (entry.payload.type === "widget.geometry" || entry.payload.type === "widget.url") {
        superseded.push(entry.operationId);
      } else if (entry.payload.type === "widget.create") {
        conflict = { entry: { ...entry, status: "conflict" }, reason: "create-exists", serverRevision: input.serverRevision };
      }
      obsolete = true;
    }
    for (const commit of obsolete ? [] : overlapping) {
      const serverOp = commit.payload;
      if (!serverOp || serverOp.type === undefined) continue;
      const serverTarget = targetId(serverOp);
      const sameWidget = target !== null && serverTarget === target;
      if (entry.payload.type === "widget.delete" && sameWidget && serverOp.type === "widget.delete") {
        acknowledged.push(entry.operationId);
        acknowledgedIds.add(entry.operationId);
        obsolete = true;
        break;
      }
      if (entry.payload.type === "widget.geometry" && sameWidget && serverOp.type === "widget.delete") {
        superseded.push(entry.operationId);
        obsolete = true;
        break;
      }
      if (entry.payload.type === "widget.geometry" && sameWidget && serverOp.type === "widget.geometry") {
        if (JSON.stringify(entry.payload.geometry) === JSON.stringify(serverOp.geometry)) {
          acknowledged.push(entry.operationId);
          acknowledgedIds.add(entry.operationId);
          obsolete = true;
          break;
        }
        conflict = { entry: { ...entry, status: "conflict" }, reason: "geometry-conflict", serverRevision: commit.revision };
        break;
      }
      if (entry.payload.type === "widget.url" && sameWidget && serverOp.type === "widget.url") {
        if (serverOp.url === entry.payload.url) {
          acknowledged.push(entry.operationId);
          acknowledgedIds.add(entry.operationId);
          obsolete = true;
          break;
        }
        conflict = { entry: { ...entry, status: "conflict" }, reason: "url-conflict", serverRevision: commit.revision };
        break;
      }
      if (entry.payload.type === "widget.url" && sameWidget && serverOp.type === "widget.create") {
        continue; // navigation replay onto the created row is valid
      }
      if (entry.payload.type === "widget.create" && sameWidget && serverOp.type === "widget.create") {
        if (JSON.stringify(entry.payload.widget) === JSON.stringify(serverOp.widget)) {
          acknowledged.push(entry.operationId);
          acknowledgedIds.add(entry.operationId);
          obsolete = true;
          break;
        }
        conflict = { entry: { ...entry, status: "conflict" }, reason: "create-exists", serverRevision: commit.revision };
        break;
      }
      if (entry.payload.type === "widget.delete" && sameWidget && serverOp.type === "widget.geometry") {
        // Local delete is a tombstone: it dominates a server geometry update.
        continue;
      }
      if (entry.payload.type === "widget.geometry" && sameWidget && serverOp.type === "widget.create") {
        continue; // geometry replay onto the created row is valid
      }
      if (entry.payload.type === "workspace.rename" && serverOp.type === "workspace.rename") {
        if (serverOp.name.trim() !== entry.payload.name.trim()) {
          conflict = { entry: { ...entry, status: "conflict" }, reason: "operation-conflict", serverRevision: commit.revision };
          break;
        }
        acknowledged.push(entry.operationId);
        acknowledgedIds.add(entry.operationId);
        obsolete = true;
        break;
      }
    }
    if (obsolete) continue;
    if (conflict) { conflicts.push(conflict); continue; }
    remaining.push({
      ...entry,
      baseRevision: Math.max(entry.baseRevision, input.serverRevision),
      status: "pending",
    });
  }

  // Keep the local order (creation time then insertion order) for replay.
  return { serverRevision: input.serverRevision, acknowledged, superseded, conflicts, remaining };
}

export function backoffDelay(attempt: number, random = Math.random): number {
  if (!Number.isSafeInteger(attempt) || attempt < 1) throw new TypeError("Attempt must be a positive integer");
  const base = Math.min(30_000, 500 * 2 ** Math.min(attempt - 1, 6));
  const jitter = Math.max(0, Math.min(1, Number(random()) || 0));
  return Math.round(base * (0.75 + jitter * 0.5));
}
