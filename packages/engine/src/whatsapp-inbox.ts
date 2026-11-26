import { timingSafeEqual } from "node:crypto";
import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, eq, inArray, isNull, schema, sql } from "@agenteschat/db";
import { type ConnectorConnection, type ConnectorDeps, openConnectionSecret } from "./connectors/connections";
import type { NativeApp } from "./connectors/native/types";
import { NativeError } from "./connectors/native/types";
import {
  conversationByNumber,
  DEFAULT_WHATSAPP_SETTINGS,
  ON_PERSON_REPLY,
  type OnPersonReply,
  pauseForPersonReply,
  sendWhatsApp,
  type WhatsAppCartItem,
  whatsappAgentAnswers,
  whatsappSendKey,
  whatsappSettingsOf,
  windowOpen,
} from "./connectors/native/whatsapp";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishListChanged } from "./events";
import { can, requirePermission } from "./organizations";

/**
 * The app's WhatsApp tab (ADR 0243): the workspace's number, its conversations with clients, each one's messages
 * with who wrote them, a person's answer from the app, the agent's pause per conversation and what a person's answer
 * does to it. Any member reads and answers, as they talk in channels; who manages connectors changes the settings.
 */

const { connectorConnections, whatsappConversations, whatsappMessages, whatsappSettings, agents, users } = schema;

export type WhatsAppInboxDeps = Pick<ConnectorDeps, "db" | "keyWrappers" | "http"> & {
  pubsub?: PubSub;
  /** This server's Meta app: the number's send key is shown to who manages connectors. */
  app?: NativeApp;
};

/** Messages a thread shows, the newest ones. */
const THREAD_MAX = 300;

/** The workspace's WhatsApp number: its team connection through this server's app, the newest live one. */
export async function whatsappConnectionOf(db: Database, orgId: string): Promise<ConnectorConnection | null> {
  const [row] = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.orgId, orgId),
        eq(connectorConnections.connector, "whatsapp"),
        eq(connectorConnections.authType, "api_key"),
        isNull(connectorConnections.revokedAt),
        isNull(connectorConnections.ownerUserId),
      ),
    )
    .orderBy(desc(connectorConnections.createdAt))
    .limit(1);
  return row ?? null;
}

const pauseOf = (c: { agentPausedAt: Date | null; agentPausedUntil: Date | null }, now: Date) =>
  whatsappAgentAnswers(c, now)
    ? null
    : { since: c.agentPausedAt?.toISOString() ?? null, until: c.agentPausedUntil?.toISOString() ?? null };

/** The tab's list: the number, its settings, and its conversations, the most recent first, with the last message. */
export async function whatsappInbox(
  deps: Pick<WhatsAppInboxDeps, "db" | "app">,
  actorId: string,
  orgId: string,
  now = new Date(),
) {
  const membership = await requirePermission(deps.db, actorId, orgId, "read");
  const connection = await whatsappConnectionOf(deps.db, orgId);
  if (!connection) return { number: null, conversations: [] };
  const rows = await deps.db
    .select()
    .from(whatsappConversations)
    .where(eq(whatsappConversations.connectionId, connection.id))
    .orderBy(desc(whatsappConversations.lastMessageAt))
    .limit(200);
  const ids = rows.map((r) => r.id);
  const last =
    ids.length === 0
      ? []
      : await deps.db
          .selectDistinctOn([whatsappMessages.conversationId], {
            conversationId: whatsappMessages.conversationId,
            author: whatsappMessages.author,
            text: whatsappMessages.text,
            status: whatsappMessages.status,
          })
          .from(whatsappMessages)
          .where(inArray(whatsappMessages.conversationId, ids))
          .orderBy(whatsappMessages.conversationId, desc(whatsappMessages.at));
  const unread =
    ids.length === 0
      ? []
      : await deps.db
          .select({ conversationId: whatsappMessages.conversationId, n: sql<number>`count(*)::int` })
          .from(whatsappMessages)
          .innerJoin(whatsappConversations, eq(whatsappConversations.id, whatsappMessages.conversationId))
          .where(
            and(
              inArray(whatsappMessages.conversationId, ids),
              eq(whatsappMessages.author, "client"),
              sql`${whatsappMessages.at} > coalesce(${whatsappConversations.readAt}, '-infinity'::timestamptz)`,
            ),
          )
          .groupBy(whatsappMessages.conversationId);
  const lastOf = new Map(last.map((m) => [m.conversationId, m]));
  const unreadOf = new Map(unread.map((u) => [u.conversationId, u.n]));
  return {
    number: {
      connectionId: connection.id,
      label: connection.accountLabel ?? connection.label,
      status: connection.status,
      settings: await whatsappSettingsOf(deps.db, connection.id),
      canManage: can(membership, "manage_connectors"),
      /** For the business's own scripts (`POST /api/webhooks/whatsapp/{connectionId}/send`): who manages only. */
      sendKey: can(membership, "manage_connectors") && deps.app ? whatsappSendKey(deps.app, connection.id) : null,
    },
    conversations: rows.map((c) => {
      const m = lastOf.get(c.id);
      return {
        id: c.id,
        waId: c.waId,
        name: c.name,
        lastMessageAt: c.lastMessageAt.toISOString(),
        last: m
          ? { author: m.author as "client" | "agent" | "person" | "phone", text: m.text, status: m.status }
          : null,
        unread: unreadOf.get(c.id) ?? 0,
        canAnswer: windowOpen(c.lastClientAt, now),
        agentPaused: pauseOf(c, now),
      };
    }),
  };
}

