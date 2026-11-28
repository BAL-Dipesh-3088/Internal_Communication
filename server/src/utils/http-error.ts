import type { Response } from 'express';

/**
 * Log the real error on the server and send the client a generic message.
 * Raw `err.message` can contain SQL, file paths or upstream server details,
 * so it must never reach a regular user's browser.
 */
export function sendServerError(res: Response, err: unknown, context?: string, status = 500) {
  const where = context || `${res.req?.method} ${res.req?.originalUrl?.split('?')[0]}`;
  console.error(`[Error] ${where}:`, err instanceof Error ? err.message : err);
  if (!res.headersSent) res.status(status).json({ error: 'Something went wrong. Please try again.' });
}
