import type {
  Agent,
  AgentGroup,
  AgentSort,
  ApiClient,
  Availability,
  Channel,
  Member,
  SidebarSection as SectionKey,
  SidebarItem,
} from "@agenteschat/client";
import {
  agentStateIn,
  agentWorkingIn,
  MISSIONS_WAITING_COUNT,
  runningAgents,
  useAgentGroups,
  useAgentStatuses,
  useAiAccounts,
  useArchivedChannels,
  useAuthConfig,
  useChannels,
  useConnections,
  useDms,
  useMachineOutages,
  useMissionList,
  useNotificationCount,
  useOverview,
  usePlaceChannel,
  usePrefetchMessages,
  usePrefetchRecent,
  useSidebarItems,
  useSkills,
  useTasksUnread,
  useUnreadThreads,
} from "@agenteschat/client";
import { agentSections, groupOf } from "@agenteschat/client/lib/agent-groups";
import { ownsAgentAs } from "@agenteschat/client/lib/agent-owner";
import { WORK_TICK_MS, workLine } from "@agenteschat/client/lib/agent-work";
import {
  audienceChip,
  audienceNames,
  audienceNotice,
  canTalk,
  hiddenAgentIds,
  listsAllAgents,
  managesAgent,
  opensDm,
} from "@agenteschat/client/lib/audience";
import { workspaceNotes } from "@agenteschat/client/lib/deletion";
import { ErrorBoundary } from "@agenteschat/client/lib/error-boundary";
import { errorText } from "@agenteschat/client/lib/errors";
import { formatTime, upperFirst } from "@agenteschat/client/lib/format";
import { waitingAgents } from "@agenteschat/client/lib/outages";
import { can, makesAgents, managesChannel } from "@agenteschat/client/lib/permissions";
import {
  AVAILABILITIES,
  agentFaceWord,
  isOutOfOffice,
  presenceOfAvailability,
  statusEndNote,
} from "@agenteschat/client/lib/presence";
import { recentDms } from "@agenteschat/client/lib/recent";
import { isRightHand, rightHandSeenKey } from "@agenteschat/client/lib/right-hand";
import { SERVER_PLACE_ICON } from "@agenteschat/client/lib/server";
import { inSidebarList, offeredTools, sidebarItemOrder, sidebarPlace } from "@agenteschat/client/lib/sidebar-items";
import { AGENT_SORTS, sortAgents, splitPinned } from "@agenteschat/client/lib/sidebar-view";
import { badgeCount, looksUnread } from "@agenteschat/client/lib/unread";
import { isPersonal, modeKey } from "@agenteschat/client/lib/workspace-mode";
import {
  type AgentColor,
  Avatar,
  agentGradient,
  Button,
  CountBadge,
  CountChip,
  cx,
  Icon,
  type IconName,
  Kbd,
  Menu,
  MenuCheckboxItem,
  MenuFace,
  MenuHeading,
  MenuItem,
  MenuOverlay,
  MenuOverlayGroup,
  MenuOverlayItem,
  MenuOverlaySeparator,
  MenuRadioGroup,
  MenuSeparator,
  MenuSub,
  modKey,
  OPEN_LAYER,
  PixelSpinner,
  Popover,
  PresenceBadge,
  ProviderLogo,
  RoleMark,
  Skeleton,
  SkeletonGroup,
  selectionSkyUrl,
} from "@agenteschat/ui";
import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate, useRouterState } from "@tanstack/react-router";
import type { TFunction } from "i18next";
import {
  type CSSProperties,
  type DragEvent,
  Fragment,
  type HTMLAttributes,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useApi } from "@/api/context";
import { useNewAgent } from "@/components/new-agent/new-agent-context";
import { useDirectory } from "@/hooks/useDirectory";
import { useEverTrue } from "@/hooks/useEverTrue";
import { useInboxWaiting } from "@/hooks/useInboxWaiting";
import { agentLine, availabilityOf, personLine, useAgentPresence, usePersonPresence } from "@/hooks/usePresence";
import { useServerPlace } from "@/hooks/useServerPlace";
import { useSidebarPins } from "@/hooks/useSidebarPins";
import { useSignOut } from "@/hooks/useSignOut";
import { useUnreadTitle } from "@/hooks/useUnreadTitle";
import { useWorkspaceGroups } from "@/hooks/useWorkspaceGroups";
import { switchAccount } from "@/lib/accounts";
import { requestAgentPanel } from "@/lib/agent-panel-ask";
import { requestChannelDetails } from "@/lib/channel-details";
import type { MenuEntry } from "@/lib/context-menu";
import { onPhoneAsk, takePhoneAsk, thisMac } from "@/lib/desktop";
import { entityMenu } from "@/lib/entity-menu";
import { lazyDialog } from "@/lib/lazy-dialog";
import { navigateAway } from "@/lib/navigate";
import { useOpenParam } from "@/lib/open-param";
import { markOpen } from "@/lib/perf";
import { ownPlanLines, planNearLimit, planWord } from "@/lib/plan-usage";
import { useScrollEdges } from "@/lib/scroll-edges";
import { rightHandSeen, STORAGE_KEYS, sessionStore, storage, storedStrings } from "@/lib/storage";
import { useToast } from "@/lib/toast";
import { offersNewWorkspace, type WorkspaceGroup } from "@/lib/workspaces";
import type { SettingsSection } from "@/pages/settings-sections";
import { useStreams } from "@/realtime/context";
import { AgentAvatar } from "./AgentAvatar";
import {
  DeleteGroupDialog,
  type GroupDialogFor,
  GroupMenu,
  GroupNameDialog,
  useAgentDrag,
  useGroupEntries,
  useMoveAgent,
} from "./AgentGroups";
import { AgentWorkLine } from "./AgentWorkLine";
import { AgoraButton } from "./Agora";
import { ArchivedChannelsDialog } from "./ArchivedChannelsDialog";
import { FeedbackMark } from "./arrival/FeedbackDialog";
import { MenuEntries } from "./DesktopMenus";
import { useAgentMenu, useChannelMenu, usePersonMenu } from "./entity-menus";
import { useInviteDialog } from "./invite/InviteDialog";
import { useNow } from "./missions/MissionBits";
import { COMPACT_QUERY, useMediaQuery, useNavDrawer } from "./NavDrawer";
import { NewChannelDialog } from "./NewChannelDialog";
import { useOrg } from "./org-context";
import { StatusLine } from "./Presence";
import { MyFace, OrgMark } from "./ProfilePhoto";
import { openPalette } from "./palette";
import { sectionName, useSectionOrder } from "./SidebarOrder";
import { SIDEBAR_TOOLS, SidebarSetupDialog, ToolList } from "./SidebarSetup";
import { AgentGlow, AgentTrail, colorOf, MenuHorizon, SidebarHorizon, WorkspaceSky } from "./Sky";
import { SetStatusDialog, useSaveStatus } from "./StatusDialog";
import { closeTabletSidebar, NEW_CHANNEL_EVENT, TABLET_QUERY, useSidebarCollapsed } from "./sidebar-state";

// The account's dialogs come when one first opens: every workspace page holds the sidebar, and these bring the profile
// and avatar editors, the look of the chat and the sign-in pages.
const ProfileDialog = lazyDialog(() => import("./AccountSettings").then((m) => m.ProfileDialog));
const EmailDialog = lazyDialog(() => import("./AccountSettings").then((m) => m.EmailDialog));
const AddPasswordDialog = lazyDialog(() => import("./AddPassword").then((m) => m.AddPasswordDialog));
const ChangeAvatarDialog = lazyDialog(() => import("./AvatarBuilder").then((m) => m.ChangeAvatarDialog));
const DeleteAccountDialog = lazyDialog(() => import("./DeleteAccount").then((m) => m.DeleteAccountDialog));
const OpenOnPhoneDialog = lazyDialog(() => import("./OpenOnPhone").then((m) => m.OpenOnPhoneDialog));

/** An agent's sky for its busy chip (`.sidebar__busy`): both themes, the CSS picks one. */
const selectionSky = (color: AgentColor) =>
  ({ "--sel-sky": selectionSkyUrl(color), "--sel-sky-dark": selectionSkyUrl(color, true) }) as CSSProperties;

/** Sidebar rows loading: an icon (or avatar) and a name bar, at the real row height. */
function SidebarSkeleton({ count, avatar, label }: { count: number; avatar?: boolean; label: string }) {
  return (
    <SkeletonGroup label={label}>
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed placeholders
        <span key={i} className="sidebar__item sidebar__item--skeleton">
          <Skeleton shape={avatar ? "square" : "block"} width={avatar ? 28 : 16} height={avatar ? 28 : 16} />
          <Skeleton width={[96, 72, 112][i % 3]} />
        </span>
      ))}
    </SkeletonGroup>
  );
}

/** In place of an agent's or a person's row that failed to draw (`ErrorBoundary`): the rest of the sidebar works. */
function UnshownRow() {
  const { t } = useTranslation();
  return (
    <span className="sidebar__item sidebar__item--unshown" title={t("shell.unshown")}>
      <Icon name="alert" />
      <span className="sidebar__item-label">{t("shell.unshown")}</span>
    </span>
  );
}
export const unshownRow = () => <UnshownRow />;

/**
 * On the icon rail every channel would be the same "#": its initials instead ("eng-backend" → "Eb",
 * "general" → "Ge"), so the rail still reads which is which.
 */
export function channelInitials(name: string) {
  const words = name
    .split(/[-_.\s]+/)
    .filter(Boolean)
    .map((w) => Array.from(w));
  const letters = (words.length > 1 ? [words[0]?.[0], words[1]?.[0]] : (words[0] ?? []).slice(0, 2)).join("");
  return letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase();
}

/**
 * The workspace sidebar. A personal workspace (ADR 0159) has the person on top (their menu, the bell and the collapse
 * beside it), Go to… as the list's first row and no foot; what sits in sight changes, never what can be reached.
 */
