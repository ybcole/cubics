import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { AI_MAX_MESSAGES, cleanTitle } from "@/lib/ai/threads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const thread = await prisma.aiThread.findFirst({
    where: { id, userId },
    select: { id: true, title: true, createdAt: true, updatedAt: true },
  });
  if (!thread) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Newest 200, returned in reading order.
  const messages = await prisma.aiMessage.findMany({
    where: { threadId: id },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: AI_MAX_MESSAGES,
    select: { id: true, role: true, content: true, createdAt: true },
  });
  messages.reverse();
  return NextResponse.json({ thread, messages });
}

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const body = await request.json().catch(() => null);
  if (typeof body?.title !== "string") {
    return NextResponse.json({ error: "Invalid title" }, { status: 400 });
  }
  const result = await prisma.aiThread.updateMany({
    where: { id, userId },
    data: { title: cleanTitle(body.title) },
  });
  if (result.count === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ updated: true });
}

export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;
  const result = await prisma.aiThread.deleteMany({ where: { id, userId } });
  if (result.count === 0) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ deleted: true });
}
