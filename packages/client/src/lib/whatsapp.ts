import type { TFunction } from "i18next";
import type { WhatsAppConversation } from "../api/types";
import { voiceWord } from "./voice";

/** Where a WhatsApp message's picture loads from (ADR 0243 §12): our server's route, never Meta's or the store's. */
export const whatsappMediaUrl = (orgId: string, messageId: string) =>
  `/api/app/organizations/${encodeURIComponent(orgId)}/whatsapp/messages/${encodeURIComponent(messageId)}/media`;

/**
 * A conversation's last message as the list says it: a photo or a sticker by its word in the reader's language, a
 * photo's caption after it, a voice message as the chat's lists name one; any other message as it came.
 */
export function whatsappPreview(t: TFunction, last: Pick<NonNullable<WhatsAppConversation["last"]>, "kind" | "text">) {
  switch (last.kind) {
    case "image":
      return last.text ? t("whatsapp.picture.captioned", { caption: last.text }) : t("whatsapp.picture.photo");
    case "sticker":
      return t("whatsapp.picture.sticker");
    case "audio":
      return voiceWord(t);
    default:
      return last.text ?? "";
  }
}
