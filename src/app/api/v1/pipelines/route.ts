// ============================================================
// GET /api/v1/pipelines — list pipelines and ordered stages
// (scope: deals:read). Useful for discovering stage IDs/names
// before creating or updating deals from n8n.
// ============================================================

import { requireApiKey } from '@/lib/auth/api-context';
import { okList, fail, toApiErrorResponse } from '@/lib/api/v1/respond';
import type { ApiPipeline, ApiPipelineStage } from '@/lib/api/v1/deals';

export async function GET(request: Request) {
  try {
    const ctx = await requireApiKey(request, 'deals:read');

    const { data: pipelines, error: pipeErr } = await ctx.supabase
      .from('pipelines')
      .select('id, name, created_at')
      .eq('account_id', ctx.accountId)
      .order('created_at', { ascending: true });

    if (pipeErr) {
      console.error('[api/v1/pipelines] list error:', pipeErr);
      return fail('internal', 'Failed to list pipelines', 500);
    }

    const pipelineRows = (pipelines ?? []) as Array<{
      id: string;
      name: string;
      created_at: string;
    }>;

    if (pipelineRows.length === 0) {
      return okList<ApiPipeline>([], null);
    }

    const { data: stages, error: stageErr } = await ctx.supabase
      .from('pipeline_stages')
      .select('id, pipeline_id, name, position, color')
      .in(
        'pipeline_id',
        pipelineRows.map((p) => p.id)
      )
      .order('position', { ascending: true });

    if (stageErr) {
      console.error('[api/v1/pipelines] stages error:', stageErr);
      return fail('internal', 'Failed to load pipeline stages', 500);
    }

    const stagesByPipeline = new Map<string, ApiPipelineStage[]>();
    for (const s of (stages ?? []) as ApiPipelineStage[]) {
      const list = stagesByPipeline.get(s.pipeline_id) ?? [];
      list.push({
        id: s.id,
        pipeline_id: s.pipeline_id,
        name: s.name,
        position: s.position,
        color: s.color,
      });
      stagesByPipeline.set(s.pipeline_id, list);
    }

    const result: ApiPipeline[] = pipelineRows.map((p) => ({
      id: p.id,
      name: p.name,
      created_at: p.created_at,
      stages: stagesByPipeline.get(p.id) ?? [],
    }));

    return okList(result, null);
  } catch (err) {
    return toApiErrorResponse(err);
  }
}
