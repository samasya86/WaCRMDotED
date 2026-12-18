import { beforeEach, describe, expect, it, vi } from 'vitest';

const CONTACT_ID = '11111111-1111-4111-8111-111111111111';

const mocks = vi.hoisted(() => ({
  contactExists: true,
  notes: [] as Record<string, unknown>[],
  inserted: null as Record<string, unknown> | null,
}));

function makeSupabase() {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        or: () => builder,
        order: () => builder,
        limit: () => builder,
        insert: (payload: Record<string, unknown>) => {
          mocks.inserted = payload;
          return {
            select: () => ({
              single: async () => ({
                data: {
                  id: 'note-1',
                  contact_id: payload.contact_id,
                  note_text: payload.note_text,
                  created_at: '2026-12-17T10:00:00Z',
                },
                error: null,
              }),
            }),
          };
        },
        maybeSingle: async () => {
          if (table === 'contacts') {
            return {
              data: mocks.contactExists ? { id: CONTACT_ID } : null,
              error: null,
            };
          }
          if (table === 'whatsapp_config') {
            return { data: { user_id: 'owner-1' }, error: null };
          }
          return { data: null, error: null };
        },
        then: (resolve: (v: { data: unknown[]; error: null }) => void) =>
          resolve({ data: mocks.notes, error: null }),
      };
      return builder;
    },
  };
}

vi.mock('@/lib/auth/api-context', () => ({
  requireApiKey: vi.fn(async () => ({
    supabase: makeSupabase(),
    accountId: 'acc-1',
    scopes: ['contacts:read', 'contacts:write'],
  })),
}));

import { GET, POST } from './route';

beforeEach(() => {
  mocks.contactExists = true;
  mocks.inserted = null;
  mocks.notes = [
    {
      id: 'note-1',
      contact_id: CONTACT_ID,
      note_text: 'Sent brochure on WhatsApp',
      created_at: '2026-12-17T09:00:00Z',
    },
  ];
});

describe('/api/v1/contacts/{id}/notes', () => {
  it('returns 404 for non-UUID contact id', async () => {
    const res = await GET(new Request('https://x.test/api/v1/contacts/bad/notes'), {
      params: Promise.resolve({ id: 'bad' }),
    });
    expect(res.status).toBe(404);
  });

  it('lists notes for a valid contact', async () => {
    const res = await GET(
      new Request(`https://x.test/api/v1/contacts/${CONTACT_ID}/notes`),
      { params: Promise.resolve({ id: CONTACT_ID }) }
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toHaveLength(1);
    expect(body.data[0].note_text).toBe('Sent brochure on WhatsApp');
  });

  it('rejects an empty follow-up note with 400', async () => {
    const res = await POST(
      new Request(`https://x.test/api/v1/contacts/${CONTACT_ID}/notes`, {
        method: 'POST',
        body: JSON.stringify({ note_text: '   ' }),
      }),
      { params: Promise.resolve({ id: CONTACT_ID }) }
    );
    expect(res.status).toBe(400);
  });

  it('creates a follow-up note and returns 201', async () => {
    const res = await POST(
      new Request(`https://x.test/api/v1/contacts/${CONTACT_ID}/notes`, {
        method: 'POST',
        body: JSON.stringify({ note_text: 'Follow up Friday 3pm' }),
      }),
      { params: Promise.resolve({ id: CONTACT_ID }) }
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.data.note_text).toBe('Follow up Friday 3pm');
    expect(mocks.inserted).toMatchObject({
      contact_id: CONTACT_ID,
      account_id: 'acc-1',
      user_id: 'owner-1',
    });
  });
});
