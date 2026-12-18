// ============================================================
// Shared lead/deal & pipeline logic for the public API (v1).
//
// Keeps `/api/v1/pipelines`, `/api/v1/deals`, `/api/v1/deals/{id}`,
// `/api/v1/leads/followup`, and `/api/v1/contacts/lookup` on one
// serializer, one pipeline/stage resolver, and one validation layer.
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js';
import type { DealStatus } from '@/types';
import { isUuid } from '@/lib/api/v1/pagination';

export const ALLOWED_DEAL_STATUSES: readonly DealStatus[] = [
  'open',
  'won',
  'lost',
];

export const DEAL_SELECT =
  '*, stage:pipeline_stages(id, pipeline_id, name, position, color), pipeline:pipelines(id, name), contact:contacts(id, phone, name, email, company)';

export interface ApiPipelineStage {
  id: string;
  pipeline_id: string;
  name: string;
  position: number;
  color: string;
}

export interface ApiPipeline {
  id: string;
  name: string;
  created_at: string;
  stages: ApiPipelineStage[];
}

export interface ApiDeal {
  id: string;
  title: string;
  value: number;
  currency: string;
  status: DealStatus;
  pipeline_id: string;
  pipeline_name: string | null;
  stage_id: string;
  stage_name: string | null;
  stage_color: string | null;
  contact_id: string | null;
  conversation_id: string | null;
  assigned_to: string | null;
  notes: string | null;
  expected_close_date: string | null;
  closed_at: string | null;
  created_at: string;
  updated_at: string | null;
  contact: {
    id: string;
    phone: string;
    name: string | null;
    email: string | null;
    company: string | null;
  } | null;
}

export class DealError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'DealError';
    this.code = code;
    this.status = status;
  }
}

