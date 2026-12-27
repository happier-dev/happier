import { UsageModelPriceOverridesV1Schema as canonicalUsageModelPriceOverridesV1Schema } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { UsageModelPriceReadResultSchema as canonicalUsageModelPriceReadResultSchema } from '@happier-dev/protocol/usage/usageModelPriceDelivery';
import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { UsageCoachFindingProtocolSchema as canonicalUsageCoachFindingProtocolSchema } from '@happier-dev/protocol/usage/coach/coachFinding';
import type { UsageCoachFinding } from './actions/dtos/pluginActionDtoSupport.generated.js';
import type { ProtocolComposableSchema } from './protocol/protocolFacade.js';

export const UsageModelPriceOverridesV1Schema: ProtocolComposableSchema<
    unknown,
    ReturnType<typeof canonicalUsageModelPriceOverridesV1Schema.parse>
> = projectZodProtocolSchema(canonicalUsageModelPriceOverridesV1Schema);
export const UsageModelPriceReadResultSchema: ProtocolComposableSchema<
    unknown,
    ReturnType<typeof canonicalUsageModelPriceReadResultSchema.parse>
> = projectZodProtocolSchema(canonicalUsageModelPriceReadResultSchema);

export { SessionContextUsageSnapshotV1Schema } from '@happier-dev/protocol/usage/contextUsage';
/** Typed with the published finding, so an author's emitted declarations can name it. */
export const UsageCoachFindingProtocolSchema: ProtocolComposableSchema<UsageCoachFinding> = canonicalUsageCoachFindingProtocolSchema;
export type { UsagePromptCache } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
export { UsageObservationContextSchema, UsageObservationCostSchema, UsageObservationScopeSchema, UsageObservationTokensSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
/** Pure reducers shared by private/public and external chart producers; no Session access. */
export { summarizeUsageRunLengthObservations } from '@happier-dev/protocol/usage/usageWorkIntervals';
export type { UsageRunLengthObservation, UsageRunLengthObservationSummary, UsageRunLengthSummary } from '@happier-dev/protocol/usage/usageWorkIntervals';
export { resolveUsageBucketBounds, resolveUsageCalendarInstant } from '@happier-dev/protocol/usage/usageCalendar';
export { formatUsageCost, formatUsageDurationCompact } from '@happier-dev/protocol/usage/usageFormatting';
export { bigQueryBytesForUsdLimit, bigQueryBytesToUsd, readBigQueryOnDemandUsdPerTiB } from '@happier-dev/protocol/usage/usageBigQueryOnDemandPricing';
export type { PublicProfileSnapshotV1, PublicUsageFactsV1 } from '@happier-dev/protocol/account/publicProfile';
export { PUBLIC_PROFILE_FACT_FIELDS_V1 } from '@happier-dev/protocol/account/projectPublicProfile';
export type { PublicProfileReadResultV1, PublicProfileViewV1 } from '@happier-dev/protocol/account/publicProfilePublication';
export type { BuiltinUsagePublicPresentationV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
export type {
    SessionContextUsageSnapshotV1,
    UsageObservationContext,
    UsageObservationCost,
    UsageObservationScope,
    UsageObservationTokens,
} from '@happier-dev/protocol/runtime';

import type {
    RuntimeOutboundTranscriptUsageObservationV1,
} from '@happier-dev/agents';

export type UsageObservationEffectV1 = Readonly<{
    type: 'usageObservation';
    observation: RuntimeOutboundTranscriptUsageObservationV1;
    backendMode?: string | null;
    externalKey?: string | null;
}>;

export function buildUsageObservationEffect(params: Readonly<{
    observation: RuntimeOutboundTranscriptUsageObservationV1;
    backendMode?: string | null;
    externalKey?: string | null;
}>): UsageObservationEffectV1 {
    return {
        type: 'usageObservation',
        observation: params.observation,
        ...(params.backendMode !== undefined ? { backendMode: params.backendMode } : {}),
        ...(params.externalKey !== undefined ? { externalKey: params.externalKey } : {}),
    };
}

export type { UsageModelPriceCatalog, UsageModelPriceOverridesV1 } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
export { projectUsagePageCost } from '@happier-dev/protocol/usage/usageCostFacts';

export { APP_CALLS_SPEND_EVIDENCE_LABEL, projectAppCallsUsageV1, projectAppCallsUsageSourcesV1, projectAppCallsCostMetricSeriesV1 } from './appCallsUsage.js';
export type { AppCallsUsageV1, AppCallsUsagePartV1, AppCallsUsageWindowV1, AppCallsUsageCoverageV1, AppCallsCostMetricIntervalV1 } from './appCallsUsage.js';

export { readUsageAppCallsEnvironmentIds, usageAppCallsSourceId } from './appCallsUsage.js';
export { appCallsPricingModelIds, listUsageAppEnvironments, readAppCallsOperandsV1, readAppCallsPricingV1, readUsageAppCallsAccounting } from './appCallsUsageRead.js';
export type { UsageAppCallsExecute, UsageAppEnvironment } from './appCallsUsageRead.js';