export function Sidebar() {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const personal = isPersonal(org);
  const dir = useDirectory(orgId);
  // No one else is a member (yet, or while the list loads): a personal workspace then lists no people and no #general.
  const alone = !dir.members.some((m) => m.userId !== me.user.id);
  const channels = useChannels(orgId);
  const overview = useOverview(orgId);
  const [creatingChannel, setCreatingChannel] = useState(false);
  // Archived channels this person may bring back: "Canais arquivados" in Canais' + while there are some.
  const archivedChannels = useArchivedChannels(orgId).data ?? [];
  const [showArchived, setShowArchived] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  const navigate = useNavigate();
  useEffect(() => {
    const open = () => setCreatingChannel(true);
    window.addEventListener(NEW_CHANNEL_EVENT, open);
    return () => window.removeEventListener(NEW_CHANNEL_EVENT, open);
  }, []);
  // The inbox's row: bold while something in it is unread (live through `notification.counts`).
  const notificationCount = useNotificationCount(orgId).data;
  const unreadNotifications = notificationCount?.unread ?? 0;
  // The inbox's count: everything that waits on me (ADR 0218).
  const waitingOnMe = useInboxWaiting(orgId);
  // Threads: how many open missions wait for me (the server counts: a decision, a review, a suggestion…).
  const missionList = useMissionList(orgId, MISSIONS_WAITING_COUNT);
  const missionsWaiting = missionList.data?.counts.waitingYou ?? 0;
  // Tarefas: bold for a reply I haven't read in a task's conversation, red for a mention of me there, as a channel.
  const { unread: unreadTasks, mentions: taskMentions } = useTasksUnread(orgId);
  // …and whether a thread I follow has a reply I haven't read: the entry lights like an unread channel.
  const unreadThreads = useUnreadThreads(orgId).data ?? 0;
  // The tools on top, each where I put it (the rest in More); one there "when there's something" while its count is.
  const sidebarItems = useSidebarItems(orgId).data;
  // An unread reply counts as "something" for a Threads set to show "when there's something": it comes into the list
  // lit, and leaves once read. Nothing waits in Agent improvements any more (ADR 0219): it has no count.
  const counts: Partial<Record<SidebarItem, number>> = {
    waiting: waitingOnMe,
    threads: missionsWaiting + unreadThreads,
  };
  // The mode's defaults and order (ADR 0159): in a personal workspace, Routines and Drive in sight, the rest in More.
  // Code only where it has anything for me (ADR 0215 §12).
  const toolOrder = offeredTools(sidebarItemOrder(personal), overview.data, sidebarItems);
  const listed = toolOrder.filter((id) => inSidebarList(sidebarPlace(sidebarItems, id, personal), counts[id] ?? 0));
  const inMore = toolOrder.filter((id) => !listed.includes(id));
  const countOf = (id: SidebarItem) =>
    id === "waiting" && waitingOnMe > 0 ? (
      <CountBadge aria-label={t("notifications.summaryWaiting", { count: waitingOnMe })}>
        {badgeCount(waitingOnMe)}
      </CountBadge>
    ) : id === "threads" && missionsWaiting > 0 ? (
      // Missões is a tab of Threads: the missions waiting for me as a neutral count.
      <CountChip
        className="sidebar__count"
        role="img"
        aria-label={t("shell.missionsWaiting", { count: missionsWaiting })}
      >
        {missionsWaiting}
      </CountChip>
    ) : id === "issues" && taskMentions > 0 ? (
      <UnreadCount count={taskMentions} mentions />
    ) : null;
  // The name is on the row: only the rail, which hides it, says it on hover.
  const railTip = (id: SidebarItem | "home") => (rail ? t(`shell.${id}`) : undefined);
  const toolRow = (id: SidebarItem) => (
    <Link
      key={id}
      to={SIDEBAR_TOOLS[id].to}
      params={{ orgId }}
      className="sidebar__item"
      title={id === "threads" && unreadThreads > 0 ? t("shell.unreadThreads", { count: unreadThreads }) : railTip(id)}
      data-unread={
        (id === "waiting" && unreadNotifications > 0) ||
        (id === "threads" && unreadThreads > 0) ||
        (id === "issues" && unreadTasks > 0)
      }
    >
      <Icon name={SIDEBAR_TOOLS[id].icon} />
      <span className="sidebar__item-label">{t(`shell.${id}`)}</span>
      {countOf(id)}
    </Link>
  );
  // Agents waiting for an offline computer: "esperando" instead of anything "working".
  const outages = useMachineOutages(orgId);
  const waitingFor = useMemo(() => waitingAgents(outages.data), [outages.data]);
  // The agents' presence and lines (ADR 0084): the one place that polls them; every face reads the same list. Their
  // work for me, workspace-wide (the addendum of 2026-11-13): who works and who waits, wherever it runs.
  const agentStatuses = useAgentStatuses(orgId).data;
  const workKey = (agentStatuses ?? [])
    .flatMap((s) => (s.work ? [`${s.agentId}:${s.work.state}`] : []))
    .sort()
    .join();
  // The tab's title: "(3) agentes.chat", what the sidebar's numbers add up to (agents it doesn't list left out).
  const hiddenAgents = useMemo(() => hiddenAgentIds(org, dir.agents), [org, dir.agents]);
  useUnreadTitle(orgId, hiddenAgents);
  const dms = useDms(orgId);
  const dmChannels = new Set((dms.data ?? []).map((d) => d.channelId));
  // Hover or focus loads the conversation before the click.
  const prefetch = usePrefetchMessages(orgId);
  // …and the unread and latest ones as soon as the workspace opens.
  usePrefetchRecent(orgId);
  // The right hand (ADR 0137): the first row of AGENTES; outside its audience, none.
  const rightHand = dir.agents.find((a) => isRightHand(a) && a.canTalk !== false);
  const dmOf = new Map((dms.data ?? []).map((d) => [d.with.id, d]));
  const rightHandDm = rightHand ? dmOf.get(rightHand.id) : undefined;
  // New agent: one dialog for every way in (ADR 0164); outside the shell (a test's page), the full form.
  const newAgentDialog = useNewAgent();
  const newAgent = () =>
    newAgentDialog ? newAgentDialog.open() : void navigate({ to: "/org/$orgId/agents/new", params: { orgId } });
  const sections = useSidebarSections(me.user.id, orgId);
  // "Fixar no topo": pinned rows sit on top of their own section, above a thin line.
  const { view, setView, pins } = useSidebarPins();
  // "Mensagens diretas": the people I talked to or just opened a DM with, latest first (an agent's row in AGENTES is its DM), pinned ones on top.
  const pinnedPeople = pins.people.flatMap((id) => {
    const m = id === me.user.id ? undefined : dir.memberById.get(id);
    return m ? [m] : [];
  });
  const directs = recentDms(dms.data ?? [], hiddenAgents).flatMap((d) => {
    const member = d.with.type === "person" ? dir.memberById.get(d.with.id) : undefined;
    return member && !pins.people.includes(member.userId) ? [{ dm: d, member }] : [];
  });
  const directsUnread = [...pinnedPeople.map((m) => dmOf.get(m.userId)), ...directs.map((x) => x.dm)].reduce(
    (n, d) => n + (d?.unread ?? 0),
    0,
  );

  // Who works now: a run this tab hears, or the agents' list (work handed off in two agents' DM too). Who waits on
  // someone or is in line: a closed group still shows them.
  const busyKey = useStreams((st) => [...runningAgents(st)].sort().join());
  const { busy, waits } = useMemo(() => {
    const work = workKey ? workKey.split(",").map((w) => w.split(":") as [string, string]) : [];
    return {
      busy: new Set([
        ...(busyKey ? busyKey.split(",") : []),
        ...work.flatMap(([id, s]) => (s === "working" ? [id] : [])),
      ]),
      waits: new Set(work.flatMap(([id, s]) => (s === "working" ? [] : [id]))),
    };
  }, [busyKey, workKey]);
  // How many of the workspace's agents are working now: the sky at the bottom rises with it.
  const working = dir.agents.filter((a) => busy.has(a.id)).length;
  // Narrow screens: the sidebar is a drawer (id, open state, close on link / swipe).
  const drawer = useNavDrawer();
  // Desktop: the person can shrink the sidebar to an icon rail (remembered). Tablets start as the rail and open over
  // the page (`float`).
  const compact = useMediaQuery(COMPACT_QUERY);
  const tablet = useMediaQuery(TABLET_QUERY);
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const rail = !compact && collapsed;
  const float = tablet && !collapsed;

  // AGENTES (ADR 0083 and its addendum): the agents that talk to me (who manages agents may list the rest), the ones in
  // no group, then each group of agents, each with my pinned ones on top and the rest in my order. A row opens its DM,
  // so "the rest" are the agents whose DM opens for me (`opensDm`): the ones I manage, never someone's private agent
  // the key doesn't reach (ADR 0085 addendum of 2026-11-17), which Team still lists.
  const manages = can(org, "manage_agents");
  const team = dir.agents.filter((a) => !isRightHand(a));
  const shownAgents = team.filter((a) => canTalk(a) || (manages && view.showAllAgents && opensDm(a)));
  const groupsQuery = useAgentGroups(orgId);
  const groups = groupsQuery.data ?? [];
  const byGroup = agentSections(shownAgents, groups, (a) => a.id);
  const ordered = (items: Agent[]) => {
    const { top, rest } = splitPinned(items, pins.agents, (a) => a.id);
    return { top, rest: sortAgents(rest, view.agentSort, me.user.id, busy) };
  };
  const loose = ordered(byGroup.ungrouped);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const quietGeneral = (c: Channel) =>
    c.name === "general" && !looksUnread(c) && !c.mentionCount && !pathname.endsWith(`/c/${c.id}`);
  // The channels the sidebar lists. A personal workspace (ADR 0159) leaves out #general while no one else is in it
  // (unless it is open or something new waits there).
  const listedChannels = (channels.data ?? []).filter(
    (c) => !dmChannels.has(c.id) && !(personal && alone && quietGeneral(c)),
  );
  const channelRows = useSidebarChannels({
    channels: listedChannels,
    groups,
    // Until the sectors load, a channel in one shows under Canais: none drags, or a drop would take it out.
    groupsReady: groupsQuery.data !== undefined,
    sections,
    sectorsOpen: shownAgents.length <= 12,
    pinned: pins.channels,
    onPrefetch: prefetch,
    onNewSector: (channelId) => setGroupDialog({ mode: "create", channelIds: [channelId] }),
  });
  // A sector shows while it holds an agent or a channel I see (ADR 0240); who arranges them keeps the empty ones, to
  // drop agents or channels in.
  const arranges = manages || can(org, "manage_channels");
  const agentGroups = byGroup.groups.filter(
    (g) =>
      g.items.length > 0 || channelRows.inSector(g.group.id).length > 0 || (arranges && g.group.agentIds.length === 0),
  );
  const groupIds = agentGroups.map((g) => `group:${g.group.id}` as SectionId);
  // A long team starts with its groups closed. Closed, a group still shows who works, waits or wrote to me, and its
  // unread channels.
  const groupsOpen = shownAgents.length <= 12;
  const organize = manages && !rail;
  const drag = useAgentDrag(groups);
  const moveAgent = useMoveAgent(groups);
  const [groupDialog, setGroupDialog] = useState<GroupDialogFor | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<AgentGroup | null>(null);
  const groupMenuEntries = useGroupEntries();
  const groupChoices = (group: AgentGroup) => ({
    group,
    index: groups.findIndex((g) => g.id === group.id),
    count: groups.length,
    onRename: () => setGroupDialog({ mode: "rename", group }),
    onDelete: () => setDeletingGroup(group),
  });
  const agentsUnread = shownAgents.reduce((n, a) => n + (dmOf.get(a.id)?.unread ?? 0), 0);
  const workingAgents = shownAgents.filter((a) => busy.has(a.id)).length;
  // "Mudar de grupo" in an agent's right click: the keyboard's way to what dragging does.
  const groupEntries = (a: Agent): MenuEntry[] => {
    const current = groupOf(groups, a.id)?.id ?? null;
    const choices = groups.length ? [{ id: null, name: t("agentGroups.none") }, ...groups] : [];
    return [
      { kind: "separator" },
      ...(choices.length ? [{ kind: "header" as const, label: t("sidebarAgents.changeGroup") }] : []),
      ...choices.map(
        (g): MenuEntry => ({
          kind: "item",
          id: `group-${g.id ?? "none"}`,
          label: g.name,
          // The menu's other items have icons: the groups' line up with them. Its own group is dimmed.
          icon: "layers",
          disabled: g.id === current,
          run: () => moveAgent(a.id, g.id),
        }),
      ),
      {
        kind: "item",
        id: "new-group",
        label: t("sidebarAgents.newGroupWith", { name: a.name }),
        icon: "plus",
        run: () => setGroupDialog({ mode: "create", agentIds: [a.id] }),
      },
    ];
  };
  const agentRow = (a: Agent) => {
    const dm = dmOf.get(a.id);
    const unread = dm?.unread ?? 0;
    // Groups are made by who holds "Edit agents"; an agent moves in or out of one only for who manages it (ADR 0085
    // addendum of 2026-11-17): the key alone doesn't reach someone's private agent.
    const arranges = managesAgent(a);
    return (
      <ErrorBoundary
        key={a.id}
        resetKey={a}
        // Still a row the drag counts (`useAgentDrag`), so a drop below it lands where the pointer is.
        fallback={() => (
          <div className="sidebar__row" data-agent-row={a.id}>
            <UnshownRow />
          </div>
        )}
      >
        <AgentRow
          agent={a}
          unread={unread}
          waitingFor={waitingFor.get(a.id)}
          live={busy.has(a.id) || waits.has(a.id) || waitingFor.has(a.id) || unread > 0}
          pinned={pins.agents.includes(a.id)}
          onPrefetch={() => dm && prefetch(dm.channelId)}
          onOpen={() => markOpen(dm?.channelId ?? a.id)}
          drag={organize && arranges ? drag.row(a.id) : undefined}
          menuExtra={arranges ? groupEntries(a) : undefined}
        />
      </ErrorBoundary>
    );
  };
  // Only the middle scrolls: the workspace card on top and the foot stay put. The active item
  // paints its own background (no sliding pill).
  const navRef = useRef<HTMLDivElement>(null);
  // The list fades out at an edge only while there is more to scroll past it (no hard cut); re-checked as lists load.
  useScrollEdges(navRef, [channels.data, directs.length, shownAgents.length, groups.length, rail]);

  // A tablet's open sidebar folds back on a new page, a width change, Esc (before the page sees it: Esc in a channel
  // would stop an agent; an open menu closes first), a press outside it and focus leaving it (Tab past its end would
  // land on the page under it).
  const sideRef = useRef<HTMLElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page or width closes it
  useEffect(() => closeTabletSidebar(), [pathname, tablet]);
  useEffect(() => {
    if (!float) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector(OPEN_LAYER)) return;
      e.preventDefault();
      // Focus on a row the rail hides would be lost: back to the toggle (the title bar's, in the Mac app).
      if (sideRef.current?.contains(document.activeElement)) {
        document.querySelector<HTMLElement>("[data-sidebar-toggle]")?.focus();
      }
      closeTabletSidebar();
    };
    // Not the title bar's toggle: its click closes it after the press.
    const onOutside = (e: Event) => {
      const t = e.target;
      if (!(t instanceof Element) || sideRef.current?.contains(t) || t.closest("[data-sidebar-toggle]")) return;
      if (!document.querySelector(OPEN_LAYER)) closeTabletSidebar();
    };
    window.addEventListener("keydown", onKey, true);
    document.addEventListener("pointerdown", onOutside, true);
    document.addEventListener("focusin", onOutside, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onOutside, true);
      document.removeEventListener("focusin", onOutside, true);
    };
  }, [float]);

  // The open conversation stays in sight: once per navigation (as soon as its row exists), a row
  // hidden past the list's edge is brought to the middle. Later scrolling is the person's.
  const shownFor = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: retry when the lists load
  useLayoutEffect(() => {
    const nav = navRef.current;
    const active = nav?.querySelector<HTMLElement>('.sidebar__item[data-status="active"]');
    if (!nav || !active || shownFor.current === pathname) return;
    shownFor.current = pathname;
    const n = nav.getBoundingClientRect();
    const a = active.getBoundingClientRect();
    if (a.top < n.top || a.bottom > n.bottom) nav.scrollTop += a.top - n.top - (nav.clientHeight - a.height) / 2;
  }, [pathname, channels.data, directs.length, shownAgents.length, rail]);

  // The person's order of the sections (SidebarOrder.tsx); a section with nothing to show leaves no line.
  const sectionOrder = useSectionOrder(orgId, personal);
  const sectionMenu = (id: SectionKey) =>
    entityMenu(() => [{ kind: "header", label: sectionName(t, id, personal) }, ...sectionOrder.entries(id)]);
  // What the headers' + and the sidebar's own menu (right click on its empty space) create, each as far as the role allows.
  const item = (id: string, label: string, icon: IconName, run: () => void): MenuEntry => ({
    kind: "item",
    id,
    label,
    icon,
    run,
  });
  const newChannelItem = can(org, "create_channels")
    ? [item("new-channel", t(modeKey(org, "shell.sidebarMenu.newChannel")), "channel", () => setCreatingChannel(true))]
    : [];
  const archivedItem =
    archivedChannels.length > 0
      ? [item("archived-channels", t("channel.archivedTitle"), "archive", () => setShowArchived(true))]
      : [];
  const createAgentItem = makesAgents(org) ? [item("create-agent", t("shell.createAgent"), "plus", newAgent)] : [];
  const newGroupItem = manages
    ? [item("new-group", t("agentGroups.newGroup"), "layers", () => setGroupDialog({ mode: "create" }))]
    : [];
  const groupsClosed = groupIds.every((id) => !sections.isOpen(id, groupsOpen));
  // With no channel to list, a personal workspace's group conversations show only for who may create one: the section
  // then holds a "New group conversation" row, the way to the first.
  const channelsShown = !personal || listedChannels.length > 0 || newChannelItem.length > 0;
  // A tool's link keeps the browser's menu, from the mouse and the keyboard alike.
  const spaceEvent = (e: { target: EventTarget }) => !(e.target instanceof Element && e.target.closest("a[href]"));
  const sidebarMenu = entityMenu(() => [
    { kind: "header", label: t("shell.sidebarMenu.title") },
    item("customize", t("shell.customizeSidebar"), "settings", () => setCustomizing(true)),
    { kind: "separator" },
    ...newChannelItem,
    { kind: "separator" },
    ...createAgentItem,
    ...newGroupItem,
    item("team", t("shell.team"), "agent", () => void navigate({ to: "/org/$orgId/team", params: { orgId } })),
    { kind: "separator" },
    sectionOrder.restore,
  ]);
  // The agents' rows, under the Agentes header in a team's workspace and with none in a personal one (ADR 0159).
  const agentRows = (
    <>
      {rightHand && (
        <RightHandRow
          agent={rightHand}
          unread={rightHandDm?.unread ?? 0}
          onPrefetch={() => rightHandDm && prefetch(rightHandDm.channelId)}
          onOpen={() => rightHandDm && markOpen(rightHandDm.channelId)}
        />
      )}
      {dir.loading && team.length === 0 && <SidebarSkeleton count={2} avatar label={t("common.loadingList")} />}
      {loose.top.map(agentRow)}
      {loose.top.length > 0 && (loose.rest.length > 0 || agentGroups.length > 0) && (
        <hr className="sidebar__pins-end" />
      )}
      {loose.rest.map(agentRow)}
    </>
  );
  const blocks: Record<SectionKey, ReactNode> = {
    // A personal workspace's list is its conversations (ADR 0159): a tool comes into sight only while something
    // waits in it, or once the person put it there; Início, Go to… and the other tools are in More at the end.
    tools: personal ? (
      listed.length > 0 && (
        <div className="sidebar__group sidebar__tools">
          <ToolList items={listed} row={toolRow} />
        </div>
      )
    ) : (
      // The tools each person keeps in sight; the rest open beside the sidebar from More.
      <div className="sidebar__group sidebar__tools">
        <Link to="/org/$orgId/home" params={{ orgId }} className="sidebar__item" title={railTip("home")}>
          <Icon name="home" />
          <span className="sidebar__item-label">{t("shell.home")}</span>
        </Link>
        <ToolList items={listed} row={toolRow} />
        <MoreTools items={inMore} row={toolRow} countOf={countOf} onCustomize={() => setCustomizing(true)} />
      </div>
    ),
    channels: channelsShown && (
      <SidebarChannels
        rows={channelRows}
        all={listedChannels}
        loading={channels.isLoading}
        sections={sections}
        onNewChannel={() => setCreatingChannel(true)}
        headProps={sectionMenu("channels")}
        addEntries={[...newChannelItem, ...archivedItem]}
      />
    ),
    agents: (dir.loading ||
      rightHand ||
      agentGroups.length > 0 ||
      (team.length > 0 ? shownAgents.length > 0 || manages : createAgentItem.length > 0)) && (
      <>
        {personal ? (
          // No header in a personal workspace (ADR 0159): its agents are the list, its right hand first.
          <div className="sidebar__group sidebar__agents-plain">{agentRows}</div>
        ) : (
          <SidebarSection
            id="agents"
            label={t("shell.agents")}
            sections={sections}
            className="sidebar__section--part"
            headProps={sectionMenu("agents")}
            // Who works, workspace-wide, at a glance (ADR 0084 addendum); closed, the part hides its groups too: their
            // unread count with its own.
            status={
              workingAgents > 0 && (
                <span className="sidebar__section-working">{t("sidebarAgents.working", { count: workingAgents })}</span>
              )
            }
            summary={agentsUnread > 0 && <UnreadCount count={agentsUnread} />}
            action={
              <>
                <Menu
                  align="end"
                  label={t("sidebarAgents.options")}
                  trigger={
                    <Button
                      variant="ghost"
                      size="sm"
                      iconOnly
                      icon="more"
                      className="sidebar__section-add"
                      aria-label={t("sidebarAgents.options")}
                      title={t("sidebarAgents.options")}
                    />
                  }
                >
                  <MenuRadioGroup
                    label={t("sidebarAgents.order")}
                    value={view.agentSort}
                    onValueChange={(v) => setView((now) => ({ ...now, agentSort: v as AgentSort }))}
                    options={AGENT_SORTS.map((value) => ({ value, label: t(`sidebarAgents.sort.${value}`) }))}
                  />
                  {manages && (
                    <>
                      <MenuSeparator />
                      <MenuCheckboxItem
                        checked={view.showAllAgents}
                        onCheckedChange={(on) => setView((now) => ({ ...now, showAllAgents: on }))}
                      >
                        {t("sidebarAgents.showAll")}
                      </MenuCheckboxItem>
                    </>
                  )}
                  {(agentGroups.length > 0 || manages) && <MenuSeparator />}
                  {agentGroups.length > 0 && (
                    <MenuItem
                      icon={groupsClosed ? "chevronDown" : "chevronUp"}
                      onSelect={() => sections.setAll(groupIds, groupsClosed)}
                    >
                      {groupsClosed ? t("sidebarAgents.expandAll") : t("sidebarAgents.collapseAll")}
                    </MenuItem>
                  )}
                  {manages && (
                    <MenuItem
                      icon="layers"
                      onSelect={() => {
                        // Equipe opens on the view it remembers: here, its setores.
                        storage.set(STORAGE_KEYS.teamView, "sectors");
                        void navigate({ to: "/org/$orgId/team", params: { orgId } });
                      }}
                    >
                      {t("sidebarAgents.organize")}
                    </MenuItem>
                  )}
                </Menu>
                <SectionAdd label={t("sidebarAgents.add")} entries={[...createAgentItem, ...newGroupItem]} />
              </>
            }
            drop={organize ? drag.zone(null) : undefined}
          >
            {agentRows}
          </SidebarSection>
        )}
        {agentGroups.map(({ group, items }) => {
          const { top, rest } = ordered(items);
          const list = [...top, ...rest];
          // Where a dragged row would land: a line before the row at that place among the others.
          const others = list.filter((a) => a.id !== drag.dragging);
          const lineAt = drag.over?.groupId === group.id ? drag.over.index : null;
          const line = <span className="sidebar__drop-line" aria-hidden="true" />;
          const workingHere = list.filter((a) => busy.has(a.id)).length;
          const id = `group:${group.id}` as const;
          const here = channelRows.sector(group.id);
          // Closed, one count stands for the sector: its agents' DMs and its channels (ADR 0240), in place of how many
          // agents it has.
          const unread = list.reduce((n, a) => n + (dmOf.get(a.id)?.unread ?? 0), 0);
          const closedCount = sections.isOpen(id, groupsOpen) ? 0 : unread + here.unread;
          const agentZone = organize ? drag.zone(group.id) : undefined;
          return (
            <SidebarSection
              key={group.id}
              id={id}
              label={group.name}
              mark={<RoleMark color={group.color ?? "graphite"} icon={group.icon ?? "person"} size={16} />}
              sections={sections}
              defaultOpen={groupsOpen}
              className="sidebar__section--category sidebar__section--group"
              headProps={{
                ...here.head,
                ...(manages
                  ? entityMenu(() => [{ kind: "header", label: group.name }, ...groupMenuEntries(groupChoices(group))])
                  : {}),
              }}
              summary={
                workingHere > 0 && (
                  <span className="sidebar__section-working">{t("sidebarAgents.working", { count: workingHere })}</span>
                )
              }
              action={
                <>
                  {manages && <GroupMenu {...groupChoices(group)} className="sidebar__section-add" />}
                  {closedCount > 0 ? (
                    <UnreadCount count={closedCount} quiet={unread === 0 && !here.mentions} />
                  ) : (
                    <span className="sidebar__section-count" title={t("sidebarAgents.count", { count: list.length })}>
                      {list.length}
                    </span>
                  )}
                </>
              }
              drop={{
                "data-drop": agentZone?.["data-drop"],
                onDragOver: (e) => {
                  agentZone?.onDragOver(e);
                  here.body.onDragOver(e);
                },
                onDragLeave: agentZone?.onDragLeave,
                onDrop: (e) => {
                  agentZone?.onDrop(e);
                  here.body.onDrop(e);
                },
              }}
            >
              {list.map((a, i) => (
                <Fragment key={a.id}>
                  {i > 0 && i === top.length && <hr className="sidebar__pins-end" />}
                  {lineAt === others.indexOf(a) && line}
                  {agentRow(a)}
                </Fragment>
              ))}
              {lineAt !== null && lineAt >= others.length && line}
              {list.length > 0 && here.rows.length > 0 && <hr className="sidebar__sector-line" />}
              {here.rows}
              {arranges && group.agentIds.length === 0 && here.rows.length === 0 && (
                <span className="sidebar__drop-hint">{t("agentGroups.dropHereAll")}</span>
              )}
            </SidebarSection>
          );
        })}
        {listsAllAgents(org) && team.length > shownAgents.length && (
          <Link to="/org/$orgId/team" params={{ orgId }} className="sidebar__item sidebar__see-all">
            <Icon name="agent" />
            <span className="sidebar__item-label">
              {t("sidebarAgents.more", { count: team.length - shownAgents.length })}
            </span>
          </Link>
        )}
        {/* New agent right under the agents, in a personal workspace (ADR 0159) and a team's (ADR 0164); the rail's
            tile, with no headers there (a team's rail has its own in the foot). */}
        {createAgentItem.length > 0 &&
          (rail ? personal && <CreateAgentTile onOpen={newAgent} /> : <NewAgentRow onOpen={newAgent} />)}
      </>
    ),
    // A personal workspace lists people only once someone else is a member (a family, ADR 0159).
    people: !(personal && alone) && (
      <SidebarSection
        id="people"
        label={t("shell.directMessages")}
        sections={sections}
        className="sidebar__section--part"
        headProps={sectionMenu("people")}
        summary={directsUnread > 0 && <UnreadCount count={directsUnread} />}
        // "Nova mensagem" is Ir para…, which finds anyone (people and agents).
        action={
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="plus"
            className="sidebar__section-add"
            aria-label={t("shell.sidebarMenu.newMessage")}
            title={t("shell.sidebarMenu.newMessage")}
            onClick={openPalette}
          />
        }
      >
        {pinnedPeople.map((m) => {
          const dm = dmOf.get(m.userId);
          return (
            <ErrorBoundary key={m.userId} resetKey={m} fallback={unshownRow}>
              <PersonRow
                member={m}
                unread={dm?.unread ?? 0}
                pinned
                onPrefetch={() => dm && prefetch(dm.channelId)}
                onOpen={() => markOpen(dm?.channelId ?? m.userId)}
              />
            </ErrorBoundary>
          );
        })}
        {pinnedPeople.length > 0 && directs.length > 0 && <hr className="sidebar__pins-end" />}
        {directs.map(({ dm, member }) => (
          <ErrorBoundary key={dm.channelId} resetKey={member} fallback={unshownRow}>
            <PersonRow
              member={member}
              unread={dm.unread}
              onPrefetch={() => prefetch(dm.channelId)}
              onOpen={() => markOpen(dm.channelId)}
            />
          </ErrorBoundary>
        ))}
        {!rail && pinnedPeople.length === 0 && directs.length === 0 && !dms.isLoading && (
          <p className="sidebar__empty">
            {t("sidebarAgents.dmsEmpty")}{" "}
            <button type="button" className="ac-link" onClick={openPalette}>
              {t("shell.sidebarMenu.newMessage")}
            </button>
          </p>
        )}
      </SidebarSection>
    ),
  };

  // The sidebar's toggle, in one place at every width: beside ⌘K (beside the bell in a personal workspace), under them
  // in the rail. In a phone's drawer it closes the drawer.
  const collapseLabel = compact ? t("shell.closeNav") : collapsed ? t("shell.expandNav") : t("shell.collapseNav");
  const collapseProps = {
    variant: "ghost",
    iconOnly: true,
    icon: "sidebar",
    "data-sidebar-toggle": "",
    "aria-label": collapseLabel,
    title: collapseLabel,
    "aria-expanded": compact || !collapsed,
    onClick: compact ? () => drawer?.close({ restoreFocus: true }) : toggleCollapsed,
  } as const;
  // The workspace header's line. Each count with its own plural: one summary string followed the people's, so
  // "1 agentes".
  const summary = overview.data
    ? [
        t("settings.tileState.members", { count: overview.data.people }),
        t("sidebarAgents.count", { count: overview.data.agents }),
      ].join(" · ")
    : null;

  return (
    <nav
      className="sidebar"
      aria-label={t("shell.nav")}
      data-rail={rail}
      data-float={float || undefined}
      ref={sideRef}
      // Its faces' sizes follow the mode (the agents' and New agent's, ADR 0164).
      data-personal={personal || undefined}
      {...drawer?.navProps}
    >
      <div className="sidebar__top">
        <WorkspaceSky part="side" rail={rail} />
        {personal ? (
          // A personal workspace (ADR 0159): the person on top (their account, settings and workspaces in one menu),
          // Agora, the bell and the collapse beside them. The desktop app's title bar has its own collapse
          // (desktop.css).
          <div className="sidebar__org sidebar__org--person">
            <AccountMenu personal />
            <AgoraButton below={compact} className="sidebar__agora" />
            <Button {...collapseProps} size="sm" className="sidebar__head-collapse" />
          </div>
        ) : (
          <>
            <div className="sidebar__org">
              <WorkspaceMenu summary={summary} />
            </div>

            <div className="sidebar__jump-row">
              <button type="button" className="sidebar__jump" onClick={openPalette} title={t("palette.jump")}>
                <Icon name="search" />
                <span className="sidebar__item-label">{t("palette.jump")}</span>
                <Kbd>{modKey()}</Kbd>
                <Kbd>K</Kbd>
              </button>
              <AgoraButton below={compact} className="sidebar__agora" />
              <Button {...collapseProps} className="sidebar__collapse" />
            </div>
          </>
        )}
      </div>

      {/* Space, not lines, between the tools, the channels, the agents and the people. A right click on the space
          between the rows (not on a row or a header, which have their own) opens the sidebar's menu; a link with no
          menu of its own (a tool) keeps the browser's. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the right click and Shift+F10 of the sidebar's own menu */}
      <div
        className="sidebar__scroll"
        ref={navRef}
        // Its lists show together once the channels, the agents and the DMs are in: no section pushes the next down.
        data-pending={channels.isLoading || dir.loading || dms.isLoading || undefined}
        onKeyDown={(e) => spaceEvent(e) && sidebarMenu.onKeyDown(e)}
        onContextMenu={(e) => spaceEvent(e) && sidebarMenu.onContextMenu(e)}
      >
        {sectionOrder.order.filter((id) => blocks[id]).map((id) => sectionOrder.block(id, blocks[id], !rail))}
      </div>

      {/* A personal workspace's end (ADR 0159): one More, holding Início, Go to… and every tool not in sight. */}
      {personal && (
        <div className="sidebar__end">
          <MoreTools items={inMore} row={toolRow} countOf={countOf} onCustomize={() => setCustomizing(true)} home />
        </div>
      )}

      <ArchivedChannelsDialog open={showArchived} onClose={() => setShowArchived(false)} />
      <NewChannelDialog open={creatingChannel} onOpenChange={setCreatingChannel} />
      <SidebarSetupDialog open={customizing} onClose={() => setCustomizing(false)} />
      {groupDialog && <GroupNameDialog purpose={groupDialog} onClose={() => setGroupDialog(null)} />}
      {deletingGroup && <DeleteGroupDialog group={deletingGroup} onClose={() => setDeletingGroup(null)} />}

      {/* Beta: the way to the feedback form, a row of its own at the bottom, where this server takes it. Not beside
          the person's name, which it would leave no room for; the rail has no room for a row's words. */}
      {!rail && <FeedbackMark />}
      {/* No foot in a personal workspace (ADR 0159): the person, the bell and the collapse are on top. */}
      {!personal && (
        <div className="sidebar__foot">
          <SidebarHorizon working={working} total={dir.agents.length} />
          {/* The full sidebar creates from the Agentes header's + (always shown on touch screens); the rail has no
              headers. */}
          {rail && createAgentItem.length > 0 && <CreateAgentTile onOpen={newAgent} />}
          <div className="sidebar__me">
            <AccountMenu />
          </div>
        </div>
      )}
    </nav>
  );
}

