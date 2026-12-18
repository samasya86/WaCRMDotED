// ============================================================
// GET  /api/v1/contacts/{id}/notes — list contact notes (contacts:read)
// POST /api/v1/contacts/{id}/notes — add a follow-up note (contacts:write)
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
  resolveAuditUserId,
  serializeContactNote,
} from '@/lib/api/v1/contacts';

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'contacts:read');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Contact not found', 404);

    const { data: contact } = await ctx.supabase
      .from('contacts')
      .select('id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!contact) return fail('not_found', 'Contact not found', 404);

    const { limit, cursor } = parseListParams(request);
    let query = ctx.supabase
      .from('contact_notes')
      .select('id, contact_id, note_text, created_at')
      .eq('account_id', ctx.accountId)
      .eq('contact_id', id)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .limit(limit + 1);

    const kf = keysetFilter(cursor);
    if (kf) query = query.or(kf);

    const { data, error } = await query;
    if (error) {
      console.error('[api/v1/contacts/notes] list error:', error);
      return fail('internal', 'Failed to list contact notes', 500);
    }

    const { items, nextCursor } = buildPage(
      (data ?? []) as Array<{ created_at: string; id: string }>,
      limit
    );
    return okList(
      items.map((row) => serializeContactNote(row as Record<string, unknown>)),
      nextCursor
    );
  } catch (err) {
    return toApiErrorResponse(err);
  }
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const ctx = await requireApiKey(request, 'contacts:write');
    const { id } = await params;
    if (!isUuid(id)) return fail('not_found', 'Contact not found', 404);

    const body = (await request.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!body || typeof body !== 'object') {
      return fail('bad_request', 'Request body must be a JSON object', 400);
    }

    const rawNote =
      typeof body.note_text === 'string'
        ? body.note_text
        : typeof body.note === 'string'
          ? body.note
          : '';
    const noteText = rawNote.trim();
    if (!noteText) {
      return fail('bad_request', "'note_text' is required", 400);
    }

    const { data: contact } = await ctx.supabase
      .from('contacts')
      .select('id')
      .eq('id', id)
      .eq('account_id', ctx.accountId)
      .maybeSingle();
    if (!contact) return fail('not_found', 'Contact not found', 404);

    const auditUserId = await resolveAuditUserId(ctx.supabase, ctx.accountId);
    const { data: created, error } = await ctx.supabase
      .from('contact_notes')
      .insert({
        contact_id: id,
        account_id: ctx.accountId,
        user_id: auditUserId,
        note_text: noteText,
      })
      .select('id, contact_id, note_text, created_at')
      .single();

    if (error || !created) {
      console.error('[api/v1/contacts/notes] create error:', error);
      return fail('internal', 'Failed to create contact note', 500);
    }

    return ok(serializeContactNote(created as Record<string, unknown>), 201);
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
