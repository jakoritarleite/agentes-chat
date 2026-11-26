import { afterEach, expect, setSystemTime, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import {
  answerWhatsAppCheck,
  type ConnectorDeps,
  createApiKeyConnection,
  createNativeConnectorToolSource,
  createRoutine,
  handleWhatsAppWebhook,
  openConnectionSecret,
  storedBytes,
  storeWhatsAppPicture,
  type ToolContext,
  WHATSAPP_PICTURE_JOB,
  waIdVariants,
  whatsappVerifyToken,
} from "../src";
import { routineLineCap } from "../src/routine-events";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";
import { routineDeps } from "./routine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const APP = { clientId: "1500000000000001", clientSecret: "fixture-app-secret" };
const TOKEN = "EAAfixture-system-user-token";
const NUMBER = { id: "pn_100", display_phone_number: "+55 35 99999-0000", verified_name: "Prosa" };

/** Meta's Graph API, in memory: each call's method, path, query and body, and its answer by path. */
function fakeGraph(answers: Record<string, (body: Record<string, unknown>) => unknown> = {}) {
  const calls: { method: string; path: string; query: URLSearchParams; body: Record<string, unknown>; auth: string }[] =
    [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const path = u.pathname.replace(/^\/v[\d.]+\//, "");
    const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    calls.push({ method: init?.method ?? "GET", path, query: u.searchParams, body, auth });
    const answer = answers[path];
    if (answer) {
      const out = answer(body);
      return out instanceof Response ? out : Response.json(out);
    }
    if (path === "debug_token") {
      return Response.json({
        data: {
          is_valid: u.searchParams.get("input_token") === TOKEN,
          app_id: APP.clientId,
          granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: ["waba_1"] }],
        },
      });
    }
    if (path === "waba_1/phone_numbers") return Response.json({ data: [NUMBER] });
    if (path === `${NUMBER.id}/messages`) return Response.json({ messages: [{ id: `wamid.out${calls.length}` }] });
    return Response.json({ success: true });
  }) as typeof fetch;
  return { http, calls };
}

function deps(http: typeof fetch, publicUrl = "https://chat.example.com"): ConnectorDeps {
  return {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl,
    http,
    resolveHost: async () => ["93.184.216.34"],
    oauthApps: { whatsapp: APP },
  };
}

async function world(http: typeof fetch) {
  f = await setup({
    toolSources: [{ name: "native", tools: (ctx) => createNativeConnectorToolSource(deps(http)).tools(ctx) }],
  });
  return runContext(f);
}

async function call(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
  if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
  return r.output;
}

const connect = (http: typeof fetch) =>
  createApiKeyConnection(deps(http), f.owner.id, f.org.id, { connector: "whatsapp", apiKey: TOKEN });

const sign = (raw: string) => `sha256=${createHmac("sha256", APP.clientSecret).update(raw).digest("hex")}`;

/** One webhook call carrying `value` under `field`, for the number or another one. */
const hook = (field: string, value: Record<string, unknown>, phoneNumberId = NUMBER.id) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_1",
        changes: [
          { field, value: { messaging_product: "whatsapp", metadata: { phone_number_id: phoneNumberId }, ...value } },
        ],
      },
    ],
  });

const fromClient = (id: string, text: string, at = Math.floor(Date.now() / 1000)) =>
  hook("messages", {
    contacts: [{ wa_id: "5535988887777", profile: { name: "Ada" } }],
    messages: [{ from: "5535988887777", id, timestamp: String(at), type: "text", text: { body: text } }],
  });

const deliver = async (http: typeof fetch, connectionId: string, raw: string) =>
  handleWhatsAppWebhook(deps(http), connectionId, sign(raw), raw);

