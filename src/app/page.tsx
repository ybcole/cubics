import { Suspense } from "react";
import LocalHome from "@/components/LocalHome";

/** Home is always the device-local canvas — signed in or out. It never waits on
 * the database or a cloud "Home" room, so it opens instantly and works offline.
 * Signed-in account spaces are reachable from the top-right spaces menu. */
export default function HomePage() {
  return (
    <Suspense fallback={null}>
      <LocalHome />
    </Suspense>
  );
}