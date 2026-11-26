import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { schema } from "@agenteschat/db";
import { sealSecret } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** A picture on WhatsApp (ADR 0243 §12): heard by the webhook, kept by its job, shown in the tab from our route. */

let t: TestServer;
afterEach(() => t.close());

const APP = { clientId: "1500000000000001", clientSecret: "fixture-app-secret" };
const TOKEN = "EAAfixture-token";
const LINK = "https://lookaside.fbsbx.com/whatsapp_business/attachments/";
/** A PNG's signature and header: 2 × 3 pixels. */
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 2, 0, 0, 0, 3, 8, 6, 0,
  0, 0, 0, 0, 0, 0,
]);

const asked: { url: string; auth: string | null }[] = [];
const meta = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(url));
  asked.push({ url: u.toString(), auth: new Headers(init?.headers).get("authorization") });
  if (u.toString().startsWith(LINK)) return new Response(PNG);
  if (u.pathname.endsWith("/media_gone")) {
    return Response.json({ error: { code: 100, message: "Unsupported get request" } }, { status: 400 });
  }
  const id = u.pathname.split("/").at(-1);
  return Response.json({ url: `${LINK}?mid=${id}`, mime_type: "image/png", file_size: PNG.byteLength });
}) as typeof fetch;

async function world(signedBlobs = false) {
  asked.length = 0;
  t = await createTestServer({
    reply: () => ({ chunks: ["Feito."] }),
    http: meta,
    signedBlobs,
    // The person from another workspace signs up too.
    env: {
      CONNECTOR_WHATSAPP_APP_ID: APP.clientId,
      CONNECTOR_WHATSAPP_APP_SECRET: APP.clientSecret,
      ALLOW_SIGNUP: "true",
    },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const [connection] = await t.db
    .insert(schema.connectorConnections)
    .values({
      orgId,
      connector: "whatsapp",
      label: "WhatsApp",
      serverUrl: "https://graph.facebook.com",
      authType: "api_key",
      accountId: "pn_100",
      toolPrefix: "whatsapp",
    })
    .returning();
  if (!connection) throw new Error("no connection");
  const sealed = await sealSecret(
    t.adapters.keyWrapper,
    JSON.stringify({ apiKey: TOKEN, wabaId: "waba_1" }),
    `connector-connection|${orgId}|${connection.id}`,
  );
  await t.db
    .update(schema.connectorConnections)
    .set({ secretCiphertext: sealed.ciphertext, wrappedDataKey: sealed.wrappedDataKey, kekId: sealed.kekId });
  const hear = async (message: Record<string, unknown>) => {
    const raw = JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: "waba_1",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "pn_100" },
                contacts: [{ wa_id: "5535988887777", profile: { name: "Ada" } }],
                messages: [{ from: "5535988887777", timestamp: String(Math.floor(Date.now() / 1000)), ...message }],
              },
            },
          ],
        },
      ],
    });
    const signature = `sha256=${createHmac("sha256", APP.clientSecret).update(raw).digest("hex")}`;
    const res = await t.app.request(`/api/webhooks/whatsapp/${connection.id}`, {
      method: "POST",
      headers: { "x-hub-signature-256": signature },
      body: raw,
    });
    expect(res.status).toBe(200);
  };
  const api = (path: string) => owner(`/api/app/organizations/${orgId}/whatsapp${path}`);
  const thread = async () => {
    const [conversation] = await t.db.select().from(schema.whatsappConversations);
    const res = await api(`/conversations/${conversation?.id}`);
    return ((await res.json()) as { messages: { id: string; kind: string; text: string | null; media: unknown }[] })
      .messages;
  };
  const last = async () => {
    const res = await api("");
    return ((await res.json()) as { conversations: { last: unknown }[] }).conversations[0]?.last;
  };
  return { owner, orgId, api, hear, thread, last };
}

test("a client's photo shows with its caption, on its way and then from our route, to the workspace's members only", async () => {
  const w = await world();
  await w.hear({
    id: "wamid.p1",
    type: "image",
    image: { id: "media_1", mime_type: "image/png", caption: "chegou assim" },
  });
  const [waiting] = await w.thread();
  // Meta's media id stays on the server.
  expect(waiting).toMatchObject({ text: "chegou assim" });
  expect(waiting?.media).toEqual({ state: "pending" });
  // The list words the picture by its kind in the reader's language: never the agents' "[photo]".
  expect(await w.last()).toMatchObject({ author: "client", kind: "image", text: "chegou assim" });
  expect((await w.api(`/messages/${waiting?.id}/media`)).status).toBe(404);

  await t.drain();
  const [shown] = await w.thread();
  expect(shown).toMatchObject({ text: "chegou assim" });
  expect(shown?.media).toEqual({ state: "ready", width: 2, height: 3 });
  // Meta's link asks for the number's token too.
  expect(asked.find((a) => a.url.startsWith(LINK))?.auth).toBe(`Bearer ${TOKEN}`);
  const picture = await w.api(`/messages/${shown?.id}/media`);
  expect(picture.status).toBe(200);
  expect(picture.headers.get("content-type")).toBe("image/png");
  expect(picture.headers.get("x-content-type-options")).toBe("nosniff");
  expect(new Uint8Array(await picture.arrayBuffer())).toEqual(PNG);

  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  const theirs = await seedOrg(stranger);
  const path = (orgId: string) => `/api/app/organizations/${orgId}/whatsapp/messages/${shown?.id}/media`;
  expect((await stranger(path(theirs.orgId))).status).toBe(404);
  expect((await stranger(path(w.orgId))).status).toBe(403);
  expect((await browser(t)(path(w.orgId))).status).toBe(401);
});

test("a sticker shows alone, from a store's short-lived link; a picture Meta no longer has reads as its line", async () => {
  const w = await world(true);
  await w.hear({ id: "wamid.s1", type: "sticker", sticker: { id: "media_2", mime_type: "image/webp" } });
  expect(await w.last()).toMatchObject({ kind: "sticker", text: null });
  await w.hear({ id: "wamid.p2", type: "image", image: { id: "media_gone", caption: "e esse?" } });
  await t.drain();
  const messages = await w.thread();
  const sticker = messages.find((m) => m.kind === "sticker");
  const gone = messages.find((m) => m.kind === "image");
  expect(sticker).toMatchObject({ text: null, media: { state: "ready" } });
  const link = await w.api(`/messages/${sticker?.id}/media`);
  expect(link.status).toBe(302);
  expect(link.headers.get("location")).toStartWith(`memory://${encodeURIComponent(`orgs/${w.orgId}/whatsapp/`)}`);
  // As agents read every picture.
  expect(gone).toMatchObject({ text: "[photo] e esse?", media: null });
  expect((await w.api(`/messages/${gone?.id}/media`)).status).toBe(404);
});
