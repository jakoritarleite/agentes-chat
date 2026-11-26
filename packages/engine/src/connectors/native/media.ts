import { timingSafeEqual } from "node:crypto";
import { reachableFromInternet } from "../../apps/urls";
import { type ArtifactDeps, storedFileById } from "../../artifacts";
import { connectorMediaSignature, productPictureSignature } from "../../crypto";
import type { ResolveHost } from "../../net-guard";

/** How long a vendor may fetch a file from its link (ADR 0170 §4). */
export const MEDIA_LINK_SECONDS = 3600;
export const MEDIA_LINK_PATH = "/api/connector-media/";
export const PICTURE_LINK_PATH = "/api/product-pictures/";
/** What a catalog's product picture may be: what Meta takes, never an SVG, which can carry scripts. */
export const PRODUCT_PICTURE_TYPES: ReadonlySet<string> = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const signedToken = (claims: Record<string, unknown>, sign: (payload: string) => string) => {
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${payload}.${sign(payload)}`;
};

/** The claims of `{payload}.{signature}` when `sign` made that signature, compared in constant time; null otherwise. */
function signedClaims(token: string, sign: (payload: string) => string): Record<string, unknown> | null {
  const [payload = "", signature = ""] = token.split(".");
  const expected = sign(payload);
  if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) {
    return null;
  }
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString());
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Links a vendor fetches a Drive file from (Threads' and TikTok's media come by URL): `{PUBLIC_URL}/api/connector-media/
 * {payload}.{signature}`, good for an hour, only on a server the internet reaches (null elsewhere). The tool makes one
 * only for a file the agent may read (`NativeCall.file` first).
 */
export function connectorMediaLinks(deps: { secret: string; publicUrl: string; resolveHost?: ResolveHost }) {
  return async (orgId: string, artifactId: string, now = Date.now()) => {
    if (!(await reachableFromInternet(deps.publicUrl, deps.resolveHost).catch(() => false))) return null;
    const token = signedToken({ o: orgId, a: artifactId, e: Math.floor(now / 1000) + MEDIA_LINK_SECONDS }, (p) =>
      connectorMediaSignature(deps.secret, p),
    );
    return `${deps.publicUrl.replace(/\/$/, "")}${MEDIA_LINK_PATH}${token}`;
  };
}

/** The file a media link names, while it is good and its signature ours; null otherwise. */
export async function openConnectorMedia(deps: ArtifactDeps & { secret: string }, token: string, now = Date.now()) {
  const claims = signedClaims(token, (p) => connectorMediaSignature(deps.secret, p));
  if (typeof claims?.o !== "string" || typeof claims.a !== "string" || typeof claims.e !== "number") return null;
  if (claims.e * 1000 < now) return null;
  return storedFileById(deps, claims.o, claims.a);
}

/**
 * Lasting links to the pictures a WhatsApp catalog's products show (ADR 0243 §13): `{PUBLIC_URL}/api/product-pictures/
 * {payload}.{signature}`, bound to one file and good while it is in the Drive, since Meta fetches a product's picture
 * again long after it is saved. Only on an https address, which Meta requires (null elsewhere): a server behind a
 * tunnel can't tell the internet reaches it, so the address alone decides, as the WhatsApp webhook's does. The tool
 * makes one only for a picture the agent may read (`NativeCall.pictureLink`).
 */
export function productPictureLinks(deps: { secret: string; publicUrl: string }) {
  return (orgId: string, fileId: string) => {
    if (!deps.publicUrl.startsWith("https://")) return null;
    const token = signedToken({ o: orgId, a: fileId }, (p) => productPictureSignature(deps.secret, p));
    return `${deps.publicUrl.replace(/\/$/, "")}${PICTURE_LINK_PATH}${token}`;
  };
}

/** The picture a product picture link names, while it is in the Drive and a picture Meta takes; null otherwise. */
export async function openProductPicture(deps: ArtifactDeps & { secret: string }, token: string) {
  const claims = signedClaims(token, (p) => productPictureSignature(deps.secret, p));
  if (typeof claims?.o !== "string" || typeof claims.a !== "string") return null;
  const file = await storedFileById(deps, claims.o, claims.a);
  return file && PRODUCT_PICTURE_TYPES.has(file.contentType) ? file : null;
}
