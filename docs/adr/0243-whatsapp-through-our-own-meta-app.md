# 0243. WhatsApp through the server's own Meta app: read what clients write and answer them

- Status: Accepted
- Date: 2026-11-25
- Builds on: ADR 0170 (connectors of our own, Telegram's updates), ADR 0107 (Composio connectors), ADR 0053 (routines and their events), ADR 0173 (approvals level per agent)
- Code: `packages/engine/src/connectors/native/whatsapp.ts`, `packages/engine/src/connectors/native/index.ts` (`answerWhatsAppCheck`, `handleWhatsAppWebhook`), `packages/engine/src/connectors/catalog.ts` (`whatsapp`), `packages/engine/src/connectors/listing.ts` (`offersCatalog`), `packages/db/src/schema/connectors.ts` (`whatsapp_settings`, `whatsapp_conversations`, `whatsapp_messages`, migration `0355_whatsapp`), `packages/config/src/schema.ts` (`CONNECTOR_WHATSAPP_APP_ID`, `CONNECTOR_WHATSAPP_APP_SECRET`), `packages/engine/src/routines.ts` (`whatsapp.message`), `packages/engine/src/routine-events.ts` (`routineLineCap`), `apps/server/src/routes/webhooks.ts`, `apps/web/src/components/ConnectFlow.tsx`

## Context

WhatsApp connects through Composio (ADR 0107), and that way only sends: the Cloud API hands what clients write to a webhook alone, and Composio's app owns it. A business that answers its clients on WhatsApp needs both ways, and wants to see the conversations, who answered and how, beside its agents. Many keep the number on the WhatsApp Business app at the same time (Meta's coexistence), so what a person writes on the phone must be seen too, or an agent answers a client a person is already talking to.

## Decision

1. **A connector of our own, `whatsapp`, with this server's Meta app.** `CONNECTOR_WHATSAPP_APP_ID` and `CONNECTOR_WHATSAPP_APP_SECRET`, as Threads and Meta Ads take theirs. With them the catalog's `whatsapp` stands where the Composio preset of the same id stood (`offersCatalog`: a preset's id is ours when this server has the app for it, the rule Linear and Sentry already followed); without them nothing changes. The app goes in `connectorOAuthApps` though it signs no one in: it names the token and checks the webhook.
2. **Connected by a system user's token.** The connect form takes one token. `account` asks `debug_token` with the app's token which business accounts it reaches (`granular_scopes`), refuses a token of another app, and lists their numbers: one number is the connection (`account_id` its phone number id, its label "Name (+55 …)"), the business account kept in the sealed secret (`wabaId`). Several numbers are refused by name, never one picked: connecting one of several waits for a form that can ask.
3. **The webhook sets itself up.** Once stored, the business account is subscribed to the app (`POST /{waba}/subscribed_apps`), and where the internet reaches the server the app's webhook points at `{PUBLIC_URL}/api/webhooks/whatsapp/{connectionId}` with `messages` and `smb_message_echoes` (`POST /{app}/subscriptions`). Its verify token is the HMAC of the connection's id under the app's secret: never stored or shown, and already valid when Meta checks the address during that call, before the connection's secret is sealed again. One app has one webhook, so one connection per server receives; another number needs another app.
4. **`GET` answers Meta's check, `POST` is signed.** The GET returns `hub.challenge` as plain text for this connection's verify token, else 404. A POST is refused (404) unless `X-Hub-Signature-256` is the HMAC-SHA256 of the raw body under the app's secret, compared in constant time; rate-limited per client address like the other webhooks.
5. **Conversations are ours to keep.** Meta keeps no history to read back. `whatsapp_conversations` is one row per client (`wa_id`, profile name, last message, the client's last message for the 24-hour window, read mark, the agent's pause); `whatsapp_messages` one per message either way, by `wamid` (a message heard twice is one row), with its author: `client`, `agent` (which one), `person` (who, from the app), or `phone` (the WhatsApp Business app, from echoes). Statuses only move forward (`sent` < `delivered` < `read`, `failed` wins), so a late `delivered` never undoes `read`. Events for other numbers of the same business account are skipped. A reset erases conversations and messages and keeps the settings, as it keeps connectors.
6. **Tools.** `list_chats`, `read_messages` (outside content), `send_message` (text, only within 24 hours of the client's last message, refused before the call otherwise, saying to use a template) and `send_template` (sensitive, titled, since Meta bills it and it may start a conversation). Whether an answer asks for approval follows the agent's level (ADR 0173): a routine's writes ask unless the agent never asks.
7. **A person's answer pauses the agent, as the connection says.** `whatsapp_settings.on_person_reply`: `pause` (until someone resumes it, the default), `pause_for` (`pause_hours`) or `keep`. An echo from the phone's app pauses that conversation now; answers from the app's own tab will too.

8. **Agents answer through a routine.** A client's new message fires `whatsapp.message` (dedupe `whatsapp:{connection}:{wamid}`), unless the agent is paused on that conversation; the routine's agent reads the conversation and answers with `send_message`. Each client is a line of its own (`whatsapp:{wa_id}`, ADR 0106's lines): one client's messages are answered in order, different clients side by side, up to `routineLineCap` (the agent's computer's tasks, at most 3), the rule webhook routines that group their calls already had.

## Consequences

- A server with the app shows one WhatsApp in the store, ours; the Composio one comes back if the app is removed. Connections made through Composio keep working.
- The connector needs a public `PUBLIC_URL` to receive: without it, it connects and sends, and nothing comes in.
- Messages are kept for as long as the connection lives, unlike Telegram's 30 days: they are the business's record of its conversations with clients.
- Media arrives as a line that says what it was ("[photo] caption", "[voice message]"); its bytes aren't fetched yet.

## Alternatives considered

- **Composio's triggers for incoming messages.** Composio's WhatsApp app is shared and its webhook is Composio's: the messages would pass through a third party, and echoes from the phone's app are only sent to the number's own webhook.
- **The app's id and secret pasted per workspace.** One app has one webhook address for the whole server, so it is the server's, as Threads' and Meta Ads' are.
- **A stored, shown verify token pasted into Meta's dashboard.** The derived token lets the server set the webhook itself and keeps the secret out of every screen.