test("a system user's token connects its one number, and the app is subscribed to it with this connection's address", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const row = await connect(meta.http);
  expect(row).toMatchObject({ accountLabel: "Prosa (+55 35 99999-0000)", accountId: NUMBER.id });
  expect((await openConnectionSecret([f.keyWrapper], row))?.wabaId).toBe("waba_1");
  const subscribed = meta.calls.find((c) => c.path === "waba_1/subscribed_apps");
  expect(subscribed).toMatchObject({ method: "POST", auth: `Bearer ${TOKEN}` });
  const app = meta.calls.find((c) => c.path === `${APP.clientId}/subscriptions`);
  expect(app?.query.get("callback_url")).toBe(`https://chat.example.com/api/webhooks/whatsapp/${row.id}`);
  expect(app?.query.get("verify_token")).toBe(whatsappVerifyToken(APP, row.id));
  expect(app?.query.get("fields")).toBe("messages,smb_message_echoes");
  expect(app?.auth).toBe(`Bearer ${APP.clientId}|${APP.clientSecret}`);
});

test("a token that isn't this app's, or reaches several numbers, is refused by name; no app, no connector", async () => {
  const other = fakeGraph({
    debug_token: () => ({ data: { is_valid: true, app_id: "999", granular_scopes: [] } }),
  });
  await world(other.http);
  await expect(connect(other.http)).rejects.toThrow("This token is of another Meta app");
  await f.close();

  const two = fakeGraph({
    "waba_1/phone_numbers": () => ({ data: [NUMBER, { id: "pn_200", display_phone_number: "+55 11 3333-0000" }] }),
  });
  await world(two.http);
  await expect(connect(two.http)).rejects.toThrow("This token reaches 2 numbers (+55 35 99999-0000, +55 11 3333-0000)");
  await expect(
    createApiKeyConnection({ ...deps(two.http), oauthApps: {} }, f.owner.id, f.org.id, {
      connector: "whatsapp",
      apiKey: TOKEN,
    }),
  ).rejects.toThrow("This server has no Meta app for WhatsApp");
});

test("Meta's check gets its challenge back only with this connection's verify token", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const row = await connect(meta.http);
  const check = (token: string) =>
    answerWhatsAppCheck(deps(meta.http), row.id, {
      "hub.mode": "subscribe",
      "hub.verify_token": token,
      "hub.challenge": "1158201444",
    });
  expect(await check(whatsappVerifyToken(APP, row.id))).toBe("1158201444");
  await expect(check("guess")).rejects.toThrow("No WhatsApp number is listening here");
  await expect(check(whatsappVerifyToken(APP, "another-connection"))).rejects.toThrow("No WhatsApp number");
});

test("the webhook keeps what clients write once, only with the app's signature, and only for this number", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const row = await connect(meta.http);
  const raw = fromClient("wamid.in1", "Oi, vocês entregam no centro?");
  await expect(handleWhatsAppWebhook(deps(meta.http), row.id, "sha256=00", raw)).rejects.toThrow("No WhatsApp number");
  expect((await deliver(meta.http, row.id, raw)).heard).toMatchObject([
    { waId: "5535988887777", name: "Ada", wamid: "wamid.in1", text: "Oi, vocês entregam no centro?" },
  ]);
  expect((await deliver(meta.http, row.id, raw)).heard).toEqual([]);
  const elsewhere = hook(
    "messages",
    { messages: [{ from: "5511900000000", id: "wamid.in2", type: "text", text: { body: "?" } }] },
    "pn_other",
  );
  expect((await deliver(meta.http, row.id, elsewhere)).heard).toEqual([]);
  const [conversation] = await f.db.select().from(schema.whatsappConversations);
  expect(conversation).toMatchObject({ waId: "5535988887777", name: "Ada" });
  expect(conversation?.lastClientAt).not.toBeNull();
  const kept = await f.db.select().from(schema.whatsappMessages);
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ author: "client", kind: "text", status: "received" });
});

