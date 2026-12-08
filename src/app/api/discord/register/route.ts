import { NextResponse } from "next/server";

import { COMMAND_NAME } from "@/lib/discordReply";

// One-time setup: registers the "Send reply email" right-click command for the
// Discord app behind DISCORD_BOT_TOKEN. Safe to call again: it only (re)sets this one command.
export async function GET() {
  const token = process.env.DISCORD_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: "DISCORD_BOT_TOKEN not configured" }, { status: 500 });
  const headers = { Authorization: `Bot ${token}`, "Content-Type": "application/json" };

  const me = await fetch("https://discord.com/api/v10/applications/@me", { headers });
  if (!me.ok) return NextResponse.json({ error: `Discord token rejected (${me.status})` }, { status: 502 });
  const { id } = (await me.json()) as { id: string };

  const res = await fetch(`https://discord.com/api/v10/applications/${id}/commands`, {
    method: "PUT",
    headers,
    body: JSON.stringify([
      {
        name: COMMAND_NAME,
        type: 3, // message context menu
        default_member_permissions: "8", // administrators only
        contexts: [0], // servers only
      },
    ]),
  });
  if (!res.ok) return NextResponse.json({ error: `Discord said ${res.status}`, detail: await res.text() }, { status: 502 });
  return NextResponse.json({ ok: true, command: COMMAND_NAME });
}