async function conversationIn(db: Database, orgId: string, conversationId: string) {
  const [row] = await db
    .select({ c: whatsappConversations, connection: connectorConnections })
    .from(whatsappConversations)
    .innerJoin(connectorConnections, eq(connectorConnections.id, whatsappConversations.connectionId))
    .where(
      and(
        eq(whatsappConversations.id, conversationId),
        eq(whatsappConversations.orgId, orgId),
        isNull(connectorConnections.revokedAt),
      ),
    );
  if (!row) throw new NotFoundError("Conversation not found");
  return row;
}

/** One conversation's last messages, oldest first, each with who wrote it. */
export async function whatsappThread(
  deps: Pick<WhatsAppInboxDeps, "db">,
  actorId: string,
  orgId: string,
  conversationId: string,
  now = new Date(),
) {
  await requirePermission(deps.db, actorId, orgId, "read");
  const { c } = await conversationIn(deps.db, orgId, conversationId);
  const rows = await deps.db
    .select({ m: whatsappMessages, agentName: agents.name, userName: users.name })
    .from(whatsappMessages)
    .leftJoin(agents, eq(agents.id, whatsappMessages.agentId))
    .leftJoin(users, eq(users.id, whatsappMessages.userId))
    .where(eq(whatsappMessages.conversationId, c.id))
    .orderBy(desc(whatsappMessages.at))
    .limit(THREAD_MAX);
  return {
    conversation: {
      id: c.id,
      waId: c.waId,
      name: c.name,
      canAnswer: windowOpen(c.lastClientAt, now),
      answerUntil: c.lastClientAt ? new Date(c.lastClientAt.getTime() + 24 * 3600_000).toISOString() : null,
      agentPaused: pauseOf(c, now),
    },
    messages: rows.reverse().map(({ m, agentName, userName }) => ({
      id: m.id,
      author: m.author as "client" | "agent" | "person" | "phone",
      agentId: m.agentId,
      agentName,
      userName,
      kind: m.kind,
      text: m.text,
      status: m.status,
      error: m.error,
      items: (m.items as WhatsAppCartItem[] | null) ?? null,
      at: m.at.toISOString(),
    })),
  };
}

/** A person answers a client from the app: sent as the number, kept as theirs, and the agent pauses as set. */
export async function answerWhatsAppClient(
  deps: WhatsAppInboxDeps,
  actorId: string,
  orgId: string,
  conversationId: string,
  text: string,
) {
  await requirePermission(deps.db, actorId, orgId, "read");
  const body = text.trim();
  if (body.length === 0 || body.length > 4096) throw new ValidationError("An answer has 1 to 4,096 characters");
  const { c, connection } = await conversationIn(deps.db, orgId, conversationId);
  const secret = await openConnectionSecret(deps.keyWrappers, connection);
  if (!secret) throw new ValidationError("The WhatsApp number needs reconnecting in Connectors", "connector.gone");
  try {
    await sendWhatsApp(
      { db: deps.db, http: deps.http ?? fetch, secret, connection },
      c.waId,
      { kind: "text", text: body },
      { author: "person", userId: actorId },
    );
  } catch (error) {
    if (error instanceof NativeError) throw new ValidationError(error.message, error.code);
    throw error;
  }
  await pauseForPersonReply(deps.db, connection.id, [c.id]);
  await deps.db.update(whatsappConversations).set({ readAt: new Date() }).where(eq(whatsappConversations.id, c.id));
  await publishListChanged(deps.pubsub, orgId, "whatsapp");
}

/** Pauses the agent on a conversation until someone resumes it, or lets it answer again. */
export async function setWhatsAppAgentPaused(
  deps: Pick<WhatsAppInboxDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  conversationId: string,
  paused: boolean,
) {
  await requirePermission(deps.db, actorId, orgId, "read");
  const { c } = await conversationIn(deps.db, orgId, conversationId);
  await deps.db
    .update(whatsappConversations)
    .set(
      paused ? { agentPausedAt: new Date(), agentPausedUntil: null } : { agentPausedAt: null, agentPausedUntil: null },
    )
    .where(eq(whatsappConversations.id, c.id));
  await publishListChanged(deps.pubsub, orgId, "whatsapp");
}

