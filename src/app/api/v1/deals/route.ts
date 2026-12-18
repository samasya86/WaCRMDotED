// ============================================================
// GET  /api/v1/deals — list leads/deals (scope: deals:read)
// POST /api/v1/deals — create a lead/deal (scope: deals:write)
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { ok, okList, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  buildPage,
  isUuid,
  keysetFilter,
  parseListParams,
} from '@/lib/api/v1/pagination';
import {
  ContactError,
  findContactByPhone,
  findOrCreateContact,
  resolveAuditUserId,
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

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'deals:read');
    const { limit, cursor } = parseListParams(request);
    const url = new URL(request.url);

    let contactId = url.searchParams.get('contact_id');
    const rawPhone = url.searchParams.get('phone');
    const pipelineId = url.searchParams.get('pipeline_id');
    const stageId = url.searchParams.get('stage_id');
    const status = url.searchParams.get('status');

    if (contactId && !isUuid(contactId)) {
      return fail('bad_request', "'contact_id' must be a UUID", 400);
    }
    if (pipelineId && !isUuid(pipelineId)) {
      return fail('bad_request', "'pipeline_id' must be a UUID", 400);
    }
    if (stageId && !isUuid(stageId)) {
      return fail('bad_request', "'stage_id' must be a UUID", 400);
    }
    if (status && !isValidDealStatus(status)) {
      return fail('bad_request', "'status' must be one of: open, won, lost", 400);
    }

    if (rawPhone !== null && rawPhone.trim() !== '') {
      const matched = await findContactByPhone(
        ctx.supabase,
        ctx.accountId,
        rawPhone
      );
      if (!matched) return okList([], null);
      if (contactId && contactId !== matched.id) return okList([], null);
      contactId = matched.id;
    }

    let query = ctx.supabase
      .from('deals')
      .select(DEAL_SELECT)
      .eq('account_id', ctx.accountId);

    if (contactId) query = query.eq('contact_id', contactId);
    if (pipelineId) query = query.eq('pipeline_id', pipelineId);
    if (stageId) query = query.eq('stage_id', stageId);
    if (status) query = query.eq('status', status);

    query = query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);

    const kf = keysetFilter(cursor);
    if (kf) query = query.or(kf);

    const { data, error } = await query;
    if (error) {
      console.error('[api/v1/deals] list error:', error);
      return fail('internal', 'Failed to list deals', 500);
    }

    const { items, nextCursor } = buildPage(
      (data ?? []) as Array<{ created_at: string; id: string }>,
      limit
    );
    return okList(
      items.map((r) => serializeDeal(r as Record<string, unknown>)),
      nextCursor
    );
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

    const title = typeof body.title === 'string' ? body.title.trim() : '';
    if (!title) {
      return fail('bad_request', "'title' is required", 400);
    }

    const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId);

    // Resolve contact from contact_id or WhatsApp phone number.
    let contactId: string | null = null;
    if (typeof body.contact_id === 'string' && body.contact_id.trim()) {
      const cid = body.contact_id.trim();
      if (!isUuid(cid)) {
        return fail('bad_request', "'contact_id' must be a UUID", 400);
      }
      const { data: contact } = await ctx.supabase
        .from('contacts')
        .select('id')
        .eq('id', cid)
        .eq('account_id', ctx.accountId)
        .maybeSingle();
      if (!contact) {
        return fail('not_found', 'Contact not found', 404);
      }
      contactId = cid;
    } else if (typeof body.phone === 'string' && body.phone.trim()) {
      const existing = await findContactByPhone(
        ctx.supabase,
        ctx.accountId,
        body.phone
      );
      if (existing) {
        contactId = existing.id;
      } else {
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
      }
    } else {
      return fail(
        'bad_request',
        "Provide either 'contact_id' or 'phone' to link this lead/deal",
        400
      );
    }

    let value = 0;
    if ('value' in body && body.value !== undefined) {
      if (
        typeof body.value !== 'number' ||
        !Number.isFinite(body.value) ||
        body.value < 0
      ) {
        return fail('bad_request', "'value' must be a non-negative number", 400);
      }
      value = body.value;
    }

    let currency = 'USD';
    if ('currency' in body && body.currency !== undefined) {
      if (typeof body.currency !== 'string' || !body.currency.trim()) {
        return fail('bad_request', "'currency' must be a non-empty string", 400);
      }
      currency = body.currency.trim().toUpperCase();
    }

    let status = 'open';
    if ('status' in body && body.status !== undefined) {
      if (!isValidDealStatus(body.status)) {
        return fail('bad_request', "'status' must be one of: open, won, lost", 400);
      }
      status = body.status;
    }

    let expectedCloseDate: string | null = null;
    if ('expected_close_date' in body && body.expected_close_date !== null) {
      if (
        typeof body.expected_close_date !== 'string' ||
        !isValidDateOnly(body.expected_close_date)
      ) {
        return fail(
          'bad_request',
          "'expected_close_date' must be YYYY-MM-DD or null",
          400
        );
      }
      expectedCloseDate = body.expected_close_date;
    }

    let notes: string | null = null;
    if ('notes' in body && body.notes !== null) {
      if (typeof body.notes !== 'string') {
        return fail('bad_request', "'notes' must be a string or null", 400);
      }
      notes = body.notes;
    }

    let conversationId: string | null = null;
    if ('conversation_id' in body && body.conversation_id !== null) {
      if (
        typeof body.conversation_id !== 'string' ||
        !isUuid(body.conversation_id)
      ) {
        return fail('bad_request', "'conversation_id' must be a UUID or null", 400);
      }
      const { data: conv } = await ctx.supabase
        .from('conversations')
        .select('id')
        .eq('id', body.conversation_id)
        .eq('account_id', ctx.accountId)
        .maybeSingle();
      if (!conv) {
        return fail('not_found', 'Conversation not found', 404);
      }
      conversationId = body.conversation_id;
    }

    let assignedTo: string | null = null;
    if ('assigned_to' in body && body.assigned_to !== null) {
      if (typeof body.assigned_to !== 'string' || !isUuid(body.assigned_to)) {
        return fail('bad_request', "'assigned_to' must be a UUID or null", 400);
      }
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
      assignedTo = profile.id as string;
    }

    const { pipelineId, stageId } = await resolvePipelineAndStage(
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

    const { data: inserted, error: insertErr } = await ctx.supabase
      .from('deals')
      .insert({
        account_id: ctx.accountId,
        user_id: auditUserId,
        pipeline_id: pipelineId,
        stage_id: stageId,
        contact_id: contactId,
        conversation_id: conversationId,
        assigned_to: assignedTo,
        title,
        value,
        currency,
        status,
        notes,
        expected_close_date: expectedCloseDate,
      })
      .select('id')
      .single();

    if (insertErr || !inserted) {
      console.error('[api/v1/deals] create error:', insertErr);
      return fail('internal', 'Failed to create deal', 500);
    }

    const deal = await getDealById(ctx.supabase, ctx.accountId, inserted.id as string);
    return ok(deal, 201);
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
