// Called by EventBridge (booked, cancelled) and EventBridge Scheduler (reminder).
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { buildMessage } from './message.mjs';

const ses = new SESv2Client({});

export async function handler(event) {
  const { subject, body } = buildMessage(event['detail-type'], event.detail);
  await ses.send(new SendEmailCommand({
    FromEmailAddress: process.env.SENDER_EMAIL,
    Destination: { ToAddresses: [event.detail.patientEmail] },
    Content: { Simple: { Subject: { Data: subject, Charset: 'UTF-8' }, Body: { Text: { Data: body, Charset: 'UTF-8' } } } },
  }));
  console.log(`Sent ${event['detail-type']} for appointment ${event.detail.appointmentId}`);
}
