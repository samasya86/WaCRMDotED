// ============================================================
// GET /api/v1/contacts/lookup — search a customer by WhatsApp
// phone number (or BSUID `wa_user_id`) and return their full CRM
// context: contact profile, custom fields, follow-up notes, and
// (when permitted by the key's scopes) deals & conversations.
//
// Scope: contacts:read (plus optional deals:read / conversations:read).
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { hasScope } from '@/lib/api-keys/scopes';
import { ok, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import {
  CONTACT_SELECT,
  ContactError,
  findContactByPhone,
  serializeContact,
  serializeContactNote,
} from '@/lib/api/v1/contacts';
import { DEAL_SELECT, serializeDeal } from '@/lib/api/v1/deals';
import {
  CONVERSATION_SELECT,
  normalizeConversation,
} from '@/lib/inbox/conversations';
import { serializeConversation } from '@/lib/api/v1/conversations';
import type { Conversation } from '@/types';

const MAX_LOOKUP_NOTES = 25;
const MAX_LOOKUP_DEALS = 25;
const MAX_LOOKUP_CONVERSATIONS = 25;

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'contacts:read');
    const url = new URL(request.url);
    const rawPhone = url.searchParams.get('phone')?.trim() ?? '';
    const waUserId = url.searchParams.get('wa_user_id')?.trim() ?? '';

    if (!rawPhone && !waUserId) {
      return fail(
        'bad_request',
        "Provide 'phone' (e.g. +919876543210 or 919876543210) or 'wa_user_id'",
        400
      );
    }

    let contact = null;
    if (rawPhone) {
      contact = await findContactByPhone(ctx.supabase, ctx.accountId, rawPhone);
    } else {
      const { data, error } = await ctx.supabase
        .from('contacts')
        .select(CONTACT_SELECT)
        .eq('account_id', ctx.accountId)
        .eq('wa_user_id', waUserId)
        .maybeSingle();
      if (error) {
        console.error('[api/v1/contacts/lookup] wa_user_id error:', error);
        return fail('internal', 'Failed to look up contact', 500);
      }
      if (data) contact = serializeContact(data as Record<string, unknown>);
    }

    if (!contact) {
      return fail('not_found', 'Contact not found', 404);
    }

    const canReadDeals = hasScope(ctx.scopes, 'deals:read');
    const canReadConversations = hasScope(ctx.scopes, 'conversations:read');

    const [notesRes, fieldsRes, valuesRes, dealsRes, convsRes] =
      await Promise.all([
        ctx.supabase
          .from('contact_notes')
          .select('id, contact_id, note_text, created_at')
          .eq('account_id', ctx.accountId)
          .eq('contact_id', contact.id)
          .order('created_at', { ascending: false })
          .limit(MAX_LOOKUP_NOTES),
        ctx.supabase
          .from('custom_fields')
          .select('id, field_name')
          .eq('account_id', ctx.accountId),
        ctx.supabase
          .from('contact_custom_values')
          .select('custom_field_id, value')
          .eq('contact_id', contact.id),
        canReadDeals
          ? ctx.supabase
              .from('deals')
              .select(DEAL_SELECT)
              .eq('account_id', ctx.accountId)
              .eq('contact_id', contact.id)
              .order('created_at', { ascending: false })
              .limit(MAX_LOOKUP_DEALS)
          : Promise.resolve({ data: null, error: null }),
        canReadConversations
          ? ctx.supabase
              .from('conversations')
              .select(CONVERSATION_SELECT)
              .eq('account_id', ctx.accountId)
              .eq('contact_id', contact.id)
              .order('created_at', { ascending: false })
              .limit(MAX_LOOKUP_CONVERSATIONS)
          : Promise.resolve({ data: null, error: null }),
      ]);

    const fieldNameById = new Map<string, string>();
    for (const f of (fieldsRes.data ?? []) as Array<{
      id: string;
      field_name: string;
    }>) {
      fieldNameById.set(f.id, f.field_name);
    }
    const customFields: Record<string, string | null> = {};
    for (const v of (valuesRes.data ?? []) as Array<{
      custom_field_id: string;
      value: string | null;
    }>) {
      const name = fieldNameById.get(v.custom_field_id);
      if (name) customFields[name] = v.value ?? null;
    }

    const notes = ((notesRes.data ?? []) as Array<Record<string, unknown>>).map(
      serializeContactNote
    );

    const deals =
      canReadDeals && !dealsRes.error
        ? ((dealsRes.data ?? []) as Array<Record<string, unknown>>).map(
            serializeDeal
          )
        : null;

    const conversations =
      canReadConversations && !convsRes.error
        ? ((convsRes.data ?? []) as Conversation[]).map((c) =>
            serializeConversation(normalizeConversation(c))
          )
        : null;

    return ok({
      contact,
      custom_fields: customFields,
      notes,
      deals,
      conversations,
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
