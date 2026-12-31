import { createTransport } from 'nodemailer';
import type { resetMailConfig } from './resetMailConfig.ts';

export async function sendMail(config: NonNullable<ReturnType<typeof resetMailConfig>>,
  message: { from: string; to: string[]; subject: string; text: string }) {
  if (config.provider === 'smtp') {
    const transport = createTransport({
      host: config.host,
      port: config.port,
      secure: config.port === 465,
      requireTLS: true,
      auth: { user: config.from, pass: config.password },
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 20000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
    await transport.sendMail(message);
  } else {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + config.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(message),
    });
    if (!response.ok) throw new Error('Delivery rejected');
  }
}