test("the agent answers within the window, its answer's status only moves forward, and nobody is written to first", async () => {
  const meta = fakeGraph();
  const ctx = await world(meta.http);
  const row = await connect(meta.http);
  const refused = await call(ctx, "whatsapp_send_message", { to: "5535988887777", text: "Olá!" });
  expect(refused).toMatchObject({ isError: true, data: { code: "connector.refused" } });
  expect(refused.content).toContain("never written to the number");
  expect(meta.calls.some((c) => c.path === `${NUMBER.id}/messages`)).toBe(false);

  await deliver(meta.http, row.id, fromClient("wamid.in1", "Oi, vocês entregam no centro?"));
  const sent = await call(ctx, "whatsapp_send_message", { to: "+55 35 98888-7777", text: "Entregamos sim!" });
  expect(sent.content).toMatch(/^Sent \(wamid\.out\d+\)\.$/);
  const request = meta.calls.find((c) => c.path === `${NUMBER.id}/messages`);
  expect(request?.body).toMatchObject({ to: "5535988887777", type: "text", text: { body: "Entregamos sim!" } });
  const wamid = String((sent.data as { messageId: string }).messageId);
  const status = (s: string, extra: Record<string, unknown> = {}) =>
    hook("messages", {
      statuses: [{ id: wamid, status: s, timestamp: "1", recipient_id: "5535988887777", ...extra }],
    });
  await deliver(meta.http, row.id, status("read"));
  await deliver(meta.http, row.id, status("delivered"));
  const [answer] = await f.db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.wamid, wamid));
  expect(answer).toMatchObject({ author: "agent", agentId: ctx.agentId, status: "read" });

  const read = (await call(ctx, "whatsapp_read_messages", { to: "5535988887777" })).content;
  expect(read.indexOf('"from":"Ada","text":"Oi, vocês entregam no centro?"')).toBeGreaterThan(-1);
  expect(read.indexOf('"from":"the agent","text":"Entregamos sim!"')).toBeGreaterThan(read.indexOf("entregam"));
  expect((await call(ctx, "whatsapp_list_chats", {})).content).toContain('"to":"5535988887777","name":"Ada"');
});

test("past 24 hours only a template goes, and a template asks for approval first", async () => {
  const meta = fakeGraph();
  const ctx = await world(meta.http);
  const row = await connect(meta.http);
  const yesterday = Math.floor(Date.now() / 1000) - 25 * 3600;
  await deliver(meta.http, row.id, fromClient("wamid.old", "Oi", yesterday));
  const late = await call(ctx, "whatsapp_send_message", { to: "5535988887777", text: "Desculpe a demora!" });
  expect(late.content).toContain("More than 24 hours have passed");
  const ask = await f.tools?.invoke(ctx, {
    toolUseId: "tu_template",
    name: "whatsapp_send_template",
    input: {
      to: "5535988887777",
      template: "pedido_pronto",
      language: "pt_BR",
      why: "The client's order is ready and they wrote yesterday, past the window for a free-form answer.",
    },
  });
  expect(ask?.type).toBe("approval");
});

