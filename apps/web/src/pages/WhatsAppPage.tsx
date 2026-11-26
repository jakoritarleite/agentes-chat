import type {
  WhatsAppCartItem,
  WhatsAppConversation,
  WhatsAppMessage,
  WhatsAppOnPersonReply,
  WhatsAppPicture,
  WhatsAppSettings,
} from "@agenteschat/client";
import { useWhatsAppAction, useWhatsAppInbox, useWhatsAppThread } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt, dayLabel, formatTime } from "@agenteschat/client/lib/format";
import { whatsappMediaUrl, whatsappPreview } from "@agenteschat/client/lib/whatsapp";
import {
  Avatar,
  Button,
  CHAT_GIF_MAX,
  Chip,
  ChipButton,
  Composer,
  CountBadge,
  DayDivider,
  EmptyState,
  Field,
  FormActions,
  FormStack,
  Input,
  Message,
  MessageText,
  Radio,
  RadioGroup,
  SearchField,
  Segmented,
} from "@agenteschat/ui";
import { type CSSProperties, type FormEvent, Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { MESSAGE_STICKER } from "@/chat/ChatMedia";
import { AgentAvatar } from "@/components/AgentAvatar";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { ToLatest } from "@/components/ToLatest";
import { copyText } from "@/lib/context-menu";
import { useToast } from "@/lib/toast";
import "./whatsapp.css";

/** The client's number as WhatsApp gives it: digits only, shown with a plus. */
const shownNumber = (waId: string) => `+${waId}`;
const nameOf = (c: { name: string | null; waId: string }) => c.name ?? shownNumber(c.waId);

type Filter = "all" | "unread" | "paused";
const FILTERS: Record<Filter, (c: WhatsAppConversation) => boolean> = {
  all: () => true,
  unread: (c) => c.unread > 0,
  paused: (c) => c.agentPaused !== null,
};

/**
 * The WhatsApp tab (ADR 0243): the number's conversations on the left, the open one on the right as the app's chats
 * read (the client's words plain on the left, the business's in bubbles on the right, under who wrote them).
 */
export function WhatsAppPage() {
  const { org } = useOrg();
  const { t } = useTranslation();
  const inbox = useWhatsAppInbox(org.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const conversations = inbox.data?.conversations ?? [];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const digits = q.replace(/\D/g, "");
    return conversations.filter(
      (c) =>
        FILTERS[filter](c) &&
        (!q || (c.name ?? "").toLowerCase().includes(q) || (digits !== "" && c.waId.includes(digits))),
    );
  }, [conversations, search, filter]);
  const open = conversations.find((c) => c.id === openId) ?? null;

  if (inbox.isError) return <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />;
  if (!inbox.data) return <LoadingList />;
  const number = inbox.data.number;
  if (!number) {
    return (
      <EmptyState size="page" icon="message" title={t("whatsapp.none.title")}>
        {t("whatsapp.none.body")}
      </EmptyState>
    );
  }
  const count = (f: Filter) => conversations.filter(FILTERS[f]).length;
  const connected = number.status === "active";
  return (
    <div className="wa" data-open={open ? "" : undefined}>
      <aside className="wa__side" aria-label={t("whatsapp.listLabel")}>
        <div className="wa__side-top">
          <Segmented
            size="sm"
            block
            value={filter}
            onValueChange={setFilter}
            label={t("whatsapp.listLabel")}
            options={[
              { value: "all", label: t("whatsapp.filter.all") },
              { value: "unread", label: t("whatsapp.filter.unread"), count: count("unread") || undefined },
              { value: "paused", label: t("whatsapp.filter.paused"), count: count("paused") || undefined },
            ]}
          />
          <SearchField
            size="sm"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onClear={() => setSearch("")}
            clearLabel={t("whatsapp.searchClear")}
            placeholder={t("whatsapp.search")}
            aria-label={t("whatsapp.search")}
          />
        </div>
        {conversations.length === 0 ? (
          <p className="wa__quiet wa__side-empty">{t("whatsapp.noConversations")}</p>
        ) : (
          <ul className="wa__rows">
            {shown.map((c) => (
              <li key={c.id}>
                <ConversationRow conversation={c} selected={c.id === openId} onOpen={() => setOpenId(c.id)} />
              </li>
            ))}
          </ul>
        )}
      </aside>

      <section className="wa__main">
        <header className="wa__stats">
          <span className="wa__stat ac-iconline" data-tone={connected ? "ok" : "warn"}>
            <span className="wa__dot" aria-hidden="true" />
            {connected ? t("whatsapp.stats.connected") : t("whatsapp.stats.reconnect")}
          </span>
          <span className="wa__stat wa__stat--number">{number.label}</span>
          <span className="wa__stat">
            {t("whatsapp.stats.conversations")} <strong>{conversations.length}</strong>
          </span>
          <span className="wa__stat">
            {t("whatsapp.stats.unread")} <strong>{count("unread")}</strong>
          </span>
          <span className="wa__stat">
            {t("whatsapp.stats.paused")} <strong>{count("paused")}</strong>
          </span>
          {number.canManage && (
            <ChipButton className="wa__stats-end" icon="settings" onClick={() => setSettingsOpen((v) => !v)}>
              {t("whatsapp.settings.open")}
            </ChipButton>
          )}
        </header>
        {settingsOpen && number.canManage && (
          <SettingsForm
            orgId={org.id}
            connectionId={number.connectionId}
            sendKey={number.sendKey}
            settings={number.settings}
            onDone={() => setSettingsOpen(false)}
          />
        )}
        {open ? (
          <Thread key={open.id} orgId={org.id} conversation={open} onBack={() => setOpenId(null)} />
        ) : (
          <EmptyState size="panel" icon="message" title={t("whatsapp.pick")} />
        )}
      </section>
    </div>
  );
}

