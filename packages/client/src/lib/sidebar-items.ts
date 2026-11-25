import type { SidebarItem, SidebarItems, SidebarPlace, SidebarSection } from "../api/types";

/** The tools at the top of the sidebar, in their order (mirrors `SIDEBAR_ITEMS`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_ITEMS: readonly SidebarItem[] = [
  "waiting",
  "proposals",
  "threads",
  "issues",
  "wiki",
  "drive",
  "routines",
  "calendar",
  "team",
  "skills",
  "dashboards",
  "code",
  "taskManager",
  "whatsapp",
];

/** Where each tool goes for someone who never moved it. */
export const SIDEBAR_DEFAULTS: Record<SidebarItem, SidebarPlace> = {
  // The inbox is always in sight: the one place for what waits on the person and what is new.
  waiting: "always",
  // Proposals waiting on the person are in the inbox, one by one: the page of all of them is in More.
  proposals: "more",
  threads: "always",
  issues: "always",
  wiki: "more",
  drive: "always",
  routines: "more",
  calendar: "more",
  team: "always",
  skills: "more",
  dashboards: "more",
  taskManager: "more",
  // Code sessions (ADR 0215): in More, and only where it has anything (`offersCode`).
  code: "more",
  // The WhatsApp tab (ADR 0243): in sight, and only where a number is connected (`offeredTools`).
  whatsapp: "always",
};

/**
 * The same in a personal workspace (ADR 0159): the sidebar is the person's conversations, so every tool starts in More
 * and only what waits on the person comes into sight, while something does. Only what is in sight changes: every tool is still one
 * click away, and a choice the person made still wins.
 */
export const PERSONAL_SIDEBAR_DEFAULTS: Record<SidebarItem, SidebarPlace> = {
  // The inbox is always in sight: the one place for what waits on the person and what is new.
  waiting: "always",
  // Proposals waiting on the person are in the inbox, one by one: the page of all of them is in More.
  proposals: "more",
  threads: "more",
  issues: "more",
  wiki: "more",
  drive: "more",
  routines: "more",
  calendar: "more",
  team: "more",
  skills: "more",
  dashboards: "more",
  taskManager: "more",
  // Code sessions (ADR 0215): in More, and only where it has anything (`offersCode`).
  code: "more",
  // The WhatsApp tab (ADR 0243): in sight, and only where a number is connected (`offeredTools`).
  whatsapp: "more",
};

/** Where each tool goes by default in a workspace of this mode (`personal`: ADR 0159). */
export const sidebarDefaults = (personal = false) => (personal ? PERSONAL_SIDEBAR_DEFAULTS : SIDEBAR_DEFAULTS);

/**
 * The tools' default order in a personal workspace (mirrors `PERSONAL_SIDEBAR_ITEMS`, packages/engine/src/
 * sidebar-items.ts): what waits for the person first, as in a team's, then Routines and Drive, the ones they use most.
 */
export const PERSONAL_SIDEBAR_ITEMS: readonly SidebarItem[] = [
  "waiting",
  "proposals",
  "routines",
  "drive",
  "calendar",
  "issues",
  "threads",
  "team",
  "skills",
  "wiki",
  "dashboards",
  "code",
  "taskManager",
  "whatsapp",
];

/** The tools' default order in a workspace of this mode: the list's and More's. */
export const sidebarItemOrder = (personal = false) => (personal ? PERSONAL_SIDEBAR_ITEMS : SIDEBAR_ITEMS);

/**
 * Whether the apps offer Code (ADR 0215 §12): where it has anything for the person (`OrgOverview.code`: an agent that
 * programs on a computer, or an open session of theirs), or where they put it in the sidebar's list themselves.
 */
export const offersCode = (code: boolean | undefined, saved?: SidebarItems) =>
  code === true || saved?.code === "always";

/**
 * `order` without the tools this workspace doesn't offer the person: Code (`offersCode`), and WhatsApp where no number
 * is connected through the server's Meta app (ADR 0243).
 */