/** Create agent as one of the rail's tiles (the full sidebar creates from the Agents header's +). */
/**
 * New agent under the agents (ADR 0159, ADR 0164): a row like theirs, an empty face with a plus where a face would be,
 * so it reads as the next one.
 */
function NewAgentRow({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="sidebar__item sidebar__new-agent" onClick={onOpen}>
      <span className="sidebar__new-agent-face" aria-hidden="true">
        <Icon name="plus" size={16} />
      </span>
      <span className="sidebar__item-label">{t("sidebarAgents.newAgent")}</span>
    </button>
  );
}

function CreateAgentTile({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <Button block variant="ghost" className="sidebar__create" title={t("shell.createAgent")} onClick={onOpen}>
      <Icon name="plus" />
      <span className="sidebar__item-label">{t("shell.createAgent")}</span>
    </Button>
  );
}

/** The fixed sections and a sector as `group:<id>` (ADR 0083, its channels too since ADR 0240). */
type SectionId = "channels" | "agents" | "people" | `group:${string}`;

/**
 * Which sidebar categories are closed, remembered in this browser for each person in each workspace. One closed by
 * default (`byDefault` false) and opened by the person is kept as `+<id>`.
 */
function useSidebarSections(userId: string, orgId: string) {
  const key = `${STORAGE_KEYS.sidebarSections}.${userId}.${orgId}`;
  const [saved, setSaved] = useState(() => ({ key, closed: new Set(storedStrings(key)) }));
  // The sidebar stays mounted when the workspace changes: that one's own state.
  if (saved.key !== key) setSaved({ key, closed: new Set(storedStrings(key)) });
  const change = (edit: (closed: Set<string>) => void) =>
    setSaved((prev) => {
      const closed = new Set(prev.closed);
      edit(closed);
      storage.set(prev.key, JSON.stringify([...closed]));
      return { key: prev.key, closed };
    });
  const openIn = (closed: Set<string>, id: SectionId, byDefault: boolean) =>
    closed.has(id) ? false : closed.has(`+${id}`) || byDefault;
  const toggle = (id: SectionId, byDefault = true) =>
    change((closed) => {
      const open = openIn(closed, id, byDefault);
      closed.delete(id);
      closed.delete(`+${id}`);
      if (open) closed.add(id);
      else if (!byDefault) closed.add(`+${id}`);
    });
  /** "Fechar todas" / "Abrir todas" for the channel categories and the groups of agents. */
  const setAll = (ids: SectionId[], open: boolean) =>
    change((closed) => {
      for (const id of ids) {
        closed.delete(id);
        closed.delete(`+${id}`);
        closed.add(open ? `+${id}` : id);
      }
    });
  return { isOpen: (id: SectionId, byDefault = true) => openIn(saved.closed, id, byDefault), toggle, setAll };
}

