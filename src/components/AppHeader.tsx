"use client";

import { useEffect, useRef, useState, type ChangeEvent } from "react";
import { useRouter } from "next/navigation";
import { useClerk, useSession, useSessionList, useUser } from "@clerk/nextjs";
import { LayoutGrid, LogIn, LogOut, Pencil, Plus, Settings2, Trash2, UserRound, Users } from "lucide-react";
import type { Space } from "@/types";
import { LOCAL_HOME_ID, LOCAL_USER_ID, deleteLocalSpace, listLocalSpaces, updateLocalSpace } from "@/lib/local/space-store";
import { CreateSpaceDialog } from "@/components/CreateSpaceDialog";
import { Modal } from "@/components/ui/Modal";
import { SettingsModal } from "@/components/SettingsModal";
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
  onSpaceChange?: (id: string, patch: { name?: string; avatar?: string | null }) => void;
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
  onSpaceChange,
}: AppHeaderProps) {
  const router = useRouter();
  const { user } = useUser();
  const clerk = useClerk();
  const { session } = useSession();
  const { sessions, setActive } = useSessionList();
  const signedIn = !!user;
  const [spacesOpen, setSpacesOpen] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsSection, setSettingsSection] = useState<"ai" | undefined>(undefined);

  useEffect(() => {
    const onOpenSettings = (event: Event) => {
      const section = (event as CustomEvent<{ section?: string }>).detail?.section;
      setSettingsSection(section === "ai" ? "ai" : undefined);
      setSettingsOpen(true);
    };
    window.addEventListener("cubics:open-settings", onOpenSettings);
    return () => window.removeEventListener("cubics:open-settings", onOpenSettings);
  }, []);
  const [tip, setTip] = useState<{ label: string; x: number; y: number; flip: boolean } | null>(null);
  const [rooms, setRooms] = useState<Space[]>([]);
  const [spacesExpired, setSpacesExpired] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [joinOpen, setJoinOpen] = useState(false);
  const [joinCode, setJoinCode] = useState("");
  const [joinError, setJoinError] = useState("");
  const [joining, setJoining] = useState(false);
  const hudRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const accountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Space context menu (right-click a space icon) + its dialogs.
  const [spaceMenu, setSpaceMenu] = useState<{ space: Space; x: number; y: number } | null>(null);
  const [spaceDialog, setSpaceDialog] = useState<{ kind: "rename" | "settings" | "members" | "leave" | "delete"; space: Space } | null>(null);
  const [dialogName, setDialogName] = useState("");
  const [dialogAvatar, setDialogAvatar] = useState<string | null>(null);
  const [dialogBusy, setDialogBusy] = useState(false);
  const [dialogError, setDialogError] = useState("");
  const [members, setMembers] = useState<Array<{ userId: string; name: string; avatar: string | null; role: string; isOwner: boolean }>>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement>(null);

  // Load spaces only once the HUD is summoned, so the canvas never waits on it.
  // Signed-in: the account's cloud spaces. Signed-out: device-local spaces.
  useEffect(() => {
    if (!open) return;
    if (!signedIn) {
      setRooms(listLocalSpaces());
      return;
    }
    let cancelled = false;
    setSpacesExpired(false);
    fetch("/api/spaces")
      .then((res) => {
        if (res.status === 401) {
          if (!cancelled) setSpacesExpired(true);
          return [];
        }
        return res.ok ? res.json() : [];
      })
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
      setAccountOpen(false);
      setSpaceMenu(null);
      setSpaceDialog(null);
      setTip(null);
      if (hudRef.current?.contains(document.activeElement)) {
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
    }
  }, [open]);

  useEffect(() => () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    if (accountTimer.current) clearTimeout(accountTimer.current);
  }, []);

  // Clicking the canvas (outside the HUD) dismisses it. Never while a modal is open.
  useEffect(() => {
    if (!open || createOpen || joinOpen || settingsOpen || spaceDialog) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Element | null;
      if (hudRef.current?.contains(target as Node)) return;
      // Canvas pan/zoom keeps the HUD available. Only interacting with a tab
      // (moving, resizing, clicking its chrome or page) dismisses it.
      if (target?.closest?.(".react-rnd, [data-widget-id], .widget-card, .widget-drag-handle")) onClose();
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open, createOpen, joinOpen, settingsOpen, spaceDialog, onClose]);

  // Dismiss the hover menus / context menu on an outside click or Escape.
  useEffect(() => {
    if (!spacesOpen && !accountOpen && !spaceMenu) return;
    const closeMenus = () => {
      setSpacesOpen(false);
      setAccountOpen(false);
      setSpaceMenu(null);
    };
    const onDown = (e: PointerEvent) => {
      if (!hudRef.current?.contains(e.target as Node)) closeMenus();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeMenus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [spacesOpen, accountOpen, spaceMenu]);

  const spaces = rooms
    .filter((room) => room.id !== LOCAL_HOME_ID)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));

