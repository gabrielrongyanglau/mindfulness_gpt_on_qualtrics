// app/api/save-session/route.ts
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { Resend } from "resend";

const MAX_BYTES = 5 * 1024 * 1024; // 5MB guard

const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const EMAIL_FROM = process.env.EMAIL_FROM || "";
const EMAIL_TO = process.env.EMAIL_TO || "";
const BLOB_RW_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || "";

const resend = RESEND_API_KEY ? new Resend(RESEND_API_KEY) : null;

function ok(data: any, init: number = 200) {
  return NextResponse.json(data, { status: init });
}
function err(message: string, init = 400, extra?: Record<string, any>) {
  return NextResponse.json({ success: false, error: message, ...(extra || {}) }, { status: init });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") return err("Invalid JSON body", 400);

    const jsonString = JSON.stringify(body, null, 2);
    const byteLength = Buffer.byteLength(jsonString, "utf8");
    if (byteLength > MAX_BYTES) {
      return err("Payload too large", 413, { maxBytes: MAX_BYTES, gotBytes: byteLength });
    }

    // Stable key from client; reusing same pathname overwrites the existing blob
    const pathname: string =
      typeof body.blobPathname === "string" && body.blobPathname.length
        ? body.blobPathname
        : `sessions2/${(body.sessionInfo?.startTime || Date.now()).toString()}.json`;

    const putOpts: Parameters<typeof put>[2] = {
      access: "public",
      addRandomSuffix: false,      // same name => overwrite existing blob
      contentType: "application/json",
      cacheControlMaxAge: 60,      // shorter cache to surface new content sooner
    };
    if (BLOB_RW_TOKEN) (putOpts as any).token = BLOB_RW_TOKEN;

    const { url, pathname: savedPath } = await put(
      pathname,
      new Blob([jsonString], { type: "application/json" }),
      putOpts
    );

    // Email (attachment + link) if configured
    let emailId: string | null = null;
    let emailedTo: string[] = [];
    if (resend && EMAIL_FROM && EMAIL_TO) {
      emailedTo = EMAIL_TO.split(",").map((s) => s.trim()).filter(Boolean);
      const { data, error } = await resend.emails.send({
        from: EMAIL_FROM,
        to: emailedTo,
        subject: "Mindfulness session transcript",
        text: `Your transcript is attached.\nStored at: ${url}\nFile: ${savedPath}\n`,
        attachments: [
          {
            filename: savedPath.split("/").pop() || "session.json",
            content: Buffer.from(jsonString),
          },
        ],
      });
      if (error) {
        // Optional: surface email failure but still succeed the blob upload
        console.error("Resend error:", error);
      }
      emailId = data?.id ?? null;
    }

    return ok({
      success: true,
      blobPath: url,
      emailed: emailedTo,
      emailId,
      overwritten: true, // we reuse the same pathname for a session
    });
  } catch (e: any) {
    return err(e?.message || "Unknown error", 500);
  }
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
    },
  });
}
