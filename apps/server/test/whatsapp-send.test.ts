import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { sealSecret, whatsappSendKey } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** The business's own scripts sending through its WhatsApp number with the connection's key (ADR 0243 §11). */

let t: TestServer;
afterEach(() => t.close());

const APP = { clientId: "1500000000000001", clientSecret: "fixture-app-secret" };
const sends: { url: string; body: Record<string, unknown> }[] = [];
const meta = (async (url: string | URL | Request, init?: RequestInit) => {
  sends.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
  return Response.json({ messages: [{ id: `wamid.out${sends.length}` }] });
}) as typeof fetch;

async function world() {
  sends.length = 0;
  t = await createTestServer({
    reply: () => ({ chunks: ["Feito."] }),
    http: meta,
    env: { CONNECTOR_WHATSAPP_APP_ID: APP.clientId, CONNECTOR_WHATSAPP_APP_SECRET: APP.clientSecret },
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
    JSON.stringify({ apiKey: "EAAfixture-token", wabaId: "waba_1" }),
    `connector-connection|${orgId}|${connection.id}`,
  );
  await t.db
    .update(schema.connectorConnections)
    .set({ secretCiphertext: sealed.ciphertext, wrappedDataKey: sealed.wrappedDataKey, kekId: sealed.kekId });
  // WhatsApp knows this client without the ninth digit; the business writes it with it.
  const [conversation] = await t.db
    .insert(schema.whatsappConversations)
    .values({ orgId, connectionId: connection.id, waId: "553599788656", name: "Cassia", lastClientAt: new Date() })
    .returning();
  if (!conversation) throw new Error("no conversation");
  await t.db.insert(schema.whatsappMessages).values({
    orgId,
    connectionId: connection.id,
    conversationId: conversation.id,
    wamid: "wamid.in1",
    author: "client",
    kind: "text",
    text: "Pedido feito!",
    status: "received",
  });
  const send = (body: Record<string, unknown>, key = whatsappSendKey(APP, connection.id)) =>
    t.app.request(`/api/webhooks/whatsapp/${connection.id}/send`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { orgId, owner, send, conversationId: conversation.id };
}

test("a script with the number's key sends a notice into the client's conversation, by either way the number is written", async () => {
  const w = await world();
  expect((await w.send({ to: "5535999788656", text: "ficou pronto!" }, "wrong")).status).toBe(401);
  expect(sends).toHaveLength(0);
  const ok = await w.send({ to: "5535999788656", text: "ficou pronto! pode vir retirar quando quiser" });
  expect(ok.status).toBe(200);
  expect(await ok.json()).toMatchObject({ sent: true });
  expect(sends[0]?.body).toMatchObject({
    to: "553599788656",
    text: { body: "ficou pronto! pode vir retirar quando quiser" },
  });
  const kept = await t.db.select().from(schema.whatsappMessages);
  expect(kept.find((m) => m.author === "automation")?.conversationId).toBe(w.conversationId);
  const twice = await w.send({ to: "5535999788656", text: "ficou pronto! pode vir retirar quando quiser" });
  expect(twice.status).toBe(400);
  expect(sends).toHaveLength(1);
});

test("with onlyIfClientLast nothing goes once the business wrote last, and the answer says what it wrote", async () => {
  const w = await world();
  expect(
    await (await w.send({ to: "553599788656", text: "Saindo aqui…", onlyIfClientLast: true })).json(),
  ).toMatchObject({
    sent: true,
  });
  const held = await w.send({ to: "553599788656", text: "ficou pronto!", onlyIfClientLast: true });
  expect(await held.json()).toEqual({ sent: false, reason: "business_wrote_last", text: "Saindo aqui…" });
  expect(sends).toHaveLength(1);
  const list = (await (await w.owner(`/api/app/organizations/${w.orgId}/whatsapp`)).json()) as {
    number: { sendKey: string | null };
  };
  expect(list.number.sendKey).toBeString();
});
