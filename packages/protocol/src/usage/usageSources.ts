import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { USAGE_SOURCE_ACTION_IDS, USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_GET_ACTION_ID, USAGE_SOURCE_DISMISS_ACTION_ID, USAGE_SOURCE_CONSENT_SET_ACTION_ID, USAGE_SOURCE_STOP_ACTION_ID, USAGE_SOURCE_ROOT_SET_ACTION_ID, USAGE_SOURCE_HISTORY_DELETE_ACTION_ID } from './usageSourcesActionIdsV1.js';
export { USAGE_SOURCE_ACTION_IDS, USAGE_SOURCE_DISCOVER_ACTION_ID, USAGE_SOURCE_DISMISS_ACTION_ID,
  USAGE_SOURCE_GET_ACTION_ID } from './usageSourcesActionIdsV1.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { PluginContributionIdentityV1Schema } from '../plugins/contributionIdentity.js';
import { UsageNativeHistoryDeleteRequestSchema } from './usageAnalyticsContracts.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { ExternalSessionsSourceSchema } from '../sessions/external/sourceCatalog.js';
export type UsageSourceActionId = typeof USAGE_SOURCE_ACTION_IDS[number];
export const UsageSourceActionIdSchema = lazyZodSchema(() => z.enum(USAGE_SOURCE_ACTION_IDS));
const id = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const target = lazyZodSchema(() => z.strictObject({ serverId: id, machineId: id }));
const sourceTarget = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(target, { sourceId: id })));
export const UsageSourceDateRangeV1Schema = lazyZodSchema(() => z.strictObject({
  startMs: z.optional(z.number().check(z.nonnegative())), endMs: z.optional(z.number().check(z.nonnegative())),
}).check(z.refine(range => range.startMs === undefined || range.endMs === undefined || range.startMs <= range.endMs, { message: 'Invalid date range' })));
export type UsageSourceDateRangeV1 = z.infer<typeof UsageSourceDateRangeV1Schema>;

/** The latest explicit import on a root. Counts are distinct Sessions with acknowledged usage. */
export const UsageSourceImportV1Schema = lazyZodSchema(() => {
  const count = z.number().check(z.int(), z.nonnegative());
  const progress = { startedAtMs: count, sessionCount: count, dateRange: z.optional(UsageSourceDateRangeV1Schema) };
  return z.discriminatedUnion('status', [
    z.strictObject({ ...progress, status: z.literal('reading') }),
    z.strictObject({ ...progress, status: z.literal('complete') }),
    z.strictObject({ ...progress, status: z.literal('failed'), errorCode: id }),
  ]);
});
export type UsageSourceImportV1 = z.infer<typeof UsageSourceImportV1Schema>;

/** Paths travel only over the admitted Machine transport, never accounting ingest/query or observations. */
export const UsageSourceV1Schema = lazyZodSchema(() => z.strictObject({
  serverId: id, machineId: id, sourceId: id,
  agent: asProtocolZod(PluginContributionIdentityV1Schema),
  /** Accounting identity is independent of the opaque root and its client-only display path. */
  accountingSources: z.optional(z.array(id)),
  captureKind: z.optional(z.literal('from_logs')),
  externalSessionSource: z.optional(ExternalSessionsSourceSchema),
  root: z.strictObject({ kind: z.enum(['default', 'configured', 'materialized', 'override']), path: z.nullable(id) }),
  /** Discovery metadata only: files already enumerated by the source, never sessions or token estimates. */
  discoveredFileCount: z.optional(z.number().check(z.int(), z.nonnegative())),
  consent: z.enum(['enabled', 'disabled']),
  status: z.enum(['found', 'reading', 'ready', 'stopped', 'unavailable', 'error', 'unsupported']),
  coverage: z.enum(['unknown', 'partial', 'complete', 'unsupported']),
  pendingCount: z.number().check(z.int(), z.nonnegative()), asOfMs: z.nullable(z.number().check(z.nonnegative())),
  errorCode: z.optional(id),
  latestImport: z.optional(UsageSourceImportV1Schema),
}));
export type UsageSourceV1 = z.infer<typeof UsageSourceV1Schema>;

const usageSourceDismissalsKvPrefix = 'workspace:usage-sources:dismissals:v1:';

export function buildUsageSourceDismissalsKvKey(machineId: string): string {
  return usageSourceDismissalsKvPrefix + encodeURIComponent(machineId);
}

/** Broad inventory reads merge Account disposition. Exact source reads stay on the Machine. */
export function usageSourceInventoryReadsDismissals(admittedInput: unknown): boolean {
  return typeof admittedInput === 'object' && admittedInput !== null
    && (!('sourceId' in admittedInput) || admittedInput.sourceId === undefined);
}

