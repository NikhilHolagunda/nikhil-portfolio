// "Send reply email" — a Discord right-click (message context menu) command.
// Works on any Lead Bot / Portfolio Inbox card, including ones posted before the
// automatic reply existed. It shows Nikhil a private preview of Claude's suggested
// reply; on Send it emails the visitor from his Gmail and marks the card "Replied".
//
// Discord calls /api/discord/interactions over HTTPS (no always-on bot process).

import { createPublicKey, verify } from "node:crypto";

import { escapeHtml, hasLinks, sendGmail } from "@/lib/autoReply";

export const COMMAND_NAME = "Send reply email";
const REPLIED_MARK = "✉️ Replied by email";
const AUTO_MARK = "Auto-reply sent";
const ADMINISTRATOR = BigInt(8);

// ---- Signature check (Ed25519, required by Discord) ----

export function verifyDiscordRequest(rawBody: string, signature: string, timestamp: string): boolean {
  const publicKeyHex = process.env.DISCORD_PUBLIC_KEY;
  if (!publicKeyHex || !signature || !timestamp) return false;
  try {
    const key = createPublicKey({
      key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(publicKeyHex, "hex").toString("base64url") },
      format: "jwk",
    });
    return verify(null, Buffer.from(timestamp + rawBody), key, Buffer.from(signature, "hex"));
  } catch {
    return false;
  }
}

// ---- Types (only the parts we use) ----

type Embed = {
  title?: string;
  fields?: { name: string; value: string }[];
  footer?: { text?: string };
  [k: string]: unknown;
};
type DiscordMessage = { id: string; webhook_id?: string; embeds?: Embed[] };
export type Interaction = {
  type: number;
  id: string;
  application_id: string;
  token: string;
  member?: { permissions?: string };
  data?: {
    name?: string;
    custom_id?: string;
    target_id?: string;
    resolved?: { messages?: Record<string, DiscordMessage> };
  };
};

export function isAdmin(i: Interaction): boolean {
  try {
    return (BigInt(i.member?.permissions ?? "0") & ADMINISTRATOR) === ADMINISTRATOR;
  } catch {
    return false;
  }
}

// ---- Our webhooks (the cards were posted through these) ----

type Hook = { id: string; token: string };

function parseHook(url: string | undefined): Hook | null {
  const m = url?.match(/webhooks\/(\d+)\/([\w-]+)/);
  return m ? { id: m[1], token: m[2] } : null;
}

function hooks(): Record<"s" | "p", Hook | null> {
  return {
    s: parseHook(process.env.DISCORD_SALES_WEBHOOK_URL),
    p: parseHook(process.env.DISCORD_PERSONAL_WEBHOOK_URL),
  };
}

export function hookKeyFor(webhookId: string | undefined): "s" | "p" | null {
  const h = hooks();
  if (webhookId && h.s?.id === webhookId) return "s";
  if (webhookId && h.p?.id === webhookId) return "p";
  return null;
}

async function fetchCard(key: "s" | "p", messageId: string): Promise<DiscordMessage> {
  const h = hooks()[key];
  if (!h) throw new Error("Webhook not configured");
  const res = await fetch(`https://discord.com/api/v10/webhooks/${h.id}/${h.token}/messages/${messageId}`);
  if (!res.ok) throw new Error(`Couldn't read the card (${res.status})`);
  return (await res.json()) as DiscordMessage;
}

