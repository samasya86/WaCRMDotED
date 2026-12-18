// ============================================================
// GET /api/v1/conversations/history — fetch conversation history
// in chronological order (default `?order=asc`) by WhatsApp phone
// number, `contact_id`, or `conversation_id` in one call.
//
// Scope: messages:read
// ============================================================

import { NextResponse } from 'next/server';
import { requireApiKey } from '@/lib/auth/api-context';
import { fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  buildPage,
  isUuid,
  keysetFilter,
  parseListParams,
  parseSortOrder,
} from '@/lib/api/v1/pagination';
import {
  ContactError,
  findContactByPhone,
  getContactById,
} from '@/lib/api/v1/contacts';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';
import {
  serializeConversation,
  serializeMessage,
} from '@/lib/api/v1/conversations';
import type { Conversation, Message } from '@/types';

const HISTORY_DEFAULT_LIMIT = 100;
const HISTORY_MAX_LIMIT = 500;

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'messages:read');
    const url = new URL(request.url);

    const rawPhone = url.searchParams.get('phone')?.trim() ?? '';
    const contactIdParam = url.searchParams.get('contact_id')?.trim() ?? '';
    const conversationIdParam =
      url.searchParams.get('conversation_id')?.trim() ?? '';

    if (!rawPhone && !contactIdParam && !conversationIdParam) {
      return fail(
        'bad_request',
        "Provide 'phone', 'contact_id', or 'conversation_id'",
        400
      );
    }

    if (contactIdParam && !isUuid(contactIdParam)) {
      return fail('bad_request', "'contact_id' must be a UUID", 400);
    }
    if (conversationIdParam && !isUuid(conversationIdParam)) {
      return fail('bad_request', "'conversation_id' must be a UUID", 400);
    }

    const order = parseSortOrder(url.searchParams.get('order'), 'asc');
    if (!order) {
      return fail('bad_request', "'order' must be 'asc' or 'desc'", 400);
    }
    const ascending = order === 'asc';
    const { limit, cursor } = parseListParams(request, {
      defaultLimit: HISTORY_DEFAULT_LIMIT,
      maxLimit: HISTORY_MAX_LIMIT,
    });

    let conversationRow: Conversation | null = null;
    let contact = null;

    if (conversationIdParam) {
      const { data: conv, error: convErr } = await ctx.supabase
        .from('conversations')
        .select(CONVERSATION_SELECT)
        .eq('id', conversationIdParam)
        .eq('account_id', ctx.accountId)
        .maybeSingle();
      if (convErr) {
        console.error('[api/v1/conversations/history] conv error:', convErr);
        return fail('internal', 'Failed to load conversation', 500);
      }
      if (!conv) return fail('not_found', 'Conversation not found', 404);
      conversationRow = normalizeConversation(conv as Conversation);
      contact = conversationRow.contact
        ? await getContactById(
            ctx.supabase,
            ctx.accountId,
            conversationRow.contact_id
          )
        : null;
    } else {
      if (rawPhone) {
        contact = await findContactByPhone(
          ctx.supabase,
          ctx.accountId,
          rawPhone
        );
      } else {
        contact = await getContactById(
          ctx.supabase,
          ctx.accountId,
          contactIdParam
        );
      }
      if (!contact) return fail('not_found', 'Contact not found', 404);

      const { data: conv, error: convErr } = await ctx.supabase
        .from('conversations')
        .select(CONVERSATION_SELECT)
        .eq('account_id', ctx.accountId)
        .eq('contact_id', contact.id)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (convErr) {
        console.error('[api/v1/conversations/history] conv error:', convErr);
        return fail('internal', 'Failed to load conversation', 500);
      }
      if (conv) {
        conversationRow = normalizeConversation(conv as Conversation);
      }
    }

    if (!conversationRow) {
      return NextResponse.json({
        data: {
          contact,
          conversation: null,
          messages: [],
        },
        meta: { next_cursor: null, order },
      });
    }

    let query = ctx.supabase
      .from('messages')
      .select('*')
      .eq('conversation_id', conversationRow.id)
      .order('created_at', { ascending })
      .order('id', { ascending })
      .limit(limit + 1);

    const kf = keysetFilter(cursor, order);
    if (kf) query = query.or(kf);

    const { data: msgRows, error: msgErr } = await query;
    if (msgErr) {
      console.error('[api/v1/conversations/history] messages error:', msgErr);
      return fail('internal', 'Failed to fetch conversation history', 500);
    }

    const { items, nextCursor } = buildPage(
      (msgRows ?? []) as Array<{ created_at: string; id: string }>,
      limit
    );

    return NextResponse.json({
      data: {
        contact,
        conversation: serializeConversation(conversationRow),
        messages: items.map((m) => serializeMessage(m as unknown as Message)),
      },
      meta: { next_cursor: nextCursor, order },
    });
  } catch (err) {
    if (err instanceof ContactError) {
      return fail(
        err.status === 400 ? 'bad_request' : 'internal',
        err.message,
        err.status
      );
    }
    return toApiErrorResponse(err);
  }
}