export function isUsageSourceDismissalsKvKey(key: string): boolean {
  if (!key.startsWith(usageSourceDismissalsKvPrefix)) return false;
  try {
    const machineId = id.safeParse(decodeURIComponent(key.slice(usageSourceDismissalsKvPrefix.length)));
    return machineId.success && buildUsageSourceDismissalsKvKey(machineId.data) === key;
  } catch {
    return false;
  }
}

export const UsageSourceDismissalsV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), sourceIds: z.array(id),
}));

export function isDismissibleUsageSource(source: Pick<UsageSourceV1, 'consent' | 'status'>): boolean {
  return source.consent === 'disabled' && source.status === 'found';
}

/** Missing is an Agent inventory fact only when no other usable or retained root was discovered. */
export function isUsageSourceMissing(source: Pick<UsageSourceV1, 'root' | 'consent' | 'pendingCount' | 'asOfMs' | 'status' | 'errorCode'>): boolean {
  if (source.errorCode && source.errorCode !== 'source_unavailable' && source.errorCode !== 'agent_unavailable'
      && source.errorCode !== 'unavailable' && source.errorCode !== 'unsupported') return false;
  return source.root.path === null && source.consent === 'disabled' && source.pendingCount === 0 && source.asOfMs === null
    && (source.status === 'unavailable' || source.status === 'error');
}

/** Discovery presentation only; capture custody and per-root consent/history are never removed. */
export function selectUsageSourceDiscoveryInventory(sources: readonly UsageSourceV1[]): readonly UsageSourceV1[] {
  // An untouched host-materialized runtime home is not a user's source to add. Keep it once consented or captured.
  const visible = sources.filter(source => !(source.root.kind === 'materialized' && source.status === 'found'
    && source.consent === 'disabled' && source.pendingCount === 0 && source.asOfMs === null));
  const agentKey = (source: UsageSourceV1) => JSON.stringify([source.serverId, source.machineId, source.agent.pluginId, source.agent.localId]);
  const present = new Set(visible.filter(source => !isUsageSourceMissing(source)).map(agentKey));
  const missing = new Set<string>();
  return visible.filter(source => {
    if (!isUsageSourceMissing(source)) return true;
    const key = agentKey(source);
    if (present.has(key) || missing.has(key)) return false;
    missing.add(key);
    return true;
  });
}

/** Exact accounting selections never match an Agent, capture path, or source-root key. */
export function matchesUsageSourceAccountingScope(source: Pick<UsageSourceV1, 'accountingSources' | 'captureKind'>,
  selected: readonly string[]): boolean {
  return selected.length === 0 || source.captureKind === 'from_logs'
    && selected.some(id => source.accountingSources?.includes(id));
}
export const UsageSourcesListV1Schema = lazyZodSchema(() => z.strictObject({ sources: z.array(UsageSourceV1Schema) }));
/** Account disposition augments Machine inventory. Broad Agent reads keep only opaque selectors. */
export const UsageSourcesActionListV1Schema = lazyZodSchema(() => z.strictObject({
  sources: UsageSourcesListV1Schema.shape.sources,
  dismissedSources: z.optional(UsageSourcesListV1Schema.shape.sources),
  dismissalReadWarning: z.optional(z.literal('usage_source_dismissals_unreadable')),
  summary: z.optional(z.strictObject({
    sourceCount: UsageSourceV1Schema.shape.pendingCount,
    dismissedSourceIds: z.optional(z.array(id)),
    groups: z.array(z.strictObject({
      agent: UsageSourceV1Schema.shape.agent,
      consent: UsageSourceV1Schema.shape.consent,
      status: UsageSourceV1Schema.shape.status,
      coverage: UsageSourceV1Schema.shape.coverage,
      sourceCount: UsageSourceV1Schema.shape.pendingCount,
      pendingCount: UsageSourceV1Schema.shape.pendingCount,
      sources: z.array(z.strictObject({
        sourceId: UsageSourceV1Schema.shape.sourceId,
        discoveredFileCount: UsageSourceV1Schema.shape.discoveredFileCount,
      })),
    })),
  })),
}));
export type UsageSourcesActionListV1 = z.infer<typeof UsageSourcesActionListV1Schema>;
export const UsageSourceResultV1Schema = lazyZodSchema(() => z.strictObject({ source: UsageSourceV1Schema }));
export const UsageSourceDeleteResultV1Schema = createAnswerReadSchema(lazyZodSchema(() => z.strictObject({
  success: z.literal(true), deletedEventCount: z.number().check(z.int(), z.nonnegative()),
})));
/** Durable Machine effects when the subsequent Home delete cannot be acknowledged. */
export const UsageSourceDeleteLocalSettlementV1Schema = lazyZodSchema(() => z.strictObject({
  consent: z.literal('disabled'),
  discardedPendingCount: z.number().check(z.int(), z.nonnegative()),
}));
export type UsageSourceDeleteLocalSettlementV1 = z.infer<typeof UsageSourceDeleteLocalSettlementV1Schema>;

