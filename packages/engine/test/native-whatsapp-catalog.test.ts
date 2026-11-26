import { afterEach, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { eq, schema } from "@agenteschat/db";
import {
  type ConnectorDeps,
  createApiKeyConnection,
  createFileArtifact,
  createNativeConnectorToolSource,
  decideApproval,
  deleteArtifact,
  handleWhatsAppWebhook,
  openProductPicture,
  productPictureLinks,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

/** The agents' tools on the number's Meta catalog (ADR 0243 §13), against Meta's Graph API in memory. */

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const APP = { clientId: "1500000000000001", clientSecret: "fixture-app-secret" };
const TOKEN = "EAAfixture-system-user-token";
const NUMBER = { id: "pn_100", display_phone_number: "+55 35 99999-0000", verified_name: "Prosa & Burguer" };
const SECRET = "fake-fixture-agentes-secret-0123456789";
const WHY = "The owner asked to put the menu in the WhatsApp catalog so clients can order.";

type Call = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> };

/** Meta's Graph API: the connect calls answered, the rest by path; every call kept. */
function fakeGraph(answers: Record<string, (call: Call) => unknown> = {}) {
  const calls: Call[] = [];
  const http = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = new URL(String(url));
    const call = {
      method: init?.method ?? "GET",
      path: u.pathname.replace(/^\/v[\d.]+\//, ""),
      query: u.searchParams,
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    };
    calls.push(call);
    const answer = answers[call.path];
    if (answer) {
      const out = answer(call);
      return out instanceof Response ? out : Response.json(out);
    }
    if (call.path === "debug_token") {
      return Response.json({
        data: {
          is_valid: true,
          app_id: APP.clientId,
          granular_scopes: [{ scope: "whatsapp_business_messaging", target_ids: ["waba_1"] }],
        },
      });
    }
    if (call.path === "waba_1/phone_numbers") return Response.json({ data: [NUMBER] });
    return Response.json({ success: true });
  }) as typeof fetch;
  return { http, calls };
}

function deps(http: typeof fetch): ConnectorDeps {
  return {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    http,
    resolveHost: async () => ["93.184.216.34"],
    oauthApps: { whatsapp: APP },
  };
}

async function world(http: typeof fetch, publicUrl = "https://chat.example.com") {
  f = await setup({
    toolSources: [
      {
        name: "native",
        tools: (ctx) =>
          createNativeConnectorToolSource({
            ...deps(http),
            artifacts: f.artifactDeps,
            pictures: productPictureLinks({ secret: SECRET, publicUrl }),
          }).tools(ctx),
      },
    ],
  });
  const ctx = await runContext(f);
  const connection = await createApiKeyConnection(deps(http), f.owner.id, f.org.id, {
    connector: "whatsapp",
    apiKey: TOKEN,
  });
  return { ctx, connection };
}

