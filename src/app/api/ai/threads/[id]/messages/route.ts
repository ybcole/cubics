import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { AI_MAX_ASSISTANT_CHARS, AI_MAX_MESSAGES, AI_MAX_USER_CHARS } from "@/lib/ai/threads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  const userContent = typeof body?.userContent === "string" ? body.userContent.trim() : "";
  const assistantContent = typeof body?.assistantContent === "string"
    ? body.assistantContent.trim() : "";
  if (!userContent || userContent.length > AI_MAX_USER_CHARS) {
    return NextResponse.json({ error: "Invalid message" }, { status: 400 });
  }
  if (assistantContent.length > AI_MAX_ASSISTANT_CHARS) {
    return NextResponse.json({ error: "Invalid reply" }, { status: 400 });
  }
  const thread = await prisma.aiThread.findFirst({
    where: { id, userId },
    select: { id: true, title: true },
  });
  if (!thread) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const saved = await prisma.$transaction(async (tx) => {
    const userMessage = await tx.aiMessage.create({
      data: { threadId: id, role: "user", content: userContent },
      select: { id: true, role: true, content: true, createdAt: true },
    });
    const assistantMessage = assistantContent
      ? await tx.aiMessage.create({
          data: { threadId: id, role: "assistant", content: assistantContent },
          select: { id: true, role: true, content: true, createdAt: true },
        })
      : null;
    // Rolling window: keep only the newest 200 messages for this thread.
    const stale = await tx.aiMessage.findMany({
      where: { threadId: id },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: AI_MAX_MESSAGES,
      select: { id: true },
      take: 1000,
    });
    if (stale.length > 0) {
      await tx.aiMessage.deleteMany({ where: { id: { in: stale.map((row) => row.id) } } });
    }
    const updated = await tx.aiThread.update({
      where: { id },
      data: {
        updatedAt: new Date(),
        ...(thread.title === "New chat"
          ? { title: userContent.replace(/\s+/g, " ").slice(0, 80) }
          : {}),
      },
      select: { id: true, title: true, updatedAt: true },
    });
    return { userMessage, assistantMessage, thread: updated };
  });

  return NextResponse.json({ saved: true, ...saved });
}
