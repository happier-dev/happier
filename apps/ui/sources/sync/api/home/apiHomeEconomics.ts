import {
  HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1,
  HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1, type HomeGovernanceActionIdV1,
} from '@happier-dev/protocol/home/governance';

import {
  HomeEconomicsCsvV1AnswerSchema,
  HomeEconomicsPeriodV1AnswerSchema,
  HomeEconomicsOverviewV1AnswerSchema,
  HomeEconomicsAnalysisV1AnswerSchema,
  type HomeEconomicsAnalysisInputV1,
  type HomeEconomicsAnalysisV1,
  type HomeEconomicsOverviewInputV1,
  type HomeEconomicsOverviewV1,
  type HomeEconomicsCsvInputV1,
  type HomeEconomicsCsvV1,
  type HomeEconomicsPeriodInputV1,
  type HomeEconomicsPeriodV1,
} from '@happier-dev/protocol/home/economics';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { queryHomeGovernanceAction } from '@/sync/ops/home/homeGovernanceActionExecution';

/**
 * One period's revenue, cost and fixed costs on this Home, as the server answered it. `forbidden`: the Home refused
 * this Account (owners only); `unavailable`: the Home sells no plans; `failed`: it could not be read now.
 */
export type HomeEconomicsReadResult<T> =
  | Readonly<{ kind: 'ready'; period: T }>
  | Readonly<{ kind: 'forbidden' }>
  | Readonly<{ kind: 'unavailable' }>
  | Readonly<{ kind: 'failed' }>;

type EconomicsRequest<Input> = Readonly<{
    scope: ServerAccountScope;
    period: Input;
    signal?: AbortSignal;
}>;

export type HomeEconomicsOverviewRead = HomeEconomicsReadResult<HomeEconomicsOverviewV1>;

export async function fetchHomeEconomicsOverview(params: EconomicsRequest<HomeEconomicsOverviewInputV1>): Promise<HomeEconomicsOverviewRead> {
  return await fetchEconomics(params, HOME_ECONOMICS_OVERVIEW_READ_ACTION_ID_V1, HomeEconomicsOverviewV1AnswerSchema);
}

export async function fetchHomeEconomicsPeriod(params: EconomicsRequest<HomeEconomicsPeriodInputV1>): Promise<HomeEconomicsReadResult<HomeEconomicsPeriodV1>> {
  return await fetchEconomics(params, HOME_ECONOMICS_PERIOD_READ_ACTION_ID_V1, HomeEconomicsPeriodV1AnswerSchema);
}

export async function fetchHomeEconomicsAnalysis(params: EconomicsRequest<HomeEconomicsAnalysisInputV1>): Promise<HomeEconomicsReadResult<HomeEconomicsAnalysisV1>> {
  return await fetchEconomics(params, HOME_ECONOMICS_ANALYSIS_READ_ACTION_ID_V1, HomeEconomicsAnalysisV1AnswerSchema);
}

export async function fetchHomeEconomicsCsv(params: EconomicsRequest<HomeEconomicsCsvInputV1>): Promise<HomeEconomicsReadResult<HomeEconomicsCsvV1>> {
  return await fetchEconomics(params, HOME_ECONOMICS_CSV_EXPORT_ACTION_ID_V1, HomeEconomicsCsvV1AnswerSchema);
}

/** Use the exact Home and Account the console was opened for. */
async function fetchEconomics<Input, Result>(
  params: EconomicsRequest<Input>, actionId: HomeGovernanceActionIdV1,
  schema: { safeParse(value: unknown): { success: true; data: Result } | { success: false } },
): Promise<HomeEconomicsReadResult<Result>> {
  const outcome = await queryHomeGovernanceAction({
    scope: params.scope, actionId, input: params.period, parse: value => schema.safeParse(value),
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (outcome.kind === 'succeeded') return { kind: 'ready', period: outcome.value };
  // These owner-only reads use 404 when the Home does not offer Economics.
  if (outcome.failure.httpStatus === 404 || outcome.failure.kind === 'unsupported') return { kind: 'unavailable' };
  if (outcome.failure.kind === 'forbidden') return { kind: 'forbidden' };
  return { kind: 'failed' };
}