async function markCardReplied(key: "s" | "p", card: DiscordMessage): Promise<void> {
  const h = hooks()[key];
  const embed = card.embeds?.[0];
  if (!h || !embed) return;
  const footer = `${embed.footer?.text ?? ""} · ${REPLIED_MARK}`.slice(0, 2000);
  await fetch(`https://discord.com/api/v10/webhooks/${h.id}/${h.token}/messages/${card.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ embeds: [{ ...embed, footer: { ...embed.footer, text: footer } }], allowed_mentions: { parse: [] } }),
  });
}

// ---- Reading a card ----

export type CardInfo = { name: string; email: string; reply: string; alreadyReplied: boolean };

export function readCard(card: DiscordMessage): CardInfo | null {
  const e = card.embeds?.[0];
  if (!e) return null;
  const field = (prefix: string) => e.fields?.find((f) => f.name.includes(prefix))?.value?.trim() ?? "";
  const email = field("Email");
  const reply = field("Suggested reply");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const name = (e.title?.match(/ from (.+)$/)?.[1] ?? "").trim();
  const footer = e.footer?.text ?? "";
  return {
    name,
    email,
    reply: reply === "-" ? "" : reply,
    alreadyReplied: footer.includes(REPLIED_MARK) || footer.includes(AUTO_MARK),
  };
}

export function buildManualReply(info: CardInfo): { subject: string; text: string; html: string } {
  const text = `${info.reply}\n\nBest,\nNikhil Holagunda`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;font-size:14px;line-height:1.6;color:#222;">
    <p>${escapeHtml(info.reply)}</p><p>Best,<br/>Nikhil Holagunda</p></div>`;
  return { subject: "Thanks for reaching out, I got your message", text, html };
}

// ---- Interaction responses ----

const EPHEMERAL = 64;

function msg(content: string, components: unknown[] = []) {
  return { content: content.slice(0, 1900), components, flags: EPHEMERAL, allowed_mentions: { parse: [] } };
}

/** Right-click → Apps → Send reply email: show a private preview with Send / Cancel. */
export function previewResponse(i: Interaction) {
  const target = i.data?.target_id ? i.data.resolved?.messages?.[i.data.target_id] : undefined;
  const key = hookKeyFor(target?.webhook_id);
  const info = target ? readCard(target) : null;
  if (!target || !key || !info) {
    return { type: 4, data: msg("That isn't a portfolio contact card, so there's nobody to email.") };
  }
  if (info.alreadyReplied) {
    return { type: 4, data: msg(`Already replied to ${info.email}, so nothing was sent.`) };
  }
  if (!info.reply) {
    return { type: 4, data: msg("This card has no suggested reply (it was routed without AI), so there's nothing to send.") };
  }
  const warn = hasLinks(info.reply) ? "\n⚠️ The draft contains a link or address. Check it before sending." : "";
  const preview =
    `**Reply email preview** (only you can see this)\n` +
    `**To:** ${info.email}\n**From:** your Gmail (${process.env.GMAIL_USER ?? "not configured"})\n\n` +
    `>>> ${info.reply}\n\nBest,\nNikhil Holagunda${warn}`;
  return {
    type: 4,
    data: msg(preview, [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Send", custom_id: `send:${key}:${target.id}` },
          { type: 2, style: 2, label: "Cancel", custom_id: "cancel" },
        ],
      },
    ]),
  };
}

/** Runs after we've told Discord "Sending…": re-reads the card, sends, marks it, reports back. */
export async function doSend(i: Interaction, key: "s" | "p", messageId: string): Promise<void> {
  const report = (content: string) =>
    fetch(`https://discord.com/api/v10/webhooks/${i.application_id}/${i.token}/messages/@original`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, components: [], allowed_mentions: { parse: [] } }),
    });
  try {
    const card = await fetchCard(key, messageId); // fresh copy: catches a double click
    const info = readCard(card);
    if (!info || !info.reply) throw new Error("The card has no email or suggested reply.");
    if (info.alreadyReplied) {
      await report(`Already replied to ${info.email}, so nothing was sent.`);
      return;
    }
    await sendGmail({ to: info.email, ...buildManualReply(info) });
    await markCardReplied(key, card).catch((err) => console.error("Couldn't mark card replied:", err));
    await report(`✅ Sent to ${info.email} from ${process.env.GMAIL_USER}.`);
  } catch (err) {
    console.error("Discord reply send failed:", err);
    await report(`❌ Not sent: ${err instanceof Error ? err.message : "unknown error"}`).catch(() => {});
  }
}

export { msg as ephemeral };
