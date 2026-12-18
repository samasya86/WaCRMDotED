// ============================================================
// GET   /api/v1/deals/{id} — read one lead/deal (scope: deals:read)
// PATCH /api/v1/deals/{id} — update stage, status, follow-up date,
// notes, or log a contact follow-up note (scope: deals:write)
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { isUuid } from '@/lib/api/v1/pagination';
import { ContactError, resolveAuditUserId } from '@/lib/api/v1/contacts';
import {
  DealError,
  getDealById,
  isValidDateOnly,
  isValidDealStatus,
  resolvePipelineAndStage,
} from '@/lib/api/v1/deals';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'deals:read');
    const { id } = await params;
    const deal = await getDealById(ctx.supabase, ctx.accountId, id);
    if (!deal) return fail('not_found', 'Deal not found', 404);
    return ok(deal);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'deals:write');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Deal not found', 404);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const existing = await getDealById(ctx.supabase, ctx.accountId, id);
    if (!existing) return fail('not_found', 'Deal not found', 404);

    const updates: Record<string, unknown> = {};

    if ('title' in body) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return fail('bad_request', "'title' must be a non-empty string", 400);
      }
      updates.title = body.title.trim();
    }

    if ('value' in body) {
      if (
        typeof body.value !== 'number' ||
        !Number.isFinite(body.value) ||
        body.value < 0
      ) {
        return fail('bad_request', "'value' must be a non-negative number", 400);
      }
      updates.value = body.value;
    }

    if ('currency' in body) {
      if (typeof body.currency !== 'string' || !body.currency.trim()) {
        return fail('bad_request', "'currency' must be a non-empty string", 400);
      }
      updates.currency = body.currency.trim().toUpperCase();
    }

    if ('status' in body) {
      if (!isValidDealStatus(body.status)) {
        return fail(
          'bad_request',
          "'status' must be one of: open, won, lost",
          400
        );
      }
      updates.status = body.status;
    }

    const closeDateKey =
      'expected_close_date' in body
        ? 'expected_close_date'
        : 'followup_date' in body
          ? 'followup_date'
          : null;
    if (closeDateKey) {
      const val = body[closeDateKey];
      if (val === null) {
        updates.expected_close_date = null;
      } else if (typeof val === 'string' && isValidDateOnly(val)) {
        updates.expected_close_date = val;
      } else {
        return fail(
          'bad_request',
          `'${closeDateKey}' must be YYYY-MM-DD or null`,
          400
        );
      }
    }

    if ('notes' in body) {
      if (body.notes !== null && typeof body.notes !== 'string') {
        return fail('bad_request', "'notes' must be a string or null", 400);
      }
      updates.notes = body.notes;
    }

    if ('append_note' in body && body.append_note !== undefined) {
      if (typeof body.append_note !== 'string' || !body.append_note.trim()) {
        return fail(
          'bad_request',
          "'append_note' must be a non-empty string",
          400
        );
      }
      const baseNotes =
        typeof updates.notes === 'string'
          ? updates.notes
          : existing.notes ?? '';
      const entry = `[${new Date().toISOString()}] ${body.append_note.trim()}`;
      updates.notes = baseNotes ? `${baseNotes}\n${entry}` : entry;
    }

    if ('assigned_to' in body) {
      if (body.assigned_to === null) {
        updates.assigned_to = null;
      } else if (typeof body.assigned_to === 'string' && isUuid(body.assigned_to)) {
        const { data: profile } = await ctx.supabase
          .from('profiles')
          .select('id')
          .eq('account_id', ctx.accountId)
          .or(`id.eq.${body.assigned_to},user_id.eq.${body.assigned_to}`)
          .maybeSingle();
        if (!profile) {
          return fail(
            'bad_request',
            "'assigned_to' is not a member of this account",
            400
          );
        }
        updates.assigned_to = profile.id as string;
      } else {
        return fail(
          'bad_request',
          "'assigned_to' must be a UUID or null",
          400
        );
      }
    }

    if ('conversation_id' in body) {
      if (body.conversation_id === null) {
        updates.conversation_id = null;
      } else if (
        typeof body.conversation_id === 'string' &&
        isUuid(body.conversation_id)
      ) {
        const { data: conv } = await ctx.supabase
          .from('conversations')
          .select('id')
          .eq('id', body.conversation_id)
          .eq('account_id', ctx.accountId)
          .maybeSingle();
        if (!conv) return fail('not_found', 'Conversation not found', 404);
        updates.conversation_id = body.conversation_id;
      } else {
        return fail(
          'bad_request',
          "'conversation_id' must be a UUID or null",
          400
        );
      }
    }

    const hasStageChange =
      'pipeline_id' in body || 'stage_id' in body || 'stage_name' in body;
    if (hasStageChange) {
      if ('pipeline_id' in body && typeof body.pipeline_id !== 'string') {
        return fail('bad_request', "'pipeline_id' must be a UUID string", 400);
      }
      if ('stage_id' in body && typeof body.stage_id !== 'string') {
        return fail('bad_request', "'stage_id' must be a UUID string", 400);
      }
      if ('stage_name' in body && typeof body.stage_name !== 'string') {
        return fail('bad_request', "'stage_name' must be a string", 400);
      }
      const resolved = await resolvePipelineAndStage(
        ctx.supabase,
        ctx.accountId,
        {
          pipelineId:
            typeof body.pipeline_id === 'string'
              ? body.pipeline_id
              : existing.pipeline_id,
          stageId: typeof body.stage_id === 'string' ? body.stage_id : undefined,
          stageName:
            typeof body.stage_name === 'string' ? body.stage_name : undefined,
          defaultToFirstStage: 'pipeline_id' in body,
        }
      );
      updates.pipeline_id = resolved.pipelineId;
      if (resolved.stageId) updates.stage_id = resolved.stageId;
    }

    let followupNoteText: string | null = null;
    if ('followup_note' in body && body.followup_note !== undefined) {
      if (
        typeof body.followup_note !== 'string' ||
        !body.followup_note.trim()
      ) {
        return fail(
          'bad_request',
          "'followup_note' must be a non-empty string",
          400
        );
      }
      followupNoteText = body.followup_note.trim();
    }

    if (Object.keys(updates).length === 0 && !followupNoteText) {
      return fail(
        'bad_request',
        'No updatable fields provided',
        400
      );
    }

    if (Object.keys(updates).length > 0) {
      updates.updated_at = new Date().toISOString();
      const { error } = await ctx.supabase
        .from('deals')
        .update(updates)
        .eq('id', id)
        .eq('account_id', ctx.accountId);
      if (error) {
        console.error('[api/v1/deals] update error:', error);
        return fail('internal', 'Failed to update deal', 500);
      }
    }

    if (followupNoteText && existing.contact_id) {
      const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId);
      const { error: noteErr } = await ctx.supabase
        .from('contact_notes')
        .insert({
          contact_id: existing.contact_id,
          account_id: ctx.accountId,
          user_id: auditUserId,
          note_text: followupNoteText,
        });
      if (noteErr) {
        console.error('[api/v1/deals] followup note error:', noteErr);
        return fail('internal', 'Deal updated, but failed to log follow-up note', 500);
      }
    }

    const updated = await getDealById(ctx.supabase, ctx.accountId, id);
    return ok(updated);
  } catch (err) {
    if (err instanceof DealError) {
      return fail(err.code, err.message, err.status);
    }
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
