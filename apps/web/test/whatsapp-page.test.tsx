import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { WhatsAppAuthor, WhatsAppInbox, WhatsAppThread } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** The WhatsApp tab (ADR 0243): the list, a thread with who answered, a person's answer, the agent's pause. */

const ADA = "00000000-0000-4000-8000-00000000a0a0";
const BRUNO = "00000000-0000-4000-8000-00000000b0b0";
const CAIO = "00000000-0000-4000-8000-00000000c0c0";
const PHOTO = "00000000-0000-4000-8000-000000000004";
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const number: NonNullable<WhatsAppInbox["number"]> = {
  connectionId: "00000000-0000-4000-8000-0000000000c1",
  label: "Prosa (+55 35 99999-0000)",
  status: "active",
  settings: { onPersonReply: "pause", pauseHours: 12, catalogId: null, productLink: null },
  canManage: true,
  sendKey: "fixture-send-key",
};

const inbox: WhatsAppInbox = {
  number,
  conversations: [
    {
      id: ADA,
      waId: "5535988887777",
      name: "Marina",
      lastMessageAt: ago(2),
      last: { author: "agent", kind: "text", text: "Entregamos sim!", status: "read" },
      unread: 0,
      canAnswer: true,
      agentPaused: null,
    },
    {
      id: BRUNO,
      waId: "5511900001111",
      name: null,
      lastMessageAt: ago(60 * 30),
      last: { author: "client", kind: "text", text: "Vocês abrem domingo?", status: "received" },
      unread: 2,
      canAnswer: false,
      agentPaused: { since: ago(60 * 30), until: null },
    },
    {
      id: CAIO,
      waId: "5531977776666",
      name: "Caio",
      lastMessageAt: ago(90),
      last: { author: "client", kind: "sticker", text: null, status: "received" },
      unread: 0,
      canAnswer: true,
      agentPaused: null,
    },
  ],
};

/** What a picture message carries besides its picture. */
const pictureMessage = (id: string, minutesAgo: number) => ({
  id,
  author: "client" as WhatsAppAuthor,
  agentId: null,
  agentName: null,
  userName: null,
  status: "received",
  error: null,
  items: null,
  at: ago(minutesAgo),
});

const threads: Record<string, WhatsAppThread> = {
  [ADA]: {
    conversation: {
      id: ADA,
      waId: "5535988887777",
      name: "Marina",
      canAnswer: true,
      answerUntil: null,
      agentPaused: null,
    },
    messages: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        author: "client",
        agentId: null,
        agentName: null,
        userName: null,
        kind: "text",
        text: "Vocês entregam no centro?",
        status: "received",
        error: null,
        media: null,
        items: null,
        at: ago(3),
      },
      {
        id: "00000000-0000-4000-8000-000000000002",
        author: "agent",
        agentId: "00000000-0000-4000-8000-0000000000a9",
        agentName: "Zap",
        userName: null,
        kind: "text",
        text: "Entregamos sim!",
        status: "read",
        error: null,
        media: null,
        items: null,
        at: ago(2),
      },
    ],
  },
  [BRUNO]: {
    conversation: {
      id: BRUNO,
      waId: "5511900001111",
      name: null,
      canAnswer: false,
      answerUntil: null,
      agentPaused: { since: ago(60 * 30), until: null },
    },
    messages: [
      {
        id: "00000000-0000-4000-8000-000000000003",
        author: "client",
        agentId: null,
        agentName: null,
        userName: null,
        kind: "order",
        text: "[catalog order, 2 items] 2× Tabasco [es1] (24.90 BRL), 1× es9 (30.00 BRL) · total 79.80 BRL · note: sem cebola",
        status: "received",
        error: null,
        media: null,
        items: [
          { id: "es1", name: "Tabasco", quantity: 2, price: 24.9, currency: "BRL" },
          { id: "es9", name: null, quantity: 1, price: 30, currency: "BRL" },
        ],
        at: ago(60),
      },
    ],
  },
  [CAIO]: {
    conversation: {
      id: CAIO,
      waId: "5531977776666",
      name: "Caio",
      canAnswer: true,
      answerUntil: null,
      agentPaused: null,
    },
    messages: [
      {
        ...pictureMessage(PHOTO, 93),
        kind: "image",
        text: "A mesa da festa",
        media: { state: "ready", width: 1200, height: 900 },
      },
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000005", 92),
        kind: "image",
        text: null,
        media: { state: "pending" },
      },
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000006", 91),
        kind: "sticker",
        text: null,
        media: { state: "ready", width: 512, height: 512 },
      },
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000007", 90),
        author: "phone",
        status: "read",
        kind: "image",
        text: "O cardápio de hoje",
        media: { state: "ready", width: 800, height: 1200 },
      },
    ],
  },
};

