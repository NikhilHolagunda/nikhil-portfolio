// Automatic acknowledgement email to whoever filled in the contact form.
// Sent from Nikhil's Gmail over SMTP (free, ~500/day) so replies land in his inbox.
//
// Safety: the form is public, so anyone can type any address into it. To keep this
// from being abused as a spam relay:
//   - spam (per Claude) and honeypot bots get no reply, and repeats within 24h are skipped upstream
//   - a daily cap on auto-replies per server instance
//   - the visitor's message is never echoed back, and Claude's line is dropped if it contains links/emails
//   - the email says it is automatic and makes no commitments on Nikhil's behalf

import nodemailer from "nodemailer";

import type { Decision, Lead } from "@/lib/triage";

const GMAIL_USER = process.env.GMAIL_USER;
const GMAIL_APP_PASSWORD = process.env.GMAIL_APP_PASSWORD;

const DAILY_REPLY_LIMIT = 30;
let replyDay = "";
let replyCount = 0;

function takeReplyBudget(): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (replyDay !== today) {
    replyDay = today;
    replyCount = 0;
  }
  if (replyCount >= DAILY_REPLY_LIMIT) return false;
  replyCount += 1;
  return true;
}

const LINK_LIKE =
  /(?:https?:\/\/|www\.|[^\s@]+@[^\s@]+\.[^\s@]+|\b[\w-]+\.(?:com|net|org|io|dev|ai|co|ca|xyz|ru|cn|info|biz|app|link|me|ly)\b)/i;

/** True if the text contains anything link- or address-like (a crafted message could try to get one in). */
export function hasLinks(text: string): boolean {
  return LINK_LIKE.test(text);
}

/** First name only, letters/spaces/hyphens, short — it's user input going into an email. */
function safeFirstName(name: string): string {
  const first = name.replace(/<[^>]*>/g, " ").trim().split(/\s+/)[0] ?? "";
  const clean = first.replace(/[^\p{L}'-]/gu, "").slice(0, 30);
  return clean || "there";
}

const DEFAULT_LINES: Record<string, string> = {
  hiring: "Thanks for reaching out about the opportunity. I'm interested in hearing more and will get back to you shortly.",
  client_lead: "Thanks for telling me about your project. I'll read through the details and get back to you shortly.",
  personal: "Thanks for the message, it's great to hear from you. I'll write back properly soon.",
};

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function buildAutoReply(lead: Lead, d: Decision): { subject: string; text: string; html: string } {
  const first = safeFirstName(lead.name);
  // If Claude's line has anything link-like, don't trust it: fall back to the fixed line.
  const aiLine = d.byAI && !hasLinks(d.autoReply) ? d.autoReply.trim().slice(0, 500) : "";
  const body = aiLine || DEFAULT_LINES[d.category] || DEFAULT_LINES.personal;

  const text = [
    `Hi ${first},`,
    "",
    body,
    "",
    "This is an automatic acknowledgement so you know your message arrived. I read every message myself and will follow up personally.",
    "",
    "Best,",
    "Nikhil Holagunda",
  ].join("\n");

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;font-size:14px;line-height:1.6;color:#222;">
      <p>Hi ${escapeHtml(first)},</p>
      <p>${escapeHtml(body)}</p>
      <p style="color:#666;font-size:13px;">This is an automatic acknowledgement so you know your message arrived. I read every message myself and will follow up personally.</p>
      <p>Best,<br/>Nikhil Holagunda</p>
    </div>`;

  return { subject: "Thanks for reaching out, I got your message", text, html };
}

export async function sendAutoReply(lead: Lead, d: Decision): Promise<"sent" | "skipped"> {
  if (d.category === "spam") return "skipped";
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) return "skipped";
  if (!takeReplyBudget()) return "skipped";

  const { subject, text, html } = buildAutoReply(lead, d);
  await sendGmail({ to: lead.email.trim(), subject, text, html, auto: true });
  return "sent";
}

/** Send one email from Nikhil's Gmail (GMAIL_USER) over SMTP. */
export async function sendGmail(mail: {
  to: string;
  subject: string;
  text: string;
  html: string;
  auto?: boolean;
}): Promise<void> {
  if (!GMAIL_USER || !GMAIL_APP_PASSWORD) throw new Error("GMAIL_USER / GMAIL_APP_PASSWORD not configured");
  const transporter = nodemailer.createTransport({
    host: "smtp.gmail.com",
    port: 465,
    secure: true,
    auth: { user: GMAIL_USER, pass: GMAIL_APP_PASSWORD },
  });
  await transporter.sendMail({
    from: `"Nikhil Holagunda" <${GMAIL_USER}>`,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    // tells other auto-responders not to reply back to an automatic message
    headers: mail.auto ? { "Auto-Submitted": "auto-replied" } : undefined,
  });
}
