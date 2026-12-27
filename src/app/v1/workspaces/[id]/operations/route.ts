import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getRoomAccess } from "@/lib/spaceAccess";
import { canRoomAction } from "@/lib/security/room-policy.cjs";
import { v1Error, v1Json } from "@/lib/cloud/server-response";
import { redactWidgetForViewer } from "@/lib/security/widget-privacy.cjs";
import { validateOperationEnvelope, validateWorkspaceOperation } from "@/lib/sync/revision-outbox";
import type { OperationEnvelope, WorkspaceOperation } from "@/lib/cloud/contracts";

export const dynamic = "force-dynamic";

const MAX_TITLE = 200;
const MAX_LOG_PAGE = 200;

type Params = { params: Promise<{ id: string }> };

type Outcome =
  | { kind: "not_found" }
  | { kind: "forbidden" }
  | { kind: "invalid"; message: string }
  | { kind: "duplicate"; revision: number }
  | { kind: "conflict"; currentRevision: number }
  | { kind: "ok"; revision: number; operationId: string };

function cleanTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const title = value.replace(/\s+/g, " ").trim();
  return title && title.length <= MAX_TITLE ? title : null;
}

function validLiveUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 4096) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password;
  } catch { return false; }
}

function parseOperation(body: unknown, workspaceId: string): OperationEnvelope<WorkspaceOperation> | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const envelope = body as OperationEnvelope<WorkspaceOperation>;
  try {
    validateOperationEnvelope(envelope);
    validateWorkspaceOperation(envelope.payload);
  } catch { return null; }
  if (envelope.workspaceId !== workspaceId) return null;
  if (envelope.payload.type === "workspace.rename") {
    const name = cleanTitle(envelope.payload.name);
    if (!name) return null;
    return { ...envelope, payload: { type: "workspace.rename", name } };
  }
  if (envelope.payload.type === "widget.create") {
    const widget = envelope.payload.widget;
    if (widget.kind !== "live" && widget.kind !== "personal") return null;
    if (!cleanTitle(widget.title)) return null;
    if (widget.safeUrl !== undefined) {
      try {
        const url = new URL(widget.safeUrl);
        if ((url.protocol !== "https:" && url.protocol !== "http:") ||
            url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
      } catch { return null; }
    }
    if (widget.url !== undefined) {
      if (widget.kind !== "live" || !validLiveUrl(widget.url)) return null;
    }
    if (widget.kind === "personal" && (widget.safeUrl !== undefined || widget.url !== undefined || widget.title !== "Private tab")) return null;
  }
  if (envelope.payload.type === "widget.url" && !validLiveUrl(envelope.payload.url)) return null;
  if (envelope.payload.type === "widget.geometry") {
    const g = envelope.payload.geometry;
    if (g.width > 10_000 || g.height > 10_000 ||
        Math.abs(g.x) > 10_000_000 || Math.abs(g.y) > 10_000_000 || Math.abs(g.zIndex) > 1_000_000) return null;
  }
  return envelope;
}