/**
 * A sidebar category that opens and closes. Closed, it keeps its open page's row in sight (CSS shows
 * only the active item), and shows `summary` (a count) on its header.
 * On the icon rail the header goes away and every item shows. `drop`: it takes dragged channels or agents.
 */
function SidebarSection({
  id,
  label,
  sections,
  defaultOpen = true,
  summary,
  status,
  action,
  drop,
  className,
  headProps,
  mark,
  children,
}: {
  id: SectionId;
  label: string;
  /** Before the label: a setor's color and icon. */
  mark?: ReactNode;
  sections: ReturnType<typeof useSidebarSections>;
  /** Open until the person closes it (a long team's groups start closed). */
  defaultOpen?: boolean;
  summary?: ReactNode;
  /** Open or closed, at the head's end: how many of its agents work ("1 trabalhando"). */
  status?: ReactNode;
  action?: ReactNode;
  /** It takes a drop: dragged agents (`useAgentDrag`), or channels taken out of their category. */
  drop?: HTMLAttributes<HTMLDivElement> & { "data-drop"?: string | boolean };
  className?: string;
  /** A channel category's header: its right click and dragging. */
  headProps?: HTMLAttributes<HTMLDivElement>;
  children: ReactNode;
}) {
  const open = sections.isOpen(id, defaultOpen);
  const bodyId = `sidebar-section-${id.replace(":", "-")}`;
  return (
    <div className={cx("sidebar__group sidebar__section", className)} data-open={open} {...drop}>
      <div className="sidebar__section-head" {...headProps}>
        <button
          type="button"
          className="sidebar__section-toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => sections.toggle(id, defaultOpen)}
        >
          <Icon name="chevronDown" size={14} className="sidebar__section-chevron" />
          {mark}
          <span className="sidebar__label">{label}</span>
        </button>
        {status}
        {!open && summary}
        {action}
      </div>
      <div id={bodyId} className="sidebar__section-body">
        {children}
      </div>
    </div>
  );
}

/** A part header's +: a menu of what it creates (none of it allowed: no +). */
function SectionAdd({ label, entries }: { label: string; entries: MenuEntry[] }) {
  if (!entries.length) return null;
  return (
    <Menu
      align="end"
      label={label}
      trigger={
        <Button
          variant="ghost"
          size="sm"
          iconOnly
          icon="plus"
          className="sidebar__section-add"
          aria-label={label}
          title={label}
        />
      }
    >
      <MenuEntries entries={entries} />
    </Menu>
  );
}

/** A button over a row's end on hover or focus (`.sidebar__row-acts`), in place of its count or role. */
function RowAction({ icon, label, onClick }: { icon: IconName; label: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      size="sm"
      iconOnly
      icon={icon}
      className="sidebar__row-menu"
      aria-label={label}
      title={label}
      onClick={onClick}
    />
  );
}

/** Where a dragged channel would land: the row or sector it is over, and how. */
type DropMark = { key: string; where: "before" | "after" | "into" } | null;
/** Canais' own key among the drop marks: the channels in no sector. */
const LOOSE = "loose";
const SECTOR_KEY = "sector:";

/**
 * The channels' rows (ADR 0080, ADR 0240): the ones in no sector for Canais, and each sector's for its section, after
 * its agents. Who manages channels and a channel's creator move one by dragging it onto a row (before or after it),
 * onto a sector's header or into its body (at its end), or from its right click ("Mudar de setor"), which also has
 * "Novo setor com #canal" for who makes sectors.
 */