function ConversationRow({
  conversation: c,
  selected,
  onOpen,
}: {
  conversation: WhatsAppConversation;
  selected: boolean;
  onOpen: () => void;
}) {
  const { t, i18n } = useTranslation();
  const said = c.last ? whatsappPreview(t, c.last) : "";
  const snippet = !c.last || c.last.author === "client" ? said : t("whatsapp.you", { text: said });
  // The app's conversation row (a MediaRow): the face and the name with its time on one line, the last message and
  // what the row says of the agent under them at the row's full width.
  return (
    <button
      type="button"
      className="wa__row ac-mediarow"
      aria-current={selected ? "true" : undefined}
      data-unread={c.unread > 0 ? "" : undefined}
      onClick={onOpen}
    >
      <span className="ac-mediarow__face">
        <Avatar name={nameOf(c)} size="md" />
      </span>
      <span className="ac-mediarow__head">
        <b className="wa__name">{nameOf(c)}</b>
      </span>
      <small className="ac-mediarow__end wa__time">{clockAt(i18n.language, c.lastMessageAt)}</small>
      <span className="ac-mediarow__body">
        <span className="wa__row-line">
          <span className="wa__snippet">{snippet}</span>
          {c.unread > 0 && (
            <span className="ac-captail">
              <CountBadge className="sidebar__unread" aria-label={t("whatsapp.unread", { count: c.unread })}>
                {c.unread}
              </CountBadge>
            </span>
          )}
        </span>
        {c.agentPaused && <Chip tone="waiting">{t("whatsapp.paused.short")}</Chip>}
      </span>
    </button>
  );
}

/** Same author kind and person as the previous message, the same day, within five minutes: one run. */
const sameRun = (a: WhatsAppMessage | undefined, b: WhatsAppMessage) =>
  !!a &&
  (a.author === "client") === (b.author === "client") &&
  a.author === b.author &&
  a.agentId === b.agentId &&
  a.userName === b.userName &&
  a.at.slice(0, 10) === b.at.slice(0, 10) &&
  Date.parse(b.at) - Date.parse(a.at) < 5 * 60_000;

