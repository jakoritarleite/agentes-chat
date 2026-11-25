import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { schema } from "@agenteschat/db";
import { whatsappVerifyToken } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** A WhatsApp number's webhook address (ADR 0243), as Meta calls it: its check, then its signed events. */

let t: TestServer;
afterEach(() => t.close());

const APP = { clientId: "1500000000000001", clientSecret: "fixture-app-secret" };

async function world() {
  t = await createTestServer({
    reply: () => ({ chunks: ["Feito."] }),
    env: { CONNECTOR_WHATSAPP_APP_ID: APP.clientId, CONNECTOR_WHATSAPP_APP_SECRET: APP.clientSecret },
  });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const [row] = await t.db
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
  if (!row) throw new Error("no connection");
  return { path: `/api/webhooks/whatsapp/${row.id}`, connectionId: row.id };
}

test("Meta's check is answered with its challenge as plain text, and only with this connection's token", async () => {
  const w = await world();
  const check = (token: string) =>
    t.app.request(`${w.path}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=1158201444`);
  const ok = await check(whatsappVerifyToken(APP, w.connectionId));
  expect(ok.status).toBe(200);
  expect(await ok.text()).toBe("1158201444");
  expect((await check("guess")).status).toBe(404);
});

test("a signed event is kept and answered 200; a bad signature or body is refused", async () => {
  const w = await world();
  const body = JSON.stringify({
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
              messages: [
                { from: "5535988887777", id: "wamid.in1", timestamp: "1", type: "text", text: { body: "Oi" } },
              ],
            },
          },
        ],
      },
    ],
  });
  const post = (raw: string, signature: string) =>
    t.app.request(w.path, { method: "POST", headers: { "x-hub-signature-256": signature }, body: raw });
  const sign = (raw: string) => `sha256=${createHmac("sha256", APP.clientSecret).update(raw).digest("hex")}`;
  expect((await post(body, "sha256=00")).status).toBe(404);
  expect((await post("{not json", sign("{not json"))).status).toBe(400);
  expect((await post(body, sign(body))).status).toBe(200);
  const [kept] = await t.db.select().from(schema.whatsappMessages);
  expect(kept).toMatchObject({ wamid: "wamid.in1", author: "client", text: "Oi" });
});