function useSidebarChannels({
  channels: all,
  groups,
  groupsReady,
  sections,
  sectorsOpen,
  pinned,
  onPrefetch,
  onNewSector,
}: {
  channels: Channel[];
  groups: AgentGroup[];
  groupsReady: boolean;
  sections: ReturnType<typeof useSidebarSections>;
  /** Whether a sector the person never opened or closed starts open (a long team's start closed). */
  sectorsOpen: boolean;
  /** The channels pinned on top of their section ("Fixar no topo"), in order. */
  pinned: readonly string[];
  onPrefetch: (channelId: string) => void;
  /** "Novo setor com #canal". */
  onNewSector: (channelId: string) => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const orgId = org.id;
  const toast = useToast();
  const navigate = useNavigate();
  const place = usePlaceChannel(orgId);
  // An administrator reads every channel (ADR 0151): the ones they aren't in wait under one row, not in the list.
  const path = useRouterState({ select: (s) => s.location.pathname });
  const channels = all.filter((c) => !c.seenAsAdmin || path.endsWith(`/c/${c.id}`));
  const mayChange = (c: Channel) => managesChannel(c, me.user.id, org);
  const drag = useRef<string | null>(null);
  const [mark, setMark] = useState<DropMark>(null);
  const failed = (e: unknown) => toast.show(errorText(t, e), "error");

  const known = new Set(groups.map((g) => g.id));
  // A channel whose sector isn't loaded yet (or is gone, or not shown to me) shows with the ones in none.
  const sectorOf = (c: Channel) => (c.groupId && known.has(c.groupId) ? c.groupId : null);
  const keyOf = (groupId: string | null) => (groupId ? `${SECTOR_KEY}${groupId}` : LOOSE);
  const pins = pinned.filter((id) => channels.some((c) => c.id === id && c.isMember));
  /** A section's channels, my pinned ones on top. */
  const inSector = (groupId: string | null) =>
    splitPinned(
      channels.filter((c) => sectorOf(c) === groupId),
      pins,
      (c) => c.id,
    );

  // ── Dragging: a channel onto a channel (before/after), or into a sector or Canais ──
  const endDrag = () => {
    drag.current = null;
    setMark(null);
  };
  const half = (e: DragEvent) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.clientY > r.top + r.height / 2 ? "after" : "before";
  };
  const over = (e: DragEvent, key: string, where: "before" | "after" | "into") => {
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    if (mark?.key !== key || mark.where !== where) setMark({ key, where });
  };
  const still = (e: DragEvent) => {
    e.stopPropagation();
    if (mark) setMark(null);
  };
  const overChannel = (e: DragEvent, c: Channel) => {
    const id = drag.current;
    if (!id) return;
    // Over its own row it lands nowhere: not at the end of the section around it.
    if (id === c.id) return still(e);
    over(e, `channel:${c.id}`, half(e));
  };
  // "Into" the part the channel is already in lands nowhere: the server would move it to that part's end.
  const into = (e: DragEvent, groupId: string | null) => {
    const dragged = channels.find((c) => c.id === drag.current);
    if (!dragged) return;
    if (sectorOf(dragged) === groupId) return still(e);
    over(e, keyOf(groupId), "into");
  };
  /** Moves a channel to another section's end, and says so with Desfazer, which puts it back where it was. */
  const moveTo = (c: Channel, groupId: string | null) => {
    const from = sectorOf(c);
    if (from === groupId) return;
    const before = inSector(from).rest;
    const next = before[before.findIndex((x) => x.id === c.id) + 1]?.id ?? null;
    const name = `#${c.name}`;
    const to = groups.find((g) => g.id === groupId);
    const fromName = groups.find((g) => g.id === from)?.name ?? "";
    if (groupId && !sections.isOpen(`group:${groupId}`, sectorsOpen)) sections.toggle(`group:${groupId}`, sectorsOpen);
    place.mutate(
      { channelId: c.id, groupId },
      {
        onError: failed,
        onSuccess: () =>
          toast.show(
            to
              ? t("agentGroups.moved", { name, group: to.name })
              : t("agentGroups.movedOut", { name, group: fromName }),
            "info",
            {
              label: t("agentGroups.undo"),
              run: () => place.mutate({ channelId: c.id, groupId: from, beforeChannelId: next }, { onError: failed }),
            },
          ),
      },
    );
  };
  const drop = (e: DragEvent) => {
    const id = drag.current;
    const m = mark;
    endDrag();
    const dragged = channels.find((c) => c.id === id);
    if (!dragged || !m) return;
    e.preventDefault();
    e.stopPropagation();
    if (m.key === LOOSE) return moveTo(dragged, null);
    if (m.key.startsWith(SECTOR_KEY)) return moveTo(dragged, m.key.slice(SECTOR_KEY.length));
    const target = channels.find((c) => `channel:${c.id}` === m.key);
    if (!target) return;
    const groupId = sectorOf(target);
    const siblings = inSector(groupId).rest;
    const i = siblings.findIndex((c) => c.id === target.id);
    const before = m.where === "before" ? target.id : (siblings[i + 1]?.id ?? null);
    const from = siblings.findIndex((c) => c.id === dragged.id);
    // Already there. The server would still renumber the list, and a list arranged by hand takes new channels at
    // its end instead of by name (endOfSector).
    if (before === dragged.id || (from >= 0 && (siblings[from + 1]?.id ?? null) === before)) return;
    place.mutate({ channelId: dragged.id, groupId, beforeChannelId: before }, { onError: failed });
  };
  const dropMark = (key: string) => (mark?.key === key ? mark.where : undefined);
  /** A sector's header or body, or Canais': a channel dropped there goes to its end. */
  const zone = (groupId: string | null) => ({
    "data-drop": dropMark(keyOf(groupId)),
    onDragOver: (e: DragEvent<HTMLDivElement>) => into(e, groupId),
    onDrop: (e: DragEvent<HTMLDivElement>) => drop(e),
  });

  // ── Menus: a channel's right click (lib/entity-menu.ts) with its "Mudar de setor", as an agent's has ──
  const channelEntries = useChannelMenu();
  const sectorEntries = (c: Channel): MenuEntry[] => {
    if (!mayChange(c) || !groupsReady) return [];
    const makes = can(org, "manage_agents");
    if (!groups.length && !makes) return [];
    const current = sectorOf(c);
    const choices = groups.length ? [{ id: null, name: t("agentGroups.none") }, ...groups] : [];
    return [
      { kind: "separator" },
      ...(choices.length ? [{ kind: "header" as const, label: t("sidebarAgents.changeGroup") }] : []),
      ...choices.map(
        (g): MenuEntry => ({
          kind: "item",
          id: `group-${g.id ?? "none"}`,
          label: g.name,
          icon: "layers",
          disabled: g.id === current,
          run: () => moveTo(c, g.id),
        }),
      ),
      ...(makes
        ? ([
            {
              kind: "item",
              id: "new-group",
              label: t("sidebarAgents.newGroupWith", { name: `#${c.name}` }),
              icon: "plus",
              run: () => onNewSector(c.id),
            },
          ] satisfies MenuEntry[])
        : []),
    ];
  };

  // A pinned row stays put: it doesn't drag, and nothing drops on it.
  const row = (c: Channel, top = false) => {
    // Discord's marks: something new lights the row (a pill on its left edge, the name in full ink) with how many
    // messages wait, in a quiet count; only a mention of me gets the red one. Muted, it rests dim whatever comes, but a
    // mention still shows.
    const unread = looksUnread(c);
    const mentions = c.mentionCount ?? 0;
    const link = (
      <Link
        key={c.id}
        to="/org/$orgId/c/$channelId"
        params={{ orgId, channelId: c.id }}
        className="sidebar__item"
        title={`#${c.name}`}
        data-kind="channel"
        data-unread={unread}
        data-muted={c.muted || undefined}
        {...(top
          ? {}
          : {
              "data-drop": dropMark(`channel:${c.id}`),
              draggable: groupsReady && mayChange(c),
              onDragStart: (e: DragEvent) => {
                drag.current = c.id;
                e.dataTransfer.effectAllowed = "move";
                // Firefox starts a drag only with some data set. Not text, or a text field it's dropped on types the id.
                e.dataTransfer.setData("application/x-agentes-channel", c.id);
              },
              onDragEnd: endDrag,
              onDragOver: (e: DragEvent) => overChannel(e, c),
              onDrop: drop,
            })}
        onMouseEnter={() => onPrefetch(c.id)}
        onFocus={() => onPrefetch(c.id)}
        onClick={() => markOpen(c.id)}
        {...entityMenu(() => channelEntries(c, sectorEntries(c)))}
      >
        <Icon name="channel" className="sidebar__channel-icon" />
        <span className="sidebar__channel-abbr" aria-hidden="true">
          {channelInitials(c.name)}
        </span>
        <span className="sidebar__item-label">{c.name}</span>
        {mentions > 0 ? (
          <UnreadCount count={mentions} mentions />
        ) : unread ? (
          <UnreadCount count={c.unreadCount ?? 0} quiet />
        ) : (
          top && <PinnedMark />
        )}
      </Link>
    );
    // On hover or focus, like Discord's invite and settings: who manages the channel adds members or opens its details.
    if (!mayChange(c)) return link;
    const open = (ask: "details" | "add") => () => {
      requestChannelDetails(c.id, ask);
      void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId, channelId: c.id } });
    };
    return (
      <div key={c.id} className="sidebar__row" data-unread={unread} data-acts={2}>
        {link}
        <span className="sidebar__row-acts">
          <RowAction icon="personAdd" label={t("shell.sidebarMenu.addMembers")} onClick={open("add")} />
          <RowAction icon="cog" label={t("shell.sidebarMenu.channelSettings")} onClick={open("details")} />
        </span>
      </div>
    );
  };
  /** A section's rows: the pinned ones, a thin line, the rest. */
  const rows = (groupId: string | null) => {
    const { top, rest } = inSector(groupId);
    return [
      ...top.map((c) => row(c, true)),
      ...(top.length && rest.length ? [<hr key="pins-end" className="sidebar__pins-end" />] : []),
      ...rest.map((c) => row(c)),
    ];
  };
  /** Unread messages across a sector's channels, as its closed header counts them. */
  const unreadIn = (list: Channel[]) =>
    list.reduce((n, c) => n + (looksUnread(c) ? (c.unreadCount ?? 0) : (c.mentionCount ?? 0)), 0);

  return {
    channels,
    others: all.filter((c) => !channels.includes(c)),
    /** The channels of a sector, as listed (none: those in no sector). */
    inSector: (groupId: string | null) => {
      const { top, rest } = inSector(groupId);
      return [...top, ...rest];
    },
    rows,
    loose: zone(null),
    /** What a sector's section needs: its channels' rows, their unread, its header's and body's drops. */
    sector: (groupId: string) => {
      const list = channels.filter((c) => sectorOf(c) === groupId);
      return {
        rows: rows(groupId),
        unread: unreadIn(list),
        mentions: list.some((c) => (c.mentionCount ?? 0) > 0),
        head: zone(groupId) as HTMLAttributes<HTMLDivElement>,
        body: zone(groupId),
      };
    },
    hasSectors: groups.length > 0,
  };
}

/**
 * "Canais" (ADR 0080, ADR 0240): the channels in no sector, the pinned ones first; closed, it keeps the open channel
 * and the unread ones in sight (CSS). The channels in a sector show in it, after its agents.
 */
function SidebarChannels({
  rows,
  all,
  loading,
  sections,
  onNewChannel,
  headProps,
  addEntries,
}: {
  rows: ReturnType<typeof useSidebarChannels>;
  all: Channel[];
  loading: boolean;
  sections: ReturnType<typeof useSidebarSections>;
  onNewChannel: () => void;
  /** "Canais"' header: the section's own menu (its place in the sidebar). */
  headProps?: HTMLAttributes<HTMLDivElement>;
  /** What "Canais"' + creates. */
  addEntries: MenuEntry[];
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const navigate = useNavigate();
  const mayCreate = can(org, "create_channels");
  const others = rows.others;
  const mentions = rows.channels.reduce((n, c) => n + (c.isMember ? (c.mentionCount ?? 0) : 0), 0);
  return (
    <SidebarSection
      id="channels"
      // A personal workspace's are its group conversations (ADR 0159).
      label={t(modeKey(org, "shell.channels"))}
      sections={sections}
      className="sidebar__section--part"
      headProps={headProps}
      summary={mentions > 0 && <UnreadCount count={mentions} mentions />}
      action={<SectionAdd label={t(modeKey(org, "shell.sidebarMenu.addToChannels"))} entries={addEntries} />}
      // The channels in no sector take a channel dragged out of one.
      drop={rows.hasSectors ? rows.loose : undefined}
    >
      {loading && <SidebarSkeleton count={3} label={t("common.loadingList")} />}
      {rows.rows(null)}
      {/* A personal workspace with no group conversation yet (ADR 0159): a row to create the first; after it, the
          header's + does. */}
      {isPersonal(org) && mayCreate && !loading && all.length === 0 && (
        <button type="button" className="sidebar__item sidebar__new-channel" onClick={onNewChannel}>
          <Icon name="plus" className="sidebar__channel-icon" />
          <span className="sidebar__item-label">{t("shell.sidebarMenu.newChannelPersonal")}</span>
        </button>
      )}
      {others.length > 0 && (
        <Menu
          label={t(modeKey(org, "shell.otherChannels"))}
          trigger={
            <button type="button" className="sidebar__item" data-kind="channel">
              <Icon name="lock" />
              <span className="sidebar__item-label">{t(modeKey(org, "shell.otherChannels"))}</span>
              <CountChip className="sidebar__count">{others.length}</CountChip>
            </button>
          }
        >
          {others.map((c) => (
            <MenuItem
              key={c.id}
              icon="lock"
              onSelect={() =>
                void navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: org.id, channelId: c.id } })
              }
            >
              {c.name}
            </MenuItem>
          ))}
        </Menu>
      )}
    </SidebarSection>
  );
}

/** The tools whose line in More has a personal workspace's words (ADR 0159); the others' fit both. */
type PersonalWhat = Exclude<SidebarItem, "routines" | "drive" | "waiting">;
const hasPersonalWhat = (id: SidebarItem): id is PersonalWhat =>
  id !== "routines" && id !== "drive" && id !== "waiting";

/**
 * More: the tools the person keeps out of the list, in a panel beside the sidebar (so nothing below moves), each with a
 * line on what it is for, then "Personalizar a barra lateral". The one opened from it stays in sight under it (CSS
 * shows only the active row).
 */
