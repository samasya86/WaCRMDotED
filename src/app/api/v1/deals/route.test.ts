import { beforeEach, describe, expect, it, vi } from 'vitest';

const PIPE_ID = '11111111-1111-4111-8111-111111111111';
const STAGE_1 = '22222222-2222-4222-8222-222222222221';
const STAGE_2 = '22222222-2222-4222-8222-222222222222';
const CONTACT_ID = '33333333-3333-4333-8333-333333333333';
const DEAL_ID = '44444444-4444-4444-8444-444444444444';

const mocks = vi.hoisted(() => ({
  dealUpdatePayload: null as Record<string, unknown> | null,
  dealInsertPayload: null as Record<string, unknown> | null,
  noteInsertPayload: null as Record<string, unknown> | null,
  dealRow: {
    id: '44444444-4444-4444-8444-444444444444',
    title: 'CRM Lead',
    value: 1000,
    currency: 'INR',
    status: 'open',
    pipeline_id: '11111111-1111-4111-8111-111111111111',
    pipeline: { id: '11111111-1111-4111-8111-111111111111', name: 'Sales' },
    stage_id: '22222222-2222-4222-8222-222222222221',
    stage: {
      id: '22222222-2222-4222-8222-222222222221',
      name: 'New Lead',
      color: '#3b82f6',
    },
    contact_id: '33333333-3333-4333-8333-333333333333',
    contact: {
      id: '33333333-3333-4333-8333-333333333333',
      phone: '+919876543210',
      name: 'Asha',
      email: null,
      company: null,
    },
    conversation_id: null,
    assigned_to: null,
    notes: 'Initial inquiry',
    expected_close_date: null,
    closed_at: null,
    created_at: '2026-12-17T00:00:00Z',
    updated_at: '2026-12-17T00:00:00Z',
  } as Record<string, unknown> | null,
}));

function makeSupabase() {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        insert: (payload: Record<string, unknown>) => {
          if (table === 'deals') {
            mocks.dealInsertPayload = payload;
            return {
              select: () => ({
                single: async () => ({ data: { id: DEAL_ID }, error: null }),
              }),
            };
          }
          if (table === 'contact_notes') {
            mocks.noteInsertPayload = payload;
            return Promise.resolve({ error: null });
          }
          return {
            select: () => ({
              single: async () => ({ data: { id: 'id-1' }, error: null }),
            }),
          };
        },
        update: (payload: Record<string, unknown>) => {
          if (table === 'deals') mocks.dealUpdatePayload = payload;
          return {
            eq: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        },
        maybeSingle: async () => {
          if (table === 'deals') return { data: mocks.dealRow, error: null };
          if (table === 'contacts') return { data: { id: CONTACT_ID }, error: null };
          if (table === 'pipelines') return { data: { id: PIPE_ID }, error: null };
          if (table === 'whatsapp_config') return { data: { user_id: 'owner-1' }, error: null };
          return { data: null, error: null };
        },
        then: (resolve: (v: { data: unknown[]; error: null }) => void) => {
          if (table === 'pipelines') {
            return resolve({
              data: [{ id: PIPE_ID, name: 'Sales', created_at: '2026-12-01T00:00:00Z' }],
              error: null,
            });
          }
          if (table === 'pipeline_stages') {
            return resolve({
              data: [
                { id: STAGE_1, pipeline_id: PIPE_ID, name: 'New Lead', position: 0, color: '#3b82f6' },
                { id: STAGE_2, pipeline_id: PIPE_ID, name: 'Qualified', position: 1, color: '#eab308' },
              ],
              error: null,
            });
          }
          if (table === 'contacts') {
            return resolve({
              data: [{ id: CONTACT_ID, phone: '+919876543210' }],
              error: null,
            });
          }
          if (table === 'deals') {
            return resolve({
              data: mocks.dealRow ? [mocks.dealRow] : [],
              error: null,
            });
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
    scopes: ['deals:read', 'deals:write'],
  })),
}));

import { GET as listDeals, POST as createDeal } from './route';
import { GET as getDeal, PATCH as patchDeal } from './[id]/route';
import { GET as listPipelines } from '../pipelines/route';

beforeEach(() => {
  mocks.dealUpdatePayload = null;
  mocks.dealInsertPayload = null;
  mocks.noteInsertPayload = null;
});

describe('pipelines & deals v1 routes', () => {
  it('lists pipelines with ordered stages', async () => {
    const res = await listPipelines(new Request('https://x.test/api/v1/pipelines'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].stages.map((s: { name: string }) => s.name)).toEqual([
      'New Lead',
      'Qualified',
    ]);
  });

  it('rejects invalid deal status filter on GET /api/v1/deals', async () => {
    const res = await listDeals(
      new Request('https://x.test/api/v1/deals?status=invalid')
    );
    expect(res.status).toBe(400);
  });

  it('creates a deal using WhatsApp phone and stage_name', async () => {
    const res = await createDeal(
      new Request('https://x.test/api/v1/deals', {
        method: 'POST',
        body: JSON.stringify({
          phone: '+919876543210',
          title: 'Pro Subscription',
          stage_name: 'Qualified',
          value: 2500,
          currency: 'inr',
          expected_close_date: '2026-12-25',
        }),
      })
    );
    expect(res.status).toBe(201);
    expect(mocks.dealInsertPayload).toMatchObject({
      account_id: 'acc-1',
      contact_id: CONTACT_ID,
      pipeline_id: PIPE_ID,
      stage_id: STAGE_2,
      title: 'Pro Subscription',
      value: 2500,
      currency: 'INR',
      expected_close_date: '2026-12-25',
    });
  });

  it('returns 404 for malformed deal id', async () => {
    const res = await getDeal(new Request('https://x.test/api/v1/deals/bad'), {
      params: Promise.resolve({ id: 'bad' }),
    });
    expect(res.status).toBe(404);
  });

  it('updates deal stage, status, follow-up date, append_note, and logs followup_note', async () => {
    const res = await patchDeal(
      new Request(`https://x.test/api/v1/deals/${DEAL_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({
          stage_name: 'Qualified',
          status: 'won',
          expected_close_date: '2026-12-28',
          append_note: 'Confirmed via WhatsApp',
          followup_note: 'Schedule onboarding call',
        }),
      }),
      { params: Promise.resolve({ id: DEAL_ID }) }
    );
    expect(res.status).toBe(200);
    expect(mocks.dealUpdatePayload).toMatchObject({
      stage_id: STAGE_2,
      status: 'won',
      expected_close_date: '2026-12-28',
    });
    expect(String(mocks.dealUpdatePayload?.notes)).toContain('Initial inquiry');
    expect(String(mocks.dealUpdatePayload?.notes)).toContain(
      'Confirmed via WhatsApp'
    );
    expect(mocks.noteInsertPayload).toMatchObject({
      contact_id: CONTACT_ID,
      note_text: 'Schedule onboarding call',
    });
  });
});