test("what the business writes on the phone's app is kept and pauses the agent there, as the settings say", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const row = await connect(meta.http);
  await deliver(meta.http, row.id, fromClient("wamid.in1", "Oi"));
  const echo = (id: string) =>
    hook("smb_message_echoes", {
      message_echoes: [
        { from: "553599990000", to: "5535988887777", id, timestamp: "1", type: "text", text: { body: "Oi Ada!" } },
      ],
    });
  await deliver(meta.http, row.id, echo("wamid.phone1"));
  const conversation = async () => (await f.db.select().from(schema.whatsappConversations))[0];
  expect(await conversation()).toMatchObject({ agentPausedUntil: null });
  expect((await conversation())?.agentPausedAt).not.toBeNull();
  const [phone] = await f.db
    .select()
    .from(schema.whatsappMessages)
    .where(eq(schema.whatsappMessages.wamid, "wamid.phone1"));
  expect(phone).toMatchObject({ author: "phone", text: "Oi Ada!", status: "sent" });

  await f.db.update(schema.whatsappConversations).set({ agentPausedAt: null });
  await f.db
    .insert(schema.whatsappSettings)
    .values({ connectionId: row.id, orgId: f.org.id, onPersonReply: "pause_for", pauseHours: 2 });
  await deliver(meta.http, row.id, echo("wamid.phone2"));
  const paused = await conversation();
  const hours = ((paused?.agentPausedUntil?.getTime() ?? 0) - (paused?.agentPausedAt?.getTime() ?? 0)) / 3600_000;
  expect(hours).toBeCloseTo(2, 5);

  await f.db.update(schema.whatsappConversations).set({ agentPausedAt: null, agentPausedUntil: null });
  await f.db.update(schema.whatsappSettings).set({ onPersonReply: "keep" });
  await deliver(meta.http, row.id, echo("wamid.phone3"));
  expect((await conversation())?.agentPausedAt).toBeNull();
});

test("a client's message starts the agent's routine once, in that client's own line; a paused conversation doesn't", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const row = await connect(meta.http);
  const routine = await createRoutine(routineDeps(f), f.owner.id, f.org.id, {
    agentId: f.agent.id,
    prompt: "Answer clients on WhatsApp.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "event", event: "whatsapp.message" },
  });
  expect(await routineLineCap(f.db, routine.id)).toBeGreaterThan(1);
  expect((await deliver(meta.http, row.id, fromClient("wamid.in1", "Oi"))).fired).toBe(1);
  expect((await deliver(meta.http, row.id, fromClient("wamid.in1", "Oi"))).fired).toBe(0);
  const [run] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
  expect(run?.event).toMatchObject({ type: "whatsapp.message", line: "whatsapp:5535988887777", to: "5535988887777" });

  await f.db.update(schema.whatsappConversations).set({ agentPausedAt: new Date(), agentPausedUntil: null });
  expect((await deliver(meta.http, row.id, fromClient("wamid.in2", "Ainda está aí?"))).fired).toBe(0);
  expect(await f.db.select().from(schema.whatsappMessages)).toHaveLength(2);
  // A pause for some hours ends by itself.
  await f.db
    .update(schema.whatsappConversations)
    .set({ agentPausedAt: new Date(Date.now() - 3 * 3600_000), agentPausedUntil: new Date(Date.now() - 3600_000) });
  expect((await deliver(meta.http, row.id, fromClient("wamid.in3", "Oi de novo"))).fired).toBe(1);
});

test("a system user's token that applies to all objects names no account: its id is typed before the token", async () => {
  const ACCOUNT = "1653718139160295";
  const meta = fakeGraph({
    debug_token: () => ({
      data: {
        is_valid: true,
        app_id: APP.clientId,
        granular_scopes: [{ scope: "whatsapp_business_management" }, { scope: "whatsapp_business_messaging" }],
      },
    }),
    [`${ACCOUNT}/phone_numbers`]: () => ({ data: [NUMBER] }),
  });
  await world(meta.http);
  await expect(connect(meta.http)).rejects.toThrow("type the account's id too");
  const row = await createApiKeyConnection(deps(meta.http), f.owner.id, f.org.id, {
    connector: "whatsapp",
    apiKey: `${ACCOUNT}:${TOKEN}`,
  });
  expect(row).toMatchObject({ accountLabel: "Prosa (+55 35 99999-0000)", accountId: NUMBER.id });
  // The token is kept and sent alone, never with the account typed before it.
  expect(await openConnectionSecret([f.keyWrapper], row)).toMatchObject({ apiKey: TOKEN, wabaId: ACCOUNT });
  expect(meta.calls.find((c) => c.path === `${ACCOUNT}/subscribed_apps`)?.auth).toBe(`Bearer ${TOKEN}`);
  expect(meta.calls.find((c) => c.path === "debug_token")?.query.get("input_token")).toBe(TOKEN);
});