function MoreTools({
  items,
  row,
  countOf,
  onCustomize,
  home = false,
}: {
  items: SidebarItem[];
  row: (id: SidebarItem) => ReactNode;
  countOf: (id: SidebarItem) => ReactNode;
  onCustomize: () => void;
  /** At a personal workspace's end (ADR 0159): Início and Go to… open its list, and it opens upward. */
  home?: boolean;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const personal = isPersonal(org);
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        label={t("shell.more")}
        side="right"
        align={home ? "end" : "start"}
        className="sidebar__more-menu"
        trigger={
          <button ref={trigger} type="button" className="sidebar__item sidebar__more" title={t("shell.more")}>
            <Icon name="more" />
            <span className="sidebar__item-label">{t("shell.more")}</span>
            <Icon name="chevronRight" size={16} className="sidebar__more-chevron" />
          </button>
        }
      >
        {home && (
          <>
            <Link
              to="/org/$orgId/home"
              params={{ orgId: org.id }}
              className="ac-menu__item sidebar__more-item"
              onClick={() => setOpen(false)}
            >
              <Icon name="home" />
              <span className="ac-menu__label">
                {t("shell.home")}
                <span className="ac-menu__desc">{t("shell.moreWhat.homePersonal")}</span>
              </span>
            </Link>
            <button
              type="button"
              className="ac-menu__item sidebar__more-item"
              onClick={() => {
                setOpen(false);
                openPalette();
              }}
            >
              <Icon name="search" />
              <span className="ac-menu__label">{t("palette.jump")}</span>
              <span className="sidebar__goto-keys" aria-hidden="true">
                <Kbd>{modKey()}</Kbd>
                <Kbd>K</Kbd>
              </span>
            </button>
            <div className="ac-menu__separator" aria-hidden="true" />
          </>
        )}
        {items.map((id) => (
          <Link
            key={id}
            to={SIDEBAR_TOOLS[id].to}
            params={{ orgId: org.id }}
            className="ac-menu__item sidebar__more-item"
            onClick={() => setOpen(false)}
          >
            <Icon name={SIDEBAR_TOOLS[id].icon} />
            <span className="ac-menu__label">
              {t(`shell.${id}`)}
              <span className="ac-menu__desc">
                {t(personal && hasPersonalWhat(id) ? `shell.moreWhat.${id}Personal` : `shell.moreWhat.${id}`)}
              </span>
            </span>
            {countOf(id)}
          </Link>
        ))}
        <div className="ac-menu__separator" aria-hidden="true" />
        <button
          type="button"
          className="ac-menu__item sidebar__more-item"
          onClick={() => {
            setOpen(false);
            // Closing the dialog brings focus back to More, not to this line, gone with the panel.
            trigger.current?.focus();
            onCustomize();
          }}
        >
          <Icon name="settings" />
          <span className="ac-menu__label">{t("shell.customizeSidebar")}</span>
        </button>
      </Popover>
      <div className="sidebar__more-active">{items.map(row)}</div>
    </>
  );
}

/** A small pin at a pinned row's end, in place of its hover buttons. */
function PinnedMark() {
  const { t } = useTranslation();
  return (
    <span className="sidebar__item-meta sidebar__pinned" role="img" aria-label={t("sidebarPins.pinned")}>
      <Icon name="pin" size={14} />
    </span>
  );
}

/**
 * An agent in AGENTES (its row is its DM); while it works, a light sweep in its color runs behind the row (a pulse in
 * the rail) and the line under its name says for whom or where and how long, workspace-wide (its work for me, ADR 0084
 * addendum of 2026-11-13). For who manages agents it drags to another group (`drag`) and its right click has Mudar de
 * grupo (`menuExtra`). `live`: it works, waits or wrote to me, so a closed group still shows it.
 */
function AgentRow({
  agent: a,
  unread,
  waitingFor,
  live,
  pinned,
  onPrefetch,
  onOpen,
  drag,
  menuExtra,
}: {
  agent: Agent;
  unread: number;
  /** The offline computer it waits for (its brain runs there). */
  waitingFor?: string;
  live?: boolean;
  pinned?: boolean;
  onPrefetch: () => void;
  onOpen: () => void;
  drag?: ReturnType<ReturnType<typeof useAgentDrag>["row"]>;
  menuExtra?: MenuEntry[];
}) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const state = useStreams((st) => agentStateIn(st, a.id));
  const workingIn = useStreams((st) => agentWorkingIn(st, a.id));
  // Its presence from its work and its line (ADR 0084): the badge on its face, both in the row's title (no emoji in
  // the list: the line shows where the agent is opened).
  const shown = useAgentPresence(a.id);
  const work = shown?.work ?? null;
  // At work: a run this tab hears, or its work for me anywhere (work handed off in two agents' DM too).
  const busy = (state !== "idle" && !waitingFor) || work?.state === "working";
  const color = colorOf(a);
  const chip = audienceChip(t, a);
  // Background work's minutes move with the anchor's line, every half minute; its work's every minute.
  const clock = useNow(shown?.line?.kind === "work" || work !== null, work ? WORK_TICK_MS : 30_000);
  const word = shown ? agentFaceWord(t, shown.presence) : null;
  const line = agentLine(t, shown?.line ?? null, i18n.language);
  const dir = useDirectory(org.id);
  const channelList = useChannels(org.id).data;
  const here = workingIn ? channelList?.find((c) => c.id === workingIn)?.name : undefined;
  const channelName = (id: string) => channelList?.find((c) => c.id === id)?.name;
  const out = shown?.presence === "out" && line ? line.text : null;
  // Under its name: for whom or where it works, what it waits on, and for how long; a return it set comes after why it
  // is out.
  const doing =
    work?.state === "later" && out
      ? null
      : workLine(t, i18n.language, work, { agentName: (id) => dir.agentById.get(id)?.name, channelName }, clock);
  const navigate = useNavigate();
  const agentEntries = useAgentMenu();
  const rowMenu = entityMenu(() => agentEntries(a, menuExtra));
  // Its owner and who manages it (ADR 0085 addendum of 2026-11-17): its settings on hover, like a channel's.
  const edits = managesAgent(a) || ownsAgentAs(a, me.user.id, dir.rolesOf(me.user.id));
  // Listed for who manages it though it doesn't talk to them (its DM opens, `opensDm`): the line says who it talks to.
  const locked = !canTalk(a);
  const names = locked ? audienceNames(a, (id) => dir.memberById.get(id)?.name, dir.roleName) : [];
  // Working: the pixel orbit in its color beside its name (what it is on in its label and the row's title), so the
  // row never changes height.
  const working = busy || shown?.line?.kind === "work";
  const now = busy
    ? here
      ? t("sidebarAgents.workingIn", { channel: here })
      : state !== "idle"
        ? t(`sky.busy.${state}`)
        : agentFaceWord(t, "working")
    : working
      ? line?.text
      : undefined;
  // Under the name, one line of one height: its work (waiting on me, working, a wait, in line), why it is out, a return
  // it set, who it talks to when that is limited, else its role (the agent's fixed label) as a tag.
  const under =
    out ??
    (locked
      ? names.length > 1
        ? t("sidebarAgents.talksOnlyMore", { name: names[0], count: names.length - 1 })
        : names[0]
          ? t("sidebarAgents.talksOnly", { name: names[0] })
          : chip
      : a.role);
  // Its title: who it is over what it does, whole ("Ajudando a Ada · #vendas · 22 min", "Retorno às 00:32 · #vendas").
  const place =
    (work?.forAgentId || work?.state === "later") && work.channelId
      ? (work.channelName ?? channelName(work.channelId))
      : undefined;
  const doingTitle = doing
    ? [upperFirst(doing.text, i18n.language), place && `#${place}`, doing.time].filter(Boolean).join(" · ")
    : null;
  const title = doingTitle
    ? `${[a.name, a.role].filter(Boolean).join(" · ")}\n${doingTitle}`
    : [a.name, a.role, now ?? word, line?.text].filter(Boolean).join(" · ");
  const roleTag = !locked && !out;
  return (
    <div className="sidebar__row" data-agent-row={a.id} data-live={live || undefined} data-acts={edits ? 1 : undefined}>
      <Link
        {...rowMenu}
        to="/org/$orgId/dm/agent/$agentId"
        params={{ orgId: org.id, agentId: a.id }}
        className="sidebar__item"
        title={title}
        onMouseEnter={onPrefetch}
        onFocus={onPrefetch}
        onClick={onOpen}
        data-unread={unread > 0}
        data-busy={busy}
        data-presence={shown?.presence}
        style={{ ...selectionSky(color), "--sel-glow-color": agentGradient(color)[1] } as CSSProperties}
        {...drag}
      >
        {busy && <AgentTrail color={color} />}
        {busy && <AgentGlow color={color} />}
        <AgentAvatar
          agentId={a.id}
          name={a.name}
          size="sm"
          presence={shown?.presence ?? null}
          presenceLabel={word ?? undefined}
          asleep={isOutOfOffice(shown?.line)}
          {...(waitingFor ? { state: "idle" as const, expression: "closed" as const } : {})}
        />
        <span className="sidebar__item-text">
          <span className={doing || under ? "sidebar__item-label ac-captop" : "sidebar__item-label"}>
            {a.name}
            {working && (
              <PixelSpinner
                size={14}
                color={color}
                label={state === "idle" && doingTitle ? doingTitle : now}
                className="sidebar__item-spin"
              />
            )}
          </span>
          {doing ? (
            <AgentWorkLine line={doing} className="sidebar__item-role" />
          ) : (
            under && <span className={cx("sidebar__item-role", roleTag && "ac-tag")}>{under}</span>
          )}
        </span>
        {unread > 0 ? (
          <UnreadCount count={unread} />
        ) : waitingFor && !doing ? (
          <span className="sidebar__item-meta sidebar__waiting" title={t("outage.sidebar.tip", { name: waitingFor })}>
            <Icon name="waiting" size={14} />
            {t("outage.sidebar.waiting")}
          </span>
        ) : pinned ? (
          <PinnedMark />
        ) : (
          chip && (
            <span className="sidebar__item-meta sidebar__item-meta--audience">
              <span
                className="sidebar__lock"
                role="img"
                aria-label={chip}
                title={audienceNotice(t, a, (id) => dir.memberById.get(id)?.name, dir.roleName) || chip}
              >
                <Icon name="lock" size={14} />
              </span>
            </span>
          )
        )}
      </Link>
      {edits && (
        <span className="sidebar__row-acts">
          <RowAction
            icon="cog"
            label={t("shell.sidebarMenu.agentSettings", { name: a.name })}
            onClick={() => {
              if (requestAgentPanel(a.id, "settings")) return;
              onOpen();
              void navigate({ to: "/org/$orgId/dm/agent/$agentId", params: { orgId: org.id, agentId: a.id } });
            }}
          />
        </span>
      )}
    </div>
  );
}

/**
 * The team's right hand (ADR 0137), always the first row of Agents, a plain row like any agent's: its face, its name
 * over its label as a tag ("your right hand"), a one-time "New" until its DM first opens (in this browser), and its
 * DM's unread count. It opens the
 * person's DM with it. Never sorted, pinned, dragged or hidden; a closed AGENTES still shows it.
 */
