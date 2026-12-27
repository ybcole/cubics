"use client";

import { useCallback, useEffect, useRef } from "react";
import { configuredHostedApiOrigin, useHostedCubicsApi } from "@/lib/cloud/feature-flags";
import { createCubicsCloudClient } from "@/lib/cloud/client";
import type { WorkspaceOperation } from "@/lib/cloud/contracts";
import { createOutboxEngine, type EngineState } from "./outbox-engine";
import { createIndexedDbOutboxStore } from "./outbox-store";

interface HookOptions {
  workspaceId: string;
  getToken: () => Promise<string | null>;
}

/** M14.06/M15.03: opt-in durable operation path for hosted workspaces. The
 * default legacy Socket.IO/API path is untouched while the hosted flag is off.
 * Geometry and delete commits are persisted to IndexedDB before network I/O. */
export function useWorkspaceOutbox({ workspaceId, getToken }: HookOptions) {
  const engineRef = useRef<ReturnType<typeof createOutboxEngine> | null>(null);
  const readyRef = useRef<Promise<void>>(Promise.resolve());
  const stateRef = useRef<EngineState>("idle");

  useEffect(() => {
    if (!useHostedCubicsApi || !workspaceId) return;
    try {
      const client = createCubicsCloudClient({
        apiOrigin: configuredHostedApiOrigin(),
        getSessionToken: getToken,
      });
      const engine = createOutboxEngine({
        workspaceId,
        store: createIndexedDbOutboxStore(),
        transport: {
          getSnapshot: async (id) => {
            const snapshot = await client.getSnapshot(id);
            return { revision: snapshot.revision ?? 0 };
          },
          listOperations: async (id, since) => {
            const page = await client.listOperations(id, since);
            return {
              revision: page.revision,
              operations: page.operations.map((operation) => ({
                operationId: operation.operationId,
                revision: operation.revision,
                payload: operation.payload,
              })),
            };
          },
          submitOperation: (id, envelope) => client.submitOperation(id, envelope),
        },
        onState: (state) => { stateRef.current = state; },
      });
      engineRef.current = engine;
      readyRef.current = engine.hydrate().then(() => engine.flush()).then(() => undefined).catch(() => undefined);
    } catch {
      engineRef.current = null;
    }
    return () => { engineRef.current = null; readyRef.current = Promise.resolve(); };
  }, [workspaceId, getToken]);

  const enqueueOperation = useCallback(async (payload: WorkspaceOperation): Promise<boolean> => {
    if (!useHostedCubicsApi) return false;
    const engine = engineRef.current;
    if (!engine) return false;
    try {
      await readyRef.current;
      const current = engineRef.current;
      if (!current) return false;
      await current.enqueue(payload, current.revision());
      void current.flush();
      return true;
    } catch {
      return false;
    }
  }, []);

  return {
    hostedWrites: useHostedCubicsApi,
    enqueueOperation,
    engineState: () => stateRef.current,
  };
}