test("a token without WhatsApp permissions says so", async () => {
  const meta = fakeGraph({
    debug_token: () => ({
      data: { is_valid: true, app_id: APP.clientId, granular_scopes: [{ scope: "public_profile" }] },
    }),
  });
  await world(meta.http);
  await expect(connect(meta.http)).rejects.toThrow("This token has no WhatsApp permission");
});

test("a catalog cart shows each item's catalog id, quantity and price, the total and the note", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const row = await connect(meta.http);
  const cart = hook("messages", {
    contacts: [{ wa_id: "5535988887777", profile: { name: "Ada" } }],
    messages: [
      {
        from: "5535988887777",
        id: "wamid.cart",
        timestamp: "1",
        type: "order",
        order: {
          catalog_id: "cat_1",
          text: "sem cebola",
          product_items: [
            { product_retailer_id: "es1", quantity: 2, item_price: 24.9, currency: "BRL" },
            { product_retailer_id: "es5", quantity: "1", item_price: "34.90", currency: "BRL" },
          ],
        },
      },
    ],
  });
  const { heard } = await deliver(meta.http, row.id, cart);
  expect(heard[0]?.text).toBe(
    "[catalog order, 2 items] 2× es1 (24.90 BRL), 1× es5 (34.90 BRL) · total 84.70 BRL · note: sem cebola",
  );
});

test("the same words to the same client within minutes go once, whoever sends them", async () => {
  const meta = fakeGraph();
  const ctx = await world(meta.http);
  const row = await connect(meta.http);
  await deliver(meta.http, row.id, fromClient("wamid.in1", "Quanto fica?"));
  const first = await call(ctx, "whatsapp_send_message", { to: "5535988887777", text: "seu pedido: 1x bacon 25,90" });
  expect(first.content).toStartWith("Sent");
  const again = await call(ctx, "whatsapp_send_message", { to: "5535988887777", text: "seu pedido: 1x bacon 25,90" });
  expect(again).toMatchObject({ isError: true, data: { code: "connector.refused" } });
  expect(again.content).toContain("already went to this client");
  expect(meta.calls.filter((c) => c.path === `${NUMBER.id}/messages`)).toHaveLength(1);
  const other = await call(ctx, "whatsapp_send_message", { to: "5535988887777", text: "sai em uns 30 min" });
  expect(other.content).toStartWith("Sent");
});

test("a cart's items are named from the business's catalog when Meta lets the token read it, else kept by id", async () => {
  const meta = fakeGraph({
    "cat_named/products": () => ({ data: [{ retailer_id: "es1", name: "Tabasco | Smash 150g" }] }),
    "cat_closed/products": () =>
      Response.json({ error: { code: 200, message: "Missing catalog_management" } }, { status: 403 }),
  });
  await world(meta.http);
  const row = await connect(meta.http);
  const cart = (id: string, catalog: string) =>
    hook("messages", {
      contacts: [{ wa_id: "5535988887777", profile: { name: "Ada" } }],
      messages: [
        {
          from: "5535988887777",
          id,
          timestamp: "1",
          type: "order",
          order: {
            catalog_id: catalog,
            product_items: [
              { product_retailer_id: "es1", quantity: 2, item_price: 24.9, currency: "BRL" },
              { product_retailer_id: "es9", quantity: 1, item_price: 30, currency: "BRL" },
            ],
          },
        },
      ],
    });
  const named = await deliver(meta.http, row.id, cart("wamid.c1", "cat_named"));
  expect(named.heard[0]?.text).toBe(
    "[catalog order, 2 items] 2× Tabasco | Smash 150g [es1] (24.90 BRL), 1× es9 (30.00 BRL) · total 79.80 BRL",
  );
  const lookup = meta.calls.find((c) => c.path === "cat_named/products");
  expect(JSON.parse(lookup?.query.get("filter") ?? "{}")).toEqual({ retailer_id: { is_any: ["es1", "es9"] } });
  const [kept] = await f.db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.wamid, "wamid.c1"));
  expect(kept?.items).toEqual([
    { id: "es1", name: "Tabasco | Smash 150g", quantity: 2, price: 24.9, currency: "BRL" },
    { id: "es9", name: null, quantity: 1, price: 30, currency: "BRL" },
  ]);
  const closed = await deliver(meta.http, row.id, cart("wamid.c2", "cat_closed"));
  expect(closed.heard[0]?.text).toStartWith("[catalog order, 2 items] 2× es1 (24.90 BRL)");
});