/** The person read a conversation up to now: its unread count goes. */
export async function markWhatsAppRead(
  deps: Pick<WhatsAppInboxDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  conversationId: string,
) {
  await requirePermission(deps.db, actorId, orgId, "read");
  const { c } = await conversationIn(deps.db, orgId, conversationId);
  const updated = await deps.db
    .update(whatsappConversations)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(whatsappConversations.id, c.id),
        sql`exists (select 1 from ${whatsappMessages} where ${whatsappMessages.conversationId} = ${c.id} and ${whatsappMessages.author} = 'client' and ${whatsappMessages.at} > coalesce(${whatsappConversations.readAt}, '-infinity'::timestamptz))`,
      ),
    )
    .returning({ id: whatsappConversations.id });
  if (updated.length > 0) await publishListChanged(deps.pubsub, orgId, "whatsapp");
}

/** What a person's answer does to the agent on the number (who manages connectors). */
export async function updateWhatsAppSettings(
  deps: Pick<WhatsAppInboxDeps, "db" | "pubsub">,
  actorId: string,
  orgId: string,
  input: { onPersonReply: OnPersonReply; pauseHours?: number },
) {
  await requirePermission(deps.db, actorId, orgId, "manage_connectors");
  if (!ON_PERSON_REPLY.includes(input.onPersonReply)) throw new ValidationError("Unknown setting");
  const pauseHours = Math.trunc(input.pauseHours ?? DEFAULT_WHATSAPP_SETTINGS.pauseHours);
  if (pauseHours < 1 || pauseHours > 168) throw new ValidationError("A pause lasts 1 to 168 hours");
  const connection = await whatsappConnectionOf(deps.db, orgId);
  if (!connection) throw new NotFoundError("No WhatsApp number is connected");
  await deps.db
    .insert(whatsappSettings)
    .values({ connectionId: connection.id, orgId, onPersonReply: input.onPersonReply, pauseHours })
    .onConflictDoUpdate({
      target: whatsappSettings.connectionId,
      set: { onPersonReply: input.onPersonReply, pauseHours, updatedAt: new Date() },
    });
  await publishListChanged(deps.pubsub, orgId, "whatsapp");
  return whatsappSettingsOf(deps.db, connection.id);
}

/** Whether the workspace has a WhatsApp number to show the tab for (the sidebar offers it only then). */
export async function hasWhatsAppNumber(db: Database, orgId: string) {
  return (await whatsappConnectionOf(db, orgId)) !== null;
}

/**
 * The business's own scripts sending through the number (`POST /api/webhooks/whatsapp/{connectionId}/send`): an
 * order's status notice, kept in the conversation as `automation`. The key is the connection's (`whatsappSendKey`),
 * compared in constant time. `onlyIfClientLast`: nothing goes when the business already wrote last (someone answered
 * the client meanwhile), and the answer says what it wrote. Past the 24-hour window, or the same words within
 * minutes, it is refused like any answer.
 */
export async function sendWhatsAppWithKey(
  deps: WhatsAppInboxDeps & { app?: NativeApp },
  connectionId: string,
  key: string | null,
  input: { to: string; text: string; onlyIfClientLast?: boolean },
): Promise<
  { sent: true; messageId: string | null } | { sent: false; reason: "business_wrote_last"; text: string | null }
> {
  const [connection] = /^[0-9a-f-]{36}$/i.test(connectionId)
    ? await deps.db
        .select()
        .from(connectorConnections)
        .where(
          and(
            eq(connectorConnections.id, connectionId),
            eq(connectorConnections.connector, "whatsapp"),
            isNull(connectorConnections.revokedAt),
          ),
        )
    : [];
  if (!deps.app || !connection) throw new NotFoundError("No WhatsApp number is listening here");
  const expected = whatsappSendKey(deps.app, connection.id);
  if (!key || key.length !== expected.length || !timingSafeEqual(Buffer.from(key), Buffer.from(expected))) {
    throw new ForbiddenError("This key doesn't send through this number");
  }
  const text = input.text.trim();
  if (text.length === 0 || text.length > 4096) throw new ValidationError("A message has 1 to 4,096 characters");
  if (input.onlyIfClientLast) {
    const conversation = await conversationByNumber(deps.db, connection.id, input.to);
    const [last] = conversation
      ? await deps.db
          .select({ author: whatsappMessages.author, text: whatsappMessages.text })
          .from(whatsappMessages)
          .where(eq(whatsappMessages.conversationId, conversation.id))
          .orderBy(desc(whatsappMessages.at))
          .limit(1)
      : [];
    if (last && last.author !== "client") return { sent: false, reason: "business_wrote_last", text: last.text };
  }
  const secret = await openConnectionSecret(deps.keyWrappers, connection);
  if (!secret) throw new ValidationError("The WhatsApp number needs reconnecting in Connectors", "connector.gone");
  try {
    const { wamid } = await sendWhatsApp(
      { db: deps.db, http: deps.http ?? fetch, secret, connection },
      input.to,
      { kind: "text", text },
      { author: "automation" },
    );
    await publishListChanged(deps.pubsub, connection.orgId, "whatsapp");
    return { sent: true, messageId: wamid };
  } catch (error) {
    if (error instanceof NativeError) throw new ValidationError(error.message, error.code);
    throw error;
  }
}
