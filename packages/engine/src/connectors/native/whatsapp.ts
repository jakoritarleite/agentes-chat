import { createHmac, timingSafeEqual } from "node:crypto";
import { readCapped } from "@agenteschat/adapters";
import { and, type Database, desc, eq, inArray, schema, sql } from "@agenteschat/db";
import { sniffImage } from "../../avatars";
import { imageSize } from "../../image-size";
import { enqueue } from "../../outbox";
import type { ToolOutput } from "../../tools/types";
import type { ConnectionSecret } from "../connections";
import {
  json,
  type NativeApp,
  type NativeCall,
  type NativeConnection,
  NativeError,
  type NativeErrorCode,
  type NativeService,
  type NativeTool,
  pageSize,
  str,
} from "./types";
import {
  BATCH_ENDED,
  type BatchAnswer,
  type BatchRequest,
  type BatchStatus,
  batchOutcome,
  CATALOG_BATCH_MAX,
  type CatalogMemory,
  COLLECTION_FIELDS,
  COLLECTION_MAX,
  type Collection,
  type CollectionInput,
  collectionFilter,
  collectionIdProblem,
  collectionOf,
  collectionProblem,
  collectionSavedText,
  describeCollectionRemove,
  describeCollectionSave,
  describeRemove,
  describeSave,
  type MetaSet,
  outcomeText,
  type ProductInput,
  productIdInput,
  productInput,
  productsProblem,
  removeRequests,
  saveRequests,
} from "./whatsapp-catalog";

/**
 * WhatsApp through this server's own Meta app (ADR 0243): a workspace connects its number with a system user's token,
 * and the Cloud API's webhook brings what clients write, the status of what was sent, and what the business wrote
 * on the WhatsApp Business app (`smb_message_echoes`, a number shared with the app). Meta keeps no history to read
 * back, so a conversation is these rows.
 */

const { whatsappConversations, whatsappMessages, whatsappSettings } = schema;
const API = "https://graph.facebook.com/v27.0";
/** Meta's customer service window: free-form answers only this long after the client's last message. */
export const WHATSAPP_WINDOW_MS = 24 * 3600_000;
const TEXT_MAX = 4096;
/** The same words to the same client inside this window are sent once (see `sendWhatsApp`). */
const REPEAT_MS = 10 * 60_000;
/** Meta's error codes for a send past the window, and for its rate limits. */
const OUTSIDE_WINDOW = 131047;
const RATE_LIMITED = new Set([4, 17, 613, 80007, 130429, 131048, 131056]);

interface GraphError {
  message?: string;
  code?: number;
  error_data?: { details?: string };
}

/** A refusal the Graph API answered, with what Meta said for the server's log: an agent reads `message`. */
class GraphRefusal extends NativeError {
  constructor(
    code: NativeErrorCode,
    message: string,
    readonly meta: { status: number; code: number | null; said: string },
    retryAt?: Date,
  ) {
    super(code, message, retryAt);
  }
}