test("Meta's refusal of a catalog goes to the log once an hour per catalog, with Meta's code and words, never the token", async () => {
  const meta = fakeGraph({
    "cat_refused/products": () =>
      Response.json({ error: { code: 10, message: "Application does not have permission" } }, { status: 403 }),
  });
  await world(meta.http);
  const row = await connect(meta.http);
  const warnings: { message: string; data?: Record<string, unknown> }[] = [];
  const log = { warn: (message: string, data?: Record<string, unknown>) => void warnings.push({ message, data }) };
  const cart = async (id: string) => {
    const raw = hook("messages", {
      messages: [
        {
          from: "5535988887777",
          id,
          timestamp: "1",
          type: "order",
          order: { catalog_id: "cat_refused", product_items: [{ product_retailer_id: "es1", quantity: 1 }] },
        },
      ],
    });
    return (await handleWhatsAppWebhook({ ...deps(meta.http), log }, row.id, sign(raw), raw)).heard[0]?.text;
  };
  try {
    expect(await cart("wamid.r1")).toStartWith("[catalog order, 1 item] 1× es1");
    expect(await cart("wamid.r2")).toStartWith("[catalog order, 1 item] 1× es1");
    expect(meta.calls.filter((c) => c.path === "cat_refused/products")).toHaveLength(2);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.data).toEqual({
      catalogId: "cat_refused",
      status: 403,
      metaCode: 10,
      metaMessage: "Application does not have permission",
    });
    setSystemTime(new Date(Date.now() + 3600_000 + 1000));
    await cart("wamid.r3");
    expect(warnings).toHaveLength(2);
    expect(JSON.stringify(warnings)).not.toContain(TOKEN);
  } finally {
    setSystemTime();
  }
});

test("connecting the same number again keeps its conversations and points Meta at the new connection, even behind a tailnet name", async () => {
  const meta = fakeGraph();
  await world(meta.http);
  const first = await connect(meta.http);
  await deliver(meta.http, first.id, fromClient("wamid.in1", "Oi"));
  await f.db.insert(schema.whatsappSettings).values({ connectionId: first.id, orgId: f.org.id, onPersonReply: "keep" });
  // From inside a tailnet the server's own name resolves to a private address: it can't tell the internet reaches it.
  const tailnet = { ...deps(meta.http), resolveHost: async () => ["100.93.153.103"] };
  const again = await createApiKeyConnection(tailnet, f.owner.id, f.org.id, { connector: "whatsapp", apiKey: TOKEN });
  expect(again.id).not.toBe(first.id);
  const [conversation] = await f.db.select().from(schema.whatsappConversations);
  expect(conversation?.connectionId).toBe(again.id);
  expect((await f.db.select().from(schema.whatsappMessages))[0]?.connectionId).toBe(again.id);
  expect((await f.db.select().from(schema.whatsappSettings))[0]).toMatchObject({
    connectionId: again.id,
    onPersonReply: "keep",
  });
  const hooks = meta.calls.filter((c) => c.path === `${APP.clientId}/subscriptions`);
  expect(hooks.at(-1)?.query.get("callback_url")).toBe(`https://chat.example.com/api/webhooks/whatsapp/${again.id}`);
});

