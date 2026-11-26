import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import type { BlobStoreResolver, PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, gte, inArray, isNull, schema, sql } from "@agenteschat/db";
import { type ArtifactDeps, fileBytesOf } from "../../artifacts";
import { UUID } from "../../authority";
import { ConflictError, NotFoundError } from "../../errors";
import { publishListChanged } from "../../events";
import { assertStorageRoom, connectorBudgetLeft } from "../../limits";
import { fireRoutineEvent } from "../../routines";
import { replyThreadOf } from "../../runs";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "../../tools/types";
import { CONNECTOR_CATALOG, connectorScope, fillTitle } from "../catalog";
import {
  activeConnections,
  type ConnectorConnection,
  type ConnectorDeps,
  connectionSecret,
  dropVendorAccount,
  markToReconnect,
  openConnectionSecret,
  toolPrefixOfConnection,
} from "../connections";
import { exposedToolName } from "../mcp";
import { auditLabel, personalTool, usableConnections } from "../personal";
import { PRODUCT_PICTURE_TYPES } from "./media";
import { NATIVE_SERVICES } from "./services";
import { ingestTelegramUpdates, pollTelegram, type TgUpdate } from "./telegram";
import { type NativeCall, NativeError } from "./types";
import {
  fetchWhatsAppPicture,
  ingestWhatsApp,
  learnWhatsAppCatalog,
  pauseForPersonReply,
  type WaPayload,
  type WhatsAppHeard,
  whatsappAgentAnswers,
  whatsappCatalogNames,
  whatsappChallenge,
  whatsappSignatureOk,
} from "./whatsapp";

/** The answer an agent reads for a vendor's refusal: its words and one way out (`data.code`). */
export async function nativeFailure(
  deps: Pick<ConnectorDeps, "db">,
  connection: ConnectorConnection,
  error: unknown,
): Promise<ToolOutput> {
  if (!(error instanceof NativeError)) {
    return { content: `Failed: ${error instanceof Error ? error.message : String(error)}`, isError: true };
  }
  if (error.code === "connector.needs_reconnect") await markToReconnect(deps.db, connection, error.message);
  return {
    content: error.message,
    isError: true,
    data: { code: error.code, ...(error.retryAt ? { retryAt: error.retryAt.toISOString() } : {}) },
  };
}

/**
 * The tools of our own connectors (ADR 0170), one set per live connection of a `native` catalog entry, built as the
 * git tools are: the connection's scope, label and prefix, usage `via: "native"`, the catalog's `sensitive` and
 * approval title. "Aprovar sempre" is offered on a sensitive tool unless its catalog entry says `askAlways`.
 */
