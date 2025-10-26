// app/api/save-session/route.ts
import { put } from '@vercel/blob';
import { Resend } from 'resend';

export const runtime = "nodejs";

// Initialize Resend with your API key
const resend = new Resend(process.env.RESEND_API_KEY);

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
    
    // Prepare email content
    const emailHtml = `
      <h2>New Mindfulness Session Completed</h2>
      <p>A mindfulness coaching session has been completed.</p>
      
      <h3>Session Details:</h3>
      <ul>
        <li><strong>Start Time:</strong> ${sessionData.sessionInfo.startTime}</li>
        <li><strong>End Time:</strong> ${sessionData.sessionInfo.endTime}</li>
        <li><strong>Duration:</strong> ${Math.round(sessionData.sessionInfo.duration / 60)} minutes</li>
        <li><strong>Total Messages:</strong> ${sessionData.sessionInfo.totalMessages}</li>
      </ul>
      
      <h3>Session Summary:</h3>
      <p>The session included ${sessionData.conversation.filter((msg: any) => msg.speaker === 'participant').length} participant responses.</p>
      
      <h3>File Storage:</h3>
      <p>Session data has been saved to Vercel Blob:</p>
      <p><a href="${blob.url}">View Session Data</a></p>
      <p>Filename: ${filename}</p>
      
      <hr/>
      <p><small>This is an automated notification from the AI Mindfulness Coach application.</small></p>
    `;
    
    // Send email notification
    const emailResult = await resend.emails.send({
      from: process.env.EMAIL_FROM || 'AI Mindfulness Coach <noreply@yourdomain.com>',
      to: process.env.EMAIL_TO || 'your-email@example.com', // Replace with your email
      subject: `Mindfulness Session Completed - ${timestamp}`,
      html: emailHtml,
      attachments: [
        {
          filename: `session-${timestamp}.json`,
          content: Buffer.from(JSON.stringify(sessionData, null, 2)).toString('base64'),
          contentType: 'application/json',
        }
      ]
    });
    
    // Return success response
    return Response.json({
      success: true,
      blobUrl: blob.url,
      blobPath: filename,
      emailSent: emailResult.data ? true : false,
      message: 'Session data saved and email sent successfully'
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
