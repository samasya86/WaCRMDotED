import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  scopes: ['contacts:read', 'deals:read', 'conversations:read'] as string[],
  contactMatch: null as Record<string, unknown> | null,
  notes: [] as Record<string, unknown>[],
  customFields: [] as Record<string, unknown>[],
  customValues: [] as Record<string, unknown>[],
  deals: [] as Record<string, unknown>[],
  conversations: [] as Record<string, unknown>[],
}));

function makeSupabase() {
  return {
    from(table: string) {
      let maybeSingleMode = false;
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: () => {
          maybeSingleMode = true;
          return builder;
        },
        then: (resolve: (v: { data: unknown; error: null }) => void) => {
          if (table === 'contacts') {
            if (maybeSingleMode) {
              return resolve({ data: mocks.contactMatch, error: null });
            }
            return resolve({
              data: mocks.contactMatch ? [mocks.contactMatch] : [],
              error: null,
            });
          }
          if (table === 'contact_notes') {
            return resolve({ data: mocks.notes, error: null });
          }
          if (table === 'custom_fields') {
            return resolve({ data: mocks.customFields, error: null });
          }
          if (table === 'contact_custom_values') {
            return resolve({ data: mocks.customValues, error: null });
          }
          if (table === 'deals') {
            return resolve({ data: mocks.deals, error: null });
          }
          if (table === 'conversations') {
            return resolve({ data: mocks.conversations, error: null });
          }
          return resolve({ data: [], error: null });
        },
      };
      return builder;
    },
  };
}

vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: vi.fn(async () => ({
    supabase: makeSupabase(),
    accountId: 'acc-1',
    scopes: mocks.scopes,
  })),
}));

import { GET } from './route';

beforeEach(() => {
  mocks.scopes = ['contacts:read', 'deals:read', 'conversations:read'];
  mocks.contactMatch = {
    id: 'contact-1',
    phone: '+919876543210',
    phone_normalized: '919876543210',
    name: 'Riya Sharma',
    email: 'riya@example.com',
    company: 'DotEd',
    avatar_url: null,
    contact_tags: [{ tags: { id: 't1', name: 'lead', color: '#3b82f6' } }],
    referral_source: null,
    referral_received_at: null,
    created_at: '2026-12-16T00:00:00Z',
    updated_at: '2026-12-16T00:00:00Z',
  };
  mocks.notes = [
    {
      id: 'n1',
      contact_id: 'contact-1',
      note_text: 'Call back tomorrow at 11am',
      created_at: '2026-12-17T09:00:00Z',
    },
  ];
  mocks.customFields = [{ id: 'cf-1', field_name: 'city' }];
  mocks.customValues = [{ custom_field_id: 'cf-1', value: 'Bengaluru' }];
  mocks.deals = [
    {
      id: 'deal-1',
      title: 'CRM Demo',
      value: 5000,
      currency: 'INR',
      status: 'open',
      pipeline_id: 'pipe-1',
      pipeline: { id: 'pipe-1', name: 'Sales' },
      stage_id: 'stage-1',
      stage: { id: 'stage-1', name: 'Qualified', color: '#eab308' },
      contact_id: 'contact-1',
      conversation_id: 'conv-1',
      assigned_to: null,
      notes: 'Warm lead',
      expected_close_date: '2026-12-22',
      closed_at: null,
      created_at: '2026-12-16T00:00:00Z',
      updated_at: '2026-12-17T00:00:00Z',
      contact: null,
    },
  ];
  mocks.conversations = [
    {
      id: 'conv-1',
      contact_id: 'contact-1',
      status: 'open',
      assigned_agent_id: null,
      last_message_text: 'Hi, share pricing',
      last_message_at: '2026-12-17T08:00:00Z',
      unread_count: 1,
      created_at: '2026-12-16T00:00:00Z',
      updated_at: '2026-12-17T08:00:00Z',
      contact: null,
    },
  ];
});

describe('GET /api/v1/contacts/lookup', () => {
  it('returns 400 when neither phone nor wa_user_id is provided', async () => {
    const res = await GET(new Request('https://x.test/api/v1/contacts/lookup'));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('bad_request');
  });

  it('returns 400 for an invalid phone number', async () => {
    const res = await GET(
      new Request('https://x.test/api/v1/contacts/lookup?phone=123')
    );
    expect(res.status).toBe(400);
  });

  it('returns 404 when no contact matches the WhatsApp number', async () => {
    mocks.contactMatch = null;
    const res = await GET(
      new Request('https://x.test/api/v1/contacts/lookup?phone=919876543210')
    );
    expect(res.status).toBe(404);
  });

  it('returns contact, custom_fields, notes, deals, and conversations for a WhatsApp number', async () => {
    const res = await GET(
      new Request(
        `https://x.test/api/v1/contacts/lookup?phone=${encodeURIComponent('+91 98765-43210')}`
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.contact.id).toBe('contact-1');
    expect(body.data.contact.tags[0].name).toBe('lead');
    expect(body.data.custom_fields).toEqual({ city: 'Bengaluru' });
    expect(body.data.notes).toHaveLength(1);
    expect(body.data.deals).toHaveLength(1);
    expect(body.data.deals[0].stage_name).toBe('Qualified');
    expect(body.data.conversations).toHaveLength(1);
  });

  it('omits deals and conversations (returns null) when those read scopes are absent', async () => {
    mocks.scopes = ['contacts:read'];
    const res = await GET(
      new Request('https://x.test/api/v1/contacts/lookup?phone=919876543210')
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.contact.id).toBe('contact-1');
    expect(body.data.deals).toBeNull();
    expect(body.data.conversations).toBeNull();
  });
});