export function isValidDealStatus(value: unknown): value is DealStatus {
  return (
    typeof value === 'string' &&
    (ALLOWED_DEAL_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Validate a `YYYY-MM-DD` date string (matching PostgreSQL `DATE`
 * columns such as `deals.expected_close_date`).
 */
export function isValidDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function serializeDeal(row: Record<string, unknown>): ApiDeal {
  const stage = row.stage as
    | { id: string; name: string; color: string }
    | null
    | undefined;
  const pipeline = row.pipeline as { id: string; name: string } | null | undefined;
  const contact = row.contact as
    | {
        id: string;
        phone: string;
        name: string | null;
        email: string | null;
        company: string | null;
      }
    | null
    | undefined;

  return {
    id: row.id as string,
    title: row.title as string,
    value: Number(row.value ?? 0),
    currency: (row.currency as string | null) ?? 'USD',
    status: ((row.status as DealStatus | null) ?? 'open') as DealStatus,
    pipeline_id: row.pipeline_id as string,
    pipeline_name: pipeline?.name ?? null,
    stage_id: row.stage_id as string,
    stage_name: stage?.name ?? null,
    stage_color: stage?.color ?? null,
    contact_id: (row.contact_id as string | null) ?? null,
    conversation_id: (row.conversation_id as string | null) ?? null,
    assigned_to: (row.assigned_to as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    expected_close_date: (row.expected_close_date as string | null) ?? null,
    closed_at: (row.closed_at as string | null) ?? null,
    created_at: row.created_at as string,
    updated_at: (row.updated_at as string | null) ?? null,
    contact: contact
      ? {
          id: contact.id,
          phone: contact.phone,
          name: contact.name ?? null,
          email: contact.email ?? null,
          company: contact.company ?? null,
        }
      : null,
  };
}

export async function getDealById(
  db: SupabaseClient,
  accountId: string,
  dealId: string
): Promise<ApiDeal | null> {
  if (!isUuid(dealId)) return null;
  const { data, error } = await db
    .from('deals')
    .select(DEAL_SELECT)
    .eq('id', dealId)
    .eq('account_id', accountId)
    .maybeSingle();
  if (error || !data) return null;
  return serializeDeal(data as Record<string, unknown>);
}

export interface StageResolutionInput {
  pipelineId?: string;
  stageId?: string;
  stageName?: string;
  /** When true (e.g. creating a deal), default to the first stage if none specified. */
  defaultToFirstStage?: boolean;
}

export interface ResolvedPipelineAndStage {
  pipelineId: string;
  stageId: string | null;
}

/**
 * Resolve an account-scoped pipeline and optional/default stage from any
 * combination of `pipelineId`, `stageId`, and `stageName` (case-insensitive).
 */
export async function resolvePipelineAndStage(
  db: SupabaseClient,
  accountId: string,
  input: StageResolutionInput
): Promise<ResolvedPipelineAndStage> {
  const { pipelineId, stageId, stageName, defaultToFirstStage = false } = input;

  if (pipelineId && !isUuid(pipelineId)) {
    throw new DealError('bad_request', "'pipeline_id' must be a UUID", 400);
  }
  if (stageId && !isUuid(stageId)) {
    throw new DealError('bad_request', "'stage_id' must be a UUID", 400);
  }

  let resolvedPipelineId = pipelineId;

  // If caller passed stage_id without pipeline_id, derive the pipeline from
  // the stage and verify the pipeline belongs to this account.
  if (!resolvedPipelineId && stageId) {
    const { data: stageRow, error: stageErr } = await db
      .from('pipeline_stages')
      .select('id, pipeline_id, pipelines!inner(id, account_id)')
      .eq('id', stageId)
      .eq('pipelines.account_id', accountId)
      .maybeSingle();
    if (stageErr) {
      throw new DealError('internal', 'Failed to resolve stage', 500);
    }
    if (!stageRow) {
      throw new DealError('not_found', 'Pipeline stage not found', 404);
    }
    resolvedPipelineId = stageRow.pipeline_id as string;
  }

  if (resolvedPipelineId) {
    const { data: pipeline, error: pipeErr } = await db
      .from('pipelines')
      .select('id')
      .eq('id', resolvedPipelineId)
      .eq('account_id', accountId)
      .maybeSingle();
    if (pipeErr) {
      throw new DealError('internal', 'Failed to verify pipeline', 500);
    }
    if (!pipeline) {
      throw new DealError('not_found', 'Pipeline not found', 404);
    }
  } else {
    const { data: firstPipeline, error: listErr } = await db
      .from('pipelines')
      .select('id')
      .eq('account_id', accountId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();
    if (listErr) {
      throw new DealError('internal', 'Failed to load pipelines', 500);
    }
    if (!firstPipeline) {
      throw new DealError(
        'bad_request',
        'No pipeline exists for this account yet. Create one in Pipelines first.',
        400
      );
    }
    resolvedPipelineId = firstPipeline.id as string;
  }

  if (!stageId && !stageName && !defaultToFirstStage) {
    return { pipelineId: resolvedPipelineId, stageId: null };
  }

  const { data: stages, error: stagesErr } = await db
    .from('pipeline_stages')
    .select('id, name, position')
    .eq('pipeline_id', resolvedPipelineId)
    .order('position', { ascending: true });

  if (stagesErr) {
    throw new DealError('internal', 'Failed to load pipeline stages', 500);
  }
  const stageList = (stages ?? []) as Array<{
    id: string;
    name: string;
    position: number;
  }>;
  if (stageList.length === 0) {
    throw new DealError(
      'bad_request',
      'Selected pipeline has no stages configured',
      400
    );
  }

  if (stageId) {
    const matched = stageList.find((s) => s.id === stageId);
    if (!matched) {
      throw new DealError(
        'bad_request',
        'Specified stage_id does not belong to the target pipeline',
        400
      );
    }
    return { pipelineId: resolvedPipelineId, stageId: matched.id };
  }

  if (stageName) {
    const needle = stageName.trim().toLowerCase();
    const matched = stageList.find(
      (s) => s.name.trim().toLowerCase() === needle
    );
    if (!matched) {
      const available = stageList.map((s) => s.name).join(', ');
      throw new DealError(
        'bad_request',
        `Stage '${stageName}' not found in pipeline. Available stages: ${available}`,
        400
      );
    }
    return { pipelineId: resolvedPipelineId, stageId: matched.id };
  }

  return { pipelineId: resolvedPipelineId, stageId: stageList[0].id };
}
