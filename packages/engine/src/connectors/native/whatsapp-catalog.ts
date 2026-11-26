import type { JsonSchema } from "../../tools/json-schema";

/**
 * The business's Meta catalog as WhatsApp's agent tools change it (ADR 0243 §13): what a product is as the agent
 * gives it, the requests of Meta's Catalog Batch API (`POST /{catalog}/items_batch`) made from it, what its approval
 * card says, and what Meta's answer means for each product. No network here: `whatsapp.ts` calls Meta.
 */

/** Products one `catalog_save` or `catalog_remove` changes: a menu fits in two calls, and its card stays readable. */
export const CATALOG_BATCH_MAX = 50;

const AVAILABILITY = ["in stock", "out of stock"] as const;
type Availability = (typeof AVAILABILITY)[number];

/** One product as the agent gives it: its content id, and only the fields it changes. */
export interface ProductInput {
  id: string;
  title?: string;
  description?: string;
  price?: { amount: number; currency: string };
  availability?: Availability;
  image_url?: string;
  /** A picture file of the Drive, linked for Meta at a lasting address of this server (`NativeCall.pictureLink`). */
  image_file?: string;
  link?: string;
  brand?: string;
}

export const productIdInput = {
  type: "string",
  minLength: 1,
  maxLength: 100,
  description:
    "The product's content id in the catalog: a stable, readable id you pick, such as a slug of the dish's name (x-bacon). The same id again changes that product instead of adding another, so keep each product's id for good.",
} as const;

export const productInput: JsonSchema = {
  type: "object",
  properties: {
    id: productIdInput,
    title: { type: "string", minLength: 1, maxLength: 200, description: "Its name, as clients read it." },
    description: { type: "string", minLength: 1, maxLength: 5000 },
    price: {
      type: "object",
      properties: {
        amount: { type: "number", minimum: 0, description: "In the currency's units: 24.9 for R$ 24,90." },
        currency: { type: "string", minLength: 3, maxLength: 3, description: "ISO 4217 code, such as BRL." },
      },
      required: ["amount", "currency"],
      additionalProperties: false,
    },
    availability: { type: "string", enum: [...AVAILABILITY] },
    image_url: {
      type: "string",
      maxLength: 2000,
      description: "A picture's own https address on the web. Or image_file.",
    },
    image_file: {
      type: "string",
      maxLength: 64,
      description: "A picture file's id in the Drive (JPEG, PNG, WebP or GIF). Or image_url.",
    },
    link: {
      type: "string",
      maxLength: 2000,
      description: "Its own page on the business's site. Default: the product link set in the WhatsApp tab.",
    },
    brand: { type: "string", minLength: 1, maxLength: 100, description: "Default: the business's name." },
  },
  required: ["id"],
  additionalProperties: false,
};

/** Meta's price: the amount with two decimals and the currency's code ("24.90 BRL"). */
export const metaPrice = (p: { amount: number; currency: string }) =>
  `${p.amount.toFixed(2)} ${p.currency.toUpperCase()}`;

/** A page's address a product may link to. */
export const webAddress = (v: string) => /^https?:\/\/[^\s/]+\.\S+$/i.test(v.trim());

/** What is wrong with the products before anything goes to Meta, as a sentence the agent reads; null when nothing. */
export function productsProblem(products: ProductInput[]): string | null {
  const ids = products.map((p) => p.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) return `The product ${twice} is given twice: one entry per product.`;
  for (const p of products) {
    if (p.image_url && p.image_file) return `${p.id}: give image_url or image_file, not both.`;
    if (p.image_url && !p.image_url.trim().startsWith("https://"))
      return `${p.id}: image_url is an https address Meta can fetch.`;
    if (p.link && !webAddress(p.link)) return `${p.id}: link is a web address (https://…).`;
  }
  return null;
}

/** One request of Meta's Catalog Batch API. */
export type BatchRequest =
  | { method: "UPDATE"; data: Record<string, string> & { id: string } }
  | { method: "DELETE"; data: { id: string } };

/**
 * The batch that saves these products: an `UPDATE` each (with `allow_upsert`, a new id makes a product). A product
 * already in the catalog gets only the fields given, so a price or availability alone changes only that; a new one
 * also gets what Meta requires and the agent may leave out (in stock, new, the product link, the business's name).
 */
export function saveRequests(
  products: ProductInput[],
  context: {
    existing: ReadonlySet<string>;
    /** Each product's picture address, by content id, when it has one. */
    pictures: ReadonlyMap<string, string>;
    link: string | null;
    brand: string;
  },
): BatchRequest[] {
  return products.map((p) => {
    const fresh = !context.existing.has(p.id);
    const picture = context.pictures.get(p.id);
    const link = p.link?.trim() ?? (fresh ? context.link : null);
    const data: Record<string, string> & { id: string } = { id: p.id };
    if (p.title !== undefined) data.title = p.title;
    if (p.description !== undefined) data.description = p.description;
    if (p.price) data.price = metaPrice(p.price);
    if (p.availability ?? fresh) data.availability = p.availability ?? "in stock";
    if (picture) data.image_link = picture;
    if (link) data.link = link;
    if (p.brand ?? fresh) data.brand = p.brand ?? context.brand;
    if (fresh) data.condition = "new";
    return { method: "UPDATE", data };
  });
}

