import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getRoomAccess } from "@/lib/spaceAccess";
import { redactWidgetForViewer } from "@/lib/security/widget-privacy.cjs";

/** One authenticated request for everything the canvas needs on first paint.
 * Avoids the three sequential middleware/auth/DB round trips on startup. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { userId, room, canView } = await getRoomAccess(id);
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!room || !canView) return NextResponse.json({ error: "Space not found" }, { status: 404 });

  try {
    const [members, widgets] = await Promise.all([
      prisma.roomMember.findMany({
        where: { roomId: id },
        include: { user: { select: { id: true, name: true, avatar: true } } },
        orderBy: { joinedAt: "asc" },
      }),
      prisma.widget.findMany({ where: { roomId: id }, orderBy: { createdAt: "asc" } }),
    ]);

    return NextResponse.json({
      room: {
        id: room.id,
        name: room.name,
        avatar: room.avatar || null,
        description: room.description,
        isPublic: room.isPublic,
        createdAt: room.createdAt,
        updatedAt: room.updatedAt,
        ownerId: room.ownerId,
      },
      members: members.map(member => ({
        userId: member.userId,
        name: member.user?.name || "Member",
        avatar: member.user?.avatar || null,
        role: member.role,
        joinedAt: member.joinedAt,
        isOwner: room.ownerId === member.userId,
      })),
      widgets: widgets.map(widget => redactWidgetForViewer(widget, userId)),
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("Failed to bootstrap space:", error);
    return NextResponse.json({ error: "Failed to load space" }, { status: 503 });
  }
}