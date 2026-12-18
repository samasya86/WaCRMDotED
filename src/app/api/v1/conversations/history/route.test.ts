import { beforeEach, describe, expect, it, vi } from 'vitest';

const CONTACT_ID = '33333333-3333-4333-8333-333333333333';
const CONV_ID = '55555555-5555-4555-8555-555555555555';

const mocks = vi.hoisted(() => ({
  orderCalls: [] as Array<{ col: string; ascending: boolean }>,
  contactExists: true,
  convExists: true,
  messages: [] as Record<string, unknown>[],
}));

function makeSupabase() {
  return {
    from(table: string) {
      let maybeSingleMode = false;
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        or: () => builder,
        order: (col: string, opts?: { ascending?: boolean }) => {
          if (table === 'messages') {
            mocks.orderCalls.push({ col, ascending: opts?.ascending ?? true });
          }
          return builder;
        },
        limit: () => builder,
        maybeSingle: () => {
          maybeSingleMode = true;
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
            if (maybeSingleMode) return resolve({ data: c, error: null });
            return resolve({ data: c ? [c] : [], error: null });
          }
          if (table === 'conversations') {
            const conv = mocks.convExists
              ? {
                  id: CONV_ID,
                  contact_id: CONTACT_ID,
                  status: 'open',
                  assigned_agent_id: null,
                  last_message_text: 'Sure, send pricing',
                  last_message_at: '2026-12-17T09:05:00Z',
                  unread_count: 1,
                  created_at: '2026-12-16T00:00:00Z',
                  updated_at: '2026-12-17T09:05:00Z',
                  contact: null,
                }
              : null;
            return resolve({ data: conv, error: null });
          }
          if (table === 'messages') {
            return resolve({ data: mocks.messages, error: null });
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
    scopes: ['messages:read'],
  })),
}));

import { GET } from './route';

beforeEach(() => {
  mocks.orderCalls = [];
  mocks.contactExists = true;
  mocks.convExists = true;
  mocks.messages = [
    {
      id: 'm1',
      conversation_id: CONV_ID,
      sender_type: 'customer',
      content_type: 'text',
      content_text: 'Hi',
      media_url: null,
      template_name: null,
      message_id: 'wamid.1',
      status: 'read',
      reply_to_message_id: null,
      interactive_reply_id: null,
      created_at: '2026-12-17T09:00:00Z',
    },
    {
      id: 'm2',
      conversation_id: CONV_ID,
      sender_type: 'agent',
      content_type: 'text',
      content_text: 'Hello! How can I help?',
      media_url: null,
      template_name: null,
      message_id: 'wamid.2',
      status: 'delivered',
      reply_to_message_id: null,
      interactive_reply_id: null,
      created_at: '2026-12-17T09:02:00Z',
    },
  ];
});

describe('GET /api/v1/conversations/history', () => {
  it('returns 400 if phone, contact_id, and conversation_id are all missing', async () => {
    const res = await GET(
      new Request('https://x.test/api/v1/conversations/history')
    );
    expect(res.status).toBe(400);
  });

  it('returns 400 for an invalid order parameter', async () => {
    const res = await GET(
      new Request(
        'https://x.test/api/v1/conversations/history?phone=919876543210&order=random'
      )
    );
    expect(res.status).toBe(400);
  });

  it('fetches conversation history chronologically (ascending) by WhatsApp phone number', async () => {
    const res = await GET(
      new Request(
        'https://x.test/api/v1/conversations/history?phone=%2B919876543210'
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.contact.id).toBe(CONTACT_ID);
    expect(body.data.conversation.id).toBe(CONV_ID);
    expect(body.data.messages).toHaveLength(2);
    expect(body.data.messages[0].direction).toBe('inbound');
    expect(body.data.messages[1].direction).toBe('outbound');
    expect(body.meta).toEqual({ next_cursor: null, order: 'asc' });
    expect(mocks.orderCalls).toContainEqual({ col: 'created_at', ascending: true });
  });

  it('returns empty messages and null conversation when contact has no conversation yet', async () => {
    mocks.convExists = false;
    const res = await GET(
      new Request(
        'https://x.test/api/v1/conversations/history?phone=919876543210'
      )
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.contact.id).toBe(CONTACT_ID);
    expect(body.data.conversation).toBeNull();
    expect(body.data.messages).toEqual([]);
  });
});