async function open(withNumber = true) {
  const state = seedState({ whatsapp: withNumber ? { inbox, threads } : undefined });
  const api = createFakeApi(state);
  await renderApp(`/org/${ORG_ID}/whatsapp`, { api });
  await settle(8);
  return state;
}

const snippets = () => [...document.querySelectorAll(".wa__snippet")].map((n) => n.textContent);

const called = (state: ReturnType<typeof seedState>, method: string) =>
  state.calls.filter((c) => c.method === method).map((c) => c.args);

test("the list shows each client, the agent's answer, the unread count and a paused agent", async () => {
  await open();
  expect(screen().getByText("Prosa (+55 35 99999-0000)")).toBeTruthy();
  expect(screen().getByText("Marina")).toBeTruthy();
  expect(screen().getByText("+5511900001111")).toBeTruthy();
  expect(screen().getByLabelText("2 mensagens não lidas")).toBeTruthy();
  // The paused agent shows on its row (and names the filter above the list).
  expect(document.querySelector(".wa__row .ac-chip")?.textContent).toBe("Agente pausado");
  // A sticker reads as the chat's lists say one, never as the agents' "[sticker]".
  expect(snippets()).toEqual(["Você: Entregamos sim!", "Vocês abrem domingo?", "Figurinha"]);
});

test("a thread says who answered, and a person's answer is sent from it", async () => {
  const state = await open();
  await act(async () => fireEvent.click(screen().getByText("Marina")));
  await settle(6);
  expect(screen().getByText("Vocês entregam no centro?")).toBeTruthy();
  expect(document.querySelector(".wa__byline")?.textContent).toContain("Zap");
  const box = screen().getByLabelText("Sua resposta");
  await act(async () => fireEvent.change(box, { target: { value: "Até as 22h!" } }));
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Enviar" })));
  await settle(4);
  expect(called(state, "whatsapp.answer")).toEqual([[ORG_ID, ADA, "Até as 22h!"]]);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Pausar o agente" })));
  await settle(4);
  expect(called(state, "whatsapp.pause")).toEqual([[ORG_ID, ADA, true]]);
});

test("a client past 24 hours can't get free text, opening an unread one reads it, and a paused agent resumes", async () => {
  const state = await open();
  await act(async () => fireEvent.click(screen().getByText("+5511900001111")));
  await settle(6);
  expect(screen().queryByLabelText("Sua resposta")).toBeNull();
  expect(screen().getByText(/só aceita um modelo/)).toBeTruthy();
  expect(called(state, "whatsapp.read")).toEqual([[ORG_ID, BRUNO]]);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Retomar o agente" })));
  await settle(4);
  expect(called(state, "whatsapp.pause")).toEqual([[ORG_ID, BRUNO, false]]);
});

test("without a number the tab says how to connect one", async () => {
  await open(false);
  expect(screen().getByText("Nenhum número de WhatsApp ainda")).toBeTruthy();
});

test("the filters above the list keep only the unread conversations, or the ones where the agent is paused", async () => {
  await open();
  const rows = () => [...document.querySelectorAll(".wa__row .wa__name")].map((n) => n.textContent);
  expect(rows()).toEqual(["Marina", "+5511900001111", "Caio"]);
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: /Não lidas/ })));
  expect(rows()).toEqual(["+5511900001111"]);
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: /Agente pausado/ })));
  expect(rows()).toEqual(["+5511900001111"]);
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: /Conversas/ })));
  expect(rows()).toEqual(["Marina", "+5511900001111", "Caio"]);
});

test("a catalog cart reads as a list: the named items, the one Meta didn't name by its id, the total and the note", async () => {
  await open();
  await act(async () => fireEvent.click(screen().getByText("+5511900001111")));
  await settle(6);
  const lines = [...document.querySelectorAll(".wa__cart-item")].map((li) => li.textContent);
  expect(lines[0]).toContain("2×");
  expect(lines[0]).toContain("Tabasco");
  expect(lines[0]).toContain("49,80");
  expect(lines[1]).toContain("item es9 do catálogo");
  expect(document.querySelector(".wa__cart-total")?.textContent).toContain("79,80");
  expect(document.querySelector(".wa__cart-note")?.textContent).toBe("Observação: sem cebola");
});

