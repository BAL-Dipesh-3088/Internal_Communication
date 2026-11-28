/**
 * Shared authorization + validation for creating chat messages.
 * Used by BOTH send paths (Socket.IO `message:send` and REST POST /messages)
 * so the rules can never drift apart.
 */
import { query } from '../database/connection';

export async function isConversationMember(conversationId: string, userId: string): Promise<boolean> {
  if (!conversationId || !userId) return false;
  const r = await query(
    'SELECT 1 FROM conversation_members WHERE conversation_id = $1 AND user_id = $2',
    [conversationId, userId],
  );
  return r.rows.length > 0;
}

const USER_TYPES = new Set(['text', 'file', 'image', 'video', 'audio']);
const CALL_TYPES = new Set(['audio', 'video']);
const MAX_CONTENT = 20_000;

export type MessageCheck =
  | { ok: true; type: string; content: string; metadata: Record<string, any> }
  | { ok: false; error: string };

/**
 * Validates an outgoing message from a client.
 * - type must be a user type; 'system' is allowed ONLY for the call-log
 *   message the caller's client posts after a 1:1 call (metadata.callType).
 * - metadata may arrive as an object or a JSON string; always stored as object.
 * - file links must point at our own /uploads (no external phishing URLs).
 */
export function checkOutgoingMessage(input: { type?: any; content?: any; metadata?: any }): MessageCheck {
  const type = typeof input.type === 'string' ? input.type : 'text';
  const content = typeof input.content === 'string' ? input.content : input.content == null ? '' : String(input.content);
  if (content.length > MAX_CONTENT) return { ok: false, error: 'Message too long' };

  let metadata: any = input.metadata ?? {};
  if (typeof metadata === 'string') {
    try { metadata = JSON.parse(metadata); } catch { metadata = {}; }
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) metadata = {};

  if (type === 'system') {
    if (!CALL_TYPES.has(metadata.callType) || content.length > 200) {
      return { ok: false, error: 'Invalid message type' };
    }
  } else if (!USER_TYPES.has(type)) {
    return { ok: false, error: 'Invalid message type' };
  }

  for (const key of ['fileUrl', 'file_url']) {
    const v = metadata[key];
    if (v != null && (typeof v !== 'string' || !v.startsWith('/uploads/'))) {
      return { ok: false, error: 'Invalid file link' };
    }
  }

  return { ok: true, type, content, metadata };
}
