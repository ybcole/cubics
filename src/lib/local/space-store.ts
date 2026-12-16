import type { Space, Widget } from "@/types";

/** Device-local identity used only for local browser partitions and vault
 * scopes. It is never sent to the cloud or used as a Clerk identity. */
export const LOCAL_USER_ID = "local";
export const LOCAL_HOME_ID = "local-home";

const SPACES_KEY = "cubics:local:spaces:v1";
const widgetsKey = (roomId: string) => `cubics:local:widgets:v1:${roomId}`;

function now() {
  return new Date().toISOString();
}

function browserStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function emptyHome(): Space {
  return {
    id: LOCAL_HOME_ID,
    name: "Home",
    description: "Local Home canvas",
    avatar: null,
    isPublic: false,
    ownerId: LOCAL_USER_ID,
    memberCount: 1,
    widgetCount: 0,
    createdAt: now(),
    updatedAt: now(),
  };
}

function safeParse<T>(value: string | null, fallback: T): T {
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed as T;
  } catch {
    return fallback;
  }
}

function writeSpaces(spaces: Space[]) {
  browserStorage()?.setItem(SPACES_KEY, JSON.stringify(spaces));
}

export function ensureLocalHome(): Space {
  const storage = browserStorage();
  if (!storage) return emptyHome();
  const spaces = safeParse<Space[]>(storage.getItem(SPACES_KEY), []);
  const existing = spaces.find(space => space.id === LOCAL_HOME_ID);
  if (existing) return existing;
  const home = emptyHome();
  writeSpaces([home, ...spaces]);
  return home;
}

export function listLocalSpaces(): Space[] {
  if (!browserStorage()) return [emptyHome()];
  ensureLocalHome();
  return safeParse<Space[]>(browserStorage()!.getItem(SPACES_KEY), []);
}

export function getLocalSpace(roomId: string): Space | null {
  return listLocalSpaces().find(space => space.id === roomId) ?? null;
}

export function readLocalWidgets(roomId: string): Widget[] {
  const storage = browserStorage();
  return storage ? safeParse<Widget[]>(storage.getItem(widgetsKey(roomId)), []) : [];
}

export function writeLocalWidgets(roomId: string, widgets: Widget[]) {
  browserStorage()?.setItem(widgetsKey(roomId), JSON.stringify(widgets));
}

export function updateLocalSpace(roomId: string, patch: Partial<Pick<Space, "name" | "avatar" | "description">>): Space | null {
  const spaces = listLocalSpaces();
  const index = spaces.findIndex(space => space.id === roomId);
  if (index < 0) return null;
  spaces[index] = { ...spaces[index], ...patch, updatedAt: now() };
  writeSpaces(spaces);
  return spaces[index];
}

export function createLocalSpace(name: string): Space {
  const space: Space = {
    id: `local-${crypto.randomUUID()}`,
    name: name.trim() || "Untitled space",
    description: "Local space",
    avatar: null,
    isPublic: false,
    ownerId: LOCAL_USER_ID,
    memberCount: 1,
    widgetCount: 0,
    createdAt: now(),
    updatedAt: now(),
  };
  writeSpaces([...listLocalSpaces(), space]);
  return space;
}

export function deleteLocalSpace(roomId: string) {
  if (roomId === LOCAL_HOME_ID) return false;
  writeSpaces(listLocalSpaces().filter(space => space.id !== roomId));
  browserStorage()?.removeItem(widgetsKey(roomId));
  return true;
}

export function createLocalWidget(roomId: string, input: {
  title: string;
  url: string;
  type: Widget["type"];
  x: number;
  y: number;
  w: number;
  h: number;
  createdBy: string;
}): Widget {
  const widget: Widget = {
    id: `local-${crypto.randomUUID()}`,
    roomId,
    title: input.title,
    url: input.url,
    type: input.type,
    x: input.x,
    y: input.y,
    w: input.w,
    h: input.h,
    createdBy: input.createdBy,
    createdAt: now(),
    updatedAt: now(),
  };
  writeLocalWidgets(roomId, [...readLocalWidgets(roomId), widget]);
  return widget;
}

export function patchLocalWidgets(roomId: string, patches: Array<Partial<Widget> & { id: string }>) {
  const widgets = readLocalWidgets(roomId);
  const byId = new Map(patches.map(patch => [patch.id, patch]));
  const next = widgets.map(widget => {
    const patch = byId.get(widget.id);
    return patch ? { ...widget, ...patch, updatedAt: now() } : widget;
  });
  writeLocalWidgets(roomId, next);
  return next;
}

export function deleteLocalWidget(roomId: string, widgetId: string) {
  writeLocalWidgets(roomId, readLocalWidgets(roomId).filter(widget => widget.id !== widgetId));
}