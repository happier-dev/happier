import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { DeploymentIdentifierV1Schema } from './deploymentIdentifiersV1.js';
import { asProtocolZod, type ProtocolZodSchema } from '../plugins/actions/internalProtocolZodAdapter.js';
import {
  HostedAnalyticsFunnelReadInputV1Schema,
  HostedAnalyticsOverviewInputV1Schema,
  HostedAnalyticsOverviewResultV1Schema,
  TELEMETRY_ANALYTICS_SCHEMAS_V1 as analytics,
} from './telemetryAnalyticsV1.js';

export const HOSTED_ANALYTICS_QUERY_PATH_V1 = '/v1/hosted/analytics/query';
export const HOSTED_ANALYTICS_WATCH_EVENT_V1 = 'hosted-analytics-watch';
export const HOSTED_ANALYTICS_CHANGED_EVENT_V1 = 'hosted-analytics-changed';
const sourceAddress = { serverId: DeploymentIdentifierV1Schema, environmentId: DeploymentIdentifierV1Schema };
export const HostedAnalyticsSourceAddressV1Schema = lazyZodSchema(() => z.strictObject(sourceAddress));
export type HostedAnalyticsSourceAddressV1 = z.infer<typeof HostedAnalyticsSourceAddressV1Schema>;
export const HostedAnalyticsWatchV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  subscriptionId: z.uuid(),
  ...sourceAddress,
  active: z.boolean(),
}));
export const HostedAnalyticsWatchResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ok: z.literal(true) }),
  z.strictObject({ ok: z.literal(false), code: z.string() }),
]));
export type HostedAnalyticsWatchResultV1 = z.infer<typeof HostedAnalyticsWatchResultV1Schema>;
export const HostedAnalyticsChangedV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1),
  subscriptionId: z.uuid(),
}));

// These are the reads offered by the Environment's Product Analytics tab.
// Export and deletion have their own Action grammar and approval policies.
function asQuerySchemas<TInput, TOutput, TResultInput, TResultOutput>(schema: Readonly<{
  input: Parameters<typeof asProtocolZod<TInput, TOutput>>[0];
  result: Parameters<typeof asProtocolZod<TResultInput, TResultOutput>>[0];
}>): Readonly<{
  input: ProtocolZodSchema<TOutput, TInput>;
  result: ProtocolZodSchema<TResultOutput, TResultInput>;
}> {
  return { input: asProtocolZod(schema.input), result: asProtocolZod(schema.result) };
}
const querySchemas = {
  names: asQuerySchemas(analytics.names),
  properties: asQuerySchemas(analytics.properties),
  trend: asQuerySchemas(analytics.trend),
  botTraffic: asQuerySchemas({ input: analytics.botTraffic.hostedInput, result: analytics.botTraffic.result }),
  webVitals: asQuerySchemas({ input: analytics.webVitals.hostedInput, result: analytics.webVitals.result }),
  referralChannels: asQuerySchemas({ input: analytics.referralChannels.hostedInput, result: analytics.referralChannels.result }),
  breakdown: asQuerySchemas(analytics.breakdown),
  retention: asQuerySchemas(analytics.retention),
  live: asQuerySchemas(analytics.live),
  funnel: asQuerySchemas({ input: HostedAnalyticsFunnelReadInputV1Schema, result: analytics.funnelRead.hostedResult }),
  goalRate: asQuerySchemas(analytics.goalRate),
  versionComparison: asQuerySchemas({ input: analytics.versionComparison.hostedInput, result: analytics.versionComparison.result }),
  overview: asQuerySchemas({ input: HostedAnalyticsOverviewInputV1Schema, result: HostedAnalyticsOverviewResultV1Schema }),
} as const;
export type HostedAnalyticsQueryOperationV1 = keyof typeof querySchemas;

const queryClause = <const K extends HostedAnalyticsQueryOperationV1>(operation: K) =>
  z.strictObject({ operation: z.literal(operation), input: querySchemas[operation].input, admissionOnly: z.optional(z.literal(true)) });

export const HostedAnalyticsQueryInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('operation', [
  queryClause('names'), queryClause('properties'), queryClause('trend'), queryClause('breakdown'),
  queryClause('retention'), queryClause('live'), queryClause('funnel'), queryClause('overview'),
  queryClause('botTraffic'), queryClause('webVitals'), queryClause('referralChannels'), queryClause('versionComparison'), queryClause('goalRate'),
]));
export type HostedAnalyticsQueryInputV1 = z.infer<typeof HostedAnalyticsQueryInputV1Schema>;

export const HostedAnalyticsQueryResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  result: z.union([...Object.values(querySchemas).map(query => query.result), z.strictObject({ admitted: z.literal(true) })]),
}));

export const HostedAnalyticsExportInputV1Schema = lazyZodSchema(() => z.strictObject({
  operation: z.literal('export'),
  input: asProtocolZod(analytics.export.input),
}));
export const HostedAnalyticsExportResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  result: asProtocolZod(analytics.export.result),
}));
export const HostedAnalyticsDeleteActorInputV1Schema = lazyZodSchema(() => z.strictObject({
  operation: z.literal('deleteActor'),
  input: asProtocolZod(analytics.deleteActor.input),
}));
export const HostedAnalyticsDeleteActorResultV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  result: asProtocolZod(analytics.deleteActor.result),
}));

export const HostedAnalyticsQueryFailureV1Schema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(false),
  code: z.enum([
    'invalid_analytics_query', 'hosted_analytics_not_configured', 'hosted_analytics_not_included',
    'plan_config_unavailable', 'account_not_found', 'team_not_found', 'hosted_analytics_events_limit',
    'analytics_store_unavailable', 'deployment_access_denied', 'deployment_unavailable',
    'deployment_content_unavailable', 'deployment_conflict', 'funnel_not_found',
  ]),
}));