test("a photo shows from our server with its caption under it; one on its way holds its place; a sticker is named", async () => {
  await open();
  await act(async () => fireEvent.click(screen().getByText("Caio")));
  await settle(6);
  const photo = screen().getByAltText("A mesa da festa") as HTMLImageElement;
  expect(photo.getAttribute("src")).toBe(`/api/app/organizations/${ORG_ID}/whatsapp/messages/${PHOTO}/media`);
  expect(photo.getAttribute("loading")).toBe("lazy");
  expect(screen().getByText("A mesa da festa").closest(".ac-msg__text")).toBeTruthy();
  expect(screen().getByRole("img", { name: "Foto" }).getAttribute("aria-busy")).toBe("true");
  expect(screen().getByAltText("Figurinha").getAttribute("src")).toContain("/whatsapp/messages/");
  // What the business sent from the phone's app shows the same way, on its side.
  expect(screen().getByAltText("O cardápio de hoje").closest(".ac-msg--own")).toBeTruthy();
  expect(document.querySelector(".wa__messages")?.textContent).not.toMatch(/\[photo\]|\[sticker\]/);
});

/**
 * The worst a real number sends (break-ui): a 25-letter profile name (WhatsApp's limit), a name of emoji and accents, a
 * busy unread count, a caption with an unbroken link, a phone screenshot and a panorama, and a party order with
 * Meta-length product names and ids, prices in the thousands and a long note.
 */
const LONG = "00000000-0000-4000-8000-00000000d0d0";
const EMOJI = "00000000-0000-4000-8000-00000000e0e0";
const LINK = "https://www.instagram.com/p/C8xYz12AbCdEfGh/?igsh=MTd4bHk2ZGVxZ3VxbmJ4cA==";
const CAKE =
  "Bolo de Chocolate Belga com Recheio de Brigadeiro Gourmet, Morangos Frescos e Cobertura de Ganache (3 kg)";
const worstInbox: WhatsAppInbox = {
  number: {
    ...number,
    label: "Doceria Dona Zélia Encomendas e Festas (+55 11 99999-0000)",
    settings: {
      onPersonReply: "pause_for",
      pauseHours: 168,
      catalogId: "2346941899427745",
      productLink: "https://www.doceria-dona-zelia-encomendas.com.br/cardapio/produtos?utm_source=whatsapp",
    },
  },
  conversations: [
    {
      id: LONG,
      waId: "5511987654321",
      name: "Maria Eduarda Albuquerque",
      lastMessageAt: ago(1),
      last: {
        author: "client",
        kind: "image",
        text: `Quero igual a esse, mas com três andares ${LINK}`,
        status: "received",
      },
      unread: 128,
      canAnswer: true,
      agentPaused: { since: ago(30), until: new Date(now + 12 * 3600_000).toISOString() },
    },
    {
      id: EMOJI,
      waId: "351912345678",
      name: "🌸 Zélia Doces & Festas 🍰",
      lastMessageAt: ago(60 * 24 * 40),
      last: { author: "phone", kind: "sticker", text: null, status: "read" },
      unread: 0,
      canAnswer: false,
      agentPaused: null,
    },
    ...inbox.conversations,
  ],
};