/** A JPEG's first bytes, enough for its type and size to be read, of `width` × `height`. */
function jpeg(width: number, height: number) {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 1, 1, 0, 0, 1, 0, 1, 0, 0];
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 0xff, width >> 8, width & 0xff, 3];
  return new Uint8Array([0xff, 0xd8, ...app0, ...sof, ...new Array(40).fill(0), 0xff, 0xd9]);
}

const LINK = "https://lookaside.fbsbx.com/whatsapp_business/attachments/";

/** Meta with pictures: each media id's link, and the bytes behind the link, with the token it was asked with. */
function graphWithPictures(pictures: Record<string, Uint8Array | Response>) {
  return fakeGraph(
    Object.fromEntries(
      Object.entries(pictures).flatMap(([id, bytes]) => [
        [
          id,
          () =>
            bytes instanceof Response
              ? bytes
              : { url: `${LINK}?mid=${id}`, mime_type: "image/jpeg", file_size: bytes.byteLength },
        ],
        ["/whatsapp_business/attachments/", () => new Response(bytes instanceof Response ? null : bytes)],
      ]),
    ),
  );
}

const photo = (id: string, mediaId: string, caption?: string) =>
  hook("messages", {
    contacts: [{ wa_id: "5535988887777", profile: { name: "Ada" } }],
    messages: [
      {
        from: "5535988887777",
        id,
        timestamp: String(Math.floor(Date.now() / 1000)),
        type: "image",
        image: { id: mediaId, mime_type: "image/jpeg", ...(caption ? { caption } : {}) },
      },
    ],
  });

const messageOf = async (wamid: string) =>
  (await f.db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.wamid, wamid)))[0];

const pictureDeps = (http: typeof fetch) => ({
  db: f.db,
  keyWrappers: [f.keyWrapper],
  http,
  blobs: f.artifactDeps.blobs,
});

test("a client's photo and a sticker from the phone's app keep Meta's media id and queue their picture once", async () => {
  const meta = fakeGraph();
  const ctx = await world(meta.http);
  const row = await connect(meta.http);
  await deliver(meta.http, row.id, photo("wamid.p1", "media_1", "o cardápio de hoje?"));
  await deliver(meta.http, row.id, photo("wamid.p1", "media_1", "o cardápio de hoje?"));
  await deliver(
    meta.http,
    row.id,
    hook("smb_message_echoes", {
      message_echoes: [
        { to: "5535988887777", id: "wamid.s1", timestamp: "1", type: "sticker", sticker: { id: "media_2" } },
      ],
    }),
  );
  const kept = await messageOf("wamid.p1");
  expect(kept).toMatchObject({ kind: "image", text: "[photo] o cardápio de hoje?" });
  expect(kept?.media).toEqual({ state: "pending", metaId: "media_1" });
  const sticker = await messageOf("wamid.s1");
  expect(sticker).toMatchObject({ author: "phone", text: "[sticker]", media: { state: "pending", metaId: "media_2" } });
  const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, WHATSAPP_PICTURE_JOB));
  expect(jobs.map((j) => j.payload).sort((a, b) => String(a.messageId).localeCompare(String(b.messageId)))).toEqual(
    [{ messageId: kept?.id }, { messageId: sticker?.id }].sort((a, b) =>
      String(a.messageId).localeCompare(String(b.messageId)),
    ),
  );
  // A text message has no picture to fetch.
  await deliver(meta.http, row.id, fromClient("wamid.t1", "Oi"));
  expect((await messageOf("wamid.t1"))?.media).toBeNull();
  // Agents read a picture as its line.
  expect((await call(ctx, "whatsapp_read_messages", { to: "5535988887777" })).content).toContain(
    '"text":"[photo] o cardápio de hoje?"',
  );
});