/** One Graph API call. `writes`: a timeout may have happened on Meta's side. */
async function graph<T>(
  http: typeof fetch,
  token: string,
  path: string,
  init: { method?: "GET" | "POST" | "DELETE"; body?: unknown; query?: Record<string, string> } = {},
  writes = false,
): Promise<T> {
  const url = new URL(`${API}/${path.replace(/^\//, "")}`);
  for (const [k, v] of Object.entries(init.query ?? {})) url.searchParams.set(k, v);
  let res: Response;
  try {
    res = await http(url, {
      method: init.method ?? "GET",
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${token}`,
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch {
    throw writes
      ? new NativeError(
          "connector.unknown_result",
          "WhatsApp didn't answer in time: the message may have gone. Read the conversation (read_messages) before sending again.",
        )
      : new NativeError("connector.failed", "WhatsApp didn't answer. Try again in a minute.");
  }
  const answer = (await res.json().catch(() => ({}))) as { error?: GraphError } & T;
  if (res.ok && !answer.error) return answer;
  const error = answer.error ?? {};
  const said = (error.error_data?.details ?? error.message ?? `HTTP ${res.status}`).slice(0, 300);
  const meta = { status: res.status, code: error.code ?? null, said };
  if (error.code === 190 || res.status === 401) {
    throw new GraphRefusal(
      "connector.needs_reconnect",
      "Meta refused the WhatsApp token (expired or revoked): someone who manages connectors reconnects it with a new system user token.",
      meta,
    );
  }
  if (error.code === OUTSIDE_WINDOW) {
    throw new GraphRefusal(
      "connector.refused",
      "More than 24 hours have passed since this client last wrote: WhatsApp takes only a template message now (send_template). Nothing was sent.",
      meta,
    );
  }
  if ((error.code !== undefined && RATE_LIMITED.has(error.code)) || res.status === 429) {
    const at = new Date(Date.now() + 60_000);
    throw new GraphRefusal(
      "connector.rate_limited",
      `WhatsApp takes no more from this number for now: try again after ${at.toISOString().slice(11, 16)} UTC. Nothing was sent.`,
      meta,
      at,
    );
  }
  if (res.status >= 500)
    throw new GraphRefusal("connector.failed", "WhatsApp is busy right now. Try again in a minute.", meta);
  throw new GraphRefusal("connector.refused", `WhatsApp refused it: "${said}"`, meta);
}

const tokenOf = (secret: ConnectionSecret) => {
  if (!secret.apiKey)
    throw new NativeError("connector.needs_reconnect", "The WhatsApp token is missing: reconnect it.");
  return secret.apiKey;
};

const appToken = (app: NativeApp) => `${app.clientId}|${app.clientSecret}`;

// ── Webhook (Meta's GET check, the signature, the payload) ───────────────────

/** Where Meta sends a connection's webhook calls on this server. */
export const whatsappWebhookPath = (connectionId: string) => `/api/webhooks/whatsapp/${connectionId}`;

/**
 * The `hub.verify_token` of a connection: derived from the app's secret, so it is never stored, and the same when
 * Meta checks the address while the connection is still being saved.
 */
/**
 * The key the business's own scripts send through this number with (`POST …/whatsapp/{connection}/send`): derived
 * from the app's secret like the verify token, never stored, shown to who manages connectors.
 */
export const whatsappSendKey = (app: NativeApp, connectionId: string) =>
  createHmac("sha256", app.clientSecret).update(`whatsapp-send|${connectionId}`).digest("base64url");

export const whatsappVerifyToken = (app: NativeApp, connectionId: string) =>
  createHmac("sha256", app.clientSecret).update(`whatsapp-verify|${connectionId}`).digest("hex");

const sameText = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Meta's GET check: the `hub.challenge` to answer with, or null when the token isn't this connection's. */
export function whatsappChallenge(app: NativeApp, connectionId: string, query: Record<string, string | undefined>) {
  const token = query["hub.verify_token"] ?? "";
  if (query["hub.mode"] !== "subscribe" || !sameText(token, whatsappVerifyToken(app, connectionId))) return null;
  return query["hub.challenge"] ?? null;
}

/** `X-Hub-Signature-256`: the HMAC-SHA256 of the raw body under the app's secret, compared in constant time. */
export function whatsappSignatureOk(app: NativeApp, raw: string, header: string | null) {
  const given = header?.startsWith("sha256=") ? header.slice(7) : "";
  return given.length > 0 && sameText(given, createHmac("sha256", app.clientSecret).update(raw).digest("hex"));
}

interface WaMessage {
  from?: string;
  to?: string;
  id: string;
  timestamp?: string | number;
  type?: string;
  text?: { body?: string };
  /** `id`: Meta's media id, read back with the number's token (`fetchWhatsAppPicture`). */
  image?: { id?: string; mime_type?: string; caption?: string };
  sticker?: { id?: string; mime_type?: string };
  video?: { caption?: string };
  document?: { caption?: string; filename?: string };
  location?: { latitude?: number; longitude?: number; name?: string; address?: string };
  reaction?: { emoji?: string };
  button?: { text?: string };
  interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
  contacts?: { name?: { formatted_name?: string } }[];
  /** A cart sent from the business's catalog: each item by its catalog id (`retailer_id`), never by name. */
  order?: {
    catalog_id?: string;
    text?: string;
    product_items?: {
      product_retailer_id?: string;
      quantity?: number | string;
      item_price?: number | string;
      currency?: string;
    }[];
  };
}
interface WaStatus {
  id: string;
  status: string;
  timestamp?: string | number;
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
}
interface WaValue {
  metadata?: { phone_number_id?: string };
  contacts?: { wa_id?: string; profile?: { name?: string } }[];
  messages?: WaMessage[];
  statuses?: WaStatus[];
  message_echoes?: WaMessage[];
}
export interface WaPayload {
  object?: string;
  entry?: { id?: string; changes?: { field?: string; value?: WaValue }[] }[];
}

const atOf = (ts: string | number | undefined) => {
  const seconds = Number(ts);
  return Number.isFinite(seconds) && seconds > 0 ? new Date(seconds * 1000) : new Date();
};

const digits = (v: string) => v.replace(/\D/g, "");

/**
 * The kinds of message the tab shows as a picture (ADR 0243 §12): where Meta's media id is, and the tag an agent reads
 * before the caption in the message's text.
 */
const PICTURES = {
  image: { tag: "[photo]", id: (m: WaMessage) => m.image?.id },
  sticker: { tag: "[sticker]", id: (m: WaMessage) => m.sticker?.id },
} as const;
type PictureKind = keyof typeof PICTURES;
const isPicture = (kind: string | undefined): kind is PictureKind =>
  kind !== undefined && Object.hasOwn(PICTURES, kind);

/** A picture message's caption, its text without the tag an agent reads (`whatsappBody`); any other text as kept. */
export function whatsappCaption(kind: string, text: string | null): string | null {
  if (!isPicture(kind) || !text?.startsWith(PICTURES[kind].tag)) return text;
  return text.slice(PICTURES[kind].tag.length).trim() || null;
}

/** What a message says when it isn't text: "[photo] caption", "[location] …", the button the client tapped. */
export function whatsappBody(m: WaMessage, catalog: WhatsAppCatalog | null = null): string {
  const join = (tag: string, text?: string) => [tag, text].filter(Boolean).join(" ");
  switch (m.type) {
    case "text":
      return m.text?.body ?? "";
    case "image":
      return join(PICTURES.image.tag, m.image?.caption);
    case "video":
      return join("[video]", m.video?.caption);
    case "audio":
      return "[voice message]";
    case "sticker":
      return PICTURES.sticker.tag;
    case "document":
      return join(`[file ${m.document?.filename ?? ""}]`.replace(" ]", "]"), m.document?.caption);
    case "location": {
      const l = m.location ?? {};
      return join(
        "[location]",
        [l.name, l.address, `${l.latitude ?? "?"},${l.longitude ?? "?"}`].filter(Boolean).join(", "),
      );
    }
    case "reaction":
      return `[reacted ${m.reaction?.emoji ?? ""}]`.replace(" ]", "]");
    case "button":
      return m.button?.text ?? "[button]";
    case "interactive":
      return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "[answer]";
    case "contacts":
      return join("[contact]", m.contacts?.[0]?.name?.formatted_name);
    case "order":
      return catalogOrderBody(m.order, catalog);
    default:
      return `[${m.type ?? "message"}]`;
  }
}

/** One item of a catalog cart: its id in the catalog, and its name and price there when the feed has it. */
export interface WhatsAppCartItem {
  id: string;
  name: string | null;
  quantity: number;
  price: number | null;
  currency: string | null;
}

/** Names of the business's catalog items, by their id in the catalog (`retailer_id`). */
export type WhatsAppCatalog = Map<string, { name: string }>;

/** A cart's items as they came, each named from the catalog when it has the id. */
export function cartItems(order: WaMessage["order"], catalog: WhatsAppCatalog | null): WhatsAppCartItem[] {
  return (order?.product_items ?? []).map((i) => {
    const id = i.product_retailer_id ?? "?";
    const price = Number(i.item_price);
    return {
      id,
      name: catalog?.get(id)?.name ?? null,
      quantity: Number(i.quantity) || 1,
      price: Number.isFinite(price) ? price : null,
      currency: i.currency ?? null,
    };
  });
}

/**
 * A catalog cart as a line an agent can work from: each item's name (from the Meta catalog, when it could be read) and
 * catalog id, quantity and price, the total and the client's note. Meta sends ids only, never names.
 */
function catalogOrderBody(order: WaMessage["order"], catalog: WhatsAppCatalog | null): string {
  const items = cartItems(order, catalog);
  const money = (n: number) => n.toFixed(2);
  const total = items.reduce((sum, i) => sum + (i.price ?? 0) * i.quantity, 0);
  const currency = items.find((i) => i.currency)?.currency ?? "";
  const lines = items.map(
    (i) =>
      `${i.quantity}× ${i.name ? `${i.name} [${i.id}]` : i.id}${i.price === null ? "" : ` (${money(i.price)} ${i.currency ?? ""})`.replace(" )", ")")}`,
  );
  return [
    `[catalog order, ${items.length} ${items.length === 1 ? "item" : "items"}] ${lines.join(", ")}`,
    items.length > 0 ? `total ${money(total)} ${currency}`.trim() : "",
    order?.text ? `note: ${order.text}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A status only moves forward (a late `delivered` never undoes `read`); `failed` wins. */
const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, played: 3, failed: 4 };

/** The conversation of a client, made on their first message, with what Meta told of them. */
async function conversationOf(
  db: Database,
  connection: NativeConnection,
  waId: string,
  fields: { name?: string | null; at: Date; fromClient: boolean },
) {
  const [row] = await db
    .insert(whatsappConversations)
    .values({
      orgId: connection.orgId,
      connectionId: connection.id,
      waId,
      name: fields.name ?? null,
      lastMessageAt: fields.at,
      lastClientAt: fields.fromClient ? fields.at : null,
    })
    .onConflictDoUpdate({
      target: [whatsappConversations.connectionId, whatsappConversations.waId],
      set: {
        name: fields.name ? fields.name : sql`${whatsappConversations.name}`,
        lastMessageAt: sql`greatest(${whatsappConversations.lastMessageAt}, ${fields.at})`,
        ...(fields.fromClient
          ? { lastClientAt: sql`greatest(coalesce(${whatsappConversations.lastClientAt}, ${fields.at}), ${fields.at})` }
          : {}),
      },
    })
    .returning();
  if (!row) throw new Error("conversation not kept");
  return row;
}

export interface WhatsAppHeard {
  conversationId: string;
  waId: string;
  name: string | null;
  wamid: string;
  text: string;
}

/**
 * Keeps what a webhook call carries for this connection's number (each message once, by its `wamid`) and moves the
 * status of what was sent. Returns the new messages: from clients, and the ones written on the phone's app.
 */
export async function ingestWhatsApp(
  db: Database,
  connection: NativeConnection,
  payload: WaPayload,
  /** Names of a cart's items in the business's catalog, asked for only when a cart arrives (null: unreadable). */
  catalogOf: (order: NonNullable<WaMessage["order"]>) => Promise<WhatsAppCatalog | null> = async () => null,
): Promise<{ fromClients: WhatsAppHeard[]; fromPhone: WhatsAppHeard[] }> {
  const fromClients: WhatsAppHeard[] = [];
  const fromPhone: WhatsAppHeard[] = [];
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      // Other numbers of the same business account reach the app's one webhook too.
      if (value.metadata?.phone_number_id && value.metadata.phone_number_id !== connection.accountId) continue;
      const names = new Map((value.contacts ?? []).map((c) => [c.wa_id ?? "", c.profile?.name ?? null]));
      const keep = async (m: WaMessage, waId: string, author: "client" | "phone", into: WhatsAppHeard[]) => {
        const at = atOf(m.timestamp);
        const name = author === "client" ? (names.get(waId) ?? null) : null;
        const conversation = await conversationOf(db, connection, waId, { name, at, fromClient: author === "client" });
        const catalog = m.type === "order" && m.order ? await catalogOf(m.order) : null;
        const text = whatsappBody(m, catalog).slice(0, TEXT_MAX);
        const metaId = isPicture(m.type) ? PICTURES[m.type].id(m) : undefined;
        // The picture's job exists exactly when its message does: a call Meta sends again finds the row and adds none.
        const added = await db.transaction(async (tx) => {
          const rows = await tx
            .insert(whatsappMessages)
            .values({
              orgId: connection.orgId,
              connectionId: connection.id,
              conversationId: conversation.id,
              wamid: m.id,
              author,
              kind: m.type ?? "unknown",
              text,
              status: author === "client" ? "received" : "sent",
              ...(m.type === "order" ? { items: cartItems(m.order, catalog) } : {}),
              ...(metaId ? { media: { state: "pending", metaId } } : {}),
              at,
            })
            .onConflictDoNothing()
            .returning({ id: whatsappMessages.id });
          const [row] = rows;
          if (row && metaId) {
            await enqueue(tx, {
              orgId: connection.orgId,
              kind: WHATSAPP_PICTURE_JOB,
              payload: { messageId: row.id },
              maxAttempts: WHATSAPP_PICTURE_ATTEMPTS,
            });
          }
          return rows;
        });
        if (added.length > 0)
          into.push({ conversationId: conversation.id, waId, name: conversation.name, wamid: m.id, text });
      };
      if (change.field === "messages") {
        for (const m of value.messages ?? []) if (m.from) await keep(m, digits(m.from), "client", fromClients);
        for (const s of value.statuses ?? []) await moveStatus(db, connection, s);
      } else if (change.field === "smb_message_echoes") {
        for (const m of value.message_echoes ?? []) if (m.to) await keep(m, digits(m.to), "phone", fromPhone);
      }
    }
  }
  return { fromClients, fromPhone };
}

async function moveStatus(db: Database, connection: NativeConnection, s: WaStatus) {
  const rank = STATUS_RANK[s.status];
  if (!rank) return;
  const failure = s.errors?.[0];
  const error =
    s.status === "failed"
      ? (failure?.error_data?.details ?? failure?.message ?? failure?.title ?? "WhatsApp didn't deliver it").slice(
          0,
          300,
        )
      : null;
  await db
    .update(whatsappMessages)
    .set({ status: s.status, ...(error ? { error } : {}) })
    .where(
      and(
        eq(whatsappMessages.connectionId, connection.id),
        eq(whatsappMessages.wamid, s.id),
        sql`(case ${whatsappMessages.status} when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 when 'played' then 3 when 'failed' then 4 else 0 end) < ${rank}`,
      ),
    );
}

// ── Pictures (ADR 0243 §12) ──────────────────────────────────────────────────

/** Job: a photo's or a sticker's picture goes from Meta to the workspace's storage (`storeWhatsAppPicture`). */
export const WHATSAPP_PICTURE_JOB = "whatsapp.picture";
const WHATSAPP_PICTURE_ATTEMPTS = 5;
/** Meta's own limit on a picture sent on WhatsApp; a sticker is far smaller. */
const WHATSAPP_PICTURE_MAX_BYTES = 5 * 1024 * 1024;

/**
 * A message's picture from Meta: its media id gives a link that lives a few minutes and asks for the number's token
 * too. Refused (`connector.refused`) when Meta no longer has it (it keeps media about 30 days), when it is over
 * `WHATSAPP_PICTURE_MAX_BYTES`, or when its bytes aren't a JPEG, PNG or WebP picture, the only types served back.
 */
export async function fetchWhatsAppPicture(http: typeof fetch, secret: ConnectionSecret, metaId: string) {
  const token = tokenOf(secret);
  const info = await graph<{ url?: string; file_size?: number | string }>(http, token, encodeURIComponent(metaId));
  if (!info.url?.startsWith("https://"))
    throw new NativeError("connector.refused", "WhatsApp gave no link to the picture.");
  if (Number(info.file_size) > WHATSAPP_PICTURE_MAX_BYTES) {
    throw new NativeError("connector.refused", "The picture is larger than WhatsApp's 5 MB.");
  }
  let res: Response;
  try {
    res = await http(info.url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new NativeError("connector.failed", "WhatsApp didn't send the picture. Try again in a minute.");
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new NativeError(
      res.status >= 500 || res.status === 429 ? "connector.failed" : "connector.refused",
      `WhatsApp didn't send the picture (HTTP ${res.status}).`,
    );
  }
  const bytes = await readCapped(res, WHATSAPP_PICTURE_MAX_BYTES);
  if (!bytes) throw new NativeError("connector.refused", "The picture is larger than WhatsApp's 5 MB.");
  const contentType = sniffImage(bytes);
  if (!contentType) throw new NativeError("connector.refused", "The file isn't a JPEG, PNG or WebP picture.");
  const size = imageSize(bytes);
  return { bytes, contentType, width: size?.width ?? null, height: size?.height ?? null };
}

// ── Sending (the agent's tools, and a person's answer in the app) ────────────

/** Whether a client may get a free-form answer now: they wrote in the last 24 hours. */
export const windowOpen = (lastClientAt: Date | null, now = new Date()) =>
  lastClientAt !== null && now.getTime() - lastClientAt.getTime() < WHATSAPP_WINDOW_MS;

type Author =
  | { author: "agent"; agentId: string }
  | { author: "person"; userId: string }
  /** The business's own scripts through the number's send key (`whatsappSendKey`): an order's status notice. */
  | { author: "automation" };

/**
 * The ways one Brazilian mobile number is written: with and without the ninth digit after the area code. WhatsApp
 * keeps many older numbers without it (553599788656) while the business writes them with it (5535999788656): both
 * are the same client and the same conversation.
 */
export function waIdVariants(to: string): string[] {
  const d = digits(to);
  const br = /^55(\d{2})(\d{8,9})$/.exec(d);
  if (!br) return [d];
  const [, area, rest] = br as unknown as [string, string, string];
  if (rest.length === 9 && rest.startsWith("9")) return [d, `55${area}${rest.slice(1)}`];
  if (rest.length === 8 && /^[6-9]/.test(rest)) return [d, `55${area}9${rest}`];
  return [d];
}

/** A client's conversation by any way their number is written (`waIdVariants`). */
export async function conversationByNumber(db: Database, connectionId: string, to: string) {
  const [row] = await db
    .select()
    .from(whatsappConversations)
    .where(
      and(eq(whatsappConversations.connectionId, connectionId), inArray(whatsappConversations.waId, waIdVariants(to))),
    )
    .orderBy(desc(whatsappConversations.lastMessageAt))
    .limit(1);
  return row ?? null;
}

/** Sends a message to a client and keeps it in their conversation (refused past the 24-hour window for free text). */
export async function sendWhatsApp(
  means: { db: Database; http: typeof fetch; secret: ConnectionSecret; connection: NativeConnection },
  to: string,
  message: { kind: "text"; text: string } | { kind: "template"; name: string; language: string; params: string[] },
  by: Author,
  now = new Date(),
) {
  const { db, http, secret, connection } = means;
  if (digits(to).length < 8) throw new NativeError("connector.refused", `"${to}" isn't a WhatsApp number.`);
  if (!connection.accountId)
    throw new NativeError("connector.needs_reconnect", "The WhatsApp number isn't known: reconnect it.");
  const existing = await conversationByNumber(db, connection.id, to);
  // The number as WhatsApp knows this client, when they wrote before; else as given.
  const waId = existing?.waId ?? digits(to);
  if (existing && message.kind === "text") {
    // Two runs of the same agent (a routine's and a chat's) once sent a client the same summary 14 s apart, each
    // past the team's "already done" check: the same words to the same client within minutes go once.
    const [twin] = await db
      .select({ at: whatsappMessages.at })
      .from(whatsappMessages)
      .where(
        and(
          eq(whatsappMessages.conversationId, existing.id),
          inArray(whatsappMessages.author, ["agent", "person", "phone", "automation"]),
          eq(whatsappMessages.text, message.text.slice(0, TEXT_MAX)),
          sql`${whatsappMessages.at} > ${new Date(now.getTime() - REPEAT_MS)}`,
        ),
      )
      .limit(1);
    if (twin) {
      throw new NativeError(
        "connector.refused",
        `This exact text already went to this client ${Math.max(1, Math.round((now.getTime() - twin.at.getTime()) / 1000))} s ago: it wasn't sent again. Read the conversation (read_messages) before answering.`,
      );
    }
  }
  if (message.kind === "text" && !windowOpen(existing?.lastClientAt ?? null, now)) {
    throw new NativeError(
      "connector.refused",
      existing
        ? "More than 24 hours have passed since this client last wrote: WhatsApp takes only a template message now (send_template). Nothing was sent."
        : "This client has never written to the number: WhatsApp takes only a template message to start a conversation (send_template). Nothing was sent.",
    );
  }
  const body =
    message.kind === "text"
      ? { type: "text", text: { body: message.text, preview_url: true } }
      : {
          type: "template",
          template: {
            name: message.name,
            language: { code: message.language },
            ...(message.params.length > 0
              ? { components: [{ type: "body", parameters: message.params.map((text) => ({ type: "text", text })) }] }
              : {}),
          },
        };
  const answer = await graph<{ messages?: { id: string }[] }>(
    http,
    tokenOf(secret),
    `${connection.accountId}/messages`,
    { method: "POST", body: { messaging_product: "whatsapp", recipient_type: "individual", to: waId, ...body } },
    true,
  );
  const wamid = answer.messages?.[0]?.id ?? null;
  const conversation = existing ?? (await conversationOf(db, connection, waId, { at: now, fromClient: false }));
  if (existing) {
    await db.update(whatsappConversations).set({ lastMessageAt: now }).where(eq(whatsappConversations.id, existing.id));
  }
  const text =
    message.kind === "text" ? message.text : `[template ${message.name}] ${message.params.join(" · ")}`.trim();
  const [row] = await db
    .insert(whatsappMessages)
    .values({
      orgId: connection.orgId,
      connectionId: connection.id,
      conversationId: conversation.id,
      wamid,
      author: by.author,
      agentId: by.author === "agent" ? by.agentId : null,
      userId: by.author === "person" ? by.userId : null,
      kind: message.kind,
      text: text.slice(0, TEXT_MAX),
      status: "sent",
      at: now,
    })
    .onConflictDoNothing()
    .returning();
  return { wamid, conversationId: conversation.id, message: row ?? null };
}

const toInput = {
  type: "string",
  minLength: 8,
  maxLength: 20,
  description: "The client's WhatsApp number in international form, as list_chats gives it (5511999998888).",
} as const;

const AUTHORS: Record<string, string> = {
  agent: "the agent",
  person: "a person in the app",
  phone: "the WhatsApp Business app",
  automation: "an automatic notice",
};

const sent = (what: string, wamid: string | null): ToolOutput => ({
  content: `${what}${wamid ? ` (${wamid})` : ""}.`,
  data: { messageId: wamid },
});

// ── The catalog (ADR 0243 §13) ───────────────────────────────────────────────

/** How long a catalog change is followed for Meta's verdict before the agent is told to read it later. */
const BATCH_POLLS = 6;
const BATCH_POLL_MS = 2000;

/** The catalog the number sells from: the settings', since Meta tells a coexistence number's catalog to nobody. */
async function sellingCatalog(call: NativeCall) {
  const settings = await whatsappSettingsOf(call.db, call.connection.id);
  if (!settings.catalogId) {
    throw new NativeError(
      "connector.refused",
      "This number's Meta catalog isn't known yet: someone who manages connectors types its id in the WhatsApp tab's settings (Commerce Manager shows it), or it is learned from the first cart a client sends.",
    );
  }
  rememberCollections(call.connection.id, settings.catalogId, []);
  return { catalogId: settings.catalogId, productLink: settings.productLink };
}

/** A Graph call on the catalog: Meta's refusal in its words, and what Meta's side needs when it is a permission. */
async function catalogGraph<T>(call: NativeCall, path: string, init: Parameters<typeof graph>[3] = {}) {
  try {
    return await graph<T>(call.http, tokenOf(call.secret), path, init);
  } catch (error) {
    if (!(error instanceof GraphRefusal) || error.code !== "connector.refused") throw error;
    const code = error.meta.code ?? 0;
    const permission = code === 10 || (code >= 200 && code < 300);
    throw new NativeError(
      "connector.refused",
      `Meta refused it: "${error.meta.said}".${permission ? " The number's system user needs this catalog with Manage catalog (Meta's Business settings, the system user's assets)." : ""}`,
    );
  }
}

/** Which of these content ids the catalog already has, with their names (remembered for the next cart and card). */
async function existingProducts(call: NativeCall, catalogId: string, ids: string[]) {
  const page = await catalogGraph<{ data?: { retailer_id?: string; name?: string }[] }>(call, `${catalogId}/products`, {
    query: {
      fields: "retailer_id,name",
      filter: JSON.stringify({ retailer_id: { is_any: ids } }),
      limit: String(ids.length),
    },
  });
  const found = new Map(
    (page.data ?? []).flatMap((p): [string, string | undefined][] => (p.retailer_id ? [[p.retailer_id, p.name]] : [])),
  );
  rememberCatalogNames(
    catalogId,
    [...found].flatMap(([id, name]): [string, string][] => (name ? [[id, name]] : [])),
  );
  return found;
}

/** A collection of this catalog by its id; one of another catalog is refused, since Meta would change it all the same. */
async function collectionAt(call: NativeCall, catalogId: string, id: string): Promise<Collection> {
  const set = await catalogGraph<MetaSet & { product_catalog?: { id?: string } }>(call, encodeURIComponent(id), {
    query: { fields: `${COLLECTION_FIELDS},product_catalog` },
  });
  if (set.product_catalog?.id !== catalogId) {
    throw new NativeError(
      "connector.refused",
      `The collection ${id} isn't in this number's catalog: read its collections with catalog_collections and use one of their ids. Nothing was changed.`,
    );
  }
  return collectionOf(set);
}

/** Sends a batch, then follows it a little while (Meta processes it after answering): what became of each product. */
async function runBatch(call: NativeCall, catalogId: string, requests: BatchRequest[]) {
  const answer = await catalogGraph<BatchAnswer>(call, `${catalogId}/items_batch`, {
    method: "POST",
    body: { item_type: "PRODUCT_ITEM", allow_upsert: true, requests },
  });
  const handle = answer.handles?.[0];
  let status: BatchStatus | null = null;
  for (let tries = 0; handle && tries < BATCH_POLLS; tries++) {
    if (tries > 0) await Bun.sleep(BATCH_POLL_MS);
    const page = await catalogGraph<{ data?: BatchStatus[] }>(call, `${catalogId}/check_batch_request_status`, {
      query: { handle },
    });
    status = page.data?.[0] ?? null;
    if (status?.status && BATCH_ENDED.has(status.status)) break;
  }
  return batchOutcome(
    requests.map((r) => r.data.id),
    answer,
    status,
  );
}

const productsOf = (input: Record<string, unknown>): ProductInput[] =>
  (Array.isArray(input.products) ? (input.products as ProductInput[]) : []).map((p) => ({ ...p, id: p.id.trim() }));

const idsOf = (input: Record<string, unknown>) => [
  ...new Set((Array.isArray(input.ids) ? input.ids : []).map((id) => str(id).trim())),
];

/** A new product's brand when the agent gives none: the business's name on WhatsApp, without its number. */
const brandOf = (connection: NativeConnection) =>
  (connection.accountLabel ?? connection.label).replace(/\s*\([^()]*\)$/, "");

const collectionIdInput = {
  type: "string",
  pattern: "^[0-9]{1,30}$",
  description: "The collection's id, from catalog_collections.",
} as const;

const collectionInputOf = (input: Record<string, unknown>): CollectionInput => ({
  ...(typeof input.id === "string" && input.id.trim() ? { id: input.id.trim() } : {}),
  ...(typeof input.name === "string" ? { name: input.name.trim() } : {}),
  ...(Array.isArray(input.products) ? { products: [...new Set(input.products.map((id) => str(id).trim()))] } : {}),
});

const SHOWN_UNCONFIRMED =
  "Whether WhatsApp shows a collection made this way on a number shared with the WhatsApp Business app isn't confirmed: after the first one, ask the person to open the business's catalog on a phone and tell you whether it shows.";

interface MetaProduct {
  retailer_id?: string;
  name?: string;
  description?: string;
  price?: string;
  currency?: string;
  availability?: string;
  image_url?: string;
  url?: string;
}

const tools: Record<string, NativeTool> = {
  list_chats: {
    external: true,
    description:
      "The number's WhatsApp conversations, the most recent first: each client's number (`to` for the other tools), the name on their profile, when they last wrote, and whether a free-form answer is still allowed (within 24 hours of their last message).",
    input: { properties: {} },
    async run(_input, call) {
      const rows = await call.db
        .select()
        .from(whatsappConversations)
        .where(eq(whatsappConversations.connectionId, call.connection.id))
        .orderBy(desc(whatsappConversations.lastMessageAt))
        .limit(50);
      if (rows.length === 0) {
        return {
          content: `No client has written to ${call.connection.accountLabel ?? "the number"} since it was connected.`,
        };
      }
      return json(
        rows.map((r) => ({
          to: r.waId,
          name: r.name,
          last_message_at: r.lastMessageAt.toISOString(),
          client_last_wrote_at: r.lastClientAt?.toISOString() ?? null,
          can_answer_freely: windowOpen(r.lastClientAt),
        })),
      );
    },
  },
  read_messages: {
    external: true,
    description:
      "The last messages of one WhatsApp conversation, oldest first: what the client wrote and what was answered (by an agent, by a person in the app, or on the phone's WhatsApp Business app), with each answer's delivery status. Only what came since the number was connected.",
    input: {
      properties: {
        to: toInput,
        limit: { type: "integer", minimum: 1, maximum: 50, description: "How many (default 10)." },
      },
      required: ["to"],
    },
    async run(input, call) {
      const rows = await call.db
        .select({ m: whatsappMessages, name: whatsappConversations.name })
        .from(whatsappMessages)
        .innerJoin(whatsappConversations, eq(whatsappConversations.id, whatsappMessages.conversationId))
        .where(
          and(
            eq(whatsappMessages.connectionId, call.connection.id),
            inArray(whatsappConversations.waId, waIdVariants(str(input.to))),
          ),
        )
        .orderBy(desc(whatsappMessages.at))
        .limit(pageSize(input.limit));
      if (rows.length === 0) return { content: "Nothing in this conversation yet." };
      return json(
        rows.reverse().map(({ m, name }) => ({
          from: m.author === "client" ? (name ?? "the client") : AUTHORS[m.author],
          text: m.text,
          at: m.at.toISOString(),
          ...(m.author === "client" ? {} : { status: m.status, ...(m.error ? { error: m.error } : {}) }),
        })),
      );
    },
  },
  send_message: {
    description:
      "Answer a client on WhatsApp, as the business's number: plain text up to 4,096 characters. Only within 24 hours of the client's last message; after that, or to someone who never wrote, use send_template.",
    input: {
      properties: { to: toInput, text: { type: "string", minLength: 1, maxLength: TEXT_MAX } },
      required: ["to", "text"],
    },
    async run(input, call) {
      const { wamid } = await sendWhatsApp(
        call,
        str(input.to),
        { kind: "text", text: str(input.text) },
        {
          author: "agent",
          agentId: call.ctx.agentId,
        },
      );
      return sent("Sent", wamid);
    },
  },
  send_template: {
    description:
      "Send an approved WhatsApp message template: the only message WhatsApp takes past the 24-hour window or to start a conversation. Meta bills it. `params` fill the template's body placeholders in order ({{1}}, {{2}}…).",
    input: {
      properties: {
        to: toInput,
        template: { type: "string", minLength: 1, maxLength: 512, description: "The template's name, as approved." },
        language: {
          type: "string",
          minLength: 2,
          maxLength: 10,
          description: "Its language code, such as pt_BR or en_US.",
        },
        params: { type: "array", items: { type: "string", maxLength: 1024 }, maxItems: 20 },
      },
      required: ["to", "template", "language"],
    },
    async run(input, call) {
      const params = Array.isArray(input.params) ? input.params.map(str) : [];
      const { wamid } = await sendWhatsApp(
        call,
        str(input.to),
        { kind: "template", name: str(input.template), language: str(input.language), params },
        { author: "agent", agentId: call.ctx.agentId },
      );
      return sent(`Sent the template ${str(input.template)}`, wamid);
    },
  },
  catalog_list: {
    description: `The products of the number's Meta catalog, the one clients order from in WhatsApp carts: each one's content id (what catalog_save and catalog_remove take), name, description, price, availability, picture and link. \`search\` keeps the products whose name has those words; \`after\` reads the next page.`,
    input: {
      properties: {
        search: { type: "string", minLength: 1, maxLength: 100, description: "Words in the product's name." },
        limit: { type: "integer", minimum: 1, maximum: CATALOG_BATCH_MAX, description: "How many (default 50)." },
        after: { type: "string", maxLength: 500, description: "The previous page's `next`." },
      },
    },
    async run(input, call) {
      const { catalogId } = await sellingCatalog(call);
      const search = str(input.search).trim();
      const after = str(input.after);
      const page = await catalogGraph<{
        data?: MetaProduct[];
        paging?: { cursors?: { after?: string }; next?: string };
      }>(call, `${catalogId}/products`, {
        query: {
          fields: "retailer_id,name,description,price,currency,availability,image_url,url",
          limit: String(pageSize(input.limit ?? CATALOG_BATCH_MAX)),
          ...(search ? { filter: JSON.stringify({ name: { i_contains: search } }) } : {}),
          ...(after ? { after } : {}),
        },
      });
      const products = page.data ?? [];
      rememberCatalogNames(
        catalogId,
        products.flatMap((p): [string, string][] => (p.retailer_id && p.name ? [[p.retailer_id, p.name]] : [])),
      );
      if (products.length === 0) {
        return {
          content: search
            ? `No product of the catalog has "${search}" in its name.`
            : after
              ? "No more products."
              : "The catalog has no products yet: add them with catalog_save.",
        };
      }
      return json({
        products: products.map((p) => ({
          id: p.retailer_id ?? null,
          name: p.name ?? null,
          description: p.description ?? null,
          price: p.price ?? null,
          currency: p.currency ?? null,
          availability: p.availability ?? null,
          image: p.image_url ?? null,
          link: p.url ?? null,
        })),
        next: page.paging?.next ? (page.paging.cursors?.after ?? null) : null,
      });
    },
  },
  catalog_save: {
    description: `Add products to the number's Meta catalog or change them, up to ${CATALOG_BATCH_MAX} a call. Clients see the change in WhatsApp at once, so a person approves it first. Each product by its content id, with only the fields that change: a price or an availability alone changes only that. A new product needs title, description, price and a picture (image_url, or image_file for a picture in the Drive). Meta's verdict on each product comes back.`,
    input: {
      properties: {
        products: { type: "array", minItems: 1, maxItems: CATALOG_BATCH_MAX, items: productInput },
      },
      required: ["products"],
    },
    describe: (input) => describeSave(productsOf(input)),
    async run(input, call) {
      const products = productsOf(input);
      const problem = productsProblem(products);
      if (problem) throw new NativeError("connector.refused", `${problem} Nothing was changed.`);
      const { catalogId, productLink } = await sellingCatalog(call);
      const existing = await existingProducts(
        call,
        catalogId,
        products.map((p) => p.id),
      );
      const unlinked = products.filter((p) => !existing.has(p.id) && !p.link);
      if (!productLink && unlinked.length > 0) {
        throw new NativeError(
          "connector.refused",
          `Meta needs a link on a new product (${unlinked.map((p) => p.id).join(", ")}), and this number has no product link: someone who manages connectors sets it in the WhatsApp tab's settings (the business's site or menu page), or give each new product its link. Nothing was changed.`,
        );
      }
      const pictures = new Map<string, string>();
      for (const p of products) {
        const picture = p.image_url?.trim() ?? (p.image_file ? await call.pictureLink?.(p.image_file) : undefined);
        if (p.image_file && !picture) {
          throw new NativeError(
            "connector.refused",
            "Meta fetches a product's picture from a link, and this server has no https address: give image_url (a picture on the web), or the server's owner puts the server on a public https address. Nothing was changed.",
          );
        }
        if (picture) pictures.set(p.id, picture);
      }
      const requests = saveRequests(products, {
        existing: new Set(existing.keys()),
        pictures,
        link: productLink,
        brand: brandOf(call.connection),
      });
      const outcome = await runBatch(call, catalogId, requests);
      const names = new Map(products.flatMap((p): [string, string][] => (p.title ? [[p.id, p.title]] : [])));
      rememberCatalogNames(
        catalogId,
        outcome.done.flatMap((id): [string, string][] => {
          const name = names.get(id);
          return name ? [[id, name]] : [];
        }),
      );
      return { content: outcomeText(outcome, "Saved in", names), data: { catalogId, ...outcome } };
    },
  },
  catalog_remove: {
    description: `Remove products from the number's Meta catalog by content id, up to ${CATALOG_BATCH_MAX} a call. Clients stop seeing them at once, so a person approves it first. To stop selling something for a while, set its availability to out of stock with catalog_save instead.`,
    input: {
      properties: { ids: { type: "array", minItems: 1, maxItems: CATALOG_BATCH_MAX, items: productIdInput } },
      required: ["ids"],
    },
    describe: (input) => describeRemove(idsOf(input)),
    async run(input, call) {
      const ids = idsOf(input);
      const { catalogId } = await sellingCatalog(call);
      const outcome = await runBatch(call, catalogId, removeRequests(ids));
      rememberCatalogNames(
        catalogId,
        outcome.done.map((id): [string, null] => [id, null]),
      );
      return { content: outcomeText(outcome, "Removed from", new Map()), data: { catalogId, ...outcome } };
    },
  },
  catalog_collections: {
    description: `The collections of the number's Meta catalog (Meta's product sets), the sections such as Burgers or Drinks that group its products: each one's id (what catalog_collection_save and catalog_collection_remove take), name, how many products it has, and their content ids when its rule lists them (else Meta's rule as it is). \`after\` reads the next page.`,
    input: {
      properties: { after: { type: "string", maxLength: 500, description: "The previous page's `next`." } },
    },
    async run(input, call) {
      const { catalogId } = await sellingCatalog(call);
      const after = str(input.after);
      const page = await catalogGraph<{ data?: MetaSet[]; paging?: { cursors?: { after?: string }; next?: string } }>(
        call,
        `${catalogId}/product_sets`,
        { query: { fields: COLLECTION_FIELDS, limit: "100", ...(after ? { after } : {}) } },
      );
      const sets = (page.data ?? []).filter((s) => s.id).map(collectionOf);
      rememberCollections(call.connection.id, catalogId, sets);
      if (sets.length === 0) {
        return {
          content: after
            ? "No more collections."
            : "The catalog has no collections yet: make one with catalog_collection_save.",
        };
      }
      return json({
        collections: sets.map((s) => ({
          id: s.id,
          name: s.name,
          product_count: s.count,
          content_ids: s.products,
          ...(s.products ? {} : { filter: s.filter }),
        })),
        next: page.paging?.next ? (page.paging.cursors?.after ?? null) : null,
      });
    },
  },
  catalog_collection_save: {
    description: `Make a collection in the number's Meta catalog, a section such as Burgers, Drinks or Desserts that clients browse the menu by; or change one by its id: its name, its products, or both. Products by content id (catalog_list), up to ${COLLECTION_MAX}: the list given is the collection's whole list from then on, and an id the catalog doesn't have is refused. Clients see it at once, so a person approves it first. ${SHOWN_UNCONFIRMED}`,
    input: {
      properties: {
        id: { ...collectionIdInput, description: "The collection to change. None: a new collection." },
        name: { type: "string", minLength: 1, maxLength: 100, description: "Its name, as clients read it." },
        // Never empty: Meta reads an empty rule as the whole catalog.
        products: { type: "array", minItems: 1, maxItems: COLLECTION_MAX, items: productIdInput },
      },
    },
    describe: (input, connection) => describeCollectionSave(collectionInputOf(input), catalogMemory(connection.id)),
    async run(input, call) {
      const given = collectionInputOf(input);
      const problem = collectionProblem(given);
      if (problem) throw new NativeError("connector.refused", `${problem} Nothing was changed.`);
      const { catalogId } = await sellingCatalog(call);
      const before = given.id ? await collectionAt(call, catalogId, given.id) : null;
      const found = given.products ? await existingProducts(call, catalogId, given.products) : new Map();
      const missing = (given.products ?? []).filter((id) => !found.has(id));
      if (missing.length > 0) {
        throw new NativeError(
          "connector.refused",
          `The catalog has no product with the content id ${missing.join(", ")}: read the products with catalog_list and use their ids, or add the products with catalog_save first. Nothing was changed.`,
        );
      }
      const answer = await catalogGraph<{ id?: string }>(
        call,
        before ? encodeURIComponent(before.id) : `${catalogId}/product_sets`,
        {
          method: "POST",
          body: {
            ...(given.name !== undefined ? { name: given.name } : {}),
            ...(given.products ? { filter: collectionFilter(given.products) } : {}),
          },
        },
      );
      const saved: Collection = {
        id: before?.id ?? answer.id ?? "",
        name: given.name ?? before?.name ?? "",
        count: given.products?.length ?? before?.count ?? null,
        products: given.products ?? before?.products ?? null,
        filter: given.products ? null : (before?.filter ?? null),
      };
      rememberCollections(call.connection.id, catalogId, saved.id ? [saved] : []);
      const content = collectionSavedText(saved, before, given, catalogMemory(call.connection.id).name);
      return { content, data: { catalogId, collectionId: saved.id } };
    },
  },
  catalog_collection_remove: {
    description: `Remove a collection of the number's Meta catalog by its id (catalog_collections). Only the grouping goes: its products stay in the catalog and clients can still order them. Clients stop seeing the section at once, so a person approves it first.`,
    input: { properties: { id: collectionIdInput }, required: ["id"] },
    describe: (input, connection) => describeCollectionRemove(str(input.id).trim(), catalogMemory(connection.id)),
    async run(input, call) {
      const id = str(input.id).trim();
      const problem = collectionIdProblem(id);
      if (problem) throw new NativeError("connector.refused", `${problem} Nothing was changed.`);
      const { catalogId } = await sellingCatalog(call);
      const set = await collectionAt(call, catalogId, id);
      await catalogGraph(call, encodeURIComponent(set.id), { method: "DELETE" });
      rememberCollections(call.connection.id, catalogId, [], [set.id]);
      return {
        content: `Removed the collection "${set.name}" (${set.id}). Its products stay in the catalog.`,
        data: { catalogId, collectionId: set.id },
      };
    },
  },
};

// ── The catalog's names ──────────────────────────────────────────────────────

/**
 * Names already read, by catalog and item id, for an hour: a busy evening's carts ask Meta once per item. `warned`:
 * Meta's refusal of the catalog is in the log already this hour.
 */
const catalogCache = new Map<string, { names: Map<string, string>; until: number; warned: boolean }>();
const CATALOG_KEEP_MS = 3600_000;

/**
 * The names of a cart's items in the catalog it came from (`catalog_id`), asked of Meta with the number's token. Needs
 * a token that may read the catalog (`catalog_management`, the catalog given to its system user): without it, or on
 * any refusal, null, and the cart reads with its ids. A refusal goes to `log` once an hour per catalog: a token that
 * can't read the catalog looks like a cart of unnamed items otherwise.
 */
export async function whatsappCatalogNames(
  http: typeof fetch,
  secret: ConnectionSecret,
  order: NonNullable<WaMessage["order"]>,
  log?: { warn(message: string, data?: Record<string, unknown>): void },
  now = Date.now(),
): Promise<WhatsAppCatalog | null> {
  const catalogId = order.catalog_id;
  const ids = [
    ...new Set((order.product_items ?? []).map((i) => i.product_retailer_id).filter((id): id is string => !!id)),
  ];
  if (!catalogId || ids.length === 0) return null;
  let cached = catalogCache.get(catalogId);
  if (!cached || cached.until < now) {
    cached = { names: new Map(), until: now + CATALOG_KEEP_MS, warned: false };
    catalogCache.set(catalogId, cached);
  }
  const missing = ids.filter((id) => !cached.names.has(id));
  if (missing.length > 0) {
    try {
      const page = await graph<{ data?: { retailer_id?: string; name?: string }[] }>(
        http,
        tokenOf(secret),
        `${catalogId}/products`,
        {
          query: {
            fields: "retailer_id,name",
            filter: JSON.stringify({ retailer_id: { is_any: missing } }),
            limit: String(Math.min(missing.length, 100)),
          },
        },
      );
      for (const p of page.data ?? []) if (p.retailer_id && p.name) cached.names.set(p.retailer_id, p.name);
    } catch (error) {
      if (!cached.warned) {
        cached.warned = true;
        log?.warn("whatsapp catalog unreadable", {
          catalogId,
          ...(error instanceof GraphRefusal
            ? { status: error.meta.status, metaCode: error.meta.code, metaMessage: error.meta.said }
            : { error: error instanceof Error ? error.message : String(error) }),
        });
      }
      return null;
    }
  }
  const catalog: WhatsAppCatalog = new Map();
  for (const id of ids) {
    const name = cached.names.get(id);
    if (name) catalog.set(id, { name });
  }
  return catalog;
}

/** Names the catalog tools just read or wrote (null: removed), so the next cart is named without asking Meta. */
function rememberCatalogNames(catalogId: string, names: [string, string | null][], now = Date.now()) {
  let cached = catalogCache.get(catalogId);
  if (!cached || cached.until < now) {
    cached = { names: new Map(), until: now + CATALOG_KEEP_MS, warned: false };
    catalogCache.set(catalogId, cached);
  }
  for (const [id, name] of names) {
    if (name === null) cached.names.delete(id);
    else cached.names.set(id, name);
  }
}

/**
 * Per connection, the catalog its tools last used and the collections they last read or wrote, for an hour: an
 * approval card is drawn before the call and without a read (`NativeTool.describe`), so it names what changes from
 * these and §10's names. Not known: the card says ids.
 */
const collectionMemory = new Map<string, { catalogId: string; sets: Map<string, Collection>; until: number }>();

function rememberCollections(
  connectionId: string,
  catalogId: string,
  sets: Collection[],
  gone: string[] = [],
  now = Date.now(),
) {
  let memory = collectionMemory.get(connectionId);
  if (!memory || memory.until < now || memory.catalogId !== catalogId) {
    memory = { catalogId, sets: new Map(), until: now + CATALOG_KEEP_MS };
    collectionMemory.set(connectionId, memory);
  }
  for (const set of sets) memory.sets.set(set.id, set);
  for (const id of gone) memory.sets.delete(id);
}

function catalogMemory(connectionId: string, now = Date.now()): CatalogMemory {
  const memory = collectionMemory.get(connectionId);
  const fresh = memory && memory.until >= now ? memory : null;
  const cached = fresh ? catalogCache.get(fresh.catalogId) : undefined;
  const names = cached && cached.until >= now ? cached.names : null;
  return { name: (id) => names?.get(id), collection: (id) => fresh?.sets.get(id) };
}

// ── Connecting ───────────────────────────────────────────────────────────────

interface Granular {
  scope: string;
  target_ids?: string[];
}
interface PhoneNumber {
  id: string;
  display_phone_number?: string;
  verified_name?: string;
}

const NEEDS_APP =
  "This server has no Meta app for WhatsApp: set CONNECTOR_WHATSAPP_APP_ID and CONNECTOR_WHATSAPP_APP_SECRET, then restart.";

export const whatsapp: NativeService = {
  tools,
  /**
   * The number the token reaches: the business account typed before it (`{accountId}:{token}`, the form's second
   * field), else the ones `debug_token`'s granular scopes name, and their numbers. A system user's token whose
   * permissions apply to all its objects names none, and Meta lists them nowhere the token can read: then the
   * account's id is asked for. One number is the connection; several are refused by name rather than one picked.
   * The key is kept without the account (`secret.apiKey`).
   */
  async account(secret, http, app) {
    if (!app) throw new NativeError("connector.refused", NEEDS_APP);
    const typed = /^(\d{6,}):(.+)$/.exec(tokenOf(secret));
    const token = typed?.[2] ?? tokenOf(secret);
    const debug = await graph<{
      data?: { is_valid?: boolean; app_id?: string; granular_scopes?: Granular[] };
    }>(http, appToken(app), "debug_token", { query: { input_token: token } });
    const data = debug.data ?? {};
    if (!data.is_valid) throw new NativeError("connector.refused", "Meta says this token isn't valid.");
    if (data.app_id && data.app_id !== app.clientId) {
      throw new NativeError(
        "connector.refused",
        "This token is of another Meta app: make it with a system user of the app this server is set up with (CONNECTOR_WHATSAPP_APP_ID).",
      );
    }
    const scopes = (data.granular_scopes ?? []).filter(
      (g) => g.scope === "whatsapp_business_messaging" || g.scope === "whatsapp_business_management",
    );
    if (scopes.length === 0) {
      throw new NativeError(
        "connector.refused",
        "This token has no WhatsApp permission: generate it again with whatsapp_business_messaging and whatsapp_business_management.",
      );
    }
    const wabaIds = typed?.[1] ? [typed[1]] : [...new Set(scopes.flatMap((g) => g.target_ids ?? []))];
    if (wabaIds.length === 0) {
      throw new NativeError(
        "connector.refused",
        "Meta doesn't say which WhatsApp Business account this token reaches: type the account's id too (WhatsApp Manager, the account picker at the top).",
      );
    }
    const numbers: (PhoneNumber & { wabaId: string })[] = [];
    for (const wabaId of wabaIds) {
      const page = await graph<{ data?: PhoneNumber[] }>(http, token, `${wabaId}/phone_numbers`, {
        query: { fields: "id,display_phone_number,verified_name" },
      });
      for (const n of page.data ?? []) numbers.push({ ...n, wabaId });
    }
    const [number] = numbers;
    if (!number) throw new NativeError("connector.refused", "The WhatsApp Business account has no phone number yet.");
    if (numbers.length > 1) {
      throw new NativeError(
        "connector.refused",
        `This token reaches ${numbers.length} numbers (${numbers.map((n) => n.display_phone_number ?? n.id).join(", ")}): connecting one of several isn't supported yet. Use a system user that has only the account of the number to connect.`,
      );
    }
    const shown = number.display_phone_number ?? number.id;
    return {
      label: number.verified_name ? `${number.verified_name} (${shown})` : shown,
      id: number.id,
      secret: { apiKey: token, wabaId: number.wabaId },
    };
  },
  /**
   * Once stored: the business account sends its events to this app (`subscribed_apps`), and, where the internet
   * reaches this server, the app's webhook points at this connection's address with its fields.
   */
  async connected(secret, connection, http, publicBase, app, publicUrl) {
    if (!secret.wabaId || !app) return undefined;
    await graph(http, tokenOf(secret), `${secret.wabaId}/subscribed_apps`, { method: "POST" }, true);
    // Meta checks the address itself as the webhook is set, so an https address is tried even where this server
    // can't tell the internet reaches it: one behind Tailscale Funnel resolves to its tailnet address from inside.
    const base = publicBase ?? (publicUrl?.startsWith("https://") ? publicUrl : null);
    if (!base) return undefined;
    await graph(
      http,
      appToken(app),
      `${app.clientId}/subscriptions`,
      {
        method: "POST",
        query: {
          object: "whatsapp_business_account",
          callback_url: `${base.replace(/\/$/, "")}${whatsappWebhookPath(connection.id)}`,
          verify_token: whatsappVerifyToken(app, connection.id),
          fields: "messages,smb_message_echoes",
        },
      },
      true,
    );
    return undefined;
  },
};

// ── Settings (what a person's answer does to the agent) ──────────────────────

export type OnPersonReply = "pause" | "pause_for" | "keep";
export const ON_PERSON_REPLY: readonly OnPersonReply[] = ["pause", "pause_for", "keep"];

export interface WhatsAppSettings {
  onPersonReply: OnPersonReply;
  pauseHours: number;
  /** The Meta catalog the number sells from (§13): typed in the tab, or learned from the first cart. Null: unknown. */
  catalogId: string | null;
  /** The page a new catalog product links to (Meta requires one), unless the agent gives it its own. */
  productLink: string | null;
}
export const DEFAULT_WHATSAPP_SETTINGS: WhatsAppSettings = {
  onPersonReply: "pause",
  pauseHours: 12,
  catalogId: null,
  productLink: null,
};

export async function whatsappSettingsOf(db: Database, connectionId: string): Promise<WhatsAppSettings> {
  const [row] = await db.select().from(whatsappSettings).where(eq(whatsappSettings.connectionId, connectionId));
  if (!row) return DEFAULT_WHATSAPP_SETTINGS;
  const onPersonReply = ON_PERSON_REPLY.includes(row.onPersonReply as OnPersonReply)
    ? (row.onPersonReply as OnPersonReply)
    : DEFAULT_WHATSAPP_SETTINGS.onPersonReply;
  return { onPersonReply, pauseHours: row.pauseHours, catalogId: row.catalogId, productLink: row.productLink };
}

/** A catalog's id as Commerce Manager shows it: digits only. */
export const CATALOG_ID = /^\d{5,30}$/;

/**
 * The catalog a client's cart came from becomes the number's when it has none yet: Meta tells a coexistence number's
 * catalog to nobody (`/{waba}/product_catalogs` refuses an SMB account), but every cart names it. A catalog a person
 * set stays.
 */
export async function learnWhatsAppCatalog(db: Database, connection: NativeConnection, catalogId: string) {
  if (!CATALOG_ID.test(catalogId)) return;
  await db
    .insert(whatsappSettings)
    .values({ connectionId: connection.id, orgId: connection.orgId, catalogId })
    .onConflictDoUpdate({
      target: whatsappSettings.connectionId,
      set: { catalogId: sql`coalesce(${whatsappSettings.catalogId}, excluded.catalog_id)` },
    });
}

/** A catalog this number may sell from: Meta lets its token read it, and it's a commerce catalog. */
export async function checkWhatsAppCatalog(http: typeof fetch, secret: ConnectionSecret, catalogId: string) {
  let found: { vertical?: string };
  try {
    found = await graph(http, tokenOf(secret), catalogId, { query: { fields: "name,vertical" } });
  } catch (error) {
    if (!(error instanceof GraphRefusal) || error.code !== "connector.refused") throw error;
    throw new NativeError(
      "connector.refused",
      `Meta doesn't let this number read the catalog ${catalogId}: "${error.meta.said}". Check the id in Commerce Manager, and that the number's system user has the catalog.`,
    );
  }
  if (found.vertical?.toLowerCase() !== "commerce") {
    throw new NativeError(
      "connector.refused",
      `The catalog ${catalogId} is ${found.vertical ? `a ${found.vertical} catalog` : "not a product catalog"}: WhatsApp sells from an e-commerce catalog.`,
    );
  }
}

/** The pause a person's answer puts on the agent, by the settings: null when the agent keeps answering. */
export function pauseAfterPersonReply(settings: WhatsAppSettings, now = new Date()) {
  if (settings.onPersonReply === "keep") return null;
  return {
    agentPausedAt: now,
    agentPausedUntil:
      settings.onPersonReply === "pause_for" ? new Date(now.getTime() + settings.pauseHours * 3600_000) : null,
  };
}

/** Whether the agent answers this client now: not paused, or the pause's hours have passed. */
export const whatsappAgentAnswers = (
  c: { agentPausedAt: Date | null; agentPausedUntil: Date | null },
  now = new Date(),
) => c.agentPausedAt === null || (c.agentPausedUntil !== null && c.agentPausedUntil.getTime() <= now.getTime());

/** Pauses the agent on these conversations after a person answered them, as the connection's settings say. */
export async function pauseForPersonReply(
  db: Database,
  connectionId: string,
  conversationIds: string[],
  now = new Date(),
) {
  if (conversationIds.length === 0) return;
  const pause = pauseAfterPersonReply(await whatsappSettingsOf(db, connectionId), now);
  if (!pause) return;
  await db
    .update(whatsappConversations)
    .set(pause)
    .where(
      and(eq(whatsappConversations.connectionId, connectionId), inArray(whatsappConversations.id, conversationIds)),
    );
}