function RightHandRow({
  agent: a,
  unread,
  onPrefetch,
  onOpen,
}: {
  agent: Agent;
  unread: number;
  onPrefetch: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { org, me } = useOrg();
  const fresh = rightHandSeen.useFresh(rightHandSeenKey(me.user.id, org.id));
  const shown = useAgentPresence(a.id);
  const label = t("rightHand.label");
  return (
    <Link
      to="/org/$orgId/dm/agent/$agentId"
      params={{ orgId: org.id, agentId: a.id }}
      className="sidebar__item"
      title={`${a.name} · ${label}`}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      onClick={onOpen}
      data-unread={unread > 0}
      data-right-hand=""
    >
      <AgentAvatar agentId={a.id} name={a.name} size="sm" presence={shown?.presence ?? null} />
      <span className="sidebar__item-text">
        <span className="sidebar__item-label ac-captop">{a.name}</span>
        <span className="sidebar__item-role ac-tag">{label}</span>
      </span>
      {unread > 0 ? (
        <UnreadCount count={unread} />
      ) : (
        fresh && (
          <span className="sidebar__item-meta sidebar__new">
            <span className="sidebar__new-dot" aria-hidden="true" />
            {t("rightHand.newDot")}
          </span>
        )
      )}
    </Link>
  );
}

/** A person under "Mensagens diretas": their face with its presence badge, the name; their line in the title (ADR 0084). */
function PersonRow({
  member: m,
  unread,
  pinned,
  onPrefetch,
  onOpen,
}: {
  member: Member;
  unread: number;
  pinned?: boolean;
  onPrefetch: () => void;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const shown = usePersonPresence(m.userId);
  const word = shown ? t(`presence.${shown.presence}`) : null;
  const line = shown?.status ? personLine(shown.status) : null;
  const personEntries = usePersonMenu();
  return (
    <Link
      {...entityMenu(() => personEntries(m))}
      to="/org/$orgId/dm/person/$userId"
      params={{ orgId: org.id, userId: m.userId }}
      className="sidebar__item"
      title={[m.name, word, line?.text].filter(Boolean).join(" · ")}
      data-unread={unread > 0}
      data-presence={shown?.presence}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      onClick={onOpen}
    >
      <Avatar
        name={m.name}
        size="sm"
        imageUrl={m.image}
        presence={shown?.presence ?? null}
        presenceLabel={word ?? undefined}
      />
      <span className="sidebar__item-label">{m.name}</span>
      {unread > 0 ? <UnreadCount count={unread} /> : pinned && <PinnedMark />}
    </Link>
  );
}

/**
 * The number on a row: in red what calls on me (a DM's unread messages, mentions of me in a channel), as Discord
 * counts; a channel's other unread messages in the kit's neutral count (`quiet`).
 */
function UnreadCount({
  count,
  mentions = false,
  quiet = false,
}: {
  count: number;
  mentions?: boolean;
  quiet?: boolean;
}) {
  const { t } = useTranslation();
  const props = {
    role: "img",
    "aria-label": t(mentions ? "shell.unreadMentions" : "shell.unread", { count }),
    children: badgeCount(count),
  };
  return quiet ? (
    <CountChip className="sidebar__unread sidebar__unread--quiet" {...props} />
  ) : (
    <CountBadge className="sidebar__unread" {...props} />
  );
}

/**
 * The account button: your face with your presence badge; under the name, your line (or how you appear). It opens a
 * menu right above it: you on top (face, name, @ and how you appear, your line in a well, a plan near its limit), then
 * your status (how you appear, or what you're up to), your profile, your settings (Configurações › Sua conta) and
 * signing out. The face on top changes your photo, as Editar perfil's Trocar foto does. Deleting the account starts at
 * the bottom of Sua conta, not here beside Sair, where a slip would open it. It and adding a password keep their
 * dialogs here, in the address (`?account=delete`, `?account=password`) on any page: adding a password may ask for a
 * sign-in again, which comes back.
 *
 * In a personal workspace (`personal`, ADR 0159) it is the sidebar's top row (face, name and ▾, no foot) and its menu,
 * opening down, also holds what the workspace menu held for one person: Your account, Settings and the person's
 * workspaces. Mounted once either way: the dialogs live here.
 */
/** Mints the person's link to the referral service and leaves for it (ADR 0192), as `useOpenBilling` does. */
function useOpenReferrals() {
  const { t } = useTranslation();
  const api = useApi();
  const toast = useToast();
  const here = useRouterState({ select: (s) => s.location.pathname });
  return useMutation({
    mutationFn: () => api.account.referralsLink(here),
    onSuccess: ({ url }) => navigateAway(url),
    onError: () => toast.show(t("referrals.failed"), "error"),
    meta: { silent: true },
  });
}

function AccountMenu({ personal = false }: { personal?: boolean }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const compact = useMediaQuery(COMPACT_QUERY);
  const saveStatus = useSaveStatus();
  const [profile, setProfile] = useState(false);
  const [photo, setPhoto] = useState(false);
  const [phone, setPhone] = useState(false);
  const [account, setAccount] = useOpenParam("account");
  const [statusOpen, setStatusOpen] = useState(false);
  const mounted = {
    profile: useEverTrue(profile),
    photo: useEverTrue(photo),
    phone: useEverTrue(phone),
    email: useEverTrue(account === "email"),
    password: useEverTrue(account === "password"),
    delete: useEverTrue(account === "delete"),
  };
  // The app's "Show QR code" for this server (Preferences › Servers).
  useEffect(() => {
    if (takePhoneAsk()) setPhone(true);
    return onPhoneAsk(() => {
      takePhoneAsk();
      setPhone(true);
    });
  }, []);
  // Forgot password › Continue on this Mac (ADR 0158): signed in now, the new password it came for.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the account menu mounts
  useEffect(() => {
    if (sessionStore.get(STORAGE_KEYS.newPasswordAsk) !== "1") return;
    sessionStore.remove(STORAGE_KEYS.newPasswordAsk);
    setAccount("password");
  }, []);
  const handle = dir.memberById.get(me.user.id)?.handle;
  // How you appear to yourself, read as the members column reads it (hidden stays hidden), and your line.
  const shown = usePersonPresence(me.user.id);
  const picked = shown?.person.availability;
  const presence = shown?.presence ?? null;
  const presenceWord = presence ? t(`presence.${presence}`) : undefined;
  const availability = picked ?? availabilityOf(shown?.presence);
  const line = shown?.status ? personLine(shown.status) : null;
  // Under your name: your line, or how you appear (Online, Ocupado, Ausente, Oculto) when you wrote none (ADR 0084).
  const who = [me.user.name, line?.text ?? presenceWord].filter(Boolean).join(" · ");
  const under = Boolean(line || presenceWord);

  const { signOut } = useSignOut();
  const referrals = useAuthConfig().data?.referralsUrl;
  const openReferrals = useOpenReferrals();
  const openSettings = (section?: SettingsSection) =>
    void (section
      ? navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
      : navigate({ to: "/org/$orgId/settings", params: { orgId: org.id } }));
  // A dialog opens once the menu is gone and focus is back on this row, so closing the dialog lands here too.
  const afterMenu = useRef<(() => void) | null>(null);
  const openAfter = (open: () => void) => () => {
    afterMenu.current = open;
  };
  // How you appear, then what you're up to: the dialog, with your line in it when you wrote one (it shows on top).
  const statusChoices = (
    <>
      <MenuRadioGroup
        label={t("presence.appearAs")}
        value={availability}
        onValueChange={(v) => v !== availability && saveStatus({ availability: v as Availability })}
        options={AVAILABILITIES.map((a) => ({
          value: a,
          label: t(`presence.${presenceOfAvailability(a)}`),
          leading: <PresenceBadge presence={presenceOfAvailability(a)} size="lg" ring={false} />,
        }))}
      />
      <MenuSeparator />
      <MenuItem icon="message" onSelect={openAfter(() => setStatusOpen(true))}>
        {t("presence.placeholder")}
      </MenuItem>
    </>
  );

  return (
    <>
      <Menu
        side={personal ? "bottom" : "top"}
        className="profile-menu"
        onClosed={() => {
          afterMenu.current?.();
          afterMenu.current = null;
        }}
        trigger={
          personal ? (
            // On top, as the workspace's header is in a team's: the face (how you appear on it) and the name.
            <button
              type="button"
              className="sidebar__org-button sidebar__org-button--me"
              aria-label={`${t("shell.account")}: ${who}`}
              title={who}
            >
              <MyFace size="sm" presence={presence} presenceLabel={presenceWord} />
              <span className="sidebar__org-text">
                <span className="sidebar__org-name">{me.user.name}</span>
              </span>
              <Icon name="chevronDown" size={16} />
            </button>
          ) : (
            <button
              type="button"
              // The face stands beside the lines under it (your status line): the name's capitals at its top. A name
              // alone (while how you appear loads) centres on it.
              className={cx("sidebar__user", under && "ac-faceline")}
              aria-label={`${t("shell.account")}: ${who}`}
              title={who}
            >
              <MyFace size="sm" presence={presence} presenceLabel={presenceWord} />
              <span className="sidebar__user-text">
                <span className={cx("sidebar__user-name", under && "ac-captop")}>{me.user.name}</span>
                {line ? (
                  <StatusLine emoji={line.emoji} text={line.text} className="sidebar__user-line" />
                ) : (
                  presenceWord && <StatusLine text={presenceWord} className="sidebar__user-line" />
                )}
              </span>
            </button>
          )
        }
      >
        <div className="profile-card__head profile-menu__head">
          <MenuFace label={t("photo.change")} onSelect={openAfter(() => setPhoto(true))}>
            <MyFace size="lg" presence={presence} presenceLabel={presenceWord} />
          </MenuFace>
          <span className="list-col">
            <span className="profile-card__name ac-captop">{me.user.name}</span>
            <span className="small muted">{[handle && `@${handle}`, presenceWord].filter(Boolean).join(" · ")}</span>
          </span>
        </div>
        {line && shown?.status && (
          <div className="profile-card__status profile-menu__line">
            <span className="profile-card__status-emoji" aria-hidden="true">
              {line.emoji}
            </span>
            <span>
              {line.text}
              <small>{statusEndNote(t, i18n.language, shown.status.until, true)}</small>
            </span>
          </div>
        )}
        <PlanNearLimitItem />
        <MenuSeparator />
        {/* A phone has no room beside the menu for another one: there the choices are in it. */}
        {compact ? (
          <>
            {statusChoices}
            <MenuSeparator />
          </>
        ) : (
          <MenuSub icon="smile" label={t("presence.setStatus")}>
            {statusChoices}
          </MenuSub>
        )}
        <MenuItem icon="edit" onSelect={openAfter(() => setProfile(true))}>
          {t("shell.editProfile")}
        </MenuItem>
        {personal && (
          <MenuItem icon="person" onSelect={() => openSettings("account")}>
            {t("settings.section.account")}
          </MenuItem>
        )}
        {/* In a personal workspace: every section, what a team's workspace menu opens. In a team's: Your account. */}
        <MenuItem icon="settings" onSelect={() => openSettings(personal ? undefined : "account")}>
          {t("shell.settings")}
        </MenuItem>
        {referrals && (
          <MenuItem icon="coin" disabled={openReferrals.isPending} onSelect={() => openReferrals.mutate()}>
            {t("referrals.open")}
          </MenuItem>
        )}
        {import.meta.env.DEV && (
          <MenuItem icon="grid" onSelect={() => void navigate({ to: "/dev/gallery" })}>
            {t("shell.gallery")}
          </MenuItem>
        )}
        {personal && (
          <>
            <MenuSeparator />
            <MenuWorkspaces />
          </>
        )}
        <MenuSeparator />
        <MenuItem icon="arrowRight" danger onSelect={() => void signOut()}>
          {t("auth.signOut")}
        </MenuItem>
      </Menu>
      <SetStatusDialog open={statusOpen} onClose={() => setStatusOpen(false)} />
      <Suspense fallback={null}>
        {mounted.profile && <ProfileDialog focus={profile ? "name" : null} onClose={() => setProfile(false)} />}
        {mounted.photo && <ChangeAvatarDialog open={photo} onClose={() => setPhoto(false)} />}
        {mounted.phone && <OpenOnPhoneDialog open={phone} onClose={() => setPhone(false)} />}
        {mounted.email && <EmailDialog open={account === "email"} onClose={() => setAccount(null)} />}
        {mounted.password && <AddPasswordDialog open={account === "password"} onClose={() => setAccount(null)} />}
        {mounted.delete && <DeleteAccountDialog open={account === "delete"} onClose={() => setAccount(null)} />}
      </Suspense>
    </>
  );
}

/**
 * A workspace in your lists of them (ADR 0159): a personal one of yours is you, by your photo and your name, as its
 * sidebar shows you; with more than one, your photo and each one's own name (the same name on each would tell them
 * apart by nothing). Any other (a team's, or a personal one shared with you, whose face would be someone else's) by its
 * mark and its name.
 */
function useWorkspaceLook() {
  const { me } = useOrg();
  const mine = (id: string) => {
    const o = me.organizations.find((m) => m.id === id);
    return o !== undefined && isPersonal(o) && o.role === "owner";
  };
  const several = me.organizations.filter((o) => mine(o.id)).length > 1;
  return (
    o: { id: string; name: string; logo?: string | null; accent?: string | null },
    face: "sm" | "md",
    mark: number,
  ) =>
    mine(o.id)
      ? {
          leading: <Avatar kind="person" name={me.user.name} imageUrl={me.user.image} size={face} />,
          name: several ? o.name : me.user.name,
          sub: null,
          personal: true,
        }
      : {
          // Each workspace in its own accent: the engine's `sky` is the active one's.
          leading: <OrgMark logo={o.logo} accent={o.accent ?? null} size={mark} />,
          name: o.name,
          sub: null,
          personal: false,
        };
}

/**
 * Your workspaces in the account menu of a personal workspace (ADR 0159): the workspace menu's list, then New
 * workspace when the person may make one. In the desktop app (ADR 0154) by server, then Add workspace; New workspace
 * (it makes one here) sits under this server's workspaces only on a server of one's own, since on agentes.chat Add
 * workspace makes one (`offersNewWorkspace`). Mounted only while the menu is open: the counts load then. No role beside
 * each: one person's own workspaces.
 */
function MenuWorkspaces() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const look = useWorkspaceLook();
  const notes = workspaceNotes(t, i18n.language, me.organizations);
  const groups = useWorkspaceGroups({ orgs: me.organizations, currentOrgId: org.id });
  const api = useApi();
  const navigate = useNavigate();
  const go = (orgId: string) => void navigate({ to: "/org/$orgId", params: { orgId } });
  const newWorkspace = offersNewWorkspace(me.user.canCreateWorkspace, groups) && (
    <MenuItem icon="plus" onSelect={() => void navigate({ to: "/onboarding" })}>
      {t("shell.newWorkspace")}
    </MenuItem>
  );
  const addAccount = (
    <MenuItem
      icon="plus"
      description={t("shell.addAccountHint")}
      onSelect={() => void navigate({ to: "/login", search: { add: true } })}
    >
      {t("shell.addAccount")}
    </MenuItem>
  );
  if (groups)
    return (
      <>
        <MenuHeading>{t("shell.yourWorkspaces")}</MenuHeading>
        {groups.map((g) => (
          <Fragment key={groupKey(g)}>
            {groups.length > 1 && <MenuHeading>{groupTitle(t, g)}</MenuHeading>}
            {accountAlone(g) && (
              <MenuItem
                leading={<Avatar kind="person" name={g.account.name} size="sm" />}
                onSelect={() => void switchAccount(api, g.account.userId).catch(() => {})}
              >
                {g.account.name}
              </MenuItem>
            )}
            {g.rows.map((o) => {
              const shown = g.here ? look(o, "sm", 20) : look({ ...o, id: "" }, "sm", 20);
              return (
                <MenuItem
                  key={o.id}
                  leading={shown.leading}
                  description={[shown.sub, g.here ? notes.get(o.id) : null].filter(Boolean).join(" · ") || undefined}
                  hint={
                    o.current ? t("shell.youAreHere") : o.unread > 0 ? <CountChip>{o.unread}</CountChip> : undefined
                  }
                  onSelect={() => {
                    if (g.here) {
                      if (!o.current) go(o.id);
                    } else openElsewhere(api, g, o.id);
                  }}
                >
                  {shown.name}
                </MenuItem>
              );
            })}
            {g.here && newWorkspace}
          </Fragment>
        ))}
        {groups.some((g) => g.desktop) && (
          <MenuItem
            icon="plus"
            description={t("shell.addWorkspaceHint")}
            onSelect={() => void thisMac.addWorkspace().catch(() => {})}
          >
            {t("shell.addWorkspace")}
          </MenuItem>
        )}
        {addAccount}
      </>
    );
  return (
    <>
      <MenuHeading>{t("shell.yourWorkspaces")}</MenuHeading>
      {me.organizations.map((o) => {
        const shown = look(o, "sm", 20);
        return (
          <MenuItem
            key={o.id}
            leading={shown.leading}
            description={[shown.sub, notes.get(o.id)].filter(Boolean).join(" · ") || undefined}
            hint={o.id === org.id ? t("shell.youAreHere") : undefined}
            onSelect={() => o.id !== org.id && go(o.id)}
          >
            {shown.name}
          </MenuItem>
        );
      })}
      {newWorkspace}
      {addAccount}
    </>
  );
}

/** A group's key in "Your workspaces": a server has one group per account (ADR 0183). */
const groupKey = (g: WorkspaceGroup) => `${g.server} ${g.account?.userId ?? ""}`;

/**
 * A group's line in "Your workspaces" as words: its server in the desktop app (ADR 0154), and whose account it is
 * where a server has several (ADR 0183); outside the app there is one server, so the account alone.
 */
function groupTitle(t: TFunction, g: WorkspaceGroup): string {
  if (!g.desktop) return g.account?.email ?? g.name;
  const server = g.cloud ? g.name : `${g.name} · ${t("shell.yourServer")}`;
  return g.several && g.account ? `${server} · ${g.account.email}` : server;
}

/** Another account of this browser with no workspace yet: its own row is the way to it. */
const accountAlone = (g: WorkspaceGroup): g is WorkspaceGroup & { account: NonNullable<WorkspaceGroup["account"]> } =>
  g.sameServer && !g.here && g.account !== null && g.rows.length === 0;

/**
 * Opens a workspace that isn't the open account's: another account of this browser on this server (the browser moves
 * to it, ADR 0183), or another server of the desktop app (the window goes there, as the account it belongs to).
 */
function openElsewhere(api: ApiClient, g: WorkspaceGroup, orgId: string) {
  if (g.sameServer && g.account) void switchAccount(api, g.account.userId, `/org/${orgId}`).catch(() => {});
  else void thisMac.openWorkspace(g.server, orgId, g.account?.userId).catch(() => {});
}

/**
 * In the account menu, the one of your plans near or at its limit (from `PLAN_ALMOST`, 80%: "Quase no limite"), at
 * its limit first: its maker's mark, its name and its state, opening Configurações › Uso. Nothing otherwise. Your
 * accounts are read, and their usage looked up again (it comes back as `machine.updated`), when the menu opens.
 */
function PlanNearLimitItem() {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const api = useApi();
  const dir = useDirectory(org.id);
  const navigate = useNavigate();
  const plan = planNearLimit(ownPlanLines(t, useAiAccounts(org.id).data, dir.agents, me.user.id));
  useEffect(() => {
    void api.machines.refreshAccountUsage(org.id).catch(() => undefined);
  }, [api, org.id]);
  if (!plan) return null;
  return (
    <MenuItem
      leading={<ProviderLogo id={plan.logo} size="xs" />}
      hint={planWord(t, i18n.language, plan.usage)}
      onSelect={() =>
        void navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section: "usage" } })
      }
    >
      <span className="profile-menu__plan">{plan.name}</span>
    </MenuItem>
  );
}

