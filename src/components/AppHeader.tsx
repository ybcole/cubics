"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useUser } from "@clerk/nextjs";
import { LayoutGrid, LogIn, Plus } from "lucide-react";
import type { Space } from "@/types";
import { LOCAL_HOME_ID, listLocalSpaces } from "@/lib/local/space-store";
import { CreateSpaceDialog } from "@/components/CreateSpaceDialog";
import { Modal } from "@/components/ui/Modal";
import AddressField from "@/components/AddressField";
import { SpaceTile } from "@/components/RailIcons";

interface AppHeaderProps {
  /** Hidden until the canvas Enter shortcut opens it. */
  open: boolean;
  onClose: () => void;
  currentRoomId: string;
  currentRoomName: string;
  currentRoomAvatar: string | null;
  isHome: boolean;
  onSearchNavigate: (url: string) => void;
}

/** Frameless floating HUD summoned with Enter on the canvas.
 * - Top-left: one icon = the space you're currently in; hovering it lists all
 *   spaces + Join space (and New space).
 * - Center: slim glass search bar.
 * - Top-right: the Cubics icon (doubles as Home).
 * Home is always the device-local canvas; "spaces" are the signed-in account's
 * spaces, or device-local spaces when signed out. */
export function AppHeader({
  open,
  onClose,
  currentRoomId,
  currentRoomName,
  currentRoomAvatar,
  isHome,
  onSearchNavigate,
}: AppHeaderProps) {
  const router = useRouter();
  const { user } = useUser();
  const signedIn = !!user;
  const [spacesOpen, setSpacesOpen] = useState(false);
  const [tip, setTip] = useState<{ label: string; x: number; y: number; flip: boolean; source: "home" | "space" } | null>(null);
  const [rooms, setRooms] = useState<Space[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joinError, setJoinError] = useState("");
  const [joining, setJoining] = useState(false);
  const hudRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load spaces only once the HUD is summoned, so the canvas never waits on it.
  // Signed-in: the account's cloud spaces. Signed-out: device-local spaces.
  useEffect(() => {
    if (!open) return;
    if (!signedIn) {
      setRooms(listLocalSpaces());
      return;
    }
    let cancelled = false;
    fetch("/api/spaces")
      .then((res) => (res.ok ? res.json() : []))
      .then((data) => {
        if (!cancelled && Array.isArray(data)) setRooms(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, signedIn, currentRoomId]);

  // Reset transient UI whenever the HUD is summoned/hidden.
  useEffect(() => {
    if (!open) {
      setSpacesOpen(false);
      setTip(null);
    }
  }, [open]);

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
  }, []);

  // Clicking the canvas (outside the HUD) dismisses it. Never while a modal is open.
  useEffect(() => {
    if (!open || createOpen || joinOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!hudRef.current?.contains(e.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, createOpen, joinOpen, onClose]);

  useEffect(() => {
    if (!spacesOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!hudRef.current?.contains(e.target as Node)) setSpacesOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSpacesOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [spacesOpen]);

  if (!open) return null;

  const spaces = rooms
    .filter((room) => room.id !== LOCAL_HOME_ID)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

  const showTip = (e: { currentTarget: HTMLElement }, label: string, flip: boolean, source: "home" | "space") => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, x: flip ? r.left - 8 : r.right + 8, y: r.top + r.height / 2, flip, source });
  };
  const hideTip = () => setTip(null);

  const openSpacesHover = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setSpacesOpen(true);
  };
  const closeSpacesHover = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setSpacesOpen(false), 150);
  };

  const goHome = () => {
    setSpacesOpen(false);
    onClose();
    router.push("/");
  };

  const openSpace = (space: Space) => {
    setSpacesOpen(false);
    onClose();
    if (signedIn) router.push(`/spaces/${space.id}`);
    else router.push(`/?space=${space.id}`);
  };

  const openJoin = () => {
    setSpacesOpen(false);
    if (!signedIn) {
      window.alert("Sign in to join shared spaces. Local spaces and tabs work without an account.");
      return;
    }
    setJoinCode("");
    setJoinError("");
    setJoinOpen(true);
  };

  const handleJoin = async () => {
    const code = joinCode.trim();
    if (!code || joining) return;
    setJoinError("");
    setJoining(true);
    try {
      const res = await fetch(`/api/spaces/${encodeURIComponent(code)}`, { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setJoinError(data.error || "Space not found");
        return;
      }
      setJoinOpen(false);
      setJoinCode("");
      onClose();
      router.push(`/spaces/${data.roomId || code}`);
    } catch {
      setJoinError("Space not found");
    } finally {
      setJoining(false);
    }
  };

  return (
    <>
      <div ref={hudRef} className="absolute inset-x-0 top-0 z-40 pointer-events-none">
        <div className="flex items-start gap-4 px-6 pt-4">
          {/* Top-left: the current space. Hovering lists all spaces + Join. */}
          <div
            className="relative flex items-center shrink-0 pointer-events-auto"
            onMouseEnter={openSpacesHover}
            onMouseLeave={closeSpacesHover}
          >
            <button
              type="button"
              onClick={() => setSpacesOpen((v) => !v)}
              className="hud-space-btn"
              aria-label="Spaces"
              aria-haspopup="menu"
              aria-expanded={spacesOpen}
            >
              {isHome ? (
                <LayoutGrid className="w-6 h-6 hud-shadow" aria-hidden="true" />
              ) : (
                <SpaceTile id={currentRoomId} name={currentRoomName || "Space"} avatar={currentRoomAvatar} />
              )}
            </button>
            {spacesOpen && (
              <div
                role="menu"
                className="absolute left-0 top-full z-50 mt-2 flex flex-col items-center gap-2 p-1.5 max-h-96 overflow-y-auto"
              >
                {spaces.map((space) => (
                  <button
                    key={space.id}
                    type="button"
                    role="menuitem"
                    onClick={() => openSpace(space)}
                    className={`hud-icon relative ${space.id === currentRoomId ? "is-active" : ""}`}
                    aria-label={space.name}
                    onMouseEnter={(e) => showTip(e, space.name, false, "space")}
                    onMouseLeave={hideTip}
                    onFocus={(e) => showTip(e, space.name, false, "space")}
                    onBlur={hideTip}
                  >
                    <SpaceTile id={space.id} name={space.name} avatar={space.avatar} />
                  </button>
                ))}
                {spaces.length > 0 && <div className="my-1 h-px w-8 bg-line" />}
                <button type="button" role="menuitem" className="hud-icon" aria-label="Join space" onClick={openJoin}>
                  <LogIn className="w-6 h-6 hud-shadow" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="hud-icon"
                  aria-label="New space"
                  onClick={() => {
                    setSpacesOpen(false);
                    setCreateOpen(true);
                  }}
                >
                  <Plus className="w-6 h-6 hud-shadow" aria-hidden="true" />
                </button>
              </div>
            )}
          </div>

          {/* Center: slim glass search bar. */}
          <div className="flex flex-1 justify-center pointer-events-none">
            <div className="w-full max-w-md pointer-events-auto">
              <AddressField
                header
                inputId="cubics-global-search"
                url=""
                onNavigate={(url) => {
                  onSearchNavigate(url);
                  onClose();
                }}
                placeholder="Search or enter a URL"
              />
            </div>
          </div>

          {/* Top-right: Cubics icon (Home). */}
          <div className="relative flex items-center shrink-0 pointer-events-auto">
            <button
              type="button"
              onClick={goHome}
              className="hud-logo-btn"
              aria-label="Home"
              aria-current={isHome ? "page" : undefined}
              onMouseEnter={(e) => showTip(e, "Home", true, "home")}
              onMouseLeave={hideTip}
              onFocus={(e) => showTip(e, "Home", true, "home")}
              onBlur={hideTip}
            >
              <span className="app-logo" aria-hidden="true" />
            </button>
          </div>
        </div>

        {tip && (tip.source === "home" || spacesOpen) && (
          <span
            className="app-tooltip"
            role="tooltip"
            style={{
              top: tip.y,
              left: tip.x,
              transform: tip.flip ? "translate(-100%, -50%)" : "translateY(-50%)",
            }}
          >
            {tip.label}
          </span>
        )}
      </div>

      <CreateSpaceDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        localMode={!signedIn}
        onCreate={(roomId) => {
          setRooms(signedIn ? rooms : listLocalSpaces());
          onClose();
          if (signedIn) router.push(`/spaces/${roomId}`);
          else router.push(roomId === LOCAL_HOME_ID ? "/" : `/?space=${roomId}`);
        }}
      />

      <Modal
        open={joinOpen}
        onClose={() => setJoinOpen(false)}
        title="Join space"
        size="sm"
        footer={
          <>
            <button onClick={() => setJoinOpen(false)} className="btn btn-ghost btn-sm">Cancel</button>
            <button onClick={handleJoin} disabled={!joinCode.trim() || joining} className="btn btn-primary btn-sm">
              {joining ? "Joining..." : "Join"}
            </button>
          </>
        }
      >
        <label className="field-label" htmlFor="join-code">Space code</label>
        <input
          id="join-code"
          autoFocus
          value={joinCode}
          onChange={(e) => {
            setJoinCode(e.target.value);
            setJoinError("");
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") handleJoin();
          }}
          className="input-base w-full"
          placeholder="Enter a room code"
        />
        {joinError && <p className="text-small text-danger mt-2">{joinError}</p>}
      </Modal>
    </>
  );
}