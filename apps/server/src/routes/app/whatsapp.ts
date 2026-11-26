import { connectorOAuthApps } from "@agenteschat/config";
import {
  answerWhatsAppClient,
  markWhatsAppRead,
  ON_PERSON_REPLY,
  setWhatsAppAgentPaused,
  updateWhatsAppSettings,
  type WhatsAppInboxDeps,
  whatsappInbox,
  whatsappThread,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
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
  .object({ onPersonReply: z.enum(ON_PERSON_REPLY as [string, ...string[]]), pauseHours: z.number().int() })
  .openapi("WhatsAppSettings");
const ConversationParams = OrgParams.extend({ conversationId: z.uuid() });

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
                  last: z.object({ author: Author, text: z.string().nullable(), status: z.string() }).nullable(),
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
                  text: z.string().nullable(),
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
      summary: "What a person's answer does to the agent (who manages connectors)",
      request: { params: OrgParams, body: body(Settings.partial({ pauseHours: true })) },
      responses: { 200: json(Settings), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const input = c.req.valid("json");
      const settings = await updateWhatsAppSettings(inbox, c.get("user").id, orgId, {
        onPersonReply: input.onPersonReply as (typeof ON_PERSON_REPLY)[number],
        pauseHours: input.pauseHours,
      });
      return c.json(settings, 200);
    },
  );

  return app;
}
