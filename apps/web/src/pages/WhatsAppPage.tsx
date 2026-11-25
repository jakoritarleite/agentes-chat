import type { WhatsAppConversation, WhatsAppMessage, WhatsAppOnPersonReply } from "@agenteschat/client";
import { useWhatsAppAction, useWhatsAppInbox, useWhatsAppThread } from "@agenteschat/client";
import { errorText } from "@agenteschat/client/lib/errors";
import { clockAt } from "@agenteschat/client/lib/format";
import { Button, EmptyState, Icon, Input, PageHeader, Segmented, Textarea } from "@agenteschat/ui";
import { type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { ErrorState, LoadingList } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { useToast } from "@/lib/toast";
import "./whatsapp.css";

/** "+55 35 98888-7777" as WhatsApp gives it: digits only, shown with a plus. */
const shownNumber = (waId: string) => `+${waId}`;

/** The WhatsApp tab (ADR 0243): the number's conversations with clients, who answered each message, and a person's answer. */
export function WhatsAppPage() {
  const { org } = useOrg();
  const { t, i18n } = useTranslation();
  const inbox = useWhatsAppInbox(org.id);
  const [openId, setOpenId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);

  const conversations = inbox.data?.conversations ?? [];
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) => (c.name ?? "").toLowerCase().includes(q) || c.waId.includes(q.replace(/\D/g, "") || q),
    );
  }, [conversations, search]);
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
  return (
    <div className="wa">
      <PageHeader
        title={t("whatsapp.title")}
        meta={number.status === "active" ? number.label : t("whatsapp.reconnect", { label: number.label })}
        actions={
          number.canManage ? (
            <Button size="sm" variant="ghost" icon="settings" onClick={() => setSettingsOpen((v) => !v)}>
              {t("whatsapp.settings.open")}
            </Button>
          ) : null
        }
      />
      {settingsOpen && number.canManage && (
        <SettingsForm
          orgId={org.id}
          onPersonReply={number.settings.onPersonReply}
          pauseHours={number.settings.pauseHours}
          onDone={() => setSettingsOpen(false)}
        />
      )}
      <div className="wa__body">
        <aside className="wa__list" aria-label={t("whatsapp.listLabel")}>
          <Input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t("whatsapp.search")}
            aria-label={t("whatsapp.search")}
          />
          {conversations.length === 0 ? (
            <p className="wa__quiet">{t("whatsapp.noConversations")}</p>
          ) : (
            <ul className="wa__rows">
              {shown.map((c) => (
                <li key={c.id}>
                  <ConversationRow
                    conversation={c}
                    selected={c.id === openId}
                    locale={i18n.language}
                    onOpen={() => setOpenId(c.id)}
                  />
                </li>
              ))}
            </ul>
          )}
        </aside>
        <section className="wa__thread">
          {open ? (
            <Thread key={open.id} orgId={org.id} conversation={open} onBack={() => setOpenId(null)} />
          ) : (
            <p className="wa__quiet wa__pick">{t("whatsapp.pick")}</p>
          )}
        </section>
      </div>
    </div>
  );
}

