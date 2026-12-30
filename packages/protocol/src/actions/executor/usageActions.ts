import { normalizeUsageQuery, normalizeUsageQueryBatchInput, getUsageQueryKey, UsageQueryBatchInputSchema, type UsageQueryBatchInput } from '../../inputs/usageQuery.js';
import { UsageQueryBatchResultSchema, type UsageQueryBatchResult } from '../../usage/projectUsageQueryDelivery.js';
import { UsageExportInputSchema, buildUsageFileResult, prepareUsageExportDocument, type UsageExportDocument } from '../../usage/usageExport.js';
import { hasApiTokenUsageAppCallsScopeV1, projectApiTokenUsageQueryV1 } from '../../auth/apiTokenGrant.js';
import type { ActionExecuteFailure, ActionExecuteResult } from '../actionExecutionResult.js';
import type { ActionExecutorContext } from './types.js';
import type { UsageActionId } from '../specs/usage.js';
import { USAGE_HISTORY_ACTION_IDS, USAGE_PRICE_ACTION_IDS, USAGE_PUBLIC_RECAP_ACTION_IDS, USAGE_PRIVATE_RECAP_ACTION_IDS,
  isUsagePriceActionIdV1, isUsagePublicRecapActionIdV1, isUsagePrivateRecapActionIdV1, USAGE_QUERY_ACTION_ID_V1, USAGE_CALENDAR_EXPORT_ACTION_ID_V1 } from '../../usage/usageActionIdsV1.js';
import { UsageHistoryReadInputSchema, UsageHistoryReadStateSchema, type UsageHistoryReadInput, type UsageHistoryReadState } from '../../inputs/usageQuery.js';
import { readActionFailureEnvelope } from './actionFailureEnvelope.js';
import { UsageRecapPrivateComposeInputSchema, UsageRecapPublicComposeInputSchema, UsageRecapImageResultSchema,
  UsageRecapPrivateDeliveryInputSchema, UsageRecapPublicDeliveryInputSchema,
  UsageRecapDeliveryOutcomeSchema, usageRecapImageFileName,
  resolveUsageRecapQuery,
  type UsageRecapComposed, type UsageRecapImageResult, type UsageRecapDeliveryInput, type UsageRecapDeliveryOutcome,
  type UsageRecapDeliveryResult, type UsageRecapExportResult } from '../../usage/usageRecap.js';
import { composeUsageRecap } from '../../usage/composeUsageRecap.js';
import { UsageCalendarExportInputSchema, buildUsageCalendarFileResult } from '../../usage/usageCalendarExport.js';
import type { ConnectedServiceQuotaGetInputV1, ConnectedServiceQuotaGetResultV1 } from '../../connect/providerAccountUsageHistory.js';
import { sameQualifiedConnectedAccountRef } from '../../connect/qualifiedConnectedAccountPersistence.js';
import type { UsageModelPriceCatalog } from '../../usage/usageModelPriceSchemas.js';
import { projectUsageModelPriceDelivery, UsageModelPriceReadInputSchema, type UsageModelPriceReadInput, type UsageModelPriceReadResult } from '../../usage/usageModelPriceDelivery.js';
import type { PublicProfileReadResultV1 } from '../../account/publicProfilePublication.js';
import { composePublicUsageRecap } from '../../usage/composePublicUsageRecap.js';
import { projectUsageQueryDelivery, type UsageQuerySourceState } from '../../usage/projectUsageQueryDelivery.js';
import { readUsageAppCallsEnvironmentIds } from '../../usage/usageVocabularyV1.js';
import { isUsageAppCallsReadParentActionIdV1 } from '../../usage/usageActionIdsV1.js';
import { hasUsageEngineTimelineDemand, projectUsageQueryResultIssues } from '../../usage/usageAnalyticsContracts.js';

export type UsageActionReadChild = (actionId: 'deployments.environments.list' | 'action.invoke' | typeof USAGE_PRICE_ACTION_IDS.get,
  input: unknown, operation?: Readonly<{ signal?: AbortSignal; externalActionTarget?: { kind: 'machine'; machineId: string } }>,
  admittedEnvironmentIds?: readonly string[]) =>
  Promise<ActionExecuteResult>;

