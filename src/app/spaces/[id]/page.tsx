import { redirect } from "next/navigation";
import { auth } from "@clerk/nextjs/server";
import SpaceCanvasPage from "@/components/SpaceCanvasPage";

export default async function SpacePage({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await auth();
  // Without an account the landing canvas is the device-local Home. Cloud
  // space URLs are not opened as empty signed-out canvases.
  if (!userId) redirect("/");
  const { id } = await params;
  return <SpaceCanvasPage roomId={id} />;
}
