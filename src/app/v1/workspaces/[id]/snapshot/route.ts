import { prisma } from "@/lib/prisma";
import { getRoomAccess } from "@/lib/spaceAccess";
import { v1Error, v1Json } from "@/lib/cloud/server-response";
import { redactWidgetForViewer } from "@/lib/security/widget-privacy.cjs";
export const dynamic = "force-dynamic";

/** M13/M15 revisioned snapshot. The additive revision column is backfilled by
 * supabase/migrations/20261227090000_cubics_room_operations.sql; legacy routes
 * remain active until the operation API is deployed and verified on staging. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!id || id.length > 128) return v1Error("INVALID_REQUEST", "Invalid workspace", 400);
  const { userId, room, role } = await getRoomAccess(id);
  if (!userId) return v1Error("UNAUTHORIZED", "Sign in to continue", 401);
  if (!room || !role) return v1Error("NOT_FOUND", "Workspace not found", 404);
  try {
    const widgets = await prisma.widget.findMany({
      where: { roomId: id },
      select: { id:true, title:true, type:true, x:true, y:true, w:true, h:true,
        zIndex:true, version:true, createdBy:true },
      orderBy: { createdAt: "asc" },
      take: 500,
    });
    return v1Json({
      workspaceId: id,
      revision: room.revision,
      synchronization: "revisioned",
      operations: [],
      widgets: widgets.map(widget => {
        const visible = redactWidgetForViewer(widget, userId);
        return {
        id: widget.id,
        workspaceId: id,
        kind: widget.type === "live-tab" ? "live" :
          widget.type === "live-tab" ? "streaming" : "personal",
        title: visible.title,
        geometry: { x:widget.x, y:widget.y, width:widget.w, height:widget.h, zIndex:widget.zIndex },
        version: widget.version,
        };
      }),
    });
  } catch {
    return v1Error("UNAVAILABLE", "Snapshot unavailable", 503);
  }
}
