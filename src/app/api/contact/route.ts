import { NextRequest, NextResponse } from "next/server";

import { sendAutoReply } from "@/lib/autoReply";
import { isDuplicate, isValidEmail, routeToDiscord, triage, type Lead } from "@/lib/triage";

// Claude triage + Discord retries can take a few seconds.
export const maxDuration = 30;

const RESEND_API_KEY = process.env.RESEND_API_KEY;
const NOTIFY_EMAIL = "nikhilholagunda07@gmail.com";

type ContactBody = {
  name?: string;
  email?: string;
  type?: string;
  message?: string;
  timestamp?: string;
  website?: string; // honeypot: hidden from humans, filled by bots
};

// AI triage → auto-reply to the sender → Discord. Spam (by Claude) gets neither;
// a repeat email within 24h still emails Nikhil but skips AI, auto-reply and Discord.
async function triageAndRoute(body: ContactBody): Promise<void> {
  const lead: Lead = {
    name: (body.name ?? "").trim(),
    email: (body.email ?? "").trim(),
    reason: (body.type ?? "").trim(),
    message: (body.message ?? "").trim(),
  };
  if (isDuplicate(lead.email)) return;
  const decision = await triage(lead);
  let autoReplied = false;
  try {
    autoReplied = (await sendAutoReply(lead, decision)) === "sent";
  } catch (err) {
    console.error("Auto-reply failed (non-fatal):", err);
  }
  await routeToDiscord(lead, decision, autoReplied);
}

async function sendEmail(body: ContactBody): Promise<void> {
  if (!RESEND_API_KEY) throw new Error("RESEND_API_KEY not configured");

  const { name = "", email = "", type = "", message = "" } = body;

  const html = `
    <div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;background:#fafafa;border-radius:8px;">
      <h2 style="color:#E50914;margin:0 0 16px;">New portfolio contact</h2>
      <table style="width:100%;border-collapse:collapse;font-size:14px;">
        <tr><td style="padding:8px 0;color:#666;width:100px;">Name</td><td style="padding:8px 0;font-weight:600;">${escapeHtml(name)}</td></tr>
        <tr><td style="padding:8px 0;color:#666;">Email</td><td style="padding:8px 0;"><a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></td></tr>
        <tr><td style="padding:8px 0;color:#666;">Type</td><td style="padding:8px 0;">${escapeHtml(type)}</td></tr>
      </table>
      <div style="margin-top:20px;padding:16px;background:#fff;border-left:3px solid #E50914;border-radius:4px;white-space:pre-wrap;font-size:14px;line-height:1.6;">${escapeHtml(message)}</div>
      <p style="margin-top:24px;color:#999;font-size:12px;">Reply to this email to respond directly to ${escapeHtml(name)}.</p>
    </div>
  `;

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: "Portfolio Contact <onboarding@resend.dev>",
      to: [NOTIFY_EMAIL],
      reply_to: email || undefined,
      subject: `[Portfolio] ${type || "Contact"} — ${name || "Anonymous"}`,
      html,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Resend failed: ${res.status} ${err}`);
  }
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export async function POST(req: NextRequest) {
  try {
    const body: ContactBody = await req.json();

    if (!body.name || !body.email || !body.message) {
      return NextResponse.json({ error: "Missing required fields" }, { status: 400 });
    }

    if (!isValidEmail(body.email)) {
      return NextResponse.json({ error: "Invalid email" }, { status: 400 });
    }

    // Honeypot filled → a bot. Skip everything and pretend success so the bot learns nothing.
    if (body.website) {
      return NextResponse.json({ result: "success" });
    }

    // Email is the critical path — must succeed.
    await sendEmail(body);

    // AI triage → Discord is best-effort — don't fail the request if it errors.
    try {
      await triageAndRoute(body);
    } catch (err) {
      console.error("AI triage / Discord failed (non-fatal):", err);
    }

    return NextResponse.json({ result: "success" });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Unknown error";
    console.error("Contact API error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
