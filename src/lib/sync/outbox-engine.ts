/** M14.03/M14.04/M15.05 client replay engine. Persists each outbox mutation
 * before network IO and reconciles snapshots + ordered commits after reconnect.
 * Legacy Socket.IO writes stay active until the hosted API flag is enabled. */
import type { OperationEnvelope, WorkspaceOperation } from "@/lib/cloud/contracts";
import {
  backoffDelay, createOutbox, reconcileOutbox, type OutboxConflict, type OutboxEntry,
  type ServerCommit,
} from "./revision-outbox";
import type { OutboxStore } from "./outbox-store";

export interface OperationTransport {
  submitOperation(workspaceId: string, envelope: OperationEnvelope<WorkspaceOperation>): Promise<{ revision: number; operationId: string }>;
  getSnapshot(workspaceId: string): Promise<{ revision: number }>;
  listOperations?(workspaceId: string, since: number): Promise<{ revision: number; operations: Array<{ operationId: string; revision: number; payload: WorkspaceOperation }> }>;
}

export type EngineState = "idle" | "syncing" | "offline" | "conflict";

export interface EngineOptions {
  workspaceId: string;
  store: OutboxStore;
  transport: OperationTransport;
  now?: () => number;
  createId?: () => string;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
  onState?: (state: EngineState, conflicts: OutboxConflict[]) => void;
}

export function createOutboxEngine({ workspaceId, store, transport, now, createId, sleep, random, onState }: EngineOptions) {
  const box = createOutbox({ workspaceId, ...(now ? { now } : {}), ...(createId ? { createId } : {}) });
  const wait = sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const rng = random ?? Math.random;
  let state: EngineState = "idle";
  let conflicts: OutboxConflict[] = [];
  let revision = 0;
  let syncing: Promise<{ acknowledged: string[]; conflicts: OutboxConflict[] }> | null = null;

  function setState(next: EngineState) {
    state = next;
    onState?.(state, conflicts);
  }

  async function hydrate() {
    const stored = await store.load(workspaceId);
    box.replace(stored);
    return box.list();
  }

  async function persist() {
    await store.save(workspaceId, box.list());
  }

  async function enqueue(payload: WorkspaceOperation, baseRevision: number) {
    const entry = box.enqueue(payload, baseRevision);
    await persist();
    return entry;
  }

  async function flush(): Promise<{ acknowledged: string[]; conflicts: OutboxConflict[] }> {
    if (syncing) return syncing;
    syncing = (async () => {
      setState("syncing");
      try {
        const snapshot = await transport.getSnapshot(workspaceId);
        revision = Math.max(revision, snapshot.revision);
        let commits: ServerCommit[] = [];
        if (transport.listOperations && box.list().length > 0) {
          const minBase = Math.min(...box.list().map((entry) => entry.baseRevision));
          const log = await transport.listOperations(workspaceId, minBase);
          commits = log.operations.map((operation) => ({
            revision: operation.revision, operationId: operation.operationId, payload: operation.payload,
          }));
        }
        const reconciled = reconcileOutbox({
          workspaceId, serverRevision: snapshot.revision, outbox: box.list(), serverCommits: commits,
        });
        const acknowledged = [...reconciled.acknowledged];
        conflicts = reconciled.conflicts;
        // Keep conflicting intents in the durable queue with status "conflict"
        // so resolution survives reload and is never silently replayed.
        box.replace([...reconciled.remaining, ...conflicts.map((conflict) => conflict.entry)]);
        await persist();
        if (conflicts.length > 0) {
          setState("conflict");
          return { acknowledged, conflicts };
        }
        let retry = 0;
        while (true) {
          const next = box.startNext();
          if (!next) break;
          try {
            const result = await transport.submitOperation(workspaceId, {
              protocolVersion: 1, operationId: next.operationId, workspaceId,
              baseRevision: next.baseRevision, payload: next.payload,
            });
            box.acknowledge(next.operationId);
            acknowledged.push(next.operationId);
            revision = Math.max(revision, result.revision);
            await persist();
            // Later queued operations now rebase onto the accepted revision.
            const rest = box.list();
            if (rest.length > 0) {
              const rebased = reconcileOutbox({ workspaceId, serverRevision: result.revision, outbox: rest, serverCommits: [] });
              conflicts = rebased.conflicts;
              box.replace([...rebased.remaining, ...conflicts.map((conflict) => conflict.entry)]);
              await persist();
              if (conflicts.length > 0) {
                setState("conflict");
                return { acknowledged, conflicts };
              }
            }
            retry = 0;
          } catch (error) {
            const status = (error as { status?: number }).status;
            const code = (error as { code?: string }).code;
            if (status === 409 || code === "CONFLICT") {
              // Fetch newer snapshot and reconcile; the current operation is
              // still sending, so put it back to pending for reconciliation.
              box.replace(box.list().map((entry) => entry.operationId === next.operationId
                ? { ...entry, status: "pending" as const } : entry));
              const fresh = await transport.getSnapshot(workspaceId);
              revision = Math.max(revision, fresh.revision);
              const log = transport.listOperations
                ? await transport.listOperations(workspaceId, Math.min(...box.list().map((entry) => entry.baseRevision)))
                : { operations: [] };
              const reconciledAfter = reconcileOutbox({
                workspaceId, serverRevision: fresh.revision, outbox: box.list(),
                serverCommits: log.operations.map((op) => ({ revision: op.revision, operationId: op.operationId, payload: op.payload })),
              });
              acknowledged.push(...reconciledAfter.acknowledged);
              conflicts = reconciledAfter.conflicts;
              box.replace([...reconciledAfter.remaining, ...reconciledAfter.conflicts.map((conflict) => conflict.entry)]);
              await persist();
              if (conflicts.length > 0) { setState("conflict"); return { acknowledged, conflicts }; }
              continue;
            }
            box.fail(next.operationId, error instanceof Error ? error.message : "Request failed");
            await persist();
            retry += 1;
            if (retry > 5) { setState("offline"); return { acknowledged, conflicts }; }
            await wait(backoffDelay(retry, rng));
            box.retryFailed();
            await persist();
          }
        }
        setState("idle");
        return { acknowledged, conflicts };
      } catch {
        setState("offline");
        return { acknowledged: [], conflicts };
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  async function resolveConflict(operationId: string, action: "retry" | "discard"): Promise<boolean> {
    const entry = box.list().find((item) => item.operationId === operationId);
    if (!entry) return false;
    if (action === "discard") box.acknowledge(operationId);
    else {
      box.replace(box.list().map((item) => item.operationId === operationId
        ? { ...item, status: "pending" as const, baseRevision: Math.max(item.baseRevision, conflicts.find((c) => c.entry.operationId === operationId)?.serverRevision ?? item.baseRevision) }
        : item));
    }
    conflicts = conflicts.filter((conflict) => conflict.entry.operationId !== operationId);
    await persist();
    if (conflicts.length === 0) setState("idle");
    return true;
  }

  return {
    workspaceId,
    hydrate,
    enqueue,
    flush,
    resolveConflict,
    list: () => box.list(),
    conflicts: () => conflicts,
    state: () => state,
    revision: () => revision,
    clear: async () => { box.replace([]); await store.clear(workspaceId); },
  };
}