async function applyOperation(
  body: unknown,
  workspaceId: string,
): Promise<Outcome> {
  const envelope = parseOperation(body, workspaceId);
  if (!envelope) return { kind: "invalid", message: "Invalid operation envelope" };
  const access = await getRoomAccess(workspaceId);
  if (!access.userId) return { kind: "not_found" };
  if (!access.room || !access.role || !access.canView) return { kind: "not_found" };
  const role = access.role;
  const userId = access.userId;

  try {
    return await prisma.$transaction(async (tx) => {
      const room = await tx.room.findUnique({
        where: { id: workspaceId }, select: { id: true, revision: true, ownerId: true },
      });
      if (!room) return { kind: "not_found" } as const;
      // Idempotency wins over baseRevision: retries return the original revision.
      const existing = await tx.roomOperation.findUnique({
        where: { roomId_operationId: { roomId: workspaceId, operationId: envelope.operationId } },
        select: { revision: true, actorId: true, type: true, payload: true },
      });
      if (existing) {
        // A reused operationId must describe the same actor and exact payload;
        // otherwise it is a collision, not an idempotent retry.
        if (existing.actorId !== userId || existing.type !== envelope.payload.type ||
            JSON.stringify(existing.payload) !== JSON.stringify(envelope.payload)) {
          return { kind: "invalid", message: "Operation ID was reused with a different payload" } as const;
        }
        return { kind: "duplicate", revision: existing.revision } as const;
      }
      if (envelope.baseRevision !== room.revision) {
        return { kind: "conflict", currentRevision: room.revision } as const;
      }

      const payload = envelope.payload;
      if (payload.type === "workspace.rename") {
        if (!canRoomAction(role, "room.rename")) return { kind: "forbidden" } as const;
        const name = cleanTitle(payload.name);
        if (!name) return { kind: "invalid", message: "Invalid workspace name" } as const;
        const nextRevision = room.revision + 1;
        const claimed = await tx.room.updateMany({
          where: { id: workspaceId, revision: room.revision },
          data: { revision: nextRevision, name },
        });
        if (claimed.count !== 1) return { kind: "conflict", currentRevision: (await tx.room.findUnique({ where: { id: workspaceId }, select: { revision: true } }))?.revision ?? room.revision } as const;
        await tx.roomOperation.create({
          data: { roomId: workspaceId, operationId: envelope.operationId, revision: nextRevision,
            actorId: userId, type: payload.type, payload: payload as unknown as Prisma.InputJsonValue },
        });
        return { kind: "ok", revision: nextRevision, operationId: envelope.operationId } as const;
      }

      if (payload.type === "widget.create") {
        if (!canRoomAction(role, "widget.create")) return { kind: "forbidden" } as const;
        const summary = payload.widget;
        const existingWidget = await tx.widget.findUnique({ where: { id: summary.id }, select: { id: true, roomId: true } });
        if (existingWidget) return { kind: "invalid", message: "Widget ID already exists" } as const;
        const title = cleanTitle(summary.title);
        if (!title) return { kind: "invalid", message: "Invalid widget title" } as const;
        const type = summary.kind === "live" ? "live-tab" : "iframe";
        const url = summary.kind === "live" ? (summary.url ?? summary.safeUrl ?? "about:blank") : "about:blank";
        const geometry = summary.geometry;
        const nextRevision = room.revision + 1;
        const claimed = await tx.room.updateMany({
          where: { id: workspaceId, revision: room.revision }, data: { revision: nextRevision },
        });
        if (claimed.count !== 1) return { kind: "conflict", currentRevision: (await tx.room.findUnique({ where: { id: workspaceId }, select: { revision: true } }))?.revision ?? room.revision } as const;
        await tx.widget.create({
          data: {
            id: summary.id, roomId: workspaceId, title, url, type,
            x: geometry.x, y: geometry.y, w: geometry.width, h: geometry.height,
            zIndex: geometry.zIndex, version: 1, createdBy: userId,
          },
        });
        await tx.roomOperation.create({
          data: { roomId: workspaceId, operationId: envelope.operationId, revision: nextRevision,
            actorId: userId, type: payload.type, payload: payload as unknown as Prisma.InputJsonValue },
        });
        return { kind: "ok", revision: nextRevision, operationId: envelope.operationId } as const;
      }

      if (payload.type === "widget.geometry" || payload.type === "widget.url" || payload.type === "widget.delete") {
        const widget = await tx.widget.findUnique({
          where: { id: payload.widgetId },
          select: { id: true, roomId: true, createdBy: true },
        });
        if (!widget || widget.roomId !== workspaceId) {
          return { kind: "conflict", currentRevision: room.revision } as const;
        }
        const action = payload.type === "widget.delete" ? "widget.delete" : "widget.modify";
        if (!canRoomAction(role, action, {
          ownsWidget: widget.createdBy === userId,
          legacyUnowned: !widget.createdBy,
        })) return { kind: "forbidden" } as const;
        const nextRevision = room.revision + 1;
        const claimed = await tx.room.updateMany({
          where: { id: workspaceId, revision: room.revision }, data: { revision: nextRevision },
        });
        if (claimed.count !== 1) return { kind: "conflict", currentRevision: (await tx.room.findUnique({ where: { id: workspaceId }, select: { revision: true } }))?.revision ?? room.revision } as const;
        if (payload.type === "widget.geometry") {
          const g = payload.geometry;
          // Guard against a stale baseRevision that raced with another writer.
          const updated = await tx.widget.updateMany({
            where: { id: payload.widgetId, roomId: workspaceId },
            data: { x: g.x, y: g.y, w: g.width, h: g.height, zIndex: g.zIndex, version: { increment: 1 } },
          });
          if (updated.count !== 1) return { kind: "conflict", currentRevision: nextRevision } as const;
        } else if (payload.type === "widget.url") {
          if (!validLiveUrl(payload.url)) return { kind: "invalid", message: "Invalid Live tab URL" } as const;
          const updated = await tx.widget.updateMany({
            where: { id: payload.widgetId, roomId: workspaceId, type: "live-tab" },
            data: { url: payload.url, version: { increment: 1 } },
          });
          if (updated.count !== 1) return { kind: "invalid", message: "Only Live tabs accept server URLs" } as const;
        } else {
          await tx.widget.deleteMany({ where: { id: payload.widgetId, roomId: workspaceId } });
        }
        await tx.roomOperation.create({
          data: { roomId: workspaceId, operationId: envelope.operationId, revision: nextRevision,
            actorId: userId, type: payload.type, payload: payload as unknown as Prisma.InputJsonValue },
        });
        return { kind: "ok", revision: nextRevision, operationId: envelope.operationId } as const;
      }
      return { kind: "invalid", message: "Unsupported operation" } as const;
    });
  } catch (error) {
    if ((error as { code?: string }).code === "P2002") {
      const existing = await prisma.roomOperation.findUnique({
        where: { roomId_operationId: { roomId: workspaceId, operationId: envelope.operationId } },
        select: { revision: true },
      });
      if (existing) return { kind: "duplicate", revision: existing.revision };
      return { kind: "conflict", currentRevision: (await prisma.room.findUnique({
        where: { id: workspaceId }, select: { revision: true },
      }))?.revision ?? 0 };
    }
    throw error;
  }
}

