import { beforeEach, describe, expect, it, vi } from 'vitest';

const CONV_ID = '55555555-5555-4555-8555-555555555555';
const AGENT_USER_ID = '66666666-6666-4666-8666-666666666666';

const mocks = vi.hoisted(() => ({
  convExists: true,
  memberExists: true,
  updatePayload: null as Record<string, unknown> | null,
  messagesOrderCalls: [] as Array<{ col: string; ascending: boolean }>,
}));

function makeSupabase() {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        or: () => builder,
        order: (col: string, opts?: { ascending?: boolean }) => {
          if (table === 'messages') {
            mocks.messagesOrderCalls.push({
              col,
              ascending: opts?.ascending ?? true,
            });
          }
          return builder;
        },
        limit: () => builder,
        maybeSingle: async () => {
          if (table === 'conversations') {
            return {
              data: mocks.convExists ? { id: CONV_ID } : null,
              error: null,
            };
          }
          if (table === 'profiles') {
            return {
              data: mocks.memberExists ? { user_id: AGENT_USER_ID } : null,
              error: null,
            };
          }
          return { data: null, error: null };
        },
        update: (payload: Record<string, unknown>) => {
          mocks.updatePayload = payload;
          return {
            eq: () => ({
              eq: () => ({
                select: () => ({
                  single: async () => ({
                    data: {
                      id: CONV_ID,
                      contact_id: '33333333-3333-4333-8333-333333333333',
                      status: payload.status ?? 'pending',
                      assigned_agent_id: payload.assigned_agent_id ?? null,
                      last_message_text: 'Hello',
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
        },
        then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
          resolve({ data: [], error: null }),
      };
      return builder;
    },
  };
}

vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: vi.fn(async () => ({
    supabase: makeSupabase(),
    accountId: 'acc-1',
    scopes: ['conversations:read', 'conversations:write', 'messages:read'],
  })),
}));

import { PATCH } from './route';
import { GET as listMessages } from './messages/route';

beforeEach(() => {
  mocks.convExists = true;
  mocks.memberExists = true;
  mocks.updatePayload = null;
  mocks.messagesOrderCalls = [];
});

describe('PATCH /api/v1/conversations/{id}', () => {
  it('rejects invalid conversation status with 400', async () => {
    const res = await PATCH(
      new Request(`https://x.test/api/v1/conversations/${CONV_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: 'archived' }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) }
    );
    expect(res.status).toBe(400);
  });

  it('rejects assigned_agent_id not in account with 400', async () => {
    mocks.memberExists = false;
    const res = await PATCH(
      new Request(`https://x.test/api/v1/conversations/${CONV_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({ assigned_agent_id: AGENT_USER_ID }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) }
    );
    expect(res.status).toBe(400);
  });

  it('updates status, assigned_agent_id, and ai_autoreply_disabled', async () => {
    const res = await PATCH(
      new Request(`https://x.test/api/v1/conversations/${CONV_ID}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: 'pending',
          assigned_agent_id: AGENT_USER_ID,
          ai_autoreply_disabled: true,
        }),
      }),
      { params: Promise.resolve({ id: CONV_ID }) }
    );
    expect(res.status).toBe(200);
    expect(mocks.updatePayload).toMatchObject({
      status: 'pending',
      assigned_agent_id: AGENT_USER_ID,
      ai_autoreply_disabled: true,
    });
  });
});

describe('GET /api/v1/conversations/{id}/messages ordering', () => {
  it('supports ?order=asc for chronological message history', async () => {
    const res = await listMessages(
      new Request(
        `https://x.test/api/v1/conversations/${CONV_ID}/messages?order=asc`
      ),
      { params: Promise.resolve({ id: CONV_ID }) }
    );
    expect(res.status).toBe(200);
    expect(mocks.messagesOrderCalls).toContainEqual({
      col: 'created_at',
      ascending: true,
    });
  });

  it('rejects invalid ?order values with 400', async () => {
    const res = await listMessages(
      new Request(
        `https://x.test/api/v1/conversations/${CONV_ID}/messages?order=bogus`
      ),
      { params: Promise.resolve({ id: CONV_ID }) }
    );
    expect(res.status).toBe(400);
  });
});