export const offeredTools = (
  order: readonly SidebarItem[],
  offers: { code?: boolean; whatsapp?: boolean } | undefined,
  saved?: SidebarItems,
) =>
  order.filter(
    (id) => (id !== "code" || offersCode(offers?.code, saved)) && (id !== "whatsapp" || offers?.whatsapp === true),
  );

/** The tools with a count in the sidebar: only these can wait in More until there is something (`auto`). */
export const SIDEBAR_COUNTED: readonly SidebarItem[] = ["waiting", "threads"];

/** The sidebar's sections in their default order (mirrors `SIDEBAR_SECTIONS`, packages/engine/src/sidebar-items.ts). */
export const SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "channels", "agents", "people"];
/** The same in a personal workspace (ADR 0159): the agents before the group conversations. */
export const PERSONAL_SIDEBAR_SECTIONS: readonly SidebarSection[] = ["tools", "agents", "channels", "people"];

/** The sections' default order in a workspace of this mode. */
export const sidebarSections = (personal = false) => (personal ? PERSONAL_SIDEBAR_SECTIONS : SIDEBAR_SECTIONS);

/** `order` with `section` (a section or a tool) moved one place up (-1) or down (+1); the same order at an end. */
export function moveSection<T extends string>(order: readonly T[], section: T, by: -1 | 1): T[] {
  const next = [...order];
  const i = next.indexOf(section);
  const j = i + by;
  if (i < 0 || j < 0 || j >= next.length) return next;
  [next[i], next[j]] = [next[j] as T, section];
  return next;
}

/**
 * The saved order as this build can show it: only the tools it knows, then any the order lacks (in the mode's default
 * order). A tab left open across a deploy reads a newer server's tools, and a tool it has no page for would break the
 * sidebar.
 */
export const knownToolOrder = (saved: readonly SidebarItem[], personal = false): SidebarItem[] => [
  ...new Set([...saved.filter((id) => SIDEBAR_ITEMS.includes(id)), ...sidebarItemOrder(personal)]),
];

export const sameOrder = (a: readonly string[], b: readonly string[]) => a.join() === b.join();

/** `order` with `item` put just before or after `target`; the same order when either isn't in it or they're one. */
export function placeTool(
  order: readonly SidebarItem[],
  item: SidebarItem,
  target: SidebarItem,
  where: "before" | "after",
): SidebarItem[] {
  if (item === target || !order.includes(item) || !order.includes(target)) return [...order];
  const rest = order.filter((x) => x !== item);
  rest.splice(rest.indexOf(target) + (where === "after" ? 1 : 0), 0, item);
  return rest;
}

/**
 * `item` one place up (-1) or down (+1) among the tools `shown` in the list: past its neighbour there, whatever sits
 * in More between them. The same order at an end.
 */
export function moveShownTool(
  order: readonly SidebarItem[],
  shown: readonly SidebarItem[],
  item: SidebarItem,
  by: -1 | 1,
): SidebarItem[] {
  const target = shown[shown.indexOf(item) + by];
  return target ? placeTool(order, item, target, by < 0 ? "before" : "after") : [...order];
}

/** Where a tool shows: the person's choice, else the default of the workspace's mode. */
export const sidebarPlace = (items: SidebarItems | undefined, item: SidebarItem, personal = false): SidebarPlace =>
  items?.[item] ?? sidebarDefaults(personal)[item];

/** In the list, else in More: `always`, or `auto` while its count is above zero. */
export const inSidebarList = (place: SidebarPlace, count: number) =>
  place === "always" || (place === "auto" && count > 0);

/**
 * The choices with one tool moved. One put back on its default (the mode's) is dropped, so `{}` is the default, and a
 * workspace that changes mode shows its new defaults for every tool the person never moved.
 */
export function withSidebarPlace(
  items: SidebarItems | undefined,
  item: SidebarItem,
  place: SidebarPlace,
  personal = false,
): SidebarItems {
  const next = { ...items };
  if (place === sidebarDefaults(personal)[item]) delete next[item];
  else next[item] = place;
  return next;
}
