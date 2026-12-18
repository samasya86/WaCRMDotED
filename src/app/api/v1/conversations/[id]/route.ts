// ============================================================
// GET   /api/v1/conversations/{id} — read one conversation
// (scope: conversations:read). Account-scoped: a foreign id → 404.
//
// PATCH /api/v1/conversations/{id} — update conversation status,
// assignee, or AI auto-reply pause state (scope: conversations:write).
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';
import { serializeConversation } from '@/lib/api/v1/conversations';
import type { Conversation } from '@/types';

const ALLOWED_CONVERSATION_STATUSES = ['open', 'pending', 'closed'] as const;

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'conversations:read');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Conversation not found', 404);

    const { data, error } = await ctx.supabase
      .from('conversations')
      .select(CONVERSATION_SELECT)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (error) {
      console.error('[api/v1/conversations] read error:', error);
      return fail('internal', 'Failed to read conversation', 500);
    }
    if (!data) return fail('not_found', 'Conversation not found', 404);

    return ok(serializeConversation(normalizeConversation(data as Conversation)));
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'conversations:write');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Conversation not found', 404);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const { data: existing, error: fetchErr } = await ctx.supabase
      .from('conversations')
      .select('id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();

    if (fetchErr) {
      console.error('[api/v1/conversations] lookup error:', fetchErr);
      return fail('internal', 'Failed to look up conversation', 500);
    }
    if (!existing) return fail('not_found', 'Conversation not found', 404);

    const updates: Record<string, unknown> = {};

    if ('status' in body) {
      if (
        typeof body.status !== 'string' ||
        !(ALLOWED_CONVERSATION_STATUSES as readonly string[]).includes(
          body.status
        )
      ) {
        return fail(
          'bad_request',
          "'status' must be one of: open, pending, closed",
          400
        );
      }
      updates.status = body.status;
    }

    if ('assigned_agent_id' in body) {
      if (body.assigned_agent_id === null) {
        updates.assigned_agent_id = null;
      } else if (
        typeof body.assigned_agent_id === 'string' &&
        isUuid(body.assigned_agent_id)
      ) {
        const { data: member } = await ctx.supabase
          .from('profiles')
          .select('user_id')
          .eq('user_id', body.assigned_agent_id)
          .eq('account_id', ctx.accountId)
          .maybeSingle();
        if (!member) {
          return fail(
            'bad_request',
            "'assigned_agent_id' is not a member of this account",
            400
          );
        }
        updates.assigned_agent_id = body.assigned_agent_id;
      } else {
        return fail(
          'bad_request',
          "'assigned_agent_id' must be a user UUID or null",
          400
        );
      }
    }

    if ('ai_autoreply_disabled' in body) {
      if (typeof body.ai_autoreply_disabled !== 'boolean') {
        return fail(
          'bad_request',
          "'ai_autoreply_disabled' must be a boolean",
          400
        );
      }
      updates.ai_autoreply_disabled = body.ai_autoreply_disabled;
    }

    if ('ai_handoff_summary' in body) {
      if (
        body.ai_handoff_summary !== null &&
        typeof body.ai_handoff_summary !== 'string'
      ) {
        return fail(
          'bad_request',
          "'ai_handoff_summary' must be a string or null",
          400
        );
      }
      updates.ai_handoff_summary = body.ai_handoff_summary;
    }

    if (Object.keys(updates).length === 0) {
      return fail(
        'bad_request',
        'Provide at least one field to update: status, assigned_agent_id, ai_autoreply_disabled, ai_handoff_summary',
        400
      );
    }

    updates.updated_at = new Date().toISOString();

    const { data: updated, error: updateErr } = await ctx.supabase
      .from('conversations')
      .update(updates)
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .select(CONVERSATION_SELECT)
      .single();

    if (updateErr || !updated) {
      console.error('[api/v1/conversations] update error:', updateErr);
      return fail('internal', 'Failed to update conversation', 500);
    }

    return ok(
      serializeConversation(normalizeConversation(updated as Conversation))
    );
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
