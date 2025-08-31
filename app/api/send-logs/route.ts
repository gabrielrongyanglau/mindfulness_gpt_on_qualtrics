// app/api/send-logs/route.ts
export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    const { logs, sessionId } = await req.json();
    
    if (!logs || !Array.isArray(logs)) {
      return new Response("Missing or invalid logs", { status: 400 });
    }

    // Format logs for email
    const formattedLogs = logs.map((log: any) => {
      const timestamp = new Date(log.timestamp).toLocaleString();
      const speaker = log.who === "you" ? "Participant" : "Coach";
      return `[${timestamp}] ${speaker}: ${log.text}`;
    }).join('\n\n');

    const emailContent = `
Mindfulness Session Log
Session ID: ${sessionId || 'Unknown'}
Date: ${new Date().toLocaleString()}

=== SESSION TRANSCRIPT ===

${formattedLogs}

=== END OF SESSION ===

Total messages: ${logs.length}
Session completed at: ${new Date().toLocaleString()}
    `.trim();

    // Example using Nodemailer with Gmail
    // You'll need to install: npm install nodemailer @types/nodemailer
    const nodemailer = require('nodemailer');

    const transporter = nodemailer.createTransporter({
      service: 'gmail', // or your email service
      auth: {
        user: process.env.EMAIL_USER, // your email
        pass: process.env.EMAIL_APP_PASSWORD // app-specific password
      }
    });

    const recipientEmail = process.env.RECIPIENT_EMAIL || process.env.EMAIL_USER;

    await transporter.sendMail({
      from: process.env.EMAIL_USER,
      to: recipientEmail,
      subject: `Mindfulness Session Log - ${new Date().toLocaleDateString()}`,
      text: emailContent,
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 800px; margin: 0 auto;">
          <h2 style="color: #059669;">Mindfulness Session Log</h2>
          <p><strong>Session ID:</strong> ${sessionId || 'Unknown'}</p>
          <p><strong>Date:</strong> ${new Date().toLocaleString()}</p>
          
          <h3 style="color: #374151; border-bottom: 1px solid #e5e7eb; padding-bottom: 8px;">Session Transcript</h3>
          
          <div style="background: #f9fafb; padding: 20px; border-radius: 8px; white-space: pre-wrap; font-family: monospace; font-size: 14px; line-height: 1.5;">
${formattedLogs}
          </div>
          
          <div style="margin-top: 20px; padding: 15px; background: #f0f9ff; border-left: 4px solid #0ea5e9; border-radius: 4px;">
            <p style="margin: 0;"><strong>Session Summary:</strong></p>
            <p style="margin: 8px 0 0 0;">Total messages: ${logs.length} | Completed at: ${new Date().toLocaleString()}</p>
          </div>
        </div>
      `
    });

    return Response.json({ 
      success: true, 
      message: "Logs sent successfully",
      messageCount: logs.length 
    });

  } catch (error: any) {
    console.error("Email sending error:", error);
    return new Response(
      JSON.stringify({ 
        success: false, 
        error: error?.message || "Failed to send logs" 
      }), 
      { 
        status: 500,
        headers: { "Content-Type": "application/json" }
      }
    );
  }
}
