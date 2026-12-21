import { timingSafeEqual } from "node:crypto";
import { realtimeServiceToken } from "@/lib/security/realtime-service-config.cjs";
import { prisma } from "@/lib/prisma";
import { canRoomAction } from "@/lib/security/room-policy.cjs";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Short-lived, in-process answers. The realtime worker already caches, but a
 * burst can still send several requests for the same fact at once; collapsing
 * them keeps a 5–10 connection pool from starving the rest of the app. */
const ANSWER_TTL_MS = 2000;
const MAX_ANSWERS = 2000;
type Answer = { allowed: boolean; role: string | null };
const answers = new Map<string, { until: number; value: Answer }>();
const inflight = new Map<string, Promise<Answer>>();

const WIDGET_ACTIONS = new Set([
  "widget.create", "widget.modify", "widget.delete",
  "media.host", "media.host.live", "media.host.shared",
  "media.view", "control.send",
]);

function prune(now: number) {
  for (const [key, entry] of answers) if (entry.until <= now) answers.delete(key);
  while (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value!);
}

async function resolveAnswer(
  userId: string,
  roomId: string,
  action: string | undefined,
  widgetId: string | undefined,
): Promise<Answer> {
  const needsWidget = action !== undefined && WIDGET_ACTIONS.has(action);
  // One parallel round trip instead of sequential room -> widget queries.
  const [room, widget] = await Promise.all([
    prisma.room.findUnique({
      where: { id: roomId },
      select: {
        ownerId: true,
        members: { where: { userId }, take: 1, select: { role: true } },
      },
    }),
    needsWidget
      ? prisma.widget.findFirst({
          where: { id: widgetId!, roomId },
          select: { createdBy: true, type: true },
        })
      : Promise.resolve(null),
  ]);

  const role = !room ? null : room.ownerId === userId ? "OWNER" :
    room.members[0]?.role === "ADMIN" ? "ADMIN" :
    room.members[0] ? "MEMBER" : null;
  let allowed = role !== null;
  if (action !== undefined) {
    let ownsWidget = false;
    let legacyUnowned = false;
    if (needsWidget) {
      if (!widget) allowed = false;
      else {
        ownsWidget = widget.createdBy === userId;
        legacyUnowned = widget.createdBy === null;
        const isLiveWidget = widget.type === "live-tab";
        // Only a persisted streaming widget carries a media grant. Personal
        // widgets never do, and collaborative Shared-tab control is retired.
        if (["media.view", "media.host.live", "media.host.shared",
             "control.send"].includes(action) && !isLiveWidget) {
          allowed = false;
        }
      }
    }
    allowed = allowed && canRoomAction(role, action, { ownsWidget, legacyUnowned });
    // An incoming widget:add announces an HTTP-created widget; it is not
    // permission to impersonate a creator and inject phantom widgets.
    if (action === "widget.create" && !ownsWidget && !["OWNER", "ADMIN"].includes(role || "")) {
      allowed = false;
    }
  }
  return { allowed, role };
}

/**
 * Server-to-server only. The realtime service has already verified the Clerk
 * JWT; this endpoint makes PostgreSQL membership/role authoritative without
 * exposing DATABASE_URL or Prisma to a desktop client or socket worker.
 *
 * Isolate this route behind a private ingress/proxy in deployment, as well as
 * requiring a strong service token. Never use a NEXT_PUBLIC_* credential.
 */
export async function POST(request: Request) {
  // CUBICS_REALTIME_SERVICE_TOKEN is mandatory in production. Local Next and
  // Socket.IO share a private, per-checkout development credential.
  let secret: string;
  try { secret = realtimeServiceToken(); } catch {
    return NextResponse.json({ error: "Service authorization unavailable" }, { status: 503 });
  }
  const supplied = request.headers.get("X-Cubics-Internal-Service-Token") || "";
  const providedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(secret);
  if (providedBytes.length !== expectedBytes.length ||
      !timingSafeEqual(providedBytes, expectedBytes)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (Number(request.headers.get("Content-Length") || "0") > 2048) {
    return NextResponse.json({ error: "Payload too large" }, { status: 413 });
  }
  const body = await request.json().catch(() => null);
  const userId = body?.userId;
  const roomId = body?.roomId;
  if (typeof userId !== "string" || typeof roomId !== "string" ||
      !userId || !roomId || userId.length > 128 || roomId.length > 128) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  let action: string | undefined;
  let widgetId: string | undefined;
  if (body.action !== undefined) {
    if (typeof body.action !== "string" || !body.action || body.action.length > 64) {
      return NextResponse.json({ error: "Invalid action" }, { status: 400 });
    }
    action = body.action;
    if (WIDGET_ACTIONS.has(action as string)) {
      if (typeof body.widgetId !== "string" || !body.widgetId || body.widgetId.length > 128) {
        return NextResponse.json({ error: "Widget ID required" }, { status: 400 });
      }
      widgetId = body.widgetId;
    }
  }

  const key = `${userId}\u0000${roomId}\u0000${action ?? ""}\u0000${widgetId ?? ""}`;
  const now = Date.now();
  const hit = answers.get(key);
  if (hit && hit.until > now) {
    return NextResponse.json(hit.value, { headers: { "Cache-Control": "private, no-store" } });
  }

  try {
    let pending = inflight.get(key);
    if (!pending) {
      pending = resolveAnswer(userId, roomId, action, widgetId);
      inflight.set(key, pending);
    }
    let value: Answer;
    try {
      value = await pending;
    } finally {
      inflight.delete(key);
    }
    answers.set(key, { until: Date.now() + ANSWER_TTL_MS, value });
    prune(Date.now());
    return NextResponse.json(value, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch {
    return NextResponse.json({ error: "Membership authority unavailable" }, { status: 503 });
  }
}