export type UsageActionPorts = Readonly<{
  checkWorkSpendingLimitV1?(input: import('../../usage/workSpendingLimitV1.js').UsageActionSpendingLimitCheckInputV1,
    context: ActionExecutorContext): Promise<import('../../usage/workSpendingLimitV1.js').WorkSpendingLimitCheckResultV1>;
  /** The Account Usage owner holds progress and its local cancellation signal. */
  history?(input: UsageHistoryReadInput, context: ActionExecutorContext): Promise<UsageHistoryReadState | ActionExecuteFailure>;
  coachSuppressions?(context: ActionExecutorContext): import('../../usage/coach/coachActions.js').UsageCoachSuppressionPort;
  prices?: Readonly<{
    /** The price reader returns the requested Home delivery. */
    get(input: UsageModelPriceReadInput, context: ActionExecutorContext): Promise<UsageModelPriceReadResult | ActionExecuteFailure>;
    refresh(context: ActionExecutorContext): Promise<UsageModelPriceCatalog | ActionExecuteFailure>;
  }>;
  query(request: UsageQueryBatchInput, context: ActionExecutorContext, readChild?: UsageActionReadChild): Promise<UsageQueryBatchResult | ActionExecuteFailure>;
  /** Mounted Resource acquisition uses the typed result of its own admitted producer. */
  queryPresentation?: UsageActionPorts['query'];
  /** Returns admitted retained B for selected calendar Accounts. Never refreshes a provider. */
  readQuota?(input: ConnectedServiceQuotaGetInputV1, context: ActionExecutorContext): Promise<ConnectedServiceQuotaGetResultV1 | ActionExecuteFailure>;
  /** Optional client-only rasterization boundary. Headless hosts can read query/B facts without image rendering. */
  renderRecap?(compose: UsageRecapComposed, context: ActionExecutorContext): Promise<
    Readonly<{ kind: 'rendered'; base64: string }> | Readonly<{ kind: 'unavailable'; reason: 'render_target_unavailable' | 'render_failed' }>>;
  /** Mounted delivery can decline fresh facts until the person has seen the updated preview. */
  reviewRecapPreview?(compose: UsageRecapComposed): boolean;
  /** Consumes only bytes produced and validated by the same admitted invocation. */
  deliverRecap?(file: UsageRecapImageResult, intent: UsageRecapDeliveryInput['intent'], context: ActionExecutorContext): Promise<UsageRecapDeliveryOutcome>;
  /** Returns the current public view admitted by the Account's publication reader. */
  readPublicProfile?(context: ActionExecutorContext): Promise<PublicProfileReadResultV1 | ActionExecuteFailure>;
  /** Invocation-local recipient for authorized document bytes. It never travels in Action input or output. */
  receiveExportDocument?(document: UsageExportDocument): void;
}>;

function bindUsageReadChild(readChild: UsageActionReadChild, environmentIds: readonly string[]): UsageActionReadChild {
  return (action, input, operation) => readChild(action, input, operation, environmentIds);
}

const failure = (errorCode: string, details?: ActionExecuteFailure['details']): ActionExecuteFailure =>
  ({ ok: false, errorCode, error: errorCode, ...(details === undefined ? {} : { details }) });

function projectAccountingFailure(accounting: UsageQuerySourceState | undefined, errorCode: string): ActionExecuteFailure {
  return {
    ...failure(errorCode, accounting?.details),
    ...(accounting?.failureCause === undefined ? {} : { failureCause: accounting.failureCause }),
  };
}

