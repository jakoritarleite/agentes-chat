import { connectorOAuthApps } from "@agenteschat/config";
import {
  answerWhatsAppClient,
  markWhatsAppRead,
  ON_PERSON_REPLY,
  setWhatsAppAgentPaused,
  updateWhatsAppSettings,
  type WhatsAppInboxDeps,
  whatsappInbox,
  whatsappPicture,
  whatsappThread,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { storedResponse } from "../../http/byte-range";
import {
  type AppDeps,
  body,
  createAppRouter,
  errors,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";

const tags = ["WhatsApp"];
const Author = z.enum(["client", "agent", "person", "phone", "automation"]);
const Pause = z
  .object({
    since: z.string().nullable(),
    until: z.string().nullable().openapi({ description: "Null: until someone resumes the agent." }),
  })
  .nullable()
  .openapi({ description: "Null: the agent answers this client." });
const Settings = z
  .object({
    onPersonReply: z.enum(ON_PERSON_REPLY as [string, ...string[]]),
    pauseHours: z.number().int(),
    catalogId: z.string().nullable().openapi({
      description:
        "The Meta catalog the number sells from, which the agents' catalog tools change: set here, or learned from the first cart. Null: unknown.",
    }),
    productLink: z
      .string()
      .nullable()
      .openapi({ description: "The page a new catalog product links to, unless the agent gives it its own." }),
  })
  .openapi("WhatsAppSettings");
const SettingsChange = z.object({
  onPersonReply: Settings.shape.onPersonReply,
  pauseHours: z.number().int().optional(),
  catalogId: z.string().max(40).nullable().optional().openapi({
    description: "Checked with Meta when it changes: the number reads it, and it is an e-commerce catalog.",
  }),
  productLink: z.string().max(2000).nullable().optional(),
});
const ConversationParams = OrgParams.extend({ conversationId: z.uuid() });
const MessageParams = OrgParams.extend({ messageId: z.uuid() });

/** The WhatsApp tab (ADR 0243): the number's conversations with clients, answered by agents and people. */
export function whatsappRoutes(deps: AppDeps) {
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const inbox: WhatsAppInboxDeps = {
    db: deps.db,
    keyWrappers: [deps.adapters.keyWrapper, ...deps.adapters.legacyKeyWrappers],
    http: deps.extras?.http,
    pubsub: deps.adapters.pubsub,
    app: connectorOAuthApps(deps.config).whatsapp,
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/whatsapp",
      tags,
      security,
      summary: "The workspace's WhatsApp number and its conversations, the most recent first",
      request: { params: OrgParams },
      responses: {
        200: json(
          z
            .object({
              number: z
                .object({
                  connectionId: z.uuid(),
                  label: z.string(),
                  status: z.string(),
                  settings: Settings,
                  canManage: z.boolean(),
                  sendKey: z.string().nullable().openapi({
                    description:
                      "The key the business's own scripts send with (`POST /api/webhooks/whatsapp/{connectionId}/send`); null unless the viewer manages connectors.",
                  }),
                })
                .nullable()
                .openapi({ description: "Null: no number is connected through this server's Meta app." }),
              conversations: z.array(
                z.object({
                  id: z.uuid(),
                  waId: z.string(),
                  name: z.string().nullable(),
                  lastMessageAt: z.string(),
                  last: z
                    .object({
                      author: Author,
                      kind: z.string(),
                      text: z
                        .string()
                        .nullable()
                        .openapi({ description: "A photo's caption alone (its kind says it is one); else the words." }),
                      status: z.string(),
                    })
                    .nullable(),
                  unread: z.number().int(),
                  canAnswer: z.boolean().openapi({ description: "Within 24 hours of the client's last message." }),
                  agentPaused: Pause,
                }),
              ),
            })
            .openapi("WhatsAppInbox"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await whatsappInbox(inbox, c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/whatsapp/conversations/{conversationId}",
      tags,
      security,
      summary: "One conversation's last messages, oldest first, each with who wrote it",
      request: { params: ConversationParams },
      responses: {
        200: json(
          z
            .object({
              conversation: z.object({
                id: z.uuid(),
                waId: z.string(),
                name: z.string().nullable(),
                canAnswer: z.boolean(),
                answerUntil: z.string().nullable(),
                agentPaused: Pause,
              }),
              messages: z.array(
                z.object({
                  id: z.uuid(),
                  author: Author,
                  agentId: z.uuid().nullable(),
                  agentName: z.string().nullable(),
                  userName: z.string().nullable(),
                  kind: z.string(),
                  text: z.string().nullable().openapi({
                    description: "A picture's caption alone while `media` shows it; else the message's words.",
                  }),
                  media: z
                    .discriminatedUnion("state", [
                      z.object({ state: z.literal("pending") }),
                      z.object({
                        state: z.literal("ready"),
                        width: z.number().int().nullable(),
                        height: z.number().int().nullable(),
                      }),
                    ])
                    .nullable()
                    .openapi({
                      description:
                        "A photo's or a sticker's picture: `pending` until it is kept, `ready` at `…/whatsapp/messages/{messageId}/media`. Null for any other message, and for a picture that couldn't be kept.",
                    }),
                  status: z.string(),
                  error: z.string().nullable(),
                  items: z
                    .array(
                      z.object({
                        id: z.string(),
                        name: z.string().nullable(),
                        quantity: z.number(),
                        price: z.number().nullable(),
                        currency: z.string().nullable(),
                      }),
                    )
                    .nullable()
                    .openapi({ description: "A catalog cart's items, named when the catalog could be read." }),
                  at: z.string(),
                }),
              ),
            })
            .openapi("WhatsAppThread"),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, conversationId } = c.req.valid("param");
      return c.json(await whatsappThread(inbox, c.get("user").id, orgId, conversationId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/whatsapp/messages/{messageId}/media",
      tags,
      security,
      summary: "A message's picture, for who reads the tab",
      request: { params: MessageParams },
      responses: {
        200: { description: "The picture (JPEG, PNG or WebP)" },
        206: { description: "Part of the picture" },
        302: { description: "A short-lived link to the picture" },
        416: { description: "Range not satisfiable" },
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const blobs = deps.extras?.artifacts?.blobs;
      if (!blobs) throw new Error("storage is not configured on this server");
      const picture = await whatsappPicture({ db: deps.db, blobs }, c.get("user").id, orgId, messageId);
      if ("url" in picture) return c.redirect(picture.url, 302);
      return storedResponse(picture, c.req.header("range"), {
        "content-type": picture.contentType,
        "cache-control": "private, max-age=3600",
        "x-content-type-options": "nosniff",
      });
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/whatsapp/conversations/{conversationId}/messages",
      tags,
      security,
      summary: "Answer the client as the number; the agent pauses there as the settings say",
      request: { params: ConversationParams, body: body(z.object({ text: z.string().min(1).max(4096) })) },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, conversationId } = c.req.valid("param");
      await answerWhatsAppClient(inbox, c.get("user").id, orgId, conversationId, c.req.valid("json").text);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/whatsapp/conversations/{conversationId}/agent",
      tags,
      security,
      summary: "Pause the agent on this conversation until someone resumes it, or let it answer again",
      request: { params: ConversationParams, body: body(z.object({ paused: z.boolean() })) },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, conversationId } = c.req.valid("param");
      await setWhatsAppAgentPaused(inbox, c.get("user").id, orgId, conversationId, c.req.valid("json").paused);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/whatsapp/conversations/{conversationId}/read",
      tags,
      security,
      summary: "The conversation was read up to now",
      request: { params: ConversationParams },
      responses: { ...noContent, ...errors },
    }),
    async (c) => {
      const { orgId, conversationId } = c.req.valid("param");
      await markWhatsAppRead(inbox, c.get("user").id, orgId, conversationId);
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/whatsapp/settings",
      tags,
      security,
      summary:
        "What a person's answer does to the agent, and the catalog the number sells from (who manages connectors)",
      request: { params: OrgParams, body: body(SettingsChange) },
      responses: { 200: json(Settings), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const input = c.req.valid("json");
      const settings = await updateWhatsAppSettings(inbox, c.get("user").id, orgId, {
        onPersonReply: input.onPersonReply as (typeof ON_PERSON_REPLY)[number],
        pauseHours: input.pauseHours,
        catalogId: input.catalogId,
        productLink: input.productLink,
      });
      return c.json(settings, 200);
    },
  );

  return app;
}