function ConversationRow({
  conversation: c,
  selected,
  locale,
  onOpen,
}: {
  conversation: WhatsAppConversation;
  selected: boolean;
  locale: string;
  onOpen: () => void;
}) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="wa__row"
      aria-current={selected ? "true" : undefined}
      onClick={onOpen}
      data-unread={c.unread > 0 ? "" : undefined}
    >
      <span className="wa__row-top">
        <span className="wa__name">{c.name ?? shownNumber(c.waId)}</span>
        <span className="wa__time">{clockAt(locale, c.lastMessageAt)}</span>
      </span>
      <span className="wa__row-bottom">
        <span className="wa__snippet">
          {c.last?.author === "client" ? c.last.text : c.last ? t("whatsapp.you", { text: c.last.text ?? "" }) : ""}
        </span>
        {c.agentPaused && <span className="wa__chip">{t("whatsapp.paused.short")}</span>}
        {c.unread > 0 && (
          <span className="wa__badge" title={t("whatsapp.unread", { count: c.unread })}>
            {c.unread}
          </span>
        )}
      </span>
    </button>
  );
}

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
  const end = useRef<HTMLDivElement>(null);
  const messages = thread.data?.messages ?? [];
  const info = thread.data?.conversation;
  const pause = info?.agentPaused ?? conversation.agentPaused;
  const canAnswer = info?.canAnswer ?? conversation.canAnswer;

  // Opening a conversation reads it; its new messages scroll into view.
  const unread = conversation.unread;
  const { mutate } = act;
  useEffect(() => {
    if (unread > 0) mutate({ type: "read", conversationId: conversation.id });
  }, [unread, conversation.id, mutate]);
  const count = messages.length;
  useEffect(() => {
    if (count > 0) end.current?.scrollIntoView({ block: "end" });
  }, [count]);

  const send = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text) return;
    act.mutate(
      { type: "answer", conversationId: conversation.id, text },
      {
        onSuccess: () => setDraft(""),
        onError: (error) => toast.show(errorText(t, error, i18n.language), "error"),
      },
    );
  };
  const togglePause = () =>
    act.mutate(
      { type: "pause", conversationId: conversation.id, paused: !pause },
      { onError: (error) => toast.show(errorText(t, error, i18n.language), "error") },
    );

  return (
    <>
      <header className="wa__thread-head">
        <Button
          size="sm"
          variant="ghost"
          icon="chevronLeft"
          iconOnly
          className="wa__back"
          aria-label={t("whatsapp.back")}
          onClick={onBack}
        />
        <div className="wa__who">
          <strong>{conversation.name ?? shownNumber(conversation.waId)}</strong>
          <span className="wa__quiet">
            {shownNumber(conversation.waId)} ·{" "}
            {!pause
              ? t("whatsapp.paused.no")
              : pause.until
                ? t("whatsapp.paused.until", { time: clockAt(i18n.language, pause.until) })
                : t("whatsapp.paused.yes")}
          </span>
        </div>
        <Button size="sm" variant={pause ? "primary" : "default"} onClick={togglePause} disabled={act.isPending}>
          {pause ? t("whatsapp.paused.resume") : t("whatsapp.paused.pause")}
        </Button>
      </header>
      <div className="wa__messages" aria-live="polite">
        {thread.isError ? (
          <ErrorState error={thread.error} onRetry={() => void thread.refetch()} />
        ) : !thread.data ? (
          <LoadingList count={3} avatar={false} />
        ) : (
          messages.map((m) => <Bubble key={m.id} message={m} locale={i18n.language} />)
        )}
        <div ref={end} />
      </div>
      {canAnswer ? (
        <form className="wa__composer" onSubmit={send}>
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) send(e);
            }}
            placeholder={t("whatsapp.answer.placeholder")}
            aria-label={t("whatsapp.answer.label")}
            maxLength={4096}
            rows={2}
          />
          <Button type="submit" variant="primary" disabled={act.isPending || draft.trim() === ""}>
            {t("whatsapp.answer.send")}
          </Button>
        </form>
      ) : (
        <p className="wa__closed">
          <Icon name="clock" /> {t("whatsapp.answer.closed")}
        </p>
      )}
    </>
  );
}

const STATUS_MARK: Record<string, string> = { sent: "✓", delivered: "✓✓", read: "✓✓" };

function Bubble({ message: m, locale }: { message: WhatsAppMessage; locale: string }) {
  const { t } = useTranslation();
  const ours = m.author !== "client";
  const who =
    m.author === "agent"
      ? (m.agentName ?? t("whatsapp.author.agent"))
      : m.author === "person"
        ? (m.userName ?? t("whatsapp.author.person"))
        : m.author === "phone"
          ? t("whatsapp.author.phone")
          : null;
  return (
    <div className="wa__bubble" data-ours={ours ? "" : undefined} data-author={m.author}>
      {who && <span className="wa__author">{who}</span>}
      <p className="wa__text">{m.text}</p>
      <span className="wa__stamp">
        {clockAt(locale, m.at)}
        {ours && m.status !== "failed" && (
          <span
            className="wa__ticks"
            role="img"
            data-read={m.status === "read" ? "" : undefined}
            aria-label={t(`whatsapp.status.${m.status}`, m.status)}
          >
            {STATUS_MARK[m.status] ?? ""}
          </span>
        )}
      </span>
      {m.status === "failed" && (
        <span className="wa__failed">{t("whatsapp.status.failed", { error: m.error ?? "" })}</span>
      )}
    </div>
  );
}

function SettingsForm({
  orgId,
  onPersonReply,
  pauseHours,
  onDone,
}: {
  orgId: string;
  onPersonReply: WhatsAppOnPersonReply;
  pauseHours: number;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const act = useWhatsAppAction(orgId);
  const [mode, setMode] = useState<WhatsAppOnPersonReply>(onPersonReply);
  const [hours, setHours] = useState(String(pauseHours));
  const save = (e: FormEvent) => {
    e.preventDefault();
    const n = Number.parseInt(hours, 10);
    act.mutate(
      { type: "settings", settings: { onPersonReply: mode, ...(mode === "pause_for" ? { pauseHours: n } : {}) } },
      {
        onSuccess: onDone,
        onError: (error) => toast.show(errorText(t, error, i18n.language), "error"),
      },
    );
  };
  return (
    <form className="wa__settings" onSubmit={save}>
      <p className="wa__settings-title">{t("whatsapp.settings.title")}</p>
      <Segmented
        value={mode}
        onValueChange={setMode}
        label={t("whatsapp.settings.title")}
        options={[
          { value: "pause", label: t("whatsapp.settings.pause") },
          { value: "pause_for", label: t("whatsapp.settings.pauseFor") },
          { value: "keep", label: t("whatsapp.settings.keep") },
        ]}
      />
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
      <div className="wa__settings-actions">
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("whatsapp.settings.cancel")}
        </Button>
        <Button type="submit" variant="primary" disabled={act.isPending}>
          {t("whatsapp.settings.save")}
        </Button>
      </div>
    </form>
  );
}