export function executeUsageAction(actionId: typeof USAGE_QUERY_ACTION_ID_V1, value: unknown, ports: UsageActionPorts | undefined, context: ActionExecutorContext, readChild?: UsageActionReadChild): Promise<ActionExecuteFailure | Readonly<{ ok: true; result: UsageQueryBatchResult }>>;
export function executeUsageAction(actionId: UsageActionId, value: unknown, ports: UsageActionPorts | undefined, context: ActionExecutorContext, readChild?: UsageActionReadChild): Promise<ActionExecuteResult>;
export async function executeUsageAction(actionId: UsageActionId, value: unknown, ports: UsageActionPorts | undefined, context: ActionExecutorContext, readChild?: UsageActionReadChild): Promise<ActionExecuteResult> {
  if (context.signal?.aborted) return failure('cancelled');
  if (!ports) return failure('unsupported_action');
  if (actionId === USAGE_HISTORY_ACTION_IDS.read) {
    if (!ports.history) return failure('unsupported_action');
    const raw = await ports.history(UsageHistoryReadInputSchema.parse(value), context);
    const refusal = readActionFailureEnvelope(raw);
    if (refusal) return refusal;
    const parsed = UsageHistoryReadStateSchema.safeParse(raw);
    return parsed.success ? { ok: true, result: parsed.data } : failure('usage_history_result_invalid');
  }
  if (isUsagePriceActionIdV1(actionId)) {
    if (!ports.prices) return failure('unsupported_action');
    const request = UsageModelPriceReadInputSchema.parse(value);
    if (actionId === USAGE_PRICE_ACTION_IDS.get) {
      const delivery = await ports.prices.get(request, context);
      if (context.signal?.aborted) return failure('cancelled');
      const refusal = readActionFailureEnvelope(delivery);
      if (refusal) return refusal;
      return { ok: true, result: delivery };
    }
    const catalog = await ports.prices.refresh(context);
    if (context.signal?.aborted) return failure('cancelled');
    if ('ok' in catalog) return readActionFailureEnvelope(catalog) ?? failure('usage_price_catalog_invalid');
    return { ok: true, result: projectUsageModelPriceDelivery(catalog, request) };
  }
  if (actionId === USAGE_QUERY_ACTION_ID_V1 && ports.queryPresentation && !context.externalActionCredential) {
    // The front door has admitted the input and caller. The local Resource
    // consumes its own typed facts without building an external delivery.
    const result = await ports.queryPresentation(value as UsageQueryBatchInput, context, readChild);
    if (context.signal?.aborted) return failure('cancelled');
    // The local producer holds and publishes the answer. The Action settles
    // with an acknowledgment so its observers never receive presentation data.
    return 'ok' in result ? result : { ok: true, result: { v: 1, results: [] } };
  }
  const read = async (input: UsageQueryBatchInput, recapSourceSelection?: readonly string[]): Promise<UsageQueryBatchResult | ActionExecuteFailure> => {
    const grant = context.externalActionCredential?.grant;
    const scope = projectApiTokenUsageQueryV1(grant, input, recapSourceSelection);
    if (!scope.ok) return scope;
    const { queries } = normalizeUsageQueryBatchInput(scope.input);
    const child = readChild && grant && hasApiTokenUsageAppCallsScopeV1(grant)
      && isUsageAppCallsReadParentActionIdV1(actionId)
      ? bindUsageReadChild(readChild, [...new Set(queries.flatMap(query => readUsageAppCallsEnvironmentIds(query.sources) ?? []))])
      : readChild;
    const raw = await ports.query({ queries }, context, child);
    if (context.signal?.aborted) return failure('cancelled');
    const refusal = readActionFailureEnvelope(raw);
    if (refusal) return refusal;
    const parsed = UsageQueryBatchResultSchema.safeParse(raw);
    if (!parsed.success) return failure('usage_query_result_invalid', { issues: projectUsageQueryResultIssues(parsed.error.issues, UsageQueryBatchResultSchema) });
    const wanted = new Set(queries.map(getUsageQueryKey));
    if (parsed.data.results.length !== wanted.size || parsed.data.results.some(slice => !wanted.has(slice.key))) {
      return failure('usage_query_result_invalid', { issues: [{ code: 'custom', path: ['results'] }] });
    }
    return parsed.data;
  };
  if (actionId === USAGE_QUERY_ACTION_ID_V1) {
    const result = await read(UsageQueryBatchInputSchema.parse(value));
    return 'ok' in result ? result : { ok: true, result: projectUsageQueryDelivery(result,
      context.surface === 'agent' || context.surface === 'mcp' ? context.surface : undefined) };
  }
  const publicRecap = isUsagePublicRecapActionIdV1(actionId);
  if (publicRecap || isUsagePrivateRecapActionIdV1(actionId)) {
    const privateSource = !publicRecap;
    const recapActionIds = privateSource ? USAGE_PRIVATE_RECAP_ACTION_IDS : USAGE_PUBLIC_RECAP_ACTION_IDS;
    const delivery = actionId === recapActionIds.deliver
      ? (privateSource ? UsageRecapPrivateDeliveryInputSchema : UsageRecapPublicDeliveryInputSchema).parse(value) : null;
    const request = delivery ? (({ intent: _intent, ...compose }) => compose)(delivery)
      : (privateSource ? UsageRecapPrivateComposeInputSchema : UsageRecapPublicComposeInputSchema).parse(value);
    const compose = await (async () => {
      if ('source' in request) {
        if (!ports.readPublicProfile) return { kind: 'unavailable' as const, reason: 'public_profile_source_unavailable' as const };
        const raw = await ports.readPublicProfile(context);
        if (context.signal?.aborted) return failure('cancelled');
        if ('ok' in raw) return readActionFailureEnvelope(raw) ?? failure('usage_recap_result_invalid');
        return composePublicUsageRecap(request, raw);
      }
      // The originating widget supplies scope, not the card's fact demand.
      // Explicit selected evidence still uses the negotiated query delivery.
      const selected = new Set(request.selectedFields);
      const privateDetail = selected.has('parallel') || selected.has('night') || selected.has('coach');
      const recapQuery = resolveUsageRecapQuery(request);
      const dayCounts = selected.has('activeDays') || selected.has('streak');
      const executionFiltered = recapQuery.execution !== undefined;
      const calendar = selected.has('rhythm') || (executionFiltered && dayCounts);
      const weekdayHour = selected.has('rhythm') || selected.has('night');
      const query = normalizeUsageQuery({ ...recapQuery,
        includeAccounting: true, includeContributions: false, includeComparison: false,
        includeQuota: false, includeQuotaHistory: false, includeQuotaExactHistory: false,
        includeInsights: dayCounts && !executionFiltered,
        includeActivity: calendar || weekdayHour,
        activityResolution: calendar && weekdayHour ? 'both' : calendar ? 'calendar' : weekdayHour ? 'weekdayHour' : undefined,
        includeSeries: selected.has('highlights'), includeLeaders: false, includeModelTimeline: false, includeEngineTimeline: undefined, includeMessageStats: false,
        includeSessionEvidence: privateDetail, includeTranscriptEvidence: privateDetail, includeCoach: selected.has('coach'),
        deferUnconvertedTranscripts: undefined,
        includeWorkEvidence: selected.has('work') || selected.has('highlights'), workProjection: 'detail',
        breakdown: [
          ...(selected.has('agentMix') ? ['agent' as const] : []),
          ...(selected.has('modelMix') ? ['model' as const] : []),
        ],
      });
      const queried = await read({ queries: [query] }, request.query.sources);
      if ('ok' in queried) return queried;
      const snapshot = queried.results[0];
      if (!snapshot) return failure('usage_query_result_invalid');
      if (!snapshot.accounting) {
        const accounting = snapshot.sources.find(source => source.source === 'accounting');
        if (accounting?.errorCode) return projectAccountingFailure(accounting, accounting.errorCode);
      }
      return composeUsageRecap({ input: { ...request, query }, snapshot });
    })();
    if ('ok' in compose) return compose;
    if (actionId === recapActionIds.compose) return { ok: true, result: compose };
    if (compose.kind !== 'composed') return { ok: true, result: { kind: 'unavailable', reason: 'compose_unavailable', compose } };
    if (delivery && ports.reviewRecapPreview?.(compose) === false) {
      return { ok: true, result: { kind: 'cancelled', compose } };
    }
    if (!ports.renderRecap) return { ok: true, result: { kind: 'unavailable', reason: 'render_target_unavailable', compose } };
    const rendered = await ports.renderRecap(compose, context);
    if (context.signal?.aborted) return failure('cancelled');
    if (rendered.kind === 'unavailable') return { ok: true, result: { kind: 'unavailable', reason: rendered.reason, compose } };
    const file = UsageRecapImageResultSchema.safeParse({ v: 1, mediaType: 'image/png', fileName: usageRecapImageFileName(compose),
      base64: rendered.base64, selectedFields: compose.selectedFields, asOfMs: compose.asOfMs });
    if (!file.success) return failure('usage_recap_result_invalid');
    if (!delivery) return { ok: true, result: { kind: 'exported', compose, file: file.data } satisfies UsageRecapExportResult };
    if (!ports.deliverRecap) return { ok: true, result: { kind: 'unavailable', reason: 'delivery_target_unavailable', compose } };
    const delivered = await ports.deliverRecap(file.data, delivery.intent, context);
    // Delivery owns the issued device effect. Later cancellation cannot undo
    // its acknowledged or explicitly unobservable outcome.
    const outcome = UsageRecapDeliveryOutcomeSchema.safeParse(delivered);
    if (!outcome.success) return failure('usage_recap_result_invalid');
    return { ok: true, result: { ...outcome.data, compose } satisfies UsageRecapDeliveryResult };
  }
  if (actionId === USAGE_CALENDAR_EXPORT_ACTION_ID_V1) {
    const request = UsageCalendarExportInputSchema.parse(value);
    if (ports.readQuota) {
      const accounts = request.selectedEvents.map(event => event.account).filter((account, index, all) =>
        all.findIndex(candidate => sameQualifiedConnectedAccountRef(candidate, account)) === index);
      const results = await Promise.all(accounts.map(account => ports.readQuota!({ source: { bindingKind: 'account', ref: account } }, context)));
      if (context.signal?.aborted) return failure('cancelled');
      const quota: ConnectedServiceQuotaGetResultV1[] = [];
      for (const [index, raw] of results.entries()) {
        if ('ok' in raw) return readActionFailureEnvelope(raw) ?? failure('usage_quota_result_invalid');
        if (raw.source.bindingKind !== 'account'
          || !sameQualifiedConnectedAccountRef(raw.source.ref, accounts[index]!)) return failure('usage_quota_result_invalid');
        quota.push(raw);
      }
      const file = buildUsageCalendarFileResult(request, quota);
      return file ? { ok: true, result: file } : failure('usage_calendar_fact_unavailable');
    }
    const queried = await read({ queries: [request.query] });
    if ('ok' in queried) return queried;
    const file = buildUsageCalendarFileResult(request, queried.results[0]?.quota ?? []);
    return file ? { ok: true, result: file } : failure('usage_calendar_fact_unavailable');
  }
  const request = UsageExportInputSchema.parse(value);
  const fields = new Set(request.fields);
  // Coverage describes the rankings requested by the original query.
  const includeCoverage = fields.has('coverage');
  const exportQuery = normalizeUsageQuery({ ...request.query, includeAccounting: true,
    includeComparison: false,
    includeContributions: fields.has('contributions'),
    includeQuota: false, includeQuotaHistory: false, includeQuotaExactHistory: false, includeCoach: false,
    includeSeries: fields.has('series') && request.query.includeSeries,
    includeInsights: fields.has('insights') && request.query.includeInsights,
    includeActivity: fields.has('activity') && request.query.includeActivity,
    includeLeaders: (fields.has('leaders') || includeCoverage) && request.query.includeLeaders,
    includeModelTimeline: (fields.has('modelTimeline') || includeCoverage) && request.query.includeModelTimeline,
    includeEngineTimeline: (fields.has('engineTimeline') || includeCoverage) && hasUsageEngineTimelineDemand(request.query),
    includeMessageStats: fields.has('messageStats') && (request.query.includeMessageStats || request.query.includeInsights),
    breakdown: fields.has('breakdowns') || fields.has('scopeKeys') || includeCoverage ? request.query.breakdown : [],
    includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false });
  const queried = await read({ queries: [exportQuery] });
  if ('ok' in queried) return queried;
  const slice = queried.results[0];
  const accounting = slice?.sources.find(source => source.source === 'accounting');
  if (!slice?.accounting) {
    return projectAccountingFailure(accounting, accounting?.errorCode ?? 'usage_accounting_unavailable');
  }
  const asOfMs = accounting?.asOfMs ?? null;
  const selectedRequest = { ...request, query: { ...request.query, sources: slice.shownQuery.sources } };
  if (ports.receiveExportDocument) {
    ports.receiveExportDocument(prepareUsageExportDocument(selectedRequest, slice.accounting, asOfMs));
    return { ok: true, result: null };
  }
  return { ok: true, result: buildUsageFileResult(selectedRequest, slice.accounting, asOfMs) };
}
