// app/api/chat/stream/route.ts
export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) return new Response("Missing OPENAI_API_KEY", { status: 500 });

    const { messages } = await req.json();
    if (!Array.isArray(messages)) return new Response("Missing messages", { status: 400 });

    // Call OpenAI Chat Completions with SSE streaming
    const upstream = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",   // great for fast, cheap streaming
        stream: true,
        messages,
        temperature: 0.8,
      }),
    });

    if (!upstream.ok || !upstream.body) {
      const errText = await upstream.text().catch(() => "Upstream error");
      return new Response(errText, { status: 500 });
    }

    // Re-stream upstream SSE straight to the client
    const stream = new ReadableStream({
      start(controller) {
        const reader = upstream.body!.getReader();
        const encoder = new TextEncoder();

        function push(line: string) {
          controller.enqueue(encoder.encode(line));
        }

        (async function pump() {
          try {
            // Emit SSE headers once
            push(`: openai sse proxy\n\n`); // comment line

            while (true) {
              const { value, done } = await reader.read();
              if (done) break;
              // Forward raw bytes; upstream is already "data: {...}\n\n" formatted
              controller.enqueue(value);
            }

            // End of stream
            push(`data: [DONE]\n\n`);
            controller.close();
          } catch (err) {
            try { push(`data: ${JSON.stringify({ error: "stream_error" })}\n\n`); } catch {}
            controller.close();
          }
        })();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e: any) {
    return new Response(e?.message || "Server error", { status: 500 });
  }
}
