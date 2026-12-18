import { beforeEach, describe, expect, it, vi } from 'vitest';

const PIPE_ID = '11111111-1111-4111-8111-111111111111';
const STAGE_1 = '22222222-2222-4222-8222-222222222221';
const STAGE_2 = '22222222-2222-4222-8222-222222222222';
const CONTACT_ID = '33333333-3333-4333-8333-333333333333';
const DEAL_ID = '44444444-4444-4444-8444-444444444444';
const CONV_ID = '55555555-5555-4555-8555-555555555555';

const mocks = vi.hoisted(() => ({
  scopes: ['deals:write', 'conversations:write', 'contacts:write'] as string[],
  contactExists: true,
  existingDeal: null as Record<string, unknown> | null,
  dealUpdated: null as Record<string, unknown> | null,
  dealInserted: null as Record<string, unknown> | null,
  noteInserted: null as Record<string, unknown> | null,
  convUpdated: null as Record<string, unknown> | null,
  addContactTags: vi.fn(),
}));

function makeSupabase() {
  return {
    from(table: string) {
      let maybeSingleMode = false;
      let singleMode = false;
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        maybeSingle: () => {
          maybeSingleMode = true;
          return builder;
        },
        single: () => {
          singleMode = true;
          return builder;
        },
        insert: (payload: Record<string, unknown>) => {
          if (table === 'deals') {
            mocks.dealInserted = payload;
            return {
              select: () => ({
                single: async () => ({ data: { id: DEAL_ID }, error: null }),
              }),
            };
          }
          if (table === 'contact_notes') {
            mocks.noteInserted = payload;
            return {
              select: () => ({
                single: async () => ({
                  data: {
                    id: 'note-1',
                    contact_id: CONTACT_ID,
                    note_text: payload.note_text,
                    created_at: '2026-12-17T10:00:00Z',
                  },
                  error: null,
                }),
              }),
            };
          }
          return builder;
        },
        update: (payload: Record<string, unknown>) => {
          if (table === 'deals') {
            mocks.dealUpdated = payload;
            return {
              eq: () => ({
                eq: async () => ({ error: null }),
              }),
            };
          }
          if (table === 'conversations') {
            mocks.convUpdated = payload;
            return {
              eq: () => ({
                eq: () => ({
                  select: () => ({
                    single: async () => ({
                      data: {
                        id: CONV_ID,
                        contact_id: CONTACT_ID,
                        status: payload.status,
                        assigned_agent_id: null,
                        last_message_text: 'Hi',
                        last_message_at: '2026-12-17T09:00:00Z',
                        unread_count: 0,
                        created_at: '2026-12-16T00:00:00Z',
                        updated_at: '2026-12-17T10:00:00Z',
                        contact: null,
                      },
                      error: null,
                    }),
                  }),
                }),
              }),
            };
          }
          return builder;
        },
        then: (resolve: (v: { data: unknown; error: null }) => void) => {
          if (table === 'contacts') {
            const c = mocks.contactExists
              ? {
                  id: CONTACT_ID,
                  phone: '+919876543210',
                  phone_normalized: '919876543210',
                  name: 'Asha',
                  email: null,
                  company: null,
                  avatar_url: null,
                  contact_tags: [],
                  referral_source: null,
                  referral_received_at: null,
                  created_at: '2026-12-16T00:00:00Z',
                  updated_at: '2026-12-16T00:00:00Z',
                }
              : null;
            if (maybeSingleMode || singleMode) {
              return resolve({ data: c, error: null });
            }
            return resolve({ data: c ? [c] : [], error: null });
          }
          if (table === 'whatsapp_config') {
            return resolve({ data: { user_id: 'owner-1' }, error: null });
          }
          if (table === 'pipelines') {
            return resolve({ data: { id: PIPE_ID }, error: null });
          }
          if (table === 'pipeline_stages') {
            return resolve({
              data: [
                { id: STAGE_1, name: 'New Lead', position: 0 },
                { id: STAGE_2, name: 'Qualified', position: 1 },
              ],
              error: null,
            });
          }
          if (table === 'deals') {
            return resolve({
              data:
                mocks.existingDeal ??
                (mocks.dealInserted
                  ? {
                      id: DEAL_ID,
                      title: mocks.dealInserted.title,
                      value: mocks.dealInserted.value,
                      currency: mocks.dealInserted.currency,
                      status: mocks.dealInserted.status,
                      pipeline_id: PIPE_ID,
                      pipeline: { id: PIPE_ID, name: 'Sales' },
                      stage_id: STAGE_2,
                      stage: { id: STAGE_2, name: 'Qualified', color: '#eab308' },
                      contact_id: CONTACT_ID,
                      contact: null,
                      conversation_id: null,
                      assigned_to: null,
                      notes: mocks.dealInserted.notes,
                      expected_close_date: mocks.dealInserted.expected_close_date,
                      closed_at: null,
                      created_at: '2026-12-17T00:00:00Z',
                      updated_at: '2026-12-17T10:00:00Z',
                    }
                  : null),
              error: null,
            });
          }
          if (table === 'conversations') {
            return resolve({ data: { id: CONV_ID }, error: null });
          }
          return resolve({ data: null, error: null });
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

vi.mock('@/lib/api/v1/contacts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api/v1/contacts')>()),
  addContactTags: mocks.addContactTags,
}));