export function createNativeConnectorToolSource(
  deps: ConnectorDeps & {
    artifacts?: ArtifactDeps;
    /** Calls a workspace may make per month (UTC) by connector, where the vendor bills this server per call (X). */
    monthlyCaps?: Record<string, number>;
    /** Links a vendor fetches a Drive file from (`connectorMediaLinks`); none: no file goes by link. */
    media?: (orgId: string, artifactId: string) => Promise<string | null>;
    /** Lasting links to a catalog product's picture (`productPictureLinks`); none: only pictures on the web. */
    pictures?: (orgId: string, artifactId: string) => string | null;
  },
): ToolSource {
  const http = deps.http ?? fetch;
  return {
    name: "native-connectors",
    async tools(ctx) {
      const all = await activeConnections(ctx.db, ctx.orgId);
      const run = await usableConnections(
        ctx,
        all.filter((c) => CONNECTOR_CATALOG[c.connector]?.native && c.status !== "needs_reconnect"),
      );
      return run.connections.flatMap((connection) => {
        const def = CONNECTOR_CATALOG[connection.connector];
        const service = NATIVE_SERVICES[connection.connector];
        if (!def || !service) return [];
        // `meta-ads_…` would read as two words to the model: tool names take underscores only.
        const prefix = toolPrefixOfConnection(connection).replace(/-/g, "_");
        const named = auditLabel(connection);
        return Object.entries(service.tools).flatMap(([verb, tool]) => {
          const mapped = def.tools[verb];
          if (!mapped) return [];
          const built: ToolDefinition = {
            name: exposedToolName(prefix, verb),
            description: `[${named}${connection.accountLabel ? ` ${connection.accountLabel}` : ""}] ${tool.description}`,
            inputSchema: {
              type: "object",
              properties: tool.input.properties,
              ...(tool.input.required ? { required: tool.input.required } : {}),
              additionalProperties: false,
            },
            scope: connectorScope(def.id, mapped.scope),
            connectionId: connection.id,
            connector: { key: def.id, via: "native", tool: verb },
            connectorLabel: named,
            service: def.id,
            toolPrefix: prefix,
            sensitive: mapped.sensitive === true,
            ...(mapped.sensitive && !mapped.askAlways ? { rememberAs: verb } : {}),
            ahead: true,
            ...(tool.external ? { external: true } : {}),
            describe: (input) =>
              tool.describe?.(input, connection) ?? {
                title: mapped.title ? fillTitle(mapped.title, input) : `${def.label}: ${verb}`,
                detail: Object.entries(input)
                  .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
                  .join(" · "),
              },
            execute: (input, c) => runNative(connection, verb, input, c),
          };
          const held = personalTool(built, connection, run, mapped.scope.endsWith(".read"));
          return held ? [held] : [];
        });
      });
    },
  };

  async function runNative(
    connection: ConnectorConnection,
    verb: string,
    input: Record<string, unknown>,
    ctx: ToolContext,
  ) {
    const tool = NATIVE_SERVICES[connection.connector]?.tools[verb];
    if (!tool) return { content: `Unknown tool ${verb}`, isError: true };
    try {
      const cap = deps.monthlyCaps?.[connection.connector] ?? 0;
      if (cap > 0 && (await callsThisMonth(ctx.db, connection)) >= cap) {
        throw new NativeError(
          "connector.capped",
          `This workspace used its ${cap.toLocaleString("en")} ${connection.label} calls for this month (whoever runs this server set that cap). They come back on the 1st (UTC). Nothing was done.`,
        );
      }
      const most = tool.most?.(input) ?? 0;
      if (most > 0) {
        const vendor = CONNECTOR_CATALOG[connection.connector]?.label ?? connection.label;
        const refused = await connectorBudgetLeft(ctx.db, ctx.orgId, vendor, most);
        if (refused) throw new NativeError("connector.capped", refused);
      }
      const secret = await connectionSecret({ ...deps, db: ctx.db }, connection);
      if (!secret)
        throw new NativeError("connector.needs_reconnect", `${connection.label} has no sign-in: reconnect it.`);
      const actor = {
        type: "agent" as const,
        agentId: ctx.agentId,
        channelId: ctx.channelId,
        threadId: replyThreadOf(ctx),
        runId: ctx.runId,
      };
      const call: NativeCall = {
        secret,
        connection,
        http,
        db: ctx.db,
        ctx,
        file: async (id) => {
          if (!deps.artifacts) throw new NativeError("connector.failed", "The Drive isn't available on this server.");
          return fileBytesOf({ ...deps.artifacts, db: ctx.db }, actor, ctx.orgId, id);
        },
        mediaLink: async (id) => {
          await call.file(id);
          return deps.media ? deps.media(ctx.orgId, id) : null;
        },
        pictureLink: async (id) => {
          const file = await call.file(id);
          if (!PRODUCT_PICTURE_TYPES.has(file.contentType)) {
            throw new NativeError(
              "connector.refused",
              `${file.name} isn't a JPEG, PNG, WebP or GIF picture: a catalog shows only those.`,
            );
          }
          return deps.pictures ? deps.pictures(ctx.orgId, id) : null;
        },
      };
      const out = await tool.run(input, call);
      return { ...out, data: { connector: connection.connector, tool: verb, ...out.data } };
    } catch (error) {
      return nativeFailure({ db: ctx.db }, connection, error);
    }
  }
}

/** The workspace's calls of a connector this month, as the gateway counts them (`connector_usage_days`). */
async function callsThisMonth(db: Database, connection: ConnectorConnection) {
  const u = schema.connectorUsageDays;
  const month = new Date().toISOString().slice(0, 7);
  const [row] = await db
    .select({ calls: sql<number>`coalesce(sum(${u.calls}), 0)::int` })
    .from(u)
    .where(and(eq(u.orgId, connection.orgId), eq(u.connector, connection.connector), gte(u.day, `${month}-01`)));
  return row?.calls ?? 0;
}

