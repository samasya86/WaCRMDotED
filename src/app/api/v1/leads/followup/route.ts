// ============================================================
// POST /api/v1/leads/followup — purpose-built n8n endpoint to
// update a customer's lead status/stage, follow-up date, follow-up
// note, tags, and/or conversation status in one call by WhatsApp
// phone number (or contact_id / deal_id).
//
// Primary scope: deals:write
// Conditional scopes:
//   - conversations:write if `conversation_status` is provided
//   - contacts:write      if `tags` is provided
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { hasScope } from '@/lib/api-keys/scopes';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import { isUuid } from '@/lib/api/v1/pagination';
import {
  addContactTags,
  ContactError,
  findContactByPhone,
  findOrCreateContact,
  getContactById,
  resolveAuditUserId,
  serializeContactNote,
} from '@/lib/api/v1/contacts';
import {
  DEAL_SELECT,
  DealError,
  getDealById,
  isValidDateOnly,
  isValidDealStatus,
  resolvePipelineAndStage,
  serializeDeal,
} from '@/lib/api/v1/deals';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';
import { serializeConversation } from '@/lib/api/v1/conversations';
import type { Conversation } from '@/types';

const ALLOWED_CONVERSATION_STATUSES = ['open', 'pending', 'closed'] as const;

export async function POST(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'deals:write');

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    // Enforce optional scopes up front before performing any mutations.
    if ('conversation_status' in body && body.conversation_status !== undefined) {
      if (!hasScope(ctx.scopes, 'conversations:write')) {
        return fail(
          'forbidden',
          "This API key is missing the 'conversations:write' scope",
          403
        );
      }
      if (
        typeof body.conversation_status !== 'string' ||
        !(ALLOWED_CONVERSATION_STATUSES as readonly string[]).includes(
          body.conversation_status
        )
      ) {
        return fail(
          'bad_request',
          "'conversation_status' must be one of: open, pending, closed",
          400
        );
      }
    }

    if (Array.isArray(body.tags) && !hasScope(ctx.scopes, 'contacts:write')) {
      return fail(
        'forbidden',
        "This API key is missing the 'contacts:write' scope",
        403
      );
    }

    // Validate deal fields early.
    if ('status' in body && body.status !== undefined && !isValidDealStatus(body.status)) {
      return fail('bad_request', "'status' must be one of: open, won, lost", 400);
    }

    const closeDateKey =
      'expected_close_date' in body
        ? 'expected_close_date'
        : 'followup_date' in body
          ? 'followup_date'
          : null;
    if (closeDateKey) {
      const val = body[closeDateKey];
      if (val !== null && (typeof val !== 'string' || !isValidDateOnly(val))) {
        return fail(
          'bad_request',
          `'${closeDateKey}' must be YYYY-MM-DD or null`,
          400
        );
      }
    }

    if (
      'value' in body &&
      body.value !== undefined &&
      (typeof body.value !== 'number' ||
        !Number.isFinite(body.value) ||
        body.value < 0)
    ) {
      return fail('bad_request', "'value' must be a non-negative number", 400);
    }

    if (
      'followup_note' in body &&
      body.followup_note !== undefined &&
      (typeof body.followup_note !== 'string' || !body.followup_note.trim())
    ) {
      return fail(
        'bad_request',
        "'followup_note' must be a non-empty string",
        400
      );
    }

    if (
      'append_note' in body &&
      body.append_note !== undefined &&
      (typeof body.append_note !== 'string' || !body.append_note.trim())
    ) {
      return fail(
        'bad_request',
        "'append_note' must be a non-empty string",
        400
      );
    }

    const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId);

    // 1. Resolve target contact (and optional explicit deal_id).
    let explicitDeal = null;
    if (typeof body.deal_id === 'string' && body.deal_id.trim()) {
      explicitDeal = await getDealById(
        ctx.supabase,
        ctx.accountId,
        body.deal_id.trim()
      );
      if (!explicitDeal) return fail('not_found', 'Deal not found', 404);
    }

    let contactId: string | null = explicitDeal?.contact_id ?? null;

    if (!contactId && typeof body.contact_id === 'string' && body.contact_id.trim()) {
      const cid = body.contact_id.trim();
      if (!isUuid(cid)) {
        return fail('bad_request', "'contact_id' must be a UUID", 400);
      }
      const found = await getContactById(ctx.supabase, ctx.accountId, cid);
      if (!found) return fail('not_found', 'Contact not found', 404);
      contactId = found.id;
    }

    if (!contactId && typeof body.phone === 'string' && body.phone.trim()) {
      const existing = await findContactByPhone(
        ctx.supabase,
        ctx.accountId,
        body.phone
      );
      if (existing) {
        contactId = existing.id;
      } else if (body.create_if_missing === true) {
        const created = await findOrCreateContact(
          ctx.supabase,
          ctx.accountId,
          auditUserId,
          {
            phone: body.phone.trim(),
            name: typeof body.name === 'string' ? body.name : undefined,
          }
        );
        contactId = created.id;
      } else {
        return fail(
          'not_found',
          'Contact not found for the provided WhatsApp number',
          404
        );
      }
    }

    if (!contactId && !explicitDeal) {
      return fail(
        'bad_request',
        "Provide 'phone', 'contact_id', or 'deal_id'",
        400
      );
    }

    // 2. Apply tags if supplied.
    if (contactId && Array.isArray(body.tags)) {
      await addContactTags(
        ctx.supabase,
        ctx.accountId,
        auditUserId,
        contactId,
        body.tags.filter((t): t is string => typeof t === 'string')
      );
    }

    // 3. Resolve or create deal if deal-level fields were requested.
    let targetDeal = explicitDeal;
    if (!targetDeal && contactId) {
      const { data: openDeal } = await ctx.supabase
        .from('deals')
        .select(DEAL_SELECT)
        .eq('account_id', ctx.accountId)
        .eq('contact_id', contactId)
        .eq('status', 'open')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (openDeal) {
        targetDeal = serializeDeal(openDeal as Record<string, unknown>);
      } else {
        const { data: latestDeal } = await ctx.supabase
          .from('deals')
          .select(DEAL_SELECT)
          .eq('account_id', ctx.accountId)
          .eq('contact_id', contactId)
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (latestDeal) {
          targetDeal = serializeDeal(latestDeal as Record<string, unknown>);
        }
      }
    }

    const dealTitle =
      typeof body.deal_title === 'string' && body.deal_title.trim()
        ? body.deal_title.trim()
        : typeof body.title === 'string' && body.title.trim()
          ? body.title.trim()
          : null;

    const hasDealFieldUpdate =
      'pipeline_id' in body ||
      'stage_id' in body ||
      'stage_name' in body ||
      'status' in body ||
      closeDateKey !== null ||
      'value' in body ||
      'currency' in body ||
      'notes' in body ||
      'append_note' in body ||
      dealTitle !== null;

    const contact = contactId
      ? await getContactById(ctx.supabase, ctx.accountId, contactId)
      : null;

    let resultDeal = targetDeal;
    if (targetDeal && hasDealFieldUpdate) {
      const updates: Record<string, unknown> = {};
      if (dealTitle) updates.title = dealTitle;
      if ('value' in body && body.value !== undefined) updates.value = body.value;
      if ('currency' in body && typeof body.currency === 'string' && body.currency.trim()) {
        updates.currency = body.currency.trim().toUpperCase();
      }
      if ('status' in body && body.status !== undefined) updates.status = body.status;
      if (closeDateKey) updates.expected_close_date = body[closeDateKey];
      if ('notes' in body) updates.notes = body.notes ?? null;
      if (typeof body.append_note === 'string' && body.append_note.trim()) {
        const base =
          typeof updates.notes === 'string'
            ? updates.notes
            : targetDeal.notes ?? '';
        const line = `[${new Date().toISOString()}] ${body.append_note.trim()}`;
        updates.notes = base ? `${base}\n${line}` : line;
      }

      if ('pipeline_id' in body || 'stage_id' in body || 'stage_name' in body) {
        const resolved = await resolvePipelineAndStage(
          ctx.supabase,
          ctx.accountId,
          {
            pipelineId:
              typeof body.pipeline_id === 'string'
                ? body.pipeline_id
                : targetDeal.pipeline_id,
            stageId: typeof body.stage_id === 'string' ? body.stage_id : undefined,
            stageName:
              typeof body.stage_name === 'string' ? body.stage_name : undefined,
            defaultToFirstStage: 'pipeline_id' in body,
          }
        );
        updates.pipeline_id = resolved.pipelineId;
        if (resolved.stageId) updates.stage_id = resolved.stageId;
      }

      if (Object.keys(updates).length > 0) {
        updates.updated_at = new Date().toISOString();
        const { error: updateErr } = await ctx.supabase
          .from('deals')
          .update(updates)
          .eq('id', targetDeal.id)
          .eq('account_id', ctx.accountId);
        if (updateErr) {
          console.error('[api/v1/leads/followup] deal update error:', updateErr);
          return fail('internal', 'Failed to update deal', 500);
        }
        resultDeal = await getDealById(ctx.supabase, ctx.accountId, targetDeal.id);
      }
    } else if (
      !targetDeal &&
      contact &&
      body.create_deal_if_missing !== false &&
      (hasDealFieldUpdate || body.create_deal_if_missing === true)
    ) {
      const resolved = await resolvePipelineAndStage(
        ctx.supabase,
        ctx.accountId,
        {
          pipelineId:
            typeof body.pipeline_id === 'string' ? body.pipeline_id : undefined,
          stageId: typeof body.stage_id === 'string' ? body.stage_id : undefined,
          stageName:
            typeof body.stage_name === 'string' ? body.stage_name : undefined,
          defaultToFirstStage: true,
        }
      );

      let initialNotes: string | null =
        typeof body.notes === 'string' ? body.notes : null;
      if (typeof body.append_note === 'string' && body.append_note.trim()) {
        const line = `[${new Date().toISOString()}] ${body.append_note.trim()}`;
        initialNotes = initialNotes ? `${initialNotes}\n${line}` : line;
      }

      const { data: createdDeal, error: createErr } = await ctx.supabase
        .from('deals')
        .insert({
          account_id: ctx.accountId,
          user_id: auditUserId,
          pipeline_id: resolved.pipelineId,
          stage_id: resolved.stageId,
          contact_id: contact.id,
          title: dealTitle ?? `WhatsApp Lead - ${contact.name || contact.phone}`,
          value: typeof body.value === 'number' ? body.value : 0,
          currency:
            typeof body.currency === 'string' && body.currency.trim()
              ? body.currency.trim().toUpperCase()
              : 'USD',
          status: typeof body.status === 'string' ? body.status : 'open',
          notes: initialNotes,
          expected_close_date: closeDateKey
            ? (body[closeDateKey] as string | null)
            : null,
        })
        .select('id')
        .single();

      if (createErr || !createdDeal) {
        console.error('[api/v1/leads/followup] deal create error:', createErr);
        return fail('internal', 'Failed to create deal', 500);
      }
      resultDeal = await getDealById(
        ctx.supabase,
        ctx.accountId,
        createdDeal.id as string
      );
    }

    // 4. Create follow-up note if requested.
    let createdNote = null;
    if (contactId && typeof body.followup_note === 'string' && body.followup_note.trim()) {
      const { data: noteRow, error: noteErr } = await ctx.supabase
        .from('contact_notes')
        .insert({
          contact_id: contactId,
          account_id: ctx.accountId,
          user_id: auditUserId,
          note_text: body.followup_note.trim(),
        })
        .select('id, contact_id, note_text, created_at')
        .single();

      if (noteErr || !noteRow) {
        console.error('[api/v1/leads/followup] note error:', noteErr);
        return fail('internal', 'Failed to create follow-up note', 500);
      }
      createdNote = serializeContactNote(noteRow as Record<string, unknown>);
    }

    // 5. Update latest conversation status if requested.
    let updatedConversation = null;
    if (contactId && typeof body.conversation_status === 'string') {
      const { data: latestConv } = await ctx.supabase
        .from('conversations')
        .select('id')
        .eq('account_id', ctx.accountId)
        .eq('contact_id', contactId)
        .order('last_message_at', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (latestConv) {
        const { data: convRow, error: convErr } = await ctx.supabase
          .from('conversations')
          .update({
            status: body.conversation_status,
            updated_at: new Date().toISOString(),
          })
          .eq('id', latestConv.id)
          .eq('account_id', ctx.accountId)
          .select(CONVERSATION_SELECT)
          .single();
        if (convErr) {
          console.error('[api/v1/leads/followup] conv update error:', convErr);
          return fail('internal', 'Failed to update conversation status', 500);
        }
        updatedConversation = serializeConversation(
          normalizeConversation(convRow as Conversation)
        );
      }
    }

    return ok({
      contact: contactId
        ? await getContactById(ctx.supabase, ctx.accountId, contactId)
        : null,
      deal: resultDeal,
      note: createdNote,
      conversation: updatedConversation,
    });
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