async function invoke(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${Math.random()}`, name, input });
  if (!r) throw new Error("no answer");
  return r;
}

/** A call that asks a person: its card, then what it did once the owner approved it. */
async function approved(ctx: ToolContext, name: string, input: Record<string, unknown>) {
  const asked = await invoke(ctx, name, { ...input, why: WHY });
  if (asked.type !== "approval") throw new Error(`expected an approval, got ${asked.type}`);
  await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, asked.approval.id, {
    decision: "approve",
  });
  const [card] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, asked.approval.id));
  if (!card) throw new Error("no approval");
  const output = await f.tools?.executeApproved(ctx, card);
  if (!output) throw new Error("not run");
  return { card, output };
}

const setCatalog = (connectionId: string, catalogId: string, productLink: string | null = null) =>
  f.db.insert(schema.whatsappSettings).values({ connectionId, orgId: f.org.id, catalogId, productLink });

const sign = (raw: string) => `sha256=${createHmac("sha256", APP.clientSecret).update(raw).digest("hex")}`;

const cart = (id: string, catalogId: string, ids: string[]) =>
  JSON.stringify({
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba_1",
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: NUMBER.id },
              messages: [
                {
                  from: "5535988887777",
                  id,
                  timestamp: "1",
                  type: "order",
                  order: {
                    catalog_id: catalogId,
                    product_items: ids.map((p) => ({
                      product_retailer_id: p,
                      quantity: 1,
                      item_price: 20,
                      currency: "BRL",
                    })),
                  },
                },
              ],
            },
          },
        ],
      },
    ],
  });

const deliver = (http: typeof fetch, connectionId: string, raw: string) =>
  handleWhatsAppWebhook(deps(http), connectionId, sign(raw), raw);

const result = async (ctx: ToolContext, name: string, input: Record<string, unknown>) => {
  const r = await invoke(ctx, name, input);
  if (r.type !== "result") throw new Error(`expected a result, got ${r.type}`);
  return r.output;
};

test("while the number's catalog is unknown the tools say a person sets it; the first cart's catalog becomes it, and stays", async () => {
  const meta = fakeGraph({ "2346941899427745/products": () => ({ data: [] }) });
  const { ctx, connection } = await world(meta.http);
  const unknown = await result(ctx, "whatsapp_catalog_list", {});
  expect(unknown).toMatchObject({ isError: true, data: { code: "connector.refused" } });
  expect(unknown.content).toContain("Meta catalog isn't known yet");
  expect(unknown.content).toContain("WhatsApp tab's settings");

  await deliver(meta.http, connection.id, cart("wamid.c1", "2346941899427745", ["x-bacon"]));
  await deliver(meta.http, connection.id, cart("wamid.c2", "9999999999999999", ["x-bacon"]));
  const [settings] = await f.db.select().from(schema.whatsappSettings);
  expect(settings?.catalogId).toBe("2346941899427745");
  expect((await result(ctx, "whatsapp_catalog_list", {})).content).toContain("The catalog has no products yet");
});

test("catalog_list reads the products with a search and a next page, and needs no approval", async () => {
  const meta = fakeGraph({
    "1111100000000001/products": () => ({
      data: [
        {
          retailer_id: "x-bacon",
          name: "X-Bacon",
          description: "Pão, blend 150g, bacon",
          price: "R$26,90",
          currency: "BRL",
          availability: "in stock",
          image_url: "https://cdn.example.com/x-bacon.jpg",
          url: "https://prosa.example.com/cardapio",
        },
      ],
      paging: { cursors: { after: "cursor-2" }, next: "https://graph.facebook.com/next" },
    }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, "1111100000000001");
  const out = await result(ctx, "whatsapp_catalog_list", { search: "bacon", after: "cursor-1" });
  expect(JSON.parse(out.content)).toEqual({
    products: [
      {
        id: "x-bacon",
        name: "X-Bacon",
        description: "Pão, blend 150g, bacon",
        price: "R$26,90",
        currency: "BRL",
        availability: "in stock",
        image: "https://cdn.example.com/x-bacon.jpg",
        link: "https://prosa.example.com/cardapio",
      },
    ],
    next: "cursor-2",
  });
  const read = meta.calls.find((c) => c.path === "1111100000000001/products");
  expect(JSON.parse(read?.query.get("filter") ?? "{}")).toEqual({ name: { i_contains: "bacon" } });
  expect(read?.query.get("after")).toBe("cursor-1");
});

test("catalog_save asks first with each product and price on its card; approved, one batch changes only what an existing product was given, a new one gets Meta's defaults, and Meta's refusal of an item comes back", async () => {
  const CATALOG = "1111100000000002";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: () => ({ data: [{ retailer_id: "x-bacon" }] }),
    [`${CATALOG}/items_batch`]: () => ({ handles: ["handle-1"] }),
    [`${CATALOG}/check_batch_request_status`]: () => ({
      data: [
        {
          handle: "handle-1",
          status: "finished",
          errors_total_count: 1,
          errors: [{ line: 2, id: "batata-g", message: "A required field is missing: image_link" }],
          warnings: [],
        },
      ],
    }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG, "https://prosa.example.com/cardapio");
  const { card, output } = await approved(ctx, "whatsapp_catalog_save", {
    products: [
      { id: "x-bacon", price: { amount: 26.9, currency: "brl" }, availability: "out of stock" },
      {
        id: "batata-g",
        title: "Batata G",
        description: "Batata frita grande",
        price: { amount: 18, currency: "BRL" },
        image_url: "https://cdn.example.com/batata.jpg",
      },
    ],
  });
  expect(card.title).toBe("Save 2 products in the WhatsApp catalog");
  expect(card.detail).toBe(
    "[x-bacon] · 26.90 BRL · out of stock\nBatata G [batata-g] · 18.00 BRL · new picture · new description",
  );

  const batch = meta.calls.find((c) => c.path === `${CATALOG}/items_batch`);
  expect(batch?.method).toBe("POST");
  expect(batch?.body).toEqual({
    item_type: "PRODUCT_ITEM",
    allow_upsert: true,
    requests: [
      { method: "UPDATE", data: { id: "x-bacon", price: "26.90 BRL", availability: "out of stock" } },
      {
        method: "UPDATE",
        data: {
          id: "batata-g",
          title: "Batata G",
          description: "Batata frita grande",
          price: "18.00 BRL",
          availability: "in stock",
          image_link: "https://cdn.example.com/batata.jpg",
          link: "https://prosa.example.com/cardapio",
          brand: "Prosa & Burguer",
          condition: "new",
        },
      },
    ],
  });
  expect(meta.calls.find((c) => c.path === `${CATALOG}/check_batch_request_status`)?.query.get("handle")).toBe(
    "handle-1",
  );
  expect(output.content).toBe(
    'Saved in the catalog: x-bacon. Meta refused: Batata G [batata-g] ("A required field is missing: image_link").',
  );
  expect(output.data).toMatchObject({
    done: ["x-bacon"],
    failed: [{ id: "batata-g", why: "A required field is missing: image_link" }],
  });
});

test("the names a save wrote name the next cart without asking Meta again", async () => {
  const CATALOG = "1111100000000003";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: () => ({ data: [] }),
    [`${CATALOG}/items_batch`]: () => ({ handles: ["handle-2"] }),
    [`${CATALOG}/check_batch_request_status`]: () => ({ data: [{ status: "finished", errors: [] }] }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG, "https://prosa.example.com/cardapio");
  const { output } = await approved(ctx, "whatsapp_catalog_save", {
    products: [
      {
        id: "x-salada",
        title: "X-Salada",
        description: "Pão, blend, alface e tomate",
        price: { amount: 22, currency: "BRL" },
        image_url: "https://cdn.example.com/x-salada.jpg",
      },
    ],
  });
  expect(output.content).toBe("Saved in the catalog: X-Salada [x-salada].");
  const asked = meta.calls.filter((c) => c.path === `${CATALOG}/products`).length;
  const { heard } = await deliver(meta.http, connection.id, cart("wamid.c3", CATALOG, ["x-salada"]));
  expect(heard[0]?.text).toStartWith("[catalog order, 1 item] 1× X-Salada [x-salada]");
  expect(meta.calls.filter((c) => c.path === `${CATALOG}/products`)).toHaveLength(asked);
});

test("catalog_remove asks first and deletes by content id; a new product without any link is refused before Meta is called", async () => {
  const CATALOG = "1111100000000004";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: () => ({ data: [] }),
    [`${CATALOG}/items_batch`]: () => ({ handles: ["handle-3"] }),
    [`${CATALOG}/check_batch_request_status`]: () => ({ data: [{ status: "finished" }] }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const { card, output } = await approved(ctx, "whatsapp_catalog_remove", { ids: ["x-bacon", "x-bacon", "suco"] });
  expect(card).toMatchObject({ title: "Remove 2 products from the WhatsApp catalog", detail: "x-bacon\nsuco" });
  expect(meta.calls.find((c) => c.path === `${CATALOG}/items_batch`)?.body.requests).toEqual([
    { method: "DELETE", data: { id: "x-bacon" } },
    { method: "DELETE", data: { id: "suco" } },
  ]);
  expect(output.content).toBe("Removed from the catalog: x-bacon, suco.");

  const unlinked = await approved(ctx, "whatsapp_catalog_save", {
    products: [{ id: "suco", title: "Suco", price: { amount: 9, currency: "BRL" } }],
  });
  expect(unlinked.output.content).toContain("this number has no product link");
  expect(meta.calls.filter((c) => c.path === `${CATALOG}/items_batch`)).toHaveLength(1);
});

test("Meta's refusal of a catalog write for want of permission says what Meta's side needs", async () => {
  const CATALOG = "1111100000000005";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: () => ({ data: [{ retailer_id: "x-bacon" }] }),
    [`${CATALOG}/items_batch`]: () =>
      Response.json(
        { error: { code: 200, message: "(#200) The user does not have permission to manage this catalog" } },
        { status: 403 },
      ),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const { output } = await approved(ctx, "whatsapp_catalog_save", {
    products: [{ id: "x-bacon", availability: "out of stock" }],
  });
  expect(output).toMatchObject({ isError: true, data: { code: "connector.refused" } });
  expect(output.content).toContain(
    'Meta refused it: "(#200) The user does not have permission to manage this catalog"',
  );
  expect(output.content).toContain("Manage catalog");
});

test("a Drive picture goes to Meta by a lasting link signed for that file, which a wrong signature or a deleted file makes nothing", async () => {
  const CATALOG = "1111100000000006";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: () => ({ data: [{ retailer_id: "x-bacon" }] }),
    [`${CATALOG}/items_batch`]: () => ({ handles: ["handle-4"] }),
    [`${CATALOG}/check_batch_request_status`]: () => ({ data: [{ status: "finished" }] }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const file = await createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title: "x-bacon.jpg",
    name: "x-bacon.jpg",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    contentType: "image/jpeg",
    channelId: f.general.id,
  });
  await approved(ctx, "whatsapp_catalog_save", { products: [{ id: "x-bacon", image_file: file.id }] });
  const sent = meta.calls.find((c) => c.path === `${CATALOG}/items_batch`)?.body.requests as {
    data: { image_link: string };
  }[];
  const link = sent[0]?.data.image_link ?? "";
  expect(link).toStartWith("https://chat.example.com/api/product-pictures/");
  const token = link.split("/").at(-1) ?? "";
  const open = (t: string) => openProductPicture({ ...f.artifactDeps, secret: SECRET }, t);
  expect((await open(token))?.filename).toBe("x-bacon.jpg");
  expect(await open(`${token.slice(0, -2)}xx`)).toBeNull();
  expect(
    await openProductPicture({ ...f.artifactDeps, secret: "another-servers-secret-0123456789" }, token),
  ).toBeNull();
  await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, file.id);
  expect(await open(token)).toBeNull();
});

test("a picture file that isn't a JPEG, PNG, WebP or GIF, or a server without an https address, is refused before Meta is called", async () => {
  const CATALOG = "1111100000000007";
  const meta = fakeGraph({ [`${CATALOG}/products`]: () => ({ data: [{ retailer_id: "x-bacon" }] }) });
  const { ctx, connection } = await world(meta.http, "http://localhost:3000");
  await setCatalog(connection.id, CATALOG);
  const picture = (name: string, contentType: string) =>
    createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
      title: name,
      name,
      bytes: new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"),
      contentType,
      channelId: f.general.id,
    });
  const svg = await picture("logo.svg", "image/svg+xml");
  const refused = await approved(ctx, "whatsapp_catalog_save", { products: [{ id: "x-bacon", image_file: svg.id }] });
  expect(refused.output.content).toContain("isn't a JPEG, PNG, WebP or GIF picture");
  const png = await picture("x-bacon.png", "image/png");
  const local = await approved(ctx, "whatsapp_catalog_save", { products: [{ id: "x-bacon", image_file: png.id }] });
  expect(local.output.content).toContain("this server has no https address");
  expect(meta.calls.some((c) => c.path === `${CATALOG}/items_batch`)).toBe(false);
});

// ── Collections (Meta's product sets) ────────────────────────────────────────

const MENU = [
  { retailer_id: "x-bacon", name: "X-Bacon" },
  { retailer_id: "x-salada", name: "X-Salada" },
  { retailer_id: "x-tudo", name: "X-Tudo" },
  { retailer_id: "coca", name: "Coca-Cola lata" },
  { retailer_id: "guarana", name: "Guaraná lata" },
];

/** `GET /{catalog}/products`, its retailer_id rule kept as Meta keeps it. */
const menu = (call: Call) => {
  const rule = call.query.get("filter");
  const ids: string[] | undefined = rule ? JSON.parse(rule).retailer_id?.is_any : undefined;
  return { data: ids ? MENU.filter((p) => ids.includes(p.retailer_id)) : MENU };
};

/** What the tools wrote: the connect calls left out. */
const CONNECTING = new Set(["waba_1/subscribed_apps", `${APP.clientId}/subscriptions`]);
const writes = (calls: Call[]) => calls.filter((c) => c.method !== "GET" && !CONNECTING.has(c.path));

test("catalog_collections lists each collection with its content ids, or its rule as it is, and needs no approval", async () => {
  const CATALOG = "1111100000000011";
  const meta = fakeGraph({
    [`${CATALOG}/product_sets`]: () => ({
      data: [
        {
          id: "1200000000000001",
          name: "Hambúrgueres",
          filter: '{"retailer_id":{"is_any":["x-bacon","x-salada"]}}',
          product_count: 2,
        },
        { id: "1200000000000002", name: "Até R$ 20", filter: '{"price":{"lt":2000}}', product_count: 7 },
      ],
      paging: { cursors: { after: "sets-2" } },
    }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const out = await result(ctx, "whatsapp_catalog_collections", {});
  expect(JSON.parse(out.content)).toEqual({
    collections: [
      { id: "1200000000000001", name: "Hambúrgueres", product_count: 2, content_ids: ["x-bacon", "x-salada"] },
      {
        id: "1200000000000002",
        name: "Até R$ 20",
        product_count: 7,
        content_ids: null,
        filter: '{"price":{"lt":2000}}',
      },
    ],
    next: null,
  });
  expect(meta.calls.find((c) => c.path === `${CATALOG}/product_sets`)?.query.get("fields")).toBe(
    "id,name,filter,product_count",
  );
});

test("catalog_collection_save asks first with the products' names on its card; approved, it makes the product set Meta documents", async () => {
  const CATALOG = "1111100000000012";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: menu,
    [`${CATALOG}/product_sets`]: () => ({ id: "1200000000000003" }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  await result(ctx, "whatsapp_catalog_list", {});
  const { card, output } = await approved(ctx, "whatsapp_catalog_collection_save", {
    name: "Bebidas",
    products: ["coca", "guarana"],
  });
  expect(card.title).toBe('Create the collection "Bebidas" in the WhatsApp catalog');
  expect(card.detail).toBe("Coca-Cola lata [coca]\nGuaraná lata [guarana]");
  const made = writes(meta.calls);
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ method: "POST", path: `${CATALOG}/product_sets` });
  expect(made[0]?.body).toEqual({ name: "Bebidas", filter: '{"retailer_id":{"is_any":["coca","guarana"]}}' });
  expect(output.content).toBe(
    'Made the collection "Bebidas" (1200000000000003) with Coca-Cola lata [coca], Guaraná lata [guarana].',
  );
});

test("changing a collection shows its rename and the products added and removed on the card, and posts to the set", async () => {
  const CATALOG = "1111100000000013";
  const SET = "1200000000000004";
  const burgers = {
    id: SET,
    name: "Hambúrgueres",
    filter: '{"retailer_id":{"is_any":["x-bacon","x-salada"]}}',
    product_count: 2,
  };
  const meta = fakeGraph({
    [`${CATALOG}/products`]: menu,
    [`${CATALOG}/product_sets`]: () => ({ data: [burgers] }),
    [SET]: (call) => (call.method === "GET" ? { ...burgers, product_catalog: { id: CATALOG } } : { id: SET }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  await result(ctx, "whatsapp_catalog_list", {});
  await result(ctx, "whatsapp_catalog_collections", {});
  const { card, output } = await approved(ctx, "whatsapp_catalog_collection_save", {
    id: SET,
    name: "Burgers",
    products: ["x-bacon", "x-tudo"],
  });
  expect(card.title).toBe('Change the collection "Hambúrgueres" in the WhatsApp catalog');
  expect(card.detail).toBe(
    'Renamed from "Hambúrgueres" to "Burgers"\nAdds X-Tudo [x-tudo]\nRemoves X-Salada [x-salada]',
  );
  expect(meta.calls.find((c) => c.path === SET && c.method === "GET")?.query.get("fields")).toBe(
    "id,name,filter,product_count,product_catalog",
  );
  expect(writes(meta.calls)).toEqual([
    expect.objectContaining({
      method: "POST",
      path: SET,
      body: { name: "Burgers", filter: '{"retailer_id":{"is_any":["x-bacon","x-tudo"]}}' },
    }),
  ]);
  expect(output.content).toBe(
    `Changed the collection "Burgers" (${SET}). Renamed from "Hambúrgueres" to "Burgers". Adds X-Tudo [x-tudo]. Removes X-Salada [x-salada].`,
  );
});

test("a content id the catalog doesn't have is refused before anything is written", async () => {
  const CATALOG = "1111100000000014";
  const meta = fakeGraph({ [`${CATALOG}/products`]: menu });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const { output } = await approved(ctx, "whatsapp_catalog_collection_save", {
    name: "Bebidas",
    products: ["coca", "suco-uva"],
  });
  expect(output).toMatchObject({ isError: true, data: { code: "connector.refused" } });
  expect(output.content).toBe(
    "The catalog has no product with the content id suco-uva: read the products with catalog_list and use their ids, or add the products with catalog_save first. Nothing was changed.",
  );
  expect(writes(meta.calls)).toEqual([]);
});

test("a collection of another catalog is refused, for a change and a removal alike, before anything is written", async () => {
  const CATALOG = "1111100000000015";
  const SET = "1200000000000005";
  const meta = fakeGraph({
    [`${CATALOG}/products`]: menu,
    [SET]: () => ({ id: SET, name: "Promoções", filter: "{}", product_catalog: { id: "9999999999999999" } }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const change = await approved(ctx, "whatsapp_catalog_collection_save", { id: SET, name: "Ofertas" });
  const removal = await approved(ctx, "whatsapp_catalog_collection_remove", { id: SET });
  for (const { output } of [change, removal]) {
    expect(output).toMatchObject({ isError: true, data: { code: "connector.refused" } });
    expect(output.content).toContain(`The collection ${SET} isn't in this number's catalog`);
  }
  expect(writes(meta.calls)).toEqual([]);
});

test("catalog_collection_remove asks first, says its products stay, and deletes only the set", async () => {
  const CATALOG = "1111100000000016";
  const SET = "1200000000000006";
  const desserts = { id: SET, name: "Sobremesas", filter: '{"retailer_id":{"eq":"x-tudo"}}', product_count: 1 };
  const meta = fakeGraph({
    [`${CATALOG}/products`]: menu,
    [`${CATALOG}/product_sets`]: () => ({ data: [desserts] }),
    [SET]: (call) => (call.method === "GET" ? { ...desserts, product_catalog: { id: CATALOG } } : { success: true }),
  });
  const { ctx, connection } = await world(meta.http);
  await setCatalog(connection.id, CATALOG);
  const unread = await approved(ctx, "whatsapp_catalog_collection_remove", { id: SET });
  expect(unread.card.title).toBe(`Remove the collection ${SET} from the WhatsApp catalog`);

  await result(ctx, "whatsapp_catalog_list", {});
  await result(ctx, "whatsapp_catalog_collections", {});
  const { card, output } = await approved(ctx, "whatsapp_catalog_collection_remove", { id: SET });
  expect(card).toMatchObject({
    title: 'Remove the collection "Sobremesas" from the WhatsApp catalog',
    detail: "Only the grouping goes. Its products stay in the catalog: X-Tudo [x-tudo].",
  });
  expect(writes(meta.calls).map((c) => `${c.method} ${c.path}`)).toEqual([`DELETE ${SET}`, `DELETE ${SET}`]);
  expect(output.content).toBe(`Removed the collection "Sobremesas" (${SET}). Its products stay in the catalog.`);
});
