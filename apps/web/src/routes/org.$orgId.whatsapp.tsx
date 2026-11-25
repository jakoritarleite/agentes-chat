import { createFileRoute } from "@tanstack/react-router";
import { WhatsAppPage } from "@/pages/WhatsAppPage";

/** WhatsApp (ADR 0243): the number's conversations with clients, answered by agents and people. */
export const Route = createFileRoute("/org/$orgId/whatsapp")({
  component: () => (
    <main className="shell__main shell__main--chat">
      <WhatsAppPage />
    </main>
  ),
});