function Thread({
  orgId,
  conversation,
  onBack,
}: {
  orgId: string;
  conversation: WhatsAppConversation;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const thread = useWhatsAppThread(orgId, conversation.id);
  const act = useWhatsAppAction(orgId);
  const [draft, setDraft] = useState("");
  const list = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  const messages = thread.data?.messages ?? [];
  const info = thread.data?.conversation;
  const pause = info?.agentPaused ?? conversation.agentPaused;
  const canAnswer = info?.canAnswer ?? conversation.canAnswer;
  const name = nameOf(conversation);
  const who = useWho();

  const unread = conversation.unread;
  const { mutate } = act;
  useEffect(() => {
    if (unread > 0) mutate({ type: "read", conversationId: conversation.id });
  }, [unread, conversation.id, mutate]);
  const count = messages.length;
  const toEnd = () => list.current?.scrollTo({ top: list.current.scrollHeight });
  // New messages keep the end in view, unless the person scrolled up to read.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when a message arrives
  useEffect(() => {
    if (!away) toEnd();
  }, [count]);

  const failed = (error: unknown) => toast.show(errorText(t, error, i18n.language), "error");
  const send = (text: string) => {
    const body = text.trim();
    if (!body) return;
    act.mutate(
      { type: "answer", conversationId: conversation.id, text: body },
      { onSuccess: () => setDraft(""), onError: failed },
    );
  };

  return (
    <>
      <header className="wa__head">
        <Button
          size="sm"
          variant="ghost"
          icon="chevronLeft"
          iconOnly
          className="wa__back"
          aria-label={t("whatsapp.back")}
          onClick={onBack}
        />
        <div className="wa__who ac-mediarow">
          <span className="ac-mediarow__face">
            <Avatar name={name} size="md" />
          </span>
          <span className="ac-mediarow__head">
            <b>{name}</b>
            {conversation.name && <span className="ac-mediarow__meta">{shownNumber(conversation.waId)}</span>}
          </span>
          <span className="ac-mediarow__end ac-mediarow__end--wrap">
            <Button
              size="sm"
              variant={pause ? "primary" : "default"}
              disabled={act.isPending}
              onClick={() =>
                act.mutate({ type: "pause", conversationId: conversation.id, paused: !pause }, { onError: failed })
              }
            >
              {pause ? t("whatsapp.paused.resume") : t("whatsapp.paused.pause")}
            </Button>
          </span>
          <span className="ac-mediarow__body wa__chips">
            {pause ? (
              <Chip tone="waiting">
                {pause.until
                  ? t("whatsapp.paused.until", { time: clockAt(i18n.language, pause.until) })
                  : t("whatsapp.paused.yes")}
              </Chip>
            ) : (
              <Chip tone="done">{t("whatsapp.paused.no")}</Chip>
            )}
            {canAnswer && info?.answerUntil ? (
              <Chip tone="info">{t("whatsapp.window.open", { time: clockAt(i18n.language, info.answerUntil) })}</Chip>
            ) : (
              !canAnswer && <Chip>{t("whatsapp.window.closed")}</Chip>
            )}
          </span>
        </div>
      </header>

      <div className="wa__scroll">
        <div
          className="wa__messages"
          ref={list}
          aria-live="polite"
          onScroll={(e) => {
            const el = e.currentTarget;
            setAway(el.scrollHeight - el.scrollTop - el.clientHeight > el.clientHeight);
          }}
        >
          {thread.isError ? (
            <ErrorState error={thread.error} onRetry={() => void thread.refetch()} />
          ) : !thread.data ? (
            <LoadingList count={3} avatar />
          ) : (
            messages.map((m, i) => {
              const prev = messages[i - 1];
              const next = messages[i + 1];
              const newDay = !prev || prev.at.slice(0, 10) !== m.at.slice(0, 10);
              const grouped = !newDay && sameRun(prev, m);
              const endsRun = !next || !sameRun(m, next) || next.at.slice(0, 10) !== m.at.slice(0, 10);
              return (
                <Fragment key={m.id}>
                  {newDay && <DayDivider day={m.at}>{dayLabel(t, i18n.language, m.at)}</DayDivider>}
                  {m.author === "client" ? (
                    <Message
                      avatar={<Avatar name={name} />}
                      author={name}
                      time={formatTime(i18n.language, m.at)}
                      grouped={grouped}
                      bare={m.media !== null && !m.text}
                    >
                      <Body orgId={orgId} message={m} />
                    </Message>
                  ) : (
                    <>
                      {!grouped && <Byline message={m} />}
                      <Message
                        own
                        run={grouped ? (endsRun ? "end" : "mid") : endsRun ? "solo" : "start"}
                        avatar={null}
                        author={who(m)}
                        time={formatTime(i18n.language, m.at)}
                        grouped={grouped}
                        bare={m.media !== null && !m.text}
                      >
                        <Body orgId={orgId} message={m} />
                      </Message>
                      {m.status === "failed" && (
                        <p className="wa__failed">{t("whatsapp.status.failed", { error: m.error ?? "" })}</p>
                      )}
                    </>
                  )}
                </Fragment>
              );
            })
          )}
        </div>
        <ToLatest shown={away} count={0} mentionsMe={false} label={t("whatsapp.toLatest")} onClick={toEnd} />
      </div>

      <div className="wa__compose">
        {canAnswer ? (
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={send}
            disabled={act.isPending}
            label={t("whatsapp.answer.label")}
            placeholder={t("whatsapp.answer.placeholder", { name })}
            sendLabel={t("whatsapp.answer.send")}
          />
        ) : (
          <p className="wa__closed">{t("whatsapp.answer.closed")}</p>
        )}
      </div>
    </>
  );
}

/** A message's body: a catalog cart, or its picture with the caption under it, or its words. */
function Body({ orgId, message: m }: { orgId: string; message: WhatsAppMessage }) {
  if (m.items) return <Cart items={m.items} text={m.text} />;
  return (
    <>
      {m.media && <Picture orgId={orgId} message={m} media={m.media} />}
      {(m.text || !m.media) && <MessageText>{m.text}</MessageText>}
    </>
  );
}

/**
 * A photo or a sticker, from our server only: as large as it is up to the chat's GIFs (a sticker as the chat's), its
 * shape held before it loads so the thread doesn't jump. On its way from WhatsApp, a quiet box of the same frame.
 */
function Picture({ orgId, message: m, media }: { orgId: string; message: WhatsAppMessage; media: WhatsAppPicture }) {
  const { t } = useTranslation();
  const sticker = m.kind === "sticker";
  const alt = m.text?.trim() || t(sticker ? "whatsapp.picture.sticker" : "whatsapp.picture.photo");
  const size =
    media.state === "ready" && media.width && media.height ? { width: media.width, height: media.height } : null;
  // Inside a square of the box's side, so a tall photo is as tall as a wide one is wide; a panorama's frame stops at
  // 3:1 either way and the picture sits whole inside it, never a sliver of the thread.
  const box = sticker ? MESSAGE_STICKER : CHAT_GIF_MAX;
  const ratio = size ? Math.min(Math.max(size.width / size.height, 1 / 3), 3) : sticker ? 1 : 4 / 3;
  const style = {
    "--wa-pic-w": `${Math.round(Math.min(box, size?.width ?? box, box * ratio))}px`,
    "--wa-pic-ar": String(ratio),
  } as CSSProperties;
  if (media.state === "pending") {
    return (
      <span
        className="wa__picture"
        data-kind={m.kind}
        data-pending=""
        role="img"
        aria-label={alt}
        aria-busy="true"
        style={style}
      />
    );
  }
  return (
    <img
      className="wa__picture"
      data-kind={m.kind}
      src={whatsappMediaUrl(orgId, m.id)}
      alt={alt}
      width={size?.width}
      height={size?.height}
      loading="lazy"
      decoding="async"
      style={style}
    />
  );
}

/** A catalog cart: each item with its quantity and price, the total and the client's note. */
function Cart({ items, text }: { items: WhatsAppCartItem[]; text: string | null }) {
  const { t, i18n } = useTranslation();
  const currency = items.find((i) => i.currency)?.currency ?? "BRL";
  const money = (n: number) => new Intl.NumberFormat(i18n.language, { style: "currency", currency }).format(n);
  const total = items.reduce((sum, i) => sum + (i.price ?? 0) * i.quantity, 0);
  const note = /· note: ([\s\S]*)$/.exec(text ?? "")?.[1];
  return (
    <MessageText>
      <div className="wa__cart">
        <span className="wa__cart-title">{t("whatsapp.cart.title", { count: items.length })}</span>
        <ul className="wa__cart-items">
          {items.map((i) => (
            <li key={i.id} className="wa__cart-item">
              <span className="wa__cart-qty">{i.quantity}×</span>
              <span className="wa__cart-name" data-unnamed={i.name ? undefined : ""} title={i.name ? i.id : undefined}>
                {i.name ?? t("whatsapp.cart.unnamed", { id: i.id })}
              </span>
              {i.price !== null && <span className="wa__cart-price">{money(i.price * i.quantity)}</span>}
            </li>
          ))}
        </ul>
        <div className="wa__cart-total">
          <span>{t("whatsapp.cart.total")}</span>
          <strong>{money(total)}</strong>
        </div>
        {note && <p className="wa__cart-note">{t("whatsapp.cart.note", { note })}</p>}
      </div>
    </MessageText>
  );
}

/** Who wrote a business message: the agent's or person's name, or the WhatsApp Business app. */
function useWho() {
  const { t } = useTranslation();
  return (m: WhatsAppMessage) =>
    m.author === "agent"
      ? (m.agentName ?? t("whatsapp.author.agent"))
      : m.author === "person"
        ? (m.userName ?? t("whatsapp.author.person"))
        : m.author === "automation"
          ? t("whatsapp.author.automation")
          : t("whatsapp.author.phone");
}

/** Who answered, above a run of the business's messages ("Read · Zap ◉"); the time stays under the bubble. */
function Byline({ message: m }: { message: WhatsAppMessage }) {
  const { t } = useTranslation();
  const name = useWho()(m);
  return (
    <div className="wa__byline">
      {m.status !== "failed" && <span className="wa__quiet">{t(`whatsapp.status.${m.status}`, m.status)} ·</span>}
      <strong>{name}</strong>
      {m.author === "agent" ? (
        <AgentAvatar agentId={m.agentId ?? undefined} name={name} size="xs" />
      ) : (
        <Avatar name={name} size="xs" />
      )}
    </div>
  );
}

function SettingsForm({
  orgId,
  connectionId,
  sendKey,
  settings,
  onDone,
}: {
  orgId: string;
  connectionId: string;
  sendKey: string | null;
  settings: WhatsAppSettings;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const act = useWhatsAppAction(orgId);
  const [mode, setMode] = useState<WhatsAppOnPersonReply>(settings.onPersonReply);
  const [hours, setHours] = useState(String(settings.pauseHours));
  const [catalogId, setCatalogId] = useState(settings.catalogId ?? "");
  const [productLink, setProductLink] = useState(settings.productLink ?? "");
  const id = useId();
  const modes: [WhatsAppOnPersonReply, string][] = [
    ["pause", t("whatsapp.settings.pause")],
    ["pause_for", t("whatsapp.settings.pauseFor")],
    ["keep", t("whatsapp.settings.keep")],
  ];
  const save = (e: FormEvent) => {
    e.preventDefault();
    act.mutate(
      {
        type: "settings",
        settings: {
          onPersonReply: mode,
          ...(mode === "pause_for" ? { pauseHours: Number.parseInt(hours, 10) } : {}),
          catalogId: catalogId || null,
          productLink: productLink.trim() || null,
        },
      },
      { onSuccess: onDone, onError: (error) => toast.show(errorText(t, error, i18n.language), "error") },
    );
  };
  return (
    <form className="wa__settings" onSubmit={save}>
      <FormStack>
        <p className="wa__settings-title" id={`${id}-mode`}>
          {t("whatsapp.settings.title")}
        </p>
        {/* A list, not a segmented control: three choices of several words each never fit one line on a phone. */}
        <RadioGroup className="ac-list" aria-labelledby={`${id}-mode`} value={mode} onValueChange={setMode}>
          {modes.map(([m, label]) => (
            <label key={m} htmlFor={`${id}-${m}`} className="ac-list__row wa__mode">
              <span className="wa__mode-text">{label}</span>
              <Radio value={m} id={`${id}-${m}`} />
            </label>
          ))}
        </RadioGroup>
        {mode === "pause_for" && (
          <div className="wa__hours">
            <Input
              type="number"
              min={1}
              max={168}
              value={hours}
              onChange={(e) => setHours(e.target.value)}
              aria-label={t("whatsapp.settings.hours")}
            />
            <span aria-hidden="true">{t("whatsapp.settings.hours")}</span>
          </div>
        )}
      </FormStack>
      <FormStack>
        <p className="wa__settings-title">{t("whatsapp.catalog.title")}</p>
        <Field
          label={t("whatsapp.catalog.id")}
          hint={{ name: t("whatsapp.catalog.id"), text: t("whatsapp.catalog.idHint") }}
        >
          <Input
            inputMode="numeric"
            autoComplete="off"
            value={catalogId}
            onChange={(e) => setCatalogId(e.target.value.replace(/\D/g, ""))}
          />
        </Field>
        <Field
          label={t("whatsapp.catalog.link")}
          hint={{ name: t("whatsapp.catalog.link"), text: t("whatsapp.catalog.linkHint") }}
        >
          <Input
            type="url"
            placeholder="https://"
            value={productLink}
            onChange={(e) => setProductLink(e.target.value)}
          />
        </Field>
      </FormStack>
      {sendKey && (
        <SendKey address={`${window.location.origin}/api/webhooks/whatsapp/${connectionId}/send`} sendKey={sendKey} />
      )}
      <FormActions>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("whatsapp.settings.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={act.isPending}>
          {t("whatsapp.settings.save")}
        </Button>
      </FormActions>
    </form>
  );
}

/** The address and key the business's own scripts send through the number with (an order's status notice). */
function SendKey({ address, sendKey }: { address: string; sendKey: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const copy = (text: string) => void copyText(text, () => toast.show(t("whatsapp.sendKey.copied")));
  return (
    <FormStack>
      <p className="wa__settings-title">{t("whatsapp.sendKey.title")}</p>
      <p className="wa__quiet">{t("whatsapp.sendKey.help")}</p>
      <div className="wa__sendkey-row">
        <Input readOnly value={address} aria-label={t("whatsapp.sendKey.address")} />
        <Button type="button" onClick={() => copy(address)}>
          {t("whatsapp.sendKey.copy")}
        </Button>
      </div>
      <div className="wa__sendkey-row">
        <Input readOnly type="password" value={sendKey} aria-label={t("whatsapp.sendKey.key")} />
        <Button type="button" onClick={() => copy(sendKey)}>
          {t("whatsapp.sendKey.copy")}
        </Button>
      </div>
    </FormStack>
  );
}
