import { after, NextRequest, NextResponse } from "next/server";

import {
  COMMAND_NAME,
  doSend,
  ephemeral,
  isAdmin,
  previewResponse,
  verifyDiscordRequest,
  type Interaction,
} from "@/lib/discordReply";

// Gmail send + card update run after the reply to Discord, within this limit.
export const maxDuration = 30;

export async function POST(req: NextRequest) {
  const raw = await req.text();
  const ok = verifyDiscordRequest(
    raw,
    req.headers.get("x-signature-ed25519") ?? "",
    req.headers.get("x-signature-timestamp") ?? "",
  );
  if (!ok) return new NextResponse("invalid request signature", { status: 401 });

  const i = JSON.parse(raw) as Interaction;

  if (i.type === 1) return NextResponse.json({ type: 1 }); // PING from Discord

  if (!isAdmin(i)) {
    return NextResponse.json({ type: 4, data: ephemeral("Only server admins can send reply emails.") });
  }

  // Right-click → Apps → Send reply email
  if (i.type === 2 && i.data?.name === COMMAND_NAME) {
    return NextResponse.json(previewResponse(i));
  }

  // Send / Cancel buttons on the preview
  if (i.type === 3) {
    const id = i.data?.custom_id ?? "";
    if (id === "cancel") {
      return NextResponse.json({ type: 7, data: { content: "Cancelled. Nothing was sent.", components: [] } });
    }
    const m = id.match(/^send:([sp]):(\d+)$/);
    if (m) {
      after(() => doSend(i, m[1] as "s" | "p", m[2]));
      return NextResponse.json({ type: 7, data: { content: "Sending…", components: [] } });
    }
  }

  return NextResponse.json({ type: 4, data: ephemeral("Unknown action.") });
}