// ── Telegram's updates (ADR 0170 §5) ─────────────────────────────────────────

const { connectorConnections } = schema;

/** The messages to the bot fire the routines listening to `telegram.message`, each once. */
async function fireTelegramRoutines(
  db: Database,
  connection: ConnectorConnection,
  heard: Awaited<ReturnType<typeof ingestTelegramUpdates>>,
) {
  let fired = 0;
  for (const m of heard) {
    fired += await fireRoutineEvent(
      { db },
      connection.orgId,
      "telegram.message",
      {
        summary: `${m.sender ?? "Someone"} wrote to ${connection.accountLabel ?? "the bot"} on Telegram${m.chatTitle ? ` (${m.chatTitle})` : ""}: ${m.text.slice(0, 200)}`,
        chat_id: m.chatId,
        chat: m.chatTitle,
        from: m.sender,
        text: m.text,
        message_id: m.messageId,
      },
      { dedupeKey: `telegram:${connection.id}:${m.updateId}` },
    );
  }
  return fired;
}

/**
 * `POST /api/webhooks/telegram/{connectionId}`: an update Telegram sends, with the secret `setWebhook` gave it in
 * `X-Telegram-Bot-Api-Secret-Token` (compared in constant time). Unknown connection or wrong secret: `NotFoundError`.
 */
export async function handleTelegramWebhook(
  deps: Pick<ConnectorDeps, "db" | "keyWrappers">,
  connectionId: string,
  given: string | null,
  raw: string,
): Promise<{ fired: number }> {
  const [connection] = UUID.test(connectionId)
    ? await deps.db
        .select()
        .from(connectorConnections)
        .where(
          and(
            eq(connectorConnections.id, connectionId),
            eq(connectorConnections.connector, "telegram"),
            isNull(connectorConnections.revokedAt),
          ),
        )
    : [];
  const secret = connection ? await openConnectionSecret(deps.keyWrappers, connection).catch(() => null) : null;
  const expected = secret?.webhookSecret ?? "";
  const same =
    !!given &&
    expected.length > 0 &&
    given.length === expected.length &&
    timingSafeEqual(Buffer.from(given), Buffer.from(expected));
  if (!connection || !same) throw new NotFoundError("No Telegram bot is listening here");
  const update = JSON.parse(raw) as TgUpdate;
  const heard = await ingestTelegramUpdates(deps.db, connection, [update]);
  return { fired: await fireTelegramRoutines(deps.db, connection, heard) };
}

// ── WhatsApp's webhook (ADR 0243) ────────────────────────────────────────────

/** A live WhatsApp connection by the id in its webhook address, or null. */
async function whatsappConnection(db: Database, connectionId: string) {
  if (!UUID.test(connectionId)) return null;
  const [row] = await db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.id, connectionId),
        eq(connectorConnections.connector, "whatsapp"),
        isNull(connectorConnections.revokedAt),
      ),
    );
  return row ?? null;
}

/**
 * `GET /api/webhooks/whatsapp/{connectionId}`: Meta checks the address with this connection's verify token and gets
 * its `hub.challenge` back. Any other call, or a server without the app: `NotFoundError`.
 */
export async function answerWhatsAppCheck(
  deps: Pick<ConnectorDeps, "db" | "oauthApps">,
  connectionId: string,
  query: Record<string, string | undefined>,
): Promise<string> {
  const app = deps.oauthApps?.whatsapp;
  const connection = app ? await whatsappConnection(deps.db, connectionId) : null;
  const challenge = app && connection ? whatsappChallenge(app, connection.id, query) : null;
  if (challenge === null) throw new NotFoundError("No WhatsApp number is listening here");
  return challenge;
}

/**
 * `POST /api/webhooks/whatsapp/{connectionId}`: what Meta sends for the number, signed with the app's secret
 * (`X-Hub-Signature-256`, checked before the body is read as JSON). Unknown connection or a bad signature:
 * `NotFoundError`. Keeps the messages and statuses, and pauses the agent on a conversation a person answered on the
 * phone's WhatsApp Business app, as the connection's settings say.
 */