export const removeRequests = (ids: string[]): BatchRequest[] => ids.map((id) => ({ method: "DELETE", data: { id } }));

/** The approval card of a save: each product's name and what changes, so whoever approves sees what clients will. */
export function describeSave(products: ProductInput[]) {
  const n = products.length;
  const lines = products.map((p) =>
    [
      p.title ? `${p.title} [${p.id}]` : `[${p.id}]`,
      p.price ? metaPrice(p.price) : null,
      p.availability ?? null,
      p.image_url || p.image_file ? "new picture" : null,
      p.description ? "new description" : null,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return { title: `Save ${n} ${n === 1 ? "product" : "products"} in the WhatsApp catalog`, detail: lines.join("\n") };
}

export function describeRemove(ids: string[]) {
  const n = ids.length;
  return {
    title: `Remove ${n} ${n === 1 ? "product" : "products"} from the WhatsApp catalog`,
    detail: ids.join("\n"),
  };
}

interface MetaIssue {
  line?: number;
  id?: string;
  message?: string;
}

/** `POST /{catalog}/items_batch`'s answer: the handle to follow, and what Meta refused while reading the requests. */
export interface BatchAnswer {
  handles?: string[];
  validation_status?: { retailer_id?: string; errors?: { message?: string }[]; warnings?: { message?: string }[] }[];
}

/** One `GET /{catalog}/check_batch_request_status` entry. */
export interface BatchStatus {
  status?: string;
  errors?: MetaIssue[];
  warnings?: MetaIssue[];
  errors_total_count?: number;
}

/** The statuses after which a batch changes no more. */
export const BATCH_ENDED = new Set(["finished", "error", "canceled"]);

/** What became of each product of a batch, by content id. `pending`: Meta hadn't finished when we stopped waiting. */
export interface BatchOutcome {
  done: string[];
  failed: { id: string; why: string }[];
  warned: { id: string; why: string }[];
  pending: boolean;
}

/** A batch's answer and status, product by product: an issue without an id names its request's line. */
export function batchOutcome(ids: string[], answer: BatchAnswer, status: BatchStatus | null): BatchOutcome {
  const failed: BatchOutcome["failed"] = [];
  const warned: BatchOutcome["warned"] = [];
  for (const v of answer.validation_status ?? []) {
    const id = v.retailer_id ?? "?";
    for (const e of v.errors ?? []) failed.push({ id, why: e.message ?? "refused" });
    for (const w of v.warnings ?? []) warned.push({ id, why: w.message ?? "" });
  }
  const idOf = (i: MetaIssue) => i.id ?? (i.line === undefined ? "?" : `line ${i.line}`);
  for (const e of status?.errors ?? []) failed.push({ id: idOf(e), why: e.message ?? "refused" });
  for (const w of status?.warnings ?? []) warned.push({ id: idOf(w), why: w.message ?? "" });
  const ingested = (answer.handles ?? []).length > 0;
  const ended = status?.status !== undefined && BATCH_ENDED.has(status.status);
  const finished = ingested && status?.status === "finished";
  if (ingested && ended && !finished && failed.length === 0) {
    for (const id of ids) failed.push({ id, why: `Meta stopped the batch (${status?.status})` });
  }
  const refused = new Set(failed.map((f) => f.id));
  return {
    done: finished ? ids.filter((id) => !refused.has(id)) : [],
    failed,
    warned: warned.filter((w) => w.why),
    pending: ingested && !ended,
  };
}

/** The outcome as the agent reads it: what changed, what Meta refused and why, in Meta's own words. */
export function outcomeText(outcome: BatchOutcome, verb: "Saved in" | "Removed from", names: Map<string, string>) {
  const named = (id: string) => (names.get(id) ? `${names.get(id)} [${id}]` : id);
  const lines: string[] = [];
  if (outcome.done.length > 0) lines.push(`${verb} the catalog: ${outcome.done.map(named).join(", ")}.`);
  if (outcome.failed.length > 0) {
    lines.push(`Meta refused: ${outcome.failed.map((f) => `${named(f.id)} ("${f.why}")`).join("; ")}.`);
  }
  if (outcome.warned.length > 0) {
    lines.push(`Meta's warnings: ${outcome.warned.map((w) => `${named(w.id)} ("${w.why}")`).join("; ")}.`);
  }
  if (outcome.pending) {
    lines.push(
      "Meta took the request and is still processing it: read the catalog (catalog_list) in a minute to see what changed.",
    );
  }
  if (lines.length === 0) lines.push("Meta changed nothing.");
  return lines.join(" ");
}