const worstThreads: Record<string, WhatsAppThread> = {
  ...threads,
  [LONG]: {
    conversation: {
      id: LONG,
      waId: "5511987654321",
      name: "Maria Eduarda Albuquerque",
      canAnswer: true,
      answerUntil: new Date(now + 23 * 3600_000).toISOString(),
      agentPaused: { since: ago(30), until: new Date(now + 12 * 3600_000).toISOString() },
    },
    messages: [
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000011", 9),
        kind: "image",
        text: `Quero igual a esse, mas com três andares e as flores em lilás, para a festa de 15 anos da minha filha no dia 14 de dezembro. Dá para entregar em Alphaville? ${LINK}`,
        media: { state: "ready", width: 1080, height: 2400 },
      },
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000012", 8),
        kind: "image",
        text: null,
        media: { state: "ready", width: 4000, height: 900 },
      },
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000013", 7),
        kind: "order",
        media: null,
        text: "[catalog order, 12 items] · note: Sem lactose em tudo, por favor! A entrega é no salão de festas do condomínio, bloco C, falar com o Seu Antônio na portaria a partir das 15h.",
        items: [
          { id: "bolo-chocolate-belga-3kg", name: CAKE, quantity: 2, price: 489.9, currency: "BRL" },
          ...Array.from({ length: 9 }, (_, i) => ({
            id: `doce-${i + 1}`,
            name: `Brigadeiro Gourmet ${["Pistache", "Belga", "Ninho com Nutella", "Maracujá", "Café", "Churros", "Limão Siciliano", "Coco Queimado", "Paçoca"][i]} (cento)`,
            quantity: 10 + i,
            price: 189.9,
            currency: "BRL",
          })),
          {
            id: "sku-2024-kit-festa-15-anos-lilas-completo-com-toalhas-e-arranjos",
            name: null,
            quantity: 1,
            price: 1290,
            currency: "BRL",
          },
          { id: "vela-15", name: "Vela 15", quantity: 1, price: null, currency: "BRL" },
        ],
      },
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000014", 6),
        author: "agent",
        agentId: "00000000-0000-4000-8000-0000000000a9",
        agentName: "Atendente da Doceria Dona Zélia",
        status: "failed",
        error:
          "(#131047) Re-engagement message: more than 24 hours have passed since the customer last replied to this number.",
        kind: "text",
        media: null,
        text: "Recebemos seu pedido! O total ficou em R$ 26.197,20 e a entrega em Alphaville sai por R$ 45,00.",
      },
    ],
  },
  [EMOJI]: {
    conversation: {
      id: EMOJI,
      waId: "351912345678",
      name: "🌸 Zélia Doces & Festas 🍰",
      canAnswer: false,
      answerUntil: null,
      agentPaused: null,
    },
    messages: [
      {
        ...pictureMessage("00000000-0000-4000-8000-000000000015", 60 * 24 * 40),
        author: "phone",
        status: "read",
        kind: "sticker",
        text: null,
        media: { state: "ready", width: 512, height: 512 },
      },
    ],
  },
};

test("the worst a number sends keeps every word: long names, a caption with a link, a party order, odd pictures", async () => {
  const state = seedState({ whatsapp: { inbox: worstInbox, threads: worstThreads } });
  await renderApp(`/org/${ORG_ID}/whatsapp`, { api: createFakeApi(state) });
  await settle(8);
  expect(screen().getByText("Maria Eduarda Albuquerque")).toBeTruthy();
  expect(screen().getByLabelText("128 mensagens não lidas")).toBeTruthy();
  // A photo by its word with the caption after it; a sticker the business sent from the phone, as its own.
  expect(snippets().slice(0, 2)).toEqual([
    `Foto · Quero igual a esse, mas com três andares ${LINK}`,
    "Você: Figurinha",
  ]);
  await act(async () => fireEvent.click(screen().getByText("Maria Eduarda Albuquerque")));
  await settle(6);
  expect(screen().getByText(CAKE)).toBeTruthy();
  // 2 × 489,90 + (10 + … + 18) × 189,90 + 1.290,00, the item without a price adding nothing.
  expect(document.querySelector(".wa__cart-total")?.textContent).toContain("26.197,20");
  expect(document.querySelectorAll(".wa__picture")).toHaveLength(2);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Configurações" })));
  expect((screen().getByRole("textbox", { name: "Link dos produtos" }) as HTMLInputElement).value).toContain(
    "doceria-dona-zelia",
  );
});

test("the settings take the catalog's id as digits and the product link, and save them with the rest", async () => {
  const state = await open();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Configurações" })));
  const id = screen().getByRole("textbox", { name: "ID do catálogo" }) as HTMLInputElement;
  await act(async () => fireEvent.change(id, { target: { value: "2346 9418-9942 7745" } }));
  expect(id.value).toBe("2346941899427745");
  await act(async () =>
    fireEvent.change(screen().getByRole("textbox", { name: "Link dos produtos" }), {
      target: { value: " https://prosa.example.com/cardapio " },
    }),
  );
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: "Pausar por algumas horas" })));
  expect(screen().getByLabelText("horas")).toBeTruthy();
  await act(async () => fireEvent.click(screen().getByRole("button", { name: "Salvar" })));
  await settle(4);
  expect(called(state, "whatsapp.settings")).toEqual([
    [
      ORG_ID,
      {
        onPersonReply: "pause_for",
        pauseHours: 12,
        catalogId: "2346941899427745",
        productLink: "https://prosa.example.com/cardapio",
      },
    ],
  ]);
});