export async function handleWhatsAppWebhook(
  deps: Pick<ConnectorDeps, "db" | "oauthApps" | "keyWrappers" | "http"> & {
    pubsub?: PubSub;
    log?: { warn(message: string, data?: Record<string, unknown>): void };
  },
  connectionId: string,
  signature: string | null,
  raw: string,
): Promise<{ heard: WhatsAppHeard[]; fired: number }> {
  const app = deps.oauthApps?.whatsapp;
  const connection = app ? await whatsappConnection(deps.db, connectionId) : null;
  if (!app || !connection || !whatsappSignatureOk(app, raw, signature)) {
    throw new NotFoundError("No WhatsApp number is listening here");
  }
  // A cart's item names come from the business's catalog, read with the number's own token.
  const catalogOf = async (order: Parameters<typeof whatsappCatalogNames>[2]) => {
    if (order.catalog_id) await learnWhatsAppCatalog(deps.db, connection, order.catalog_id);
    const secret = await openConnectionSecret(deps.keyWrappers, connection).catch(() => null);
    return secret ? whatsappCatalogNames(deps.http ?? fetch, secret, order, deps.log) : null;
  };
  const { fromClients, fromPhone } = await ingestWhatsApp(deps.db, connection, JSON.parse(raw) as WaPayload, catalogOf);
  await pauseForPersonReply(
    deps.db,
    connection.id,
    fromPhone.map((m) => m.conversationId),
  );
  // The open WhatsApp tabs read their list again: a message came in, a status moved, or the phone's app wrote.
  await publishListChanged(deps.pubsub, connection.orgId, "whatsapp");
  return { heard: fromClients, fired: await fireWhatsAppRoutines(deps.db, connection, fromClients) };
}

/**
 * Job `whatsapp.picture` (ADR 0243 §12): a photo's or a sticker's picture, downloaded from Meta with the number's
 * token and kept in the workspace's storage within its limits (its own bucket skipped), for the tab to show. A run
 * that finds the picture kept or given up, or the message gone, does nothing, so a retry converges. Meta's refusal
 * (media it no longer keeps, a revoked token), a file that isn't a picture or a full storage give it up at once; a
 * busy Meta or store is tried again until the last attempt. Either end tells the open tabs.
 */
export async function storeWhatsAppPicture(
  deps: Pick<ConnectorDeps, "db" | "keyWrappers" | "http"> & {
    blobs: BlobStoreResolver;
    pubsub?: PubSub;
    log?: { warn(message: string, data?: Record<string, unknown>): void };
  },
  messageId: string,
  options: { finalAttempt: boolean },
) {
  const m = schema.whatsappMessages;
  const [row] = await deps.db
    .select({ message: m, connection: connectorConnections })
    .from(m)
    .innerJoin(connectorConnections, eq(connectorConnections.id, m.connectionId))
    .where(eq(m.id, messageId));
  const media = row?.message.media;
  if (!row || media?.state !== "pending") return;
  const orgId = row.message.orgId;
  let settled: schema.WhatsAppMedia;
  try {
    const secret = await openConnectionSecret(deps.keyWrappers, row.connection);
    if (!secret) throw new NativeError("connector.needs_reconnect", "The WhatsApp number has no token.");
    const picture = await fetchWhatsAppPicture(deps.http ?? fetch, secret, media.metaId);
    const place = await deps.blobs.forOrg(orgId);
    if (place.storageConfigId === null) await assertStorageRoom(deps.db, orgId, picture.bytes.byteLength);
    const blobKey = `${place.prefix}whatsapp/${messageId}`;
    await place.store.put(blobKey, picture.bytes, { contentType: picture.contentType });
    settled = {
      state: "stored",
      storageConfigId: place.storageConfigId,
      blobKey,
      contentType: picture.contentType,
      bytes: picture.bytes.byteLength,
      width: picture.width,
      height: picture.height,
    };
  } catch (error) {
    const givenUp =
      error instanceof ConflictError ||
      (error instanceof NativeError && error.code !== "connector.failed" && error.code !== "connector.rate_limited");
    if (!givenUp && !options.finalAttempt) throw error;
    deps.log?.warn("whatsapp picture not kept", {
      messageId,
      error: error instanceof Error ? error.message : String(error),
    });
    settled = { state: "failed" };
  }
  await deps.db
    .update(m)
    .set({ media: settled })
    .where(and(eq(m.id, messageId), sql`${m.media}->>'state' = 'pending'`));
  await publishListChanged(deps.pubsub, orgId, "whatsapp");
}