/**
 * The workspace header ("Acme · 2 membros · 3 agentes") opens the workspace's
 * full-screen menu: invite, members, connectors,
 * agents' access, skills and settings as far as the role allows, then the
 * other workspaces to switch to.
 */
function WorkspaceMenu({ summary }: { summary: string | null }) {
  const { t } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const place = useServerPlace();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="sidebar__org-button"
        aria-haspopup="dialog"
        aria-label={t("shell.workspaceMenuOf", { name: org.name })}
        onClick={() => setOpen(true)}
      >
        <OrgMark logo={org.logo} className="sidebar__org-mark" />
        <span className="sidebar__org-text">
          <span className="sidebar__org-name">{org.name}</span>
          {(place || summary) && (
            <span className="sidebar__org-line">
              {/* Where it lives, before its counts: the Cloud, this computer or one's own server. */}
              {place && (
                <span className="sidebar__org-where">
                  <Icon name={SERVER_PLACE_ICON[place]} size={14} />
                  {t(`hosting.badge.${place}`)}
                </span>
              )}
              {summary && <span className="sidebar__org-meta">{summary}</span>}
            </span>
          )}
        </span>
        <Icon name="chevronDown" size={16} />
      </button>
      <MenuOverlay
        open={open}
        onOpenChange={setOpen}
        anchor={trigger}
        closeLabel={t("common.close")}
        backdrop={<MenuHorizon />}
        mark={<OrgMark logo={org.logo} size={82} />}
        title={org.name}
        meta={
          <>
            {summary}
            {/* The agents the summary counts: the right hand isn't one of them, so no face beside "0 agents". */}
            {dir.agents.some((a) => !isRightHand(a)) && (
              <span className="sidebar__menu-crew">
                {dir.agents
                  .filter((a) => !isRightHand(a))
                  .slice(0, 4)
                  .map((a) => (
                    <AgentAvatar key={a.id} agent={a} name={a.name} size="xs" />
                  ))}
              </span>
            )}
          </>
        }
      >
        <WorkspaceMenuOptions onDone={() => setOpen(false)} />
      </MenuOverlay>
    </>
  );
}

/** The workspace menu's options (mounted only while open: the counts load then). */
function WorkspaceMenuOptions({ onDone }: { onDone: () => void }) {
  const { t, i18n } = useTranslation();
  const { org, me } = useOrg();
  const look = useWorkspaceLook();
  const notes = workspaceNotes(t, i18n.language, me.organizations);
  const groups = useWorkspaceGroups({ orgs: me.organizations, currentOrgId: org.id });
  const api = useApi();
  const navigate = useNavigate();
  const overview = useOverview(org.id);
  const managesAgents = can(org, "manage_agents");
  const connections = useConnections(org.id);
  const skills = useSkills(org.id);
  const invite = useInviteDialog();
  const go = (section?: SettingsSection) => () => {
    onDone();
    void (section
      ? navigate({ to: "/org/$orgId/settings/$section", params: { orgId: org.id, section } })
      : navigate({ to: "/org/$orgId/settings", params: { orgId: org.id } }));
  };
  // The workspace's invite dialog (ADR 0090), over the page this menu was opened on.
  const inviteNow = () => {
    if (invite) {
      onDone();
      invite.open();
    } else go("members")();
  };
  const newWorkspace = offersNewWorkspace(me.user.canCreateWorkspace, groups) && (
    <MenuOverlayItem
      icon="plus"
      onSelect={() => {
        onDone();
        void navigate({ to: "/onboarding" });
      }}
    >
      {t("shell.newWorkspace")}
    </MenuOverlayItem>
  );
  const addAccount = (
    <MenuOverlayItem
      icon="plus"
      description={t("shell.addAccountHint")}
      onSelect={() => {
        onDone();
        void navigate({ to: "/login", search: { add: true } });
      }}
    >
      {t("shell.addAccount")}
    </MenuOverlayItem>
  );
  let key = 0;
  const next = () => String(++key);
  return (
    <>
      <MenuOverlayGroup label={t("shell.workspaceMenuOf", { name: org.name })}>
        {can(org, "invite_people") && (
          <MenuOverlayItem icon="plus" shortcut={next()} description={t("shell.inviteHint")} onSelect={inviteNow}>
            {t("shell.invite")}
          </MenuOverlayItem>
        )}
        <MenuOverlayItem icon="members" shortcut={next()} count={overview.data?.people} onSelect={go("members")}>
          {t("shell.members")}
        </MenuOverlayItem>
        <MenuOverlayItem
          icon="plug"
          shortcut={next()}
          count={connections.data?.length || undefined}
          onSelect={go("connectors")}
        >
          {t("settings.section.connectors")}
        </MenuOverlayItem>
        {managesAgents && (
          <MenuOverlayItem icon="agent" shortcut={next()} onSelect={go("access")}>
            {t("settings.section.access")}
          </MenuOverlayItem>
        )}
        <MenuOverlayItem icon="book" shortcut={next()} count={skills.data?.length || undefined} onSelect={go("skills")}>
          {t("settings.section.skills")}
        </MenuOverlayItem>
        <MenuOverlayItem icon="settings" shortcut={next()} onSelect={go()}>
          {t("shell.workspaceSettings")}
        </MenuOverlayItem>
      </MenuOverlayGroup>
      <MenuOverlayGroup heading={t("shell.yourWorkspaces")}>
        {groups ? (
          <>
            {/* The desktop app (ADR 0154): every server's workspaces, by server, each with its unread count. */}
            {groups.map((g) => (
              <Fragment key={groupKey(g)}>
                {groups.length > 1 && !g.desktop && (
                  // Outside the app there is one server: each group is one of the browser's accounts (ADR 0183).
                  <span className="sidebar__menu-server">{g.account?.email ?? g.name}</span>
                )}
                {groups.length > 1 && g.desktop && (
                  <span className="sidebar__menu-server" data-state={g.state}>
                    <Icon name={g.cloud ? "cloud" : g.thisComputer ? "computer" : "globe"} size={14} />
                    {g.thisComputer ? t("shell.serverHere") : g.name}
                    {g.several && g.account && <em>· {g.account.email}</em>}
                    {/* Its state as words in the line, never a pill (ADR 0158): stopped, offline since, signed out. */}
                    {g.state === "offline" ? (
                      <em className="sidebar__menu-server-state">
                        ·{" "}
                        {g.thisComputer
                          ? t("shell.serverStopped")
                          : t("shell.serverOffline", {
                              time: formatTime(i18n.language, new Date(g.offlineSince ?? Date.now()).toISOString()),
                            })}
                      </em>
                    ) : g.state === "signedOut" ? (
                      <>
                        <em className="sidebar__menu-server-state">· {t("shell.serverSignedOut")} ·</em>
                        <button
                          type="button"
                          className="ac-link"
                          onClick={() => {
                            onDone();
                            void thisMac.openServer(g.server).catch(() => thisMac.otherServer().catch(() => {}));
                          }}
                        >
                          {t("shell.serverSignIn")}
                        </button>
                      </>
                    ) : (
                      !g.cloud && !g.thisComputer && <em>· {t("shell.yourServer")}</em>
                    )}
                  </span>
                )}
                {accountAlone(g) && (
                  <MenuOverlayItem
                    leading={<Avatar kind="person" name={g.account.name} size="md" />}
                    onSelect={() => {
                      onDone();
                      void switchAccount(api, g.account.userId).catch(() => {});
                    }}
                  >
                    {g.account.name}
                  </MenuOverlayItem>
                )}
                {g.rows.map((o) => {
                  const here = g.here ? me.organizations.find((m) => m.id === o.id) : undefined;
                  const shown = look(here ? o : { ...o, id: "" }, "md", 32);
                  return (
                    <MenuOverlayItem
                      key={o.id}
                      leading={
                        // A server not answering: its last workspaces, dimmed.
                        <span className={g.state === "offline" ? "sidebar__menu-dim" : undefined}>{shown.leading}</span>
                      }
                      description={
                        here
                          ? [shown.personal ? shown.sub : t(`roles.${here.role}`), notes.get(o.id)]
                              .filter(Boolean)
                              .join(" · ") || undefined
                          : undefined
                      }
                      current={o.current}
                      hint={
                        o.current ? t("shell.youAreHere") : o.unread > 0 ? <CountChip>{o.unread}</CountChip> : undefined
                      }
                      onSelect={() => {
                        onDone();
                        if (!g.here) openElsewhere(api, g, o.id);
                        else if (!o.current) void navigate({ to: "/org/$orgId", params: { orgId: o.id } });
                      }}
                    >
                      {shown.name}
                    </MenuOverlayItem>
                  );
                })}
                {g.here && newWorkspace}
              </Fragment>
            ))}
            <MenuOverlaySeparator />
            {groups.some((g) => g.desktop) && (
              <MenuOverlayItem
                icon="plus"
                description={t("shell.addWorkspaceHint")}
                onSelect={() => {
                  onDone();
                  void thisMac.addWorkspace().catch(() => {});
                }}
              >
                {t("shell.addWorkspace")}
              </MenuOverlayItem>
            )}
            {addAccount}
          </>
        ) : (
          <>
            {me.organizations.map((o) => {
              const shown = look(o, "md", 32);
              return (
                <MenuOverlayItem
                  key={o.id}
                  leading={shown.leading}
                  description={
                    [shown.personal ? shown.sub : t(`roles.${o.role}`), notes.get(o.id)].filter(Boolean).join(" · ") ||
                    undefined
                  }
                  current={o.id === org.id}
                  hint={o.id === org.id ? t("shell.youAreHere") : undefined}
                  onSelect={() => {
                    onDone();
                    if (o.id !== org.id) void navigate({ to: "/org/$orgId", params: { orgId: o.id } });
                  }}
                >
                  {shown.name}
                </MenuOverlayItem>
              );
            })}
            <MenuOverlaySeparator />
            {newWorkspace}
            {addAccount}
          </>
        )}
      </MenuOverlayGroup>
    </>
  );
}
