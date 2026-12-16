"use client";

import { useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import SpaceCanvasPage from "@/components/SpaceCanvasPage";
import { LOCAL_HOME_ID, getLocalSpace } from "@/lib/local/space-store";

/** Signed-out landing canvas. Everything is device-local until the user signs in. */
export default function LocalHome() {
  const params = useSearchParams();
  const requested = params?.get("space") ?? null;
  const [roomId, setRoomId] = useState(LOCAL_HOME_ID);

  useEffect(() => {
    setRoomId(requested && getLocalSpace(requested) ? requested : LOCAL_HOME_ID);
  }, [requested]);

  return <SpaceCanvasPage roomId={roomId} localMode />;
}