test("the picture job keeps the bytes in the workspace's storage with the token, and a second run changes nothing", async () => {
  const bytes = jpeg(640, 480);
  const meta = graphWithPictures({ media_1: bytes });
  await world(meta.http);
  const row = await connect(meta.http);
  await deliver(meta.http, row.id, photo("wamid.p1", "media_1"));
  const message = await messageOf("wamid.p1");
  if (!message) throw new Error("no message");
  const before = await storedBytes(f.db, f.org.id);
  await storeWhatsAppPicture(pictureDeps(meta.http), message.id, { finalAttempt: false });
  const stored = (await messageOf("wamid.p1"))?.media;
  expect(stored).toMatchObject({
    state: "stored",
    storageConfigId: null,
    contentType: "image/jpeg",
    bytes: bytes.byteLength,
    width: 640,
    height: 480,
  });
  expect(meta.calls.find((c) => c.path === "media_1")?.auth).toBe(`Bearer ${TOKEN}`);
  expect(meta.calls.find((c) => c.path === "/whatsapp_business/attachments/")?.auth).toBe(`Bearer ${TOKEN}`);
  const key = stored?.state === "stored" ? stored.blobKey : "";
  expect((await f.platformBlobs.get(key))?.body).toEqual(bytes);
  // The workspace's storage counts it.
  expect((await storedBytes(f.db, f.org.id)).platformBytes - before.platformBytes).toBe(bytes.byteLength);

  const calls = meta.calls.length;
  await storeWhatsAppPicture(pictureDeps(meta.http), message.id, { finalAttempt: false });
  expect(meta.calls.length).toBe(calls);
  expect((await messageOf("wamid.p1"))?.media).toEqual(stored ?? null);
});

test("a picture Meta no longer has, or one past a full storage, is given up at once; a busy Meta is tried again", async () => {
  const meta = graphWithPictures({
    media_gone: Response.json({ error: { code: 100, message: "Unsupported get request" } }, { status: 400 }),
    media_busy: Response.json({ error: { code: 2, message: "Service temporarily unavailable" } }, { status: 503 }),
    media_big: jpeg(100, 100),
  });
  await world(meta.http);
  const row = await connect(meta.http);
  const queued = async (wamid: string, mediaId: string) => {
    await deliver(meta.http, row.id, photo(wamid, mediaId, "olha"));
    const m = await messageOf(wamid);
    if (!m) throw new Error("no message");
    return m.id;
  };
  const gone = await queued("wamid.gone", "media_gone");
  await storeWhatsAppPicture(pictureDeps(meta.http), gone, { finalAttempt: false });
  expect((await messageOf("wamid.gone"))?.media).toEqual({ state: "failed" });

  const busy = await queued("wamid.busy", "media_busy");
  await expect(storeWhatsAppPicture(pictureDeps(meta.http), busy, { finalAttempt: false })).rejects.toThrow();
  expect((await messageOf("wamid.busy"))?.media).toMatchObject({ state: "pending" });
  await storeWhatsAppPicture(pictureDeps(meta.http), busy, { finalAttempt: true });
  expect((await messageOf("wamid.busy"))?.media).toEqual({ state: "failed" });

  await f.db.update(schema.organizations).set({ limitStorageBytes: 10 }).where(eq(schema.organizations.id, f.org.id));
  const big = await queued("wamid.big", "media_big");
  await storeWhatsAppPicture(pictureDeps(meta.http), big, { finalAttempt: false });
  expect((await messageOf("wamid.big"))?.media).toEqual({ state: "failed" });
  expect(await f.platformBlobs.get(`orgs/${f.org.id}/whatsapp/${big}`)).toBeNull();
});

test("a Brazilian mobile number is the same client with or without the ninth digit; other numbers stay as written", () => {
  expect(waIdVariants("+55 35 99978-8656")).toEqual(["5535999788656", "553599788656"]);
  expect(waIdVariants("553599788656")).toEqual(["553599788656", "5535999788656"]);
  expect(waIdVariants("553534215000")).toEqual(["553534215000"]);
  expect(waIdVariants("14155550123")).toEqual(["14155550123"]);
});
