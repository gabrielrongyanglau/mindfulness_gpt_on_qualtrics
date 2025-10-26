// app/api/save-session/route.ts
import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { Resend } from "resend";

const resend = new Resend(process.env.RESEND_API_KEY);

// --- tiny helpers ---
function nowStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function safeStringify(obj: unknown) {
  return JSON.stringify(obj, null, 2);
}

export async function POST(req: NextRequest) {
  try {
    // 1) Parse and validate payload
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { success: false, error: "Invalid JSON body" },
        { status: 400 }
      );
    }

    // Optional: basic size guard (e.g., 5MB)
    const jsonString = safeStringify(body);
    const byteLength = Buffer.byteLength(jsonString, "utf8");
    const MAX_BYTES = 5 * 1024 * 1024;
    if (byteLength > MAX_BYTES) {
      return NextResponse.json(
        { success: false, error: "Payload too large" },
        { status: 413 }
      );
    }

    // 2) Persist to Vercel Blob (private)
    const ts = nowStamp();
    const filename = `mindfulness-session-${ts}.json`;

    // Note: @vercel/blob automatically uses BLOB_READ_WRITE_TOKEN if provided via `token` option.
    const { url } = await put(
      filename,
      new Blob([jsonString], { type: "application/json" }),
      {
        access: "private",
        contentType: "application/json",
        token: process.env.BLOB_READ_WRITE_TOKEN, // required on server locally
      }
    );

    // 3) Email the transcript (attachment + link)
    const EMAIL_FROM = process.env.EMAIL_FROM;
    const EMAIL_TO = process.env.EMAIL_TO;

    if (!process.env.RESEND_API_KEY || !EMAIL_FROM || !EMAIL_TO) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Missing email configuration (RESEND_API_KEY, EMAIL_FROM, EMAIL_TO).",
          blobPath: url,
        },
        { status: 500 }
      );
    }

    const toList = EMAIL_TO.split(",").map((s) => s.trim()).filter(Boolean);
    const subject = `Mindfulness session transcript • ${ts}`;

    const textSummary = [
      "Your mindfulness session transcript is attached as a JSON file.",
      "",
      "Quick details:",
      `• File: ${filename}`,
      `• Size: ${(byteLength / 1024).toFixed(1)} KB`,
      `• Stored (private) at: ${url}`,
      "",
      "Tip: Keep this email for your records.",
    ].join("\n");

    await resend.emails.send({
      from: EMAIL_FROM,
      to: toList,
      subject,
      text: textSummary,
      attachments: [
        {
          filename,
          content: Buffer.from(jsonString),
          contentType: "application/json",
        },
      ],
    });

    return NextResponse.json({
      success: true,
      blobPath: url,
      emailed: toList,
    });
  } catch (err: any) {
    return NextResponse.json(
      { success: false, error: err?.message ?? "Unknown error" },
      { status: 500 }
    );
  }
}
