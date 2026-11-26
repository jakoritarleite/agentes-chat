import { afterEach, expect, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { createFileArtifact, deleteArtifact, productPictureLinks, sealSecret } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** The WhatsApp catalog's settings and the public links to its products' pictures (ADR 0243 §13). */

let t: TestServer;
afterEach(() => t.close());

const catalogs: Record<string, unknown> = {
  "2346941899427745": { id: "2346941899427745", name: "Prosa & Burguer", vertical: "commerce" },
  "3000000000000001": { id: "3000000000000001", name: "Hotel", vertical: "hotels" },
  "3000000000000002": { error: { code: 100, message: "Unsupported get request. Object does not exist" } },
};
const reads: string[] = [];
const meta = (async (url: string | URL | Request) => {
  const u = new URL(String(url));
  const id = u.pathname.split("/").at(-1) ?? "";
  reads.push(`${id}?${u.searchParams.get("fields")}`);
  const answer = catalogs[id] as { error?: unknown } | undefined;
  return Response.json(answer ?? {}, { status: answer?.error ? 400 : 200 });
}) as typeof fetch;

async function world() {
  reads.length = 0;
  t = await createTestServer({ reply: () => ({ chunks: ["Feito."] }), http: meta });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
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
  const settings = (json: Record<string, unknown>) =>
    owner(`/api/app/organizations/${orgId}/whatsapp/settings`, {
      method: "PUT",
      json: { onPersonReply: "pause", ...json },
    });
  return { owner, orgId, channelId, settings };
}

test("the catalog's id is checked with Meta with the number's token: an e-commerce catalog it reads is kept, anything else says why", async () => {
  const w = await world();
  const saved = await w.settings({ catalogId: "2346941899427745", productLink: "https://prosa.example.com/cardapio" });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    catalogId: "2346941899427745",
    productLink: "https://prosa.example.com/cardapio",
  });
  expect(reads).toEqual(["2346941899427745?name,vertical"]);

  // Saving the other settings again doesn't ask Meta again, and keeps the catalog.
  expect(await (await w.settings({ onPersonReply: "keep" })).json()).toMatchObject({ catalogId: "2346941899427745" });
  expect(reads).toHaveLength(1);

  const hotel = await w.settings({ catalogId: "3000000000000001" });
  expect(hotel.status).toBe(400);
  expect(JSON.stringify(await hotel.json())).toContain("a hotels catalog");
  const missing = await w.settings({ catalogId: "3000000000000002" });
  expect(missing.status).toBe(400);
  expect(JSON.stringify(await missing.json())).toContain("Object does not exist");
  expect((await w.settings({ catalogId: "abc123" })).status).toBe(400);
  expect((await w.settings({ productLink: "prosa" })).status).toBe(400);

  const cleared = await w.settings({ catalogId: null, productLink: "" });
  expect(await cleared.json()).toMatchObject({ catalogId: null, productLink: null });
});

test("a product's picture link serves that one picture while it is in the Drive, and nothing for a wrong signature", async () => {
  const w = await world();
  const artifacts = t.services.extras?.artifacts;
  if (!artifacts) throw new Error("no file storage");
  const [user] = await t.db.select().from(schema.users);
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  const file = await createFileArtifact(artifacts, { type: "person", userId: user?.id ?? "" }, w.orgId, {
    title: "x-bacon.jpg",
    name: "x-bacon.jpg",
    bytes: jpeg,
    contentType: "image/jpeg",
    channelId: w.channelId,
  });
  const link = productPictureLinks({ secret: t.config.AGENTES_SECRET, publicUrl: "https://chat.example.com" })(
    w.orgId,
    file.id,
  );
  const path = new URL(link ?? "").pathname;
  const served = await t.app.request(path);
  expect(served.status).toBe(200);
  expect(served.headers.get("content-type")).toBe("image/jpeg");
  expect(served.headers.get("x-content-type-options")).toBe("nosniff");
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(jpeg);

  expect((await t.app.request(`${path.slice(0, -2)}xx`)).status).toBe(404);
  const otherServer = productPictureLinks({ secret: "another-servers-secret-0123456789", publicUrl: "https://x.io" });
  expect((await t.app.request(new URL(otherServer(w.orgId, file.id) ?? "").pathname)).status).toBe(404);

  await deleteArtifact(artifacts, user?.id ?? "", w.orgId, file.id);
  expect((await t.app.request(path)).status).toBe(404);
});
