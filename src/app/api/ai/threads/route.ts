import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { prisma } from "@/lib/prisma";
import { AI_MAX_THREADS, cleanTitle } from "@/lib/ai/threads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const threads = await prisma.aiThread.findMany({
    where: { userId },
    orderBy: { updatedAt: "desc" },
    take: AI_MAX_THREADS,
    select: {
      id: true, title: true, createdAt: true, updatedAt: true,
      _count: { select: { messages: true } },
    },
  });
  return NextResponse.json({ threads });
}

export async function POST(request: Request) {
  const { userId } = await auth();
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const body = await request.json().catch(() => null);
  const title = cleanTitle(body?.title);
  // Keep new chats savable forever: when the account is at its thread cap,
  // retire the least recently used thread (messages cascade).
  const count = await prisma.aiThread.count({ where: { userId } });
  if (count >= AI_MAX_THREADS) {
    // Retire an unused empty chat first so abandoned "New chat" clicks can
    // never evict a conversation that actually has history.
    const empty = await prisma.aiThread.findFirst({
      where: { userId, messages: { none: {} } },
      orderBy: { updatedAt: "asc" },
      select: { id: true },
    });
    const victim = empty ?? await prisma.aiThread.findFirst({
      where: { userId },
      orderBy: { updatedAt: "asc" },
      select: { id: true },
    });
    if (victim) await prisma.aiThread.delete({ where: { id: victim.id } });
  }
  const thread = await prisma.aiThread.create({
    data: { userId, title },
    select: { id: true, title: true, createdAt: true, updatedAt: true },
  });
  return NextResponse.json({ thread });
}