/** POST /v1/workspaces/:id/operations — authenticated, idempotent commit. */
export async function POST(request: Request, { params }: Params) {
  const { id } = await params;
  if (!id || id.length > 128) return v1Error("INVALID_REQUEST", "Invalid workspace", 400);
  const body = await request.json().catch(() => null);
  try {
    const outcome = await applyOperation(body, id);
    switch (outcome.kind) {
      case "not_found": return v1Error("NOT_FOUND", "Workspace not found", 404);
      case "forbidden": return v1Error("FORBIDDEN", "Insufficient workspace permissions", 403);
      case "invalid": return v1Error("INVALID_REQUEST", outcome.message, 400);
      case "duplicate":
      case "ok": return v1Json({ revision: outcome.revision, operationId: (outcome as { operationId?: string }).operationId ?? (body as OperationEnvelope<WorkspaceOperation>).operationId });
      case "conflict":
        return v1Json({ error: { code: "CONFLICT", message: "Workspace changed; reconcile and retry", currentRevision: outcome.currentRevision } }, 409);
    }
  } catch {
    return v1Error("UNAVAILABLE", "Operation could not be committed", 503);
  }
}

/** GET /v1/workspaces/:id/operations?since=N — ordered gap recovery log. */
export async function GET(request: Request, { params }: Params) {
  const { id } = await params;
  if (!id || id.length > 128) return v1Error("INVALID_REQUEST", "Invalid workspace", 400);
  const { userId, room, canView } = await getRoomAccess(id);
  if (!userId) return v1Error("UNAUTHORIZED", "Sign in to continue", 401);
  if (!room || !canView) return v1Error("NOT_FOUND", "Workspace not found", 404);
  const rawSince = new URL(request.url).searchParams.get("since") ?? "0";
  if (!/^\d{1,12}$/.test(rawSince)) return v1Error("INVALID_REQUEST", "Invalid revision cursor", 400);
  const since = Number(rawSince);
  if (!Number.isSafeInteger(since)) return v1Error("INVALID_REQUEST", "Invalid revision cursor", 400);
  try {
    const current = await prisma.room.findUnique({ where: { id }, select: { revision: true } });
    if (!current) return v1Error("NOT_FOUND", "Workspace not found", 404);
    const operations = await prisma.roomOperation.findMany({
      where: { roomId: id, revision: { gt: since } },
      orderBy: { revision: "asc" }, take: MAX_LOG_PAGE,
      select: { operationId: true, revision: true, type: true, payload: true, createdAt: true },
    });
    return v1Json({
      workspaceId: id, revision: current.revision,
      hasMore: operations.length === MAX_LOG_PAGE,
      operations: operations.map((operation) => ({
        operationId: operation.operationId, revision: operation.revision,
        payload: operation.payload, createdAt: operation.createdAt.toISOString(),
      })),
    });
  } catch {
    return v1Error("UNAVAILABLE", "Operation log unavailable", 503);
  }
}