import { POST } from './route';

beforeEach(() => {
  mocks.scopes = ['deals:write', 'conversations:write', 'contacts:write'];
  mocks.contactExists = true;
  mocks.existingDeal = null;
  mocks.dealUpdated = null;
  mocks.dealInserted = null;
  mocks.noteInserted = null;
  mocks.convUpdated = null;
  mocks.addContactTags.mockReset();
});

describe('POST /api/v1/leads/followup', () => {
  it('returns 403 when conversation_status is sent without conversations:write scope', async () => {
    mocks.scopes = ['deals:write'];
    const res = await POST(
      new Request('https://x.test/api/v1/leads/followup', {
        method: 'POST',
        body: JSON.stringify({
          phone: '+919876543210',
          conversation_status: 'pending',
        }),
      })
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.error.code).toBe('forbidden');
  });

  it('returns 404 when contact does not exist and create_if_missing is false', async () => {
    mocks.contactExists = false;
    const res = await POST(
      new Request('https://x.test/api/v1/leads/followup', {
        method: 'POST',
        body: JSON.stringify({
          phone: '+919876543210',
          stage_name: 'Qualified',
        }),
      })
    );
    expect(res.status).toBe(404);
  });

  it('creates a deal, logs follow-up note, adds tags, and updates conversation status in one call', async () => {
    const res = await POST(
      new Request('https://x.test/api/v1/leads/followup', {
        method: 'POST',
        body: JSON.stringify({
          phone: '919876543210',
          stage_name: 'Qualified',
          status: 'open',
          followup_date: '2026-12-24',
          followup_note: 'Customer asked for demo call',
          conversation_status: 'pending',
          tags: ['hot-lead'],
        }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(mocks.dealInserted).toMatchObject({
      contact_id: CONTACT_ID,
      stage_id: STAGE_2,
      status: 'open',
      expected_close_date: '2026-12-24',
    });
    expect(mocks.noteInserted).toMatchObject({
      contact_id: CONTACT_ID,
      note_text: 'Customer asked for demo call',
    });
    expect(mocks.convUpdated).toMatchObject({ status: 'pending' });
    expect(mocks.addContactTags).toHaveBeenCalledWith(
      expect.anything(),
      'acc-1',
      'owner-1',
      CONTACT_ID,
      ['hot-lead']
    );
    expect(body.data.deal.stage_name).toBe('Qualified');
    expect(body.data.note.note_text).toBe('Customer asked for demo call');
    expect(body.data.conversation.status).toBe('pending');
  });
});
