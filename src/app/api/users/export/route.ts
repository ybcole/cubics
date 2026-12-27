import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** M03.06/M05.06: account data export. Returns only the caller's profile,
 * memberships, owned spaces, and AI chat text. Never includes browser cookies,
 * site storage, Personal URLs, provider keys, or server secrets. */
export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, name: true, username: true, createdAt: true },
    });
    const rooms = await prisma.room.findMany({
      where: { OR: [{ ownerId: userId }, { members: { some: { userId } } }] },
      select: { id: true, name: true, createdAt: true, updatedAt: true, ownerId: true },
      take: 500,
      orderBy: { createdAt: "asc" },
    });
    const threads = await prisma.aiThread.findMany({
      where: { userId },
      select: {
        id: true, title: true, createdAt: true, updatedAt: true,
        messages: {
          select: { role: true, content: true, createdAt: true },
          orderBy: { createdAt: "asc" }, take: 200,
        },
      },
      take: 100,
      orderBy: { updatedAt: "desc" },
    });
    return NextResponse.json({
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      account: {
        id: user?.id ?? userId, email: user?.email ?? null,
        name: user?.name ?? null, username: user?.username ?? null,
        createdAt: user?.createdAt?.toISOString() ?? null,
      },
      spaces: rooms.map((room) => ({
        id: room.id, name: room.name, owner: room.ownerId === userId,
        createdAt: room.createdAt.toISOString(), updatedAt: room.updatedAt.toISOString(),
      })),
      aiThreads: threads.map((thread) => ({
        id: thread.id, title: thread.title,
        createdAt: thread.createdAt.toISOString(), updatedAt: thread.updatedAt.toISOString(),
        messages: thread.messages.map((message) => ({
          role: message.role, content: message.content, createdAt: message.createdAt.toISOString(),
        })),
      })),
      note: "No browser cookies, site storage, Personal destinations, provider keys, or secrets are included.",
    }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return NextResponse.json({ error: "Export unavailable" }, { status: 503 });
  }
}
