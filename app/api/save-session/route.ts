// app/api/save-session/route.ts
export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { put } from "@vercel/blob";
import { Resend } from "resend";

// ---------- Config ----------
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB guard

const RESEND_API_KEY = process.env.RESEND_API_KEY || "";
const EMAIL_FROM = process.env.EMAIL_FROM || "";
const EMAIL_TO = process.env.EMAIL_TO || "";
const BLOB_RW_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || ""; // required locally; on Vercel, storage is auto-wired

const resend = RESEND_API_KEY ? new Resend(RESEND_API_KEY) : null;

// ---------- Helpers ----------
function nowStamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

function ok(data: any, init: number = 200) {
  return NextResponse.json(data, { status: init });
}

function err(message: string, init = 400, extra?: Record<string, any>) {
  return NextResponse.json({ success: false, error: message, ...(extra || {}) }, { status: init });
}

function ensureEmailConfig() {
  return !!(RESEND_API_KEY && EMAIL_FROM && EMAIL_TO);
}

// ---------- Route ----------
export async function POST(req: NextRequest) {
  try {
    // 1) Parse body
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return err("Invalid JSON body", 400);
    }

    const jsonString = JSON.stringify(body, null, 2);
    const byteLength = Buffer.byteLength(jsonString, "utf8");
    if (byteLength > MAX_BYTES) {
      return err("Payload too large", 413, { maxBytes: MAX_BYTES, gotBytes: byteLength });
    }

    // 2) Persist to Vercel Blob (public; private not supported yet)
    const ts = nowStamp();
    const filename = `sessions/mindfulness-session-${ts}.json`;

    const putOpts: Parameters<typeof put>[2] = {
      access: "public",              // only "public" supported currently
      contentType: "application/json",
      addRandomSuffix: true,         // make URL hard to guess
    };

    // Use token locally; Vercel automatically injects auth in prod
    if (BLOB_RW_TOKEN) (putOpts as any).token = BLOB_RW_TOKEN;

    const { url } = await put(
      filename,
      new Blob([jsonString], { type: "application/json" }),
      putOpts
    );

    // 3) Email the transcript (attachment + link)
    if (!ensureEmailConfig() || !resend) {
      // If email not configured, still return success for storage
      return ok({
        success: true,
        blobPath: url,
        emailed: [],
        note: "Email not sent (missing RESEND_API_KEY/EMAIL_FROM/EMAIL_TO).",
      });
    }

    const toList = EMAIL_TO.split(",").map((s) => s.trim()).filter(Boolean);

    const subject = `Mindfulness session transcript • ${ts}`;
    const textSummary = [
      "Your mindfulness session transcript is attached as a JSON file.",
      "",
      `File name: ${filename.split("/").pop()}`,
      `Approx size: ${(byteLength / 1024).toFixed(1)} KB`,
      `Stored at: ${url}`,
      "",
      "Tip: keep this email for your records.",
    ].join("\n");

    await resend.emails.send({
      from: EMAIL_FROM,
      to: toList,
      subject,
      text: textSummary,
      // Do NOT include contentType/content_type here; Resend infers from filename
      attachments: [
        {
          filename: filename.split("/").pop()!,
          content: Buffer.from(jsonString),
        },
      ],
    });

    return ok({ success: true, blobPath: url, emailed: toList });
  } catch (e: any) {
    return err(e?.message || "Unknown error", 500);
  }
}

// (Optional) CORS preflight if this endpoint may be called cross-origin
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