export const UsageSourceDismissResultV1Schema = lazyZodSchema(() => z.strictObject({
  status: z.enum(['dismissed', 'restored', 'unavailable']),
}));

export const USAGE_SOURCE_ACTION_INPUT_SCHEMAS = {
  [USAGE_SOURCE_DISCOVER_ACTION_ID]: target,
  [USAGE_SOURCE_GET_ACTION_ID]: lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(target, { sourceId: z.optional(id) }))),
  [USAGE_SOURCE_DISMISS_ACTION_ID]: lazyZodSchema(() => z.strictObject({
    ...sourceTarget.shape, dismissed: z.optional(z.boolean()),
  })),
  [USAGE_SOURCE_CONSENT_SET_ACTION_ID]: lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(sourceTarget, { enabled: z.boolean() }))),
  [USAGE_SOURCE_STOP_ACTION_ID]: sourceTarget,
  [USAGE_SOURCE_ROOT_SET_ACTION_ID]: lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(sourceTarget, { root: z.nullable(id) }))),
  [USAGE_SOURCE_HISTORY_DELETE_ACTION_ID]: lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(sourceTarget, { dateRange: UsageNativeHistoryDeleteRequestSchema.shape.dateRange }))),
} as const;
const nativeSourceOutputSchemas = {
  [USAGE_SOURCE_DISCOVER_ACTION_ID]: UsageSourcesListV1Schema,
  [USAGE_SOURCE_GET_ACTION_ID]: UsageSourcesListV1Schema,
  [USAGE_SOURCE_DISMISS_ACTION_ID]: UsageSourceDismissResultV1Schema,
  [USAGE_SOURCE_CONSENT_SET_ACTION_ID]: UsageSourceResultV1Schema,
  [USAGE_SOURCE_STOP_ACTION_ID]: UsageSourceResultV1Schema,
  [USAGE_SOURCE_ROOT_SET_ACTION_ID]: UsageSourceResultV1Schema,
  [USAGE_SOURCE_HISTORY_DELETE_ACTION_ID]: UsageSourceDeleteResultV1Schema,
} as const;
export const USAGE_SOURCE_ACTION_OUTPUT_SCHEMAS = {
  ...nativeSourceOutputSchemas,
  [USAGE_SOURCE_DISCOVER_ACTION_ID]: UsageSourcesActionListV1Schema,
  [USAGE_SOURCE_GET_ACTION_ID]: UsageSourcesActionListV1Schema,
} as const;
export type UsageSourceActionInputById = { readonly [K in UsageSourceActionId]: z.infer<(typeof USAGE_SOURCE_ACTION_INPUT_SCHEMAS)[K]> };
export type UsageSourceActionOutputById = { readonly [K in UsageSourceActionId]: z.infer<(typeof USAGE_SOURCE_ACTION_OUTPUT_SCHEMAS)[K]> };

/** Source identity is part of the admitted response, not merely the transport address. */
export function parseUsageSourceActionResult(actionId: UsageSourceActionId,
  target: Readonly<{ serverId: string; machineId: string; sourceId?: string }>,
  raw: unknown,
): UsageSourceActionOutputById[UsageSourceActionId] | null {
  const parsed = nativeSourceOutputSchemas[actionId].safeParse(raw);
  if (!parsed.success) return null;
  const result = parsed.data;
  const sources = 'sources' in result ? result.sources : 'source' in result ? [result.source] : [];
  const wrongTarget = (source: UsageSourceV1) => source.serverId !== target.serverId || source.machineId !== target.machineId
    || actionId !== USAGE_SOURCE_ROOT_SET_ACTION_ID && target.sourceId !== undefined && source.sourceId !== target.sourceId;
  return sources.some(wrongTarget) ? null : result;
}

export const USAGE_SOURCE_CONSENT_DISCLOSURE = 'Usage numbers, models, Agents and times are stored on the Happier server like Happier-session usage. Prompts, replies, file paths and file contents are never sent. Stop retains captured history. Delete history removes this source’s selected captured rows and stops collection until consent is enabled again.';

/** V1 is a skippable, content-free read invalidation, never a source-state projection. */
export const USAGE_SOURCES_INVALIDATION_EVENT_V1 = 'usage-sources-invalidated' as const;
export const UsageSourcesInvalidationV1Schema = lazyZodSchema(() => z.strictObject({
  type: z.literal(USAGE_SOURCES_INVALIDATION_EVENT_V1),
  machineId: id,
  installationId: id,
}));
export type UsageSourcesInvalidationV1 = z.infer<typeof UsageSourcesInvalidationV1Schema>;