/**
 * Clients' new messages fire the routines listening to `whatsapp.message`, each message once, each client in a line of
 * its own; not on a conversation where a person's answer paused the agent.
 */
async function fireWhatsAppRoutines(db: Database, connection: ConnectorConnection, heard: WhatsAppHeard[]) {
  if (heard.length === 0) return 0;
  const conversations = await db
    .select()
    .from(schema.whatsappConversations)
    .where(inArray(schema.whatsappConversations.id, [...new Set(heard.map((m) => m.conversationId))]));
  const byId = new Map(conversations.map((c) => [c.id, c]));
  const now = new Date();
  let fired = 0;
  for (const m of heard) {
    const conversation = byId.get(m.conversationId);
    if (!conversation || !whatsappAgentAnswers(conversation, now)) continue;
    fired += await fireRoutineEvent(
      { db },
      connection.orgId,
      "whatsapp.message",
      {
        summary: `${m.name ?? `+${m.waId}`} wrote to ${connection.accountLabel ?? "the number"} on WhatsApp: ${m.text.slice(0, 200)}`,
        to: m.waId,
        name: m.name,
        text: m.text,
        message_id: m.wamid,
      },
      { dedupeKey: `whatsapp:${connection.id}:${m.wamid}`, line: `whatsapp:${m.waId}` },
    );
  }
  return fired;
}

/** Bots on a server the internet doesn't reach: their updates by `getUpdates`, on the worker loop. */
export async function pollTelegramBots(deps: ConnectorDeps): Promise<number> {
  const bots = await deps.db
    .select()
    .from(connectorConnections)
    .where(
      and(
        eq(connectorConnections.connector, "telegram"),
        isNull(connectorConnections.revokedAt),
        eq(connectorConnections.status, "active"),
      ),
    );
  let fired = 0;
  for (const bot of bots) {
    const secret = await openConnectionSecret(deps.keyWrappers, bot).catch(() => null);
    if (!secret?.apiKey || secret.webhookSecret) continue;
    try {
      const heard = await pollTelegram(deps.db, bot, secret, deps.http ?? fetch);
      fired += await fireTelegramRoutines(deps.db, bot, heard);
    } catch (error) {
      if (error instanceof NativeError && error.code === "connector.needs_reconnect") {
        await markToReconnect(deps.db, bot, error.message);
      }
    }
  }
  return fired;
}

// ── Meta's callbacks (ADR 0170 §8) ──────────────────────────────────────────

/** Meta's `signed_request`: `<signature>.<payload>`, the signature an HMAC-SHA256 of the payload with an app's secret. */
export function metaSignedRequest(raw: string, appSecrets: string[]): { user_id?: string } | null {
  const [signature = "", payload = ""] = raw.split(".");
  const given = Buffer.from(signature, "base64url");
  const ok = appSecrets.some((secret) => {
    const expected = createHmac("sha256", secret).update(payload).digest();
    return expected.length === given.length && timingSafeEqual(expected, given);
  });
  if (!ok) return null;
  try {
    return JSON.parse(Buffer.from(payload, "base64url").toString()) as { user_id?: string };
  } catch {
    return null;
  }
}

const META_CONNECTORS = ["threads", "meta-ads"];

/**
 * `POST /api/webhooks/meta/deauthorize` and `/data-deletion`: a person removed this server's Threads or Meta Ads app
 * on Meta's side. Their connections go (nothing of theirs is kept but the audit's names); the data deletion answer
 * carries a confirmation code Meta shows them. `NotFoundError` for a request no app of ours signed.
 */
export async function handleMetaCallback(deps: Pick<ConnectorDeps, "db" | "oauthApps">, signedRequest: string) {
  const secrets = META_CONNECTORS.flatMap((c) => {
    const app = deps.oauthApps?.[c];
    return app ? [app.clientSecret] : [];
  });
  const claims = metaSignedRequest(signedRequest, secrets);
  if (!claims?.user_id) throw new NotFoundError("Not a request from this server's Meta apps");
  const removed = await dropVendorAccount(deps.db, META_CONNECTORS, String(claims.user_id));
  return {
    removed,
    confirmationCode: createHash("sha256").update(`${claims.user_id}:${Date.now()}`).digest("hex").slice(0, 16),
  };
}
