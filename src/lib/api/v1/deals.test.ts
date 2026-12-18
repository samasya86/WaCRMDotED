import { describe, expect, it } from 'vitest';
import {
  isValidDateOnly,
  isValidDealStatus,
  resolvePipelineAndStage,
  serializeDeal,
} from './deals';

describe('isValidDealStatus', () => {
  it('accepts open, won, and lost', () => {
    expect(isValidDealStatus('open')).toBe(true);
    expect(isValidDealStatus('won')).toBe(true);
    expect(isValidDealStatus('lost')).toBe(true);
  });

  it('rejects unknown values', () => {
    expect(isValidDealStatus('active')).toBe(false);
    expect(isValidDealStatus('closed')).toBe(false);
    expect(isValidDealStatus(null)).toBe(false);
  });
});

describe('isValidDateOnly', () => {
  it('accepts valid calendar YYYY-MM-DD strings', () => {
    expect(isValidDateOnly('2026-12-20')).toBe(true);
    expect(isValidDateOnly('2024-02-29')).toBe(true);
  });

  it('rejects malformed or impossible dates', () => {
    expect(isValidDateOnly('2026-02-30')).toBe(false);
    expect(isValidDateOnly('20-12-2026')).toBe(false);
    expect(isValidDateOnly('2026-12-20T00:00:00Z')).toBe(false);
  });
});

describe('serializeDeal', () => {
  it('projects public fields and strips internal account/user ids', () => {
    const out = serializeDeal({
      id: 'deal-1',
      account_id: 'secret-acc',
      user_id: 'secret-user',
      title: 'Enterprise Plan',
      value: '1500.50',
      currency: 'INR',
      status: 'open',
      pipeline_id: 'pipe-1',
      pipeline: { id: 'pipe-1', name: 'Sales' },
      stage_id: 'stage-2',
      stage: { id: 'stage-2', name: 'Qualified', color: '#eab308' },
      contact_id: 'contact-1',
      contact: {
        id: 'contact-1',
        phone: '+919876543210',
        name: 'Asha',
        email: null,
        company: 'Acme',
      },
      conversation_id: 'conv-1',
      assigned_to: null,
      notes: 'Interested in annual plan',
      expected_close_date: '2026-12-30',
      closed_at: null,
      created_at: '2026-12-17T00:00:00Z',
      updated_at: '2026-12-17T01:00:00Z',
    });

    expect(out).toEqual({
      id: 'deal-1',
      title: 'Enterprise Plan',
      value: 1500.5,
      currency: 'INR',
      status: 'open',
      pipeline_id: 'pipe-1',
      pipeline_name: 'Sales',
      stage_id: 'stage-2',
      stage_name: 'Qualified',
      stage_color: '#eab308',
      contact_id: 'contact-1',
      conversation_id: 'conv-1',
      assigned_to: null,
      notes: 'Interested in annual plan',
      expected_close_date: '2026-12-30',
      closed_at: null,
      created_at: '2026-12-17T00:00:00Z',
      updated_at: '2026-12-17T01:00:00Z',
      contact: {
        id: 'contact-1',
        phone: '+919876543210',
        name: 'Asha',
        email: null,
        company: 'Acme',
      },
    });
    expect(out).not.toHaveProperty('account_id');
    expect(out).not.toHaveProperty('user_id');
  });
});

describe('resolvePipelineAndStage', () => {
  const PIPE_ID = '11111111-1111-4111-8111-111111111111';
  const STAGE_1 = '22222222-2222-4222-8222-222222222221';
  const STAGE_2 = '22222222-2222-4222-8222-222222222222';

  function mockDb() {
    return {
      from(table: string) {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: async () =>
                  table === 'pipelines'
                    ? { data: { id: PIPE_ID }, error: null }
                    : { data: null, error: null },
              }),
              order: () =>
                table === 'pipeline_stages'
                  ? Promise.resolve({
                      data: [
                        { id: STAGE_1, name: 'New Lead', position: 0 },
                        { id: STAGE_2, name: 'Qualified', position: 1 },
                      ],
                      error: null,
                    })
                  : {
                      limit: () => ({
                        maybeSingle: async () => ({
                          data: { id: PIPE_ID },
                          error: null,
                        }),
                      }),
                    },
            }),
          }),
        };
      },
    } as never;
  }

  it('matches stage_name case-insensitively', async () => {
    const res = await resolvePipelineAndStage(mockDb(), 'acc-1', {
      stageName: '  qualified ',
    });
    expect(res).toEqual({ pipelineId: PIPE_ID, stageId: STAGE_2 });
  });

  it('throws 400 listing available stages when stage_name does not exist', async () => {
    await expect(
      resolvePipelineAndStage(mockDb(), 'acc-1', {
        stageName: 'Nonexistent',
      })
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('New Lead, Qualified'),
    });
  });
});
