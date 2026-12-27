import { NextResponse } from "next/server";
import { auth, clerkClient } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

/** M03.06/M05.06: authenticated account deletion. Explicit confirmation is
 * required. Owned spaces are deleted, memberships and AI chats removed,
 * widgets created in other spaces are kept but unlinked, and then the Clerk
 * identity is deleted. Saving/recovery exports must happen before this call. */
export async function DELETE(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  if (!body || body.confirmation !== "DELETE MY ACCOUNT") {
    return NextResponse.json({ error: "Explicit deletion confirmation is required" }, { status: 400 });
  }
  try {
    const result = await prisma.$transaction(async (tx) => {
      const owned = await tx.room.findMany({ where: { ownerId: userId }, select: { id: true } });
      const ownedIds = owned.map((room) => room.id);
      let deletedSpaces = 0;
      if (ownedIds.length > 0) {
        await tx.widget.deleteMany({ where: { roomId: { in: ownedIds } } });
        await tx.roomMember.deleteMany({ where: { roomId: { in: ownedIds } } });
        const removed = await tx.room.deleteMany({ where: { id: { in: ownedIds } } });
        deletedSpaces = removed.count;
      }
      // Content the user created in other people's spaces stays, but is unlinked.
      await tx.widget.updateMany({ where: { createdBy: userId }, data: { createdBy: null } });
      await tx.roomMember.deleteMany({ where: { userId } });
      await tx.aiMessage.deleteMany({ where: { thread: { userId } } });
      await tx.aiThread.deleteMany({ where: { userId } });
      await tx.user.deleteMany({ where: { id: userId } });
      return { deletedSpaces };
    });
    try {
      const clerk = await clerkClient();
      await clerk.users.deleteUser(userId);
    } catch {
      // Database data is already irreversibly removed; surface a retryable
      // identity-cleanup error rather than pretending the account still exists.
      return NextResponse.json({
        error: "Your Cubics data was deleted, but the sign-in identity could not be removed. Contact support to finish deleting it.",
        dataDeleted: true,
      }, { status: 503 });
    }
    return NextResponse.json({ deleted: true, deletedSpaces: result.deletedSpaces });
  } catch {
    return NextResponse.json({ error: "Account deletion unavailable" }, { status: 503 });
  }
}
