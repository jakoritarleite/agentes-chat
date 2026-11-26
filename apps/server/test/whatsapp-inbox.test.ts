import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { sealSecret } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

type Inbox = {
  number: { label: string; canManage: boolean; settings: unknown };
  conversations: { agentPaused: unknown; [key: string]: unknown }[];
};

/** The WhatsApp tab's API (ADR 0243): the list, a thread, a person's answer, the agent's pause and the settings. */

let t: TestServer;
afterEach(() => t.close());

const sends: { url: string; body: Record<string, unknown> }[] = [];
const meta = (async (url: string | URL | Request, init?: RequestInit) => {
  sends.push({ url: String(url), body: JSON.parse(String(init?.body ?? "{}")) });
  return Response.json({ messages: [{ id: `wamid.out${sends.length}` }] });
}) as typeof fetch;

async function world() {
  sends.length = 0;
  t = await createTestServer({ reply: () => ({ chunks: ["Feito."] }), http: meta });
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
      accountLabel: "Prosa (+55 35 99999-0000)",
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
  const [conversation] = await t.db
    .insert(schema.whatsappConversations)
    .values({ orgId, connectionId: connection.id, waId: "5535988887777", name: "Ada", lastClientAt: new Date() })
    .returning();
  if (!conversation) throw new Error("no conversation");
  await t.db.insert(schema.whatsappMessages).values({
    orgId,
    connectionId: connection.id,
    conversationId: conversation.id,
    wamid: "wamid.in1",
    author: "client",
    kind: "text",
    text: "Vocês entregam no centro?",
    status: "received",
  });
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}/whatsapp${path}`, init);
  return { owner, orgId, api, conversationId: conversation.id };
}

test("the list shows the number and the client's unread question; a person's answer goes out and pauses the agent", async () => {
  const w = await world();
  const list = (await (await w.api("")).json()) as Inbox;
  expect(list.number).toMatchObject({ label: "Prosa (+55 35 99999-0000)", canManage: true });
  expect(list.number.settings).toEqual({ onPersonReply: "pause", pauseHours: 12, catalogId: null, productLink: null });
  expect(list.conversations).toMatchObject([
    {
      id: w.conversationId,
      name: "Ada",
      unread: 1,
      canAnswer: true,
      agentPaused: null,
      last: { author: "client", text: "Vocês entregam no centro?" },
    },
  ]);

  const answered = await w.api(`/conversations/${w.conversationId}/messages`, { json: { text: "Entregamos sim!" } });
  expect(answered.status).toBe(204);
  expect(sends[0]?.url).toContain("/pn_100/messages");
  expect(sends[0]?.body).toMatchObject({ to: "5535988887777", text: { body: "Entregamos sim!" } });

  const thread = (await (await w.api(`/conversations/${w.conversationId}`)).json()) as {
    conversation: { agentPaused: unknown };
    messages: { author: string; text: string; userName: string | null }[];
  };
  expect(thread.messages.map((m: { author: string; text: string }) => [m.author, m.text])).toEqual([
    ["client", "Vocês entregam no centro?"],
    ["person", "Entregamos sim!"],
  ]);
  expect(thread.messages[1]?.userName).toBeString();
  expect(thread.conversation.agentPaused).toMatchObject({ until: null });
  const after = (await (await w.api("")).json()) as Inbox;
  expect(after.conversations[0]).toMatchObject({ unread: 0, last: { author: "person" } });

  expect(
    (await w.api(`/conversations/${w.conversationId}/agent`, { method: "PUT", json: { paused: false } })).status,
  ).toBe(204);
  expect(((await (await w.api("")).json()) as Inbox).conversations[0]?.agentPaused).toBeNull();
});

test("settings change what an answer does; a conversation of another workspace is nobody's here", async () => {
  const w = await world();
  const saved = await w.api("/settings", { method: "PUT", json: { onPersonReply: "keep" } });
  expect(await saved.json()).toEqual({ onPersonReply: "keep", pauseHours: 12, catalogId: null, productLink: null });
  await w.api(`/conversations/${w.conversationId}/messages`, { json: { text: "Oi!" } });
  expect(((await (await w.api("")).json()) as Inbox).conversations[0]?.agentPaused).toBeNull();
  expect(
    (await w.api("/settings", { method: "PUT", json: { onPersonReply: "pause_for", pauseHours: 500 } })).status,
  ).toBe(400);
  const stranger = await w.api("/conversations/00000000-0000-4000-8000-000000000000");
  expect(stranger.status).toBe(404);
});

test("a client past the 24-hour window can't get free text from the tab: it says so and sends nothing", async () => {
  const w = await world();
  await t.db.update(schema.whatsappConversations).set({ lastClientAt: new Date(Date.now() - 25 * 3600_000) });
  const late = await w.api(`/conversations/${w.conversationId}/messages`, { json: { text: "Desculpe a demora" } });
  expect(late.status).toBe(400);
  expect(JSON.stringify(await late.json())).toContain("More than 24 hours");
  expect(sends).toHaveLength(0);
});
