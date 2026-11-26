/** Where a WhatsApp message's picture loads from (ADR 0243 §12): our server's route, never Meta's or the store's. */
export const whatsappMediaUrl = (orgId: string, messageId: string) =>
  `/api/app/organizations/${encodeURIComponent(orgId)}/whatsapp/messages/${encodeURIComponent(messageId)}/media`;