const showTip = (e: { currentTarget: HTMLElement }, label: string, flip: boolean) => {
    const r = e.currentTarget.getBoundingClientRect();
    setTip({ label, x: flip ? r.left - 8 : r.right + 8, y: r.top + r.height / 2, flip });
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
  const openAccountHover = () => {
    if (accountTimer.current) clearTimeout(accountTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    setSpacesOpen(false);
    setAccountOpen(true);
  };
  const closeAccountHover = () => {
    if (accountTimer.current) clearTimeout(accountTimer.current);
    accountTimer.current = setTimeout(() => setAccountOpen(false), 150);
  };

  const otherSessions = (sessions || []).filter((s) => s.id !== session?.id);
  const switchAccount = async () => {
    setAccountOpen(false);
    onClose();
    const next = otherSessions[0];
    if (next && setActive) {
      await setActive({ session: next.id });
      router.refresh();
      return;
    }
    // No second session to switch to: end the current one first, otherwise
    // Clerk sees an active session and silently completes sign-in instead of
    // showing the sign-in form / Google chooser.
    await clerk.signOut({ redirectUrl: "/sign-in" });
  };

  const logOut = async () => {
    setAccountOpen(false);
    onClose();
    await clerk.signOut();
    router.push("/");
  };

  const goHome = () => {
    setSpacesOpen(false);
    setAccountOpen(false);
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

  const isSpaceOwner = (space: Space) =>
    signedIn ? !!user?.id && space.ownerId === user.id : space.ownerId === LOCAL_USER_ID;

  const loadMembers = async (spaceId: string) => {
    setMembersLoading(true);
    setMembers([]);
    try {
      const res = await fetch(`/api/spaces/${spaceId}/members`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) setMembers(data);
      }
    } catch {
      /* shown as an empty list */
    } finally {
      setMembersLoading(false);
    }
  };

  const openSpaceDialog = (kind: "rename" | "settings" | "members" | "leave" | "delete", space: Space) => {
    setSpaceMenu(null);
    setSpacesOpen(false);
    setDialogError("");
    setDialogName(space.name);
    setDialogAvatar(space.avatar ?? null);
    setSpaceDialog({ kind, space });
    if (kind === "members") void loadMembers(space.id);
  };

  const handleAvatarFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setDialogAvatar(typeof reader.result === "string" ? reader.result : null);
    reader.readAsDataURL(file);
    event.target.value = "";
  };

  const saveSpace = async () => {
    if (!spaceDialog || dialogBusy) return;
    const name = dialogName.trim();
    if (!name) {
      setDialogError("Space name is required");
      return;
    }
    setDialogBusy(true);
    setDialogError("");
    const { space, kind } = spaceDialog;
    try {
      if (!signedIn) {
        updateLocalSpace(space.id, { name, ...(kind === "settings" ? { avatar: dialogAvatar } : {}) });
      } else {
        const res = await fetch(`/api/spaces/${space.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(kind === "settings" ? { name, avatar: dialogAvatar } : { name }),
        });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Could not save space");
        }
      }
      setRooms((prev) => prev.map((r) => (r.id === space.id ? { ...r, name, avatar: dialogAvatar } : r)));
      onSpaceChange?.(space.id, { name, avatar: dialogAvatar });
      setSpaceDialog(null);
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "Could not save space");
    } finally {
      setDialogBusy(false);
    }
  };

  const leaveSpace = async () => {
    if (!spaceDialog || dialogBusy) return;
    setDialogBusy(true);
    setDialogError("");
    const { space } = spaceDialog;
    try {
      const res = await fetch(`/api/spaces/${space.id}/members`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Could not leave space");
      }
      setSpaceDialog(null);
      setRooms((prev) => prev.filter((r) => r.id !== space.id));
      if (space.id === currentRoomId) {
        onClose();
        router.push("/");
      }
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "Could not leave space");
    } finally {
      setDialogBusy(false);
    }
  };

  const deleteSpace = async () => {
    if (!spaceDialog || dialogBusy) return;
    setDialogBusy(true);
    setDialogError("");
    const { space } = spaceDialog;
    try {
      if (!signedIn) {
        deleteLocalSpace(space.id);
      } else {
        const res = await fetch(`/api/spaces/${space.id}`, { method: "DELETE" });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.error || "Could not delete space");
        }
      }
      setSpaceDialog(null);
      setRooms((prev) => prev.filter((r) => r.id !== space.id));
      if (space.id === currentRoomId) {
        onClose();
        router.push("/");
      }
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "Could not delete space");
    } finally {
      setDialogBusy(false);
    }
  };

  const removeMember = async (member: { userId: string; name: string }) => {
    if (!spaceDialog) return;
    setDialogError("");
    try {
      const res = await fetch(`/api/spaces/${spaceDialog.space.id}/members`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: member.userId }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || "Could not remove member");
      }
      await loadMembers(spaceDialog.space.id);
    } catch (error) {
      setDialogError(error instanceof Error ? error.message : "Could not remove member");
    }
  };

  const menuSpace = spaceMenu?.space ?? null;
  const menuOwner = menuSpace ? isSpaceOwner(menuSpace) : false;

  return (
    <>
      <div
        ref={hudRef}
        className={`app-hud-shell absolute inset-x-0 top-0 z-40 pointer-events-none${open ? " is-open" : ""}`}
        aria-hidden={!open}
      >
        <div className="flex items-start gap-4 px-6 pt-4">
          {/* Top-left: the current space. Hovering lists all spaces. */}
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
                {(!signedIn || spacesExpired) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => { setSpacesOpen(false); router.push("/sign-in"); }}
                    className="hud-icon relative"
                    aria-label={spacesExpired ? "Session expired — sign in again" : "Sign in to see your spaces"}
                    onMouseEnter={(e) => showTip(e, spacesExpired ? "Session expired — sign in again" : "Sign in to see spaces", false)}
                    onMouseLeave={hideTip}
                    onFocus={(e) => showTip(e, spacesExpired ? "Session expired — sign in again" : "Sign in to see spaces", false)}
                    onBlur={hideTip}
                  >
                    <LogIn className="w-5 h-5" aria-hidden="true" />
                  </button>
                )}
                {spaces.map((space) => (
                  <button
                    key={space.id}
                    type="button"
                    role="menuitem"
                    onClick={() => openSpace(space)}
                    className={`hud-icon relative ${space.id === currentRoomId ? "is-active" : ""}`}
                    aria-label={space.name}
                    onMouseEnter={(e) => showTip(e, space.name, false)}
                    onMouseLeave={hideTip}
                    onFocus={(e) => showTip(e, space.name, false)}
                    onBlur={hideTip}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setTip(null);
                      setSpaceMenu({ space, x: e.clientX, y: e.clientY });
                    }}
                  >
                    <SpaceTile id={space.id} name={space.name} avatar={space.avatar} />
                  </button>
                ))}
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

          {/* Top-right: Cubics logo. Hovering opens the account menu; click goes Home. */}
          <div
            className="relative flex items-center shrink-0 pointer-events-auto"
            onMouseEnter={openAccountHover}
            onMouseLeave={closeAccountHover}
          >
            <button
              type="button"
              onClick={goHome}
              className="hud-logo-btn"
              aria-label="Home"
              aria-current={isHome ? "page" : undefined}
              aria-haspopup="menu"
              aria-expanded={accountOpen}
            >
              <span className="app-logo" aria-hidden="true" />
            </button>
            {accountOpen && (
              <div
                role="menu"
                className="menu absolute right-0 top-full z-50 mt-2 w-60 p-1"
                onMouseEnter={openAccountHover}
                onMouseLeave={closeAccountHover}
              >
                {signedIn ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setAccountOpen(false); setSettingsOpen(true); }}
                      className="menu-item rounded-sm"
                    >
                      {user.imageUrl ? (
                        <img src={user.imageUrl} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
                      ) : (
                        <UserRound className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
                      )}
                      <span className="min-w-0 flex-1 truncate text-fg">
                        {user.fullName || user.username || "Account"}
                      </span>
                    </button>
                    <div role="separator" className="my-1 h-px bg-line" />
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => { setAccountOpen(false); onClose(); router.push("/sign-in"); }}
                      className="menu-item rounded-sm"
                    >
                      <UserRound className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
                      Sign in
                    </button>
                    <div role="separator" className="my-1 h-px bg-line" />
                  </>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setAccountOpen(false); setCreateOpen(true); }}
                  className="menu-item rounded-sm"
                >
                  <Plus className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
                  New space
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => { setAccountOpen(false); openJoin(); }}
                  className="menu-item rounded-sm"
                >
                  <LogIn className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
                  Join space
                </button>
                {signedIn && (
                  <>
                    <div role="separator" className="my-1 h-px bg-line" />
                    <button type="button" role="menuitem" onClick={switchAccount} className="menu-item rounded-sm">
                      <Users className="h-4 w-4 shrink-0 text-fg-muted" aria-hidden="true" />
                      Switch account
                    </button>
                    <button type="button" role="menuitem" onClick={logOut} className="menu-item menu-item-danger rounded-sm">
                      <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Log out
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>

        {tip && spacesOpen && (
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

        {spaceMenu && menuSpace && (
          <div
            role="menu"
            aria-label={`${menuSpace.name} actions`}
            className="menu pointer-events-auto fixed z-50 w-44 p-1"
            style={{
              left: Math.min(spaceMenu.x, window.innerWidth - 184),
              top: Math.min(spaceMenu.y, window.innerHeight - 204),
            }}
            onContextMenu={(e) => e.preventDefault()}
          >
            <button
              type="button"
              role="menuitem"
              disabled={!menuOwner}
              onClick={() => openSpaceDialog("rename", menuSpace)}
              className="menu-item rounded-sm"
            >
              <Pencil className="h-4 w-4 shrink-0" aria-hidden="true" />
              Rename
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!signedIn}
              onClick={() => openSpaceDialog("members", menuSpace)}
              className="menu-item rounded-sm"
            >
              <Users className="h-4 w-4 shrink-0" aria-hidden="true" />
              Members
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!menuOwner}
              onClick={() => openSpaceDialog("settings", menuSpace)}
              className="menu-item rounded-sm"
            >
              <Settings2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              Settings
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!signedIn || menuOwner}
              onClick={() => openSpaceDialog("leave", menuSpace)}
              className="menu-item rounded-sm"
            >
              <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
              Leave
            </button>
            <button
              type="button"
              role="menuitem"
              disabled={!menuOwner}
              onClick={() => openSpaceDialog("delete", menuSpace)}
              className="menu-item menu-item-danger rounded-sm"
            >
              <Trash2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              Delete
            </button>
          </div>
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

      {spaceDialog?.kind === "rename" && (
        <Modal
          open
          onClose={() => setSpaceDialog(null)}
          title="Rename space"
          size="sm"
          footer={
            <>
              <button onClick={() => setSpaceDialog(null)} className="btn btn-ghost btn-sm">Cancel</button>
              <button onClick={saveSpace} disabled={!dialogName.trim() || dialogBusy} className="btn btn-primary btn-sm">
                {dialogBusy ? "Saving…" : "Save"}
              </button>
            </>
          }
        >
          <label className="field-label" htmlFor="space-rename">Space name</label>
          <input
            id="space-rename"
            autoFocus
            value={dialogName}
            onChange={(e) => { setDialogName(e.target.value); setDialogError(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void saveSpace(); } }}
            className="input-base w-full"
          />
          {dialogError && <p className="text-small text-danger mt-2">{dialogError}</p>}
        </Modal>
      )}

      {spaceDialog?.kind === "settings" && (
        <Modal
          open
          onClose={() => setSpaceDialog(null)}
          title="Space settings"
          size="sm"
          footer={
            <>
              <button onClick={() => setSpaceDialog(null)} className="btn btn-ghost btn-sm">Cancel</button>
              <button onClick={saveSpace} disabled={!dialogName.trim() || dialogBusy} className="btn btn-primary btn-sm">
                {dialogBusy ? "Saving…" : "Save"}
              </button>
            </>
          }
        >
          <div className="mb-4 flex items-center gap-3">
            {dialogAvatar ? (
              <img src={dialogAvatar} alt="" className="h-12 w-12 rounded-md object-cover ring-1 ring-line" />
            ) : (
              <SpaceTile id={spaceDialog.space.id} name={dialogName || "Space"} />
            )}
            <button type="button" onClick={() => avatarInputRef.current?.click()} className="btn btn-secondary btn-sm">
              Change icon
            </button>
            <input ref={avatarInputRef} type="file" accept="image/*" className="hidden" onChange={handleAvatarFile} />
          </div>
          <label className="field-label" htmlFor="space-settings-name">Space name</label>
          <input
            id="space-settings-name"
            autoFocus
            value={dialogName}
            onChange={(e) => { setDialogName(e.target.value); setDialogError(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void saveSpace(); } }}
            className="input-base w-full"
          />
          {dialogError && <p className="text-small text-danger mt-2">{dialogError}</p>}
        </Modal>
      )}

      {spaceDialog?.kind === "members" && (
        <Modal
          open
          onClose={() => setSpaceDialog(null)}
          title={`Members · ${spaceDialog.space.name}`}
          size="md"
          footer={<button onClick={() => setSpaceDialog(null)} className="btn btn-ghost btn-sm">Close</button>}
        >
          {membersLoading ? (
            <p className="text-small text-fg-muted">Loading members…</p>
          ) : (
            <div className="flex flex-col divide-y divide-line">
              {members.map((member) => (
                <div key={member.userId} className="flex items-center gap-3 py-2">
                  {member.avatar ? (
                    <img src={member.avatar} alt="" className="h-8 w-8 shrink-0 rounded-full object-cover" />
                  ) : (
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-surface text-caption text-fg-muted">
                      {(member.name || "M").charAt(0).toUpperCase()}
                    </span>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-small text-fg">
                      {member.name}{member.userId === user?.id ? " (you)" : ""}
                    </p>
                    <p className="text-caption text-fg-muted">
                      {member.isOwner ? "Owner" : member.role === "ADMIN" ? "Admin" : "Member"}
                    </p>
                  </div>
                  {isSpaceOwner(spaceDialog.space) && !member.isOwner && member.userId !== user?.id && (
                    <button type="button" onClick={() => removeMember(member)} className="btn btn-danger btn-sm">
                      Remove
                    </button>
                  )}
                </div>
              ))}
              {members.length === 0 && <p className="py-2 text-small text-fg-muted">No members yet.</p>}
            </div>
          )}
          {dialogError && <p className="text-small text-danger mt-2">{dialogError}</p>}
        </Modal>
      )}

      {spaceDialog?.kind === "leave" && (
        <Modal
          open
          onClose={() => setSpaceDialog(null)}
          title="Leave space"
          size="sm"
          footer={
            <>
              <button onClick={() => setSpaceDialog(null)} className="btn btn-ghost btn-sm">Cancel</button>
              <button onClick={leaveSpace} disabled={dialogBusy} className="btn btn-danger btn-sm">
                {dialogBusy ? "Leaving…" : "Leave"}
              </button>
            </>
          }
        >
          <p className="text-body text-fg">
            Leave <strong>{spaceDialog.space.name}</strong>? You can rejoin with its space code.
          </p>
          {dialogError && <p className="text-small text-danger mt-2">{dialogError}</p>}
        </Modal>
      )}

      {spaceDialog?.kind === "delete" && (
        <Modal
          open
          onClose={() => setSpaceDialog(null)}
          title="Delete space"
          size="sm"
          footer={
            <>
              <button onClick={() => setSpaceDialog(null)} className="btn btn-ghost btn-sm">Cancel</button>
              <button onClick={deleteSpace} disabled={dialogBusy} className="btn btn-danger btn-sm">
                {dialogBusy ? "Deleting…" : "Delete"}
              </button>
            </>
          }
        >
          <p className="text-body text-fg">
            Permanently delete <strong>{spaceDialog.space.name}</strong> and all its tabs? This cannot be undone.
          </p>
          {dialogError && <p className="text-small text-danger mt-2">{dialogError}</p>}
        </Modal>
      )}

      {signedIn && (
        <SettingsModal
          open={settingsOpen}
          initialSection={settingsSection}
          onClose={() => { setSettingsOpen(false); setSettingsSection(undefined); }}
        />
      )}
    </>
  );
}