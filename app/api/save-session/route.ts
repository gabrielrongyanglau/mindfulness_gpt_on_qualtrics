// app/api/save-session/route.ts
import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

function nowStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const jsonString = JSON.stringify(body, null, 2);
    const ts = nowStamp();
    const filename = `sessions/mindfulness-session-${ts}.json`;

    // ✅ Blob must be "public" with the current SDK
    const { url } = await put(
      filename,
      new Blob([jsonString], { type: "application/json" }),
      {
        access: "public",                 // ← change from "private"
        contentType: "application/json",
        addRandomSuffix: true,            // make the URL hard to guess (default true)
        token: process.env.BLOB_READ_WRITE_TOKEN,
      }
    );

    // Email it (attachment + link)
    const to = (process.env.EMAIL_TO ?? "").split(",").map(s => s.trim()).filter(Boolean);
    await resend.emails.send({
      from: process.env.EMAIL_FROM!,
      to,
      subject: `Mindfulness session transcript • ${ts}`,
      text: `Your transcript is attached.\nStored at: ${url}\nFile: ${filename}`,
      attachments: [
        {
          filename: filename.split("/").pop()!,
          content: Buffer.from(jsonString),
          contentType: "application/json",
        },
      ],
    });

    return NextResponse.json({ success: true, blobPath: url, emailed: to });
  } catch (err: any) {
    return NextResponse.json({ success: false, error: err?.message ?? "Unknown error" }, { status: 500 });
  }
}
