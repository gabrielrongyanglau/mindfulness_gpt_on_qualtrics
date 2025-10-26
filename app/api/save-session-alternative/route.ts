// app/api/save-session-alternative/route.ts
// Alternative implementation using generic webhook or simpler email services
import { put } from '@vercel/blob';

export const runtime = "nodejs";

export async function POST(req: Request) {
  try {
    // Parse the session data from the request
    const sessionData = await req.json();
    
    // Generate a unique filename with timestamp
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `mindfulness-sessions/${timestamp}.json`;
    
    // Save to Vercel Blob
    const blob = await put(filename, JSON.stringify(sessionData, null, 2), {
      access: 'public',
      contentType: 'application/json',
    });
    
    // Option 1: Send via webhook (e.g., to Zapier, Make, or IFTTT)
    if (process.env.WEBHOOK_URL) {
      await fetch(process.env.WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          event: 'mindfulness_session_completed',
          timestamp: timestamp,
          blobUrl: blob.url,
          sessionInfo: sessionData.sessionInfo,
          transcriptUrl: blob.url
        })
      });
    }
    
    // Option 2: Use a simple email API like EmailJS (client-side service)
    // Note: EmailJS typically works from client-side, but you can use their REST API
    if (process.env.EMAILJS_SERVICE_ID && process.env.EMAILJS_TEMPLATE_ID && process.env.EMAILJS_PUBLIC_KEY) {
      const emailData = {
        service_id: process.env.EMAILJS_SERVICE_ID,
        template_id: process.env.EMAILJS_TEMPLATE_ID,
        user_id: process.env.EMAILJS_PUBLIC_KEY,
        template_params: {
          to_email: process.env.EMAIL_TO,
          session_date: timestamp,
          duration: Math.round(sessionData.sessionInfo.duration / 60) + ' minutes',
          message_count: sessionData.sessionInfo.totalMessages,
          blob_url: blob.url,
          session_data: JSON.stringify(sessionData, null, 2).substring(0, 1000) + '...' // First 1000 chars
        }
      };
      
      await fetch('https://api.emailjs.com/api/v1.0/email/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(emailData)
      });
    }
    
    // Option 3: Send to Discord webhook
    if (process.env.DISCORD_WEBHOOK_URL) {
      const discordMessage = {
        content: "🧘 **Mindfulness Session Completed**",
        embeds: [{
          title: "Session Summary",
          color: 5793266, // Green color
          fields: [
            {
              name: "📅 Date",
              value: new Date(sessionData.sessionInfo.startTime).toLocaleString(),
              inline: true
            },
            {
              name: "⏱️ Duration",
              value: `${Math.round(sessionData.sessionInfo.duration / 60)} minutes`,
              inline: true
            },
            {
              name: "💬 Messages",
              value: sessionData.sessionInfo.totalMessages.toString(),
              inline: true
            },
            {
              name: "📁 Session Data",
              value: `[View Full Transcript](${blob.url})`,
              inline: false
            }
          ],
          timestamp: new Date().toISOString(),
          footer: {
            text: "AI Mindfulness Coach"
          }
        }]
      };
      
      await fetch(process.env.DISCORD_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(discordMessage)
      });
    }
    
    // Option 4: Send to Slack webhook
    if (process.env.SLACK_WEBHOOK_URL) {
      const slackMessage = {
        text: "🧘 Mindfulness Session Completed",
        blocks: [
          {
            type: "header",
            text: {
              type: "plain_text",
              text: "🧘 Mindfulness Session Completed"
            }
          },
          {
            type: "section",
            fields: [
              {
                type: "mrkdwn",
                text: `*Date:*\n${new Date(sessionData.sessionInfo.startTime).toLocaleString()}`
              },
              {
                type: "mrkdwn",
                text: `*Duration:*\n${Math.round(sessionData.sessionInfo.duration / 60)} minutes`
              },
              {
                type: "mrkdwn",
                text: `*Total Messages:*\n${sessionData.sessionInfo.totalMessages}`
              },
              {
                type: "mrkdwn",
                text: `*Participant Responses:*\n${sessionData.conversation.filter((msg: any) => msg.speaker === 'participant').length}`
              }
            ]
          },
          {
            type: "section",
            text: {
              type: "mrkdwn",
              text: `📁 <${blob.url}|View Full Session Transcript>`
            }
          }
        ]
      };
      
      await fetch(process.env.SLACK_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(slackMessage)
      });
    }
    
    // Return success response
    return Response.json({
      success: true,
      blobUrl: blob.url,
      blobPath: filename,
      notifications: {
        webhook: !!process.env.WEBHOOK_URL,
        email: !!process.env.EMAILJS_SERVICE_ID,
        discord: !!process.env.DISCORD_WEBHOOK_URL,
        slack: !!process.env.SLACK_WEBHOOK_URL
      },
      message: 'Session data saved successfully'
    });
    
  } catch (error: any) {
    console.error('Error saving session data:', error);
    
    // Return error response
    return Response.json({
      success: false,
      error: error?.message || 'Failed to save session data',
      details: error
    }, { status: 500 });
  }
}
