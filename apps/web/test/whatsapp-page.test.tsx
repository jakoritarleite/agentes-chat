import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { WhatsAppInbox, WhatsAppThread } from "@agenteschat/client";
import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

afterEach(() => cleanup());

/** The WhatsApp tab (ADR 0243): the list, a thread with who answered, a person's answer, the agent's pause. */

const ADA = "00000000-0000-4000-8000-00000000a0a0";
const BRUNO = "00000000-0000-4000-8000-00000000b0b0";
const now = Date.now();
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

const inbox: WhatsAppInbox = {
  number: {
    connectionId: "00000000-0000-4000-8000-0000000000c1",
    label: "Prosa (+55 35 99999-0000)",
    status: "active",
    settings: { onPersonReply: "pause", pauseHours: 12 },
    canManage: true,
    sendKey: "fixture-send-key",
  },
  conversations: [
    {
      id: ADA,
      waId: "5535988887777",
      name: "Marina",
      lastMessageAt: ago(2),
      last: { author: "agent", text: "Entregamos sim!", status: "read" },
      unread: 0,
      canAnswer: true,
      agentPaused: null,
    },
    {
      id: BRUNO,
      waId: "5511900001111",
      name: null,
      lastMessageAt: ago(60 * 30),
      last: { author: "client", text: "Vocês abrem domingo?", status: "received" },
      unread: 2,
      canAnswer: false,
      agentPaused: { since: ago(60 * 30), until: null },
    },
  ],
};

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
        items: [
          { id: "es1", name: "Tabasco", quantity: 2, price: 24.9, currency: "BRL" },
          { id: "es9", name: null, quantity: 1, price: 30, currency: "BRL" },
        ],
        at: ago(60),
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
  expect(rows()).toEqual(["Marina", "+5511900001111"]);
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: /Não lidas/ })));
  expect(rows()).toEqual(["+5511900001111"]);
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: /Agente pausado/ })));
  expect(rows()).toEqual(["+5511900001111"]);
  await act(async () => fireEvent.click(screen().getByRole("radio", { name: /Conversas/ })));
  expect(rows()).toEqual(["Marina", "+5511900001111"]);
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
