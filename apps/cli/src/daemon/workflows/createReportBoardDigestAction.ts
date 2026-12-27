import axios from '@/api/client/credentialAxios';
import { createHash } from 'node:crypto';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { projectPluginResourceRequesterContext } from '@/plugins/runtime/invocation/services/resourceRequesterContext';
import { logger } from '@/ui/logger';
import { DatabaseStatementAdmissionPricingV1ProtocolSchema, DatabaseStatementCostV1ProtocolSchema } from '@happier-dev/plugin-sdk/database';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { addUsageMoney, usageMoneyFromNumber, usageMoneyToNumber } from '@happier-dev/protocol/usage/usageMoney';
import { AnalyticsViewSourceEstimateV1Schema } from '@happier-dev/database-protocol/v1';
import { isAnalyticsViewDocumentResourceV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { sameStrictJsonValue, StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecuteFailure, ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { buildReportSnapshotArtifactHeaderV1, type BoardReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1, type ReportsBoardDigestEstimateResultV1, type ReportsBoardDigestInputV1, type ReportsBoardDigestPreparedV1, type ReportsBoardDigestSourceEstimatesV1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderResponseV1Schema, ReportSnapshotRenderUnavailableV1Schema } from '@happier-dev/protocol/reports/reportRenderV1';
import type { WorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import type { WidgetDefinitionArtifactPortV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { formatWidgetInstanceRefKeyV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';
import type { WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { AccountArtifactStore } from '@/api/artifacts/accountArtifactStore';
import { prepareBoardDigest, type InstalledDigestWidgetDescriptor } from './reportBoardDigest';

type ReportSnapshotArtifactWriter = Readonly<{
  readCreateMode: AccountArtifactStore['readCreateMode'];
  create(input: Readonly<{
    creationSource: string;
    header: Readonly<Record<string, unknown>>;
    body: string;
    signal?: AbortSignal;
    authorizationHeaders?: (request: Readonly<{ method: string; path: string; body?: unknown }>) => Promise<Record<string, string>>;
  }>): Promise<Readonly<{ artifactId: string }>>;
}>;

export type CliReportBoardDigestActionHost = Readonly<{
  accountId: string;
  serverHttpBaseUrl: string;
  boardArtifacts: Pick<WorkBoardArtifactPortV1, 'readBoardAccess'>;
  widgetDefinitionArtifacts: Pick<WidgetDefinitionArtifactPortV1, 'get'>;
  readInstalledWidget?(input: Readonly<{ ref: WidgetInstanceRefV1; surface: PluginContributionIdentityV1 }>, context: ActionExecutorContext):
    Promise<InstalledDigestWidgetDescriptor | Readonly<{ ok: false; errorCode: string }> | null>;
  artifactStore: ReportSnapshotArtifactWriter;
  resolveAuthorizationHeaders(context: ActionExecutorContext, effectActionId: string,
    request: Readonly<{ method: string; path: string; body?: unknown }>): Promise<Record<string, string>>;
  acquirePluginRuntimeRegistryLease?: typeof acquireAuthoritativePluginRuntimeRegistryLease;
  /** An externally admitted Action must replace installed Account custody for every report read/effect. */
  resolveRequesterHost?(context: ActionExecutorContext): CliReportBoardDigestActionHost | null;
}>;

function failureCode(error: unknown, fallback: string): string {
  return error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : fallback;
}

function createdReportSource(context: ActionExecutorContext): string {
  return `reports.board.digest/${context.actionRequestId ?? crypto.randomUUID()}`;
}

/**
 * Adapts the canonical Board/Widget/Artifact/runtime owners to the native digest Action.
 * It neither renders Widgets nor sends notifications: those remain the snapshot and notification owners.
 */
export function createCliReportBoardDigestAction(host: CliReportBoardDigestActionHost): NonNullable<ActionExecutorDeps['reportsBoardDigest']> {
  const capture = async (input: ReportsBoardDigestInputV1, context: ActionExecutorContext, quote?: Readonly<{ maximumUsd?: number }>):
    Promise<ReportsBoardDigestSourceEstimatesV1 | ReportsBoardDigestPreparedV1 | ActionExecuteFailure> => {
    const effectiveHost = context.externalActionExecutionAuthorization ? host.resolveRequesterHost?.(context) ?? null : host;
    if (!effectiveHost) return { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' };
    if (input.pricing?.kind !== 'estimate') {
      // A send may bill the person's database. Check storage and render consent before quoting or reading its sources.
      let refusal: string | undefined;
      try {
        const mode = await effectiveHost.artifactStore.readCreateMode({ ...(context.signal ? { signal: context.signal } : {}),
          authorizationHeaders: request => effectiveHost.resolveAuthorizationHeaders(context, REPORTS_BOARD_DIGEST_ACTION_ID_V1, request) });
        if (mode === 'unknown') refusal = 'account_encryption_mode_unavailable';
        else if (mode === 'e2ee' && input.discloseSnapshotToHomeForRender !== true) refusal = 'report_render_disclosure_required';
      } catch (error) {
        context.signal?.throwIfAborted();
        refusal = failureCode(error, 'account_encryption_mode_unavailable');
      }
      if (refusal) return { ok: false, errorCode: refusal, error: refusal };
    }
    const acquireLease = effectiveHost.acquirePluginRuntimeRegistryLease ?? acquireAuthoritativePluginRuntimeRegistryLease;
    const lease = await acquireLease();
    try {
      const admitted = input.pricing === undefined && input.admittedSources ? new Map(input.admittedSources.map(source => [source.slot, source])) : undefined;
      const estimates: ReportsBoardDigestSourceEstimatesV1['sources'][number][] = [];
      let estimateFailure: ActionExecuteFailure | undefined;
      const preparation = await prepareBoardDigest({
        ...(quote === undefined ? {} : { inspectSourcesOnly: true }),
        ...(input.pricing?.kind === 'estimate' ? { requireViewEstimates: true } : {}),
        boardId: input.boardId,
        ...(input.channels === undefined ? {} : { channels: input.channels }),
        ...(input.channelDestinations === undefined ? {} : { channelDestinations: input.channelDestinations }),
        ...(input.message === undefined ? {} : { message: input.message }),
        ...(input.widgets === undefined ? {} : { widgets: input.widgets }),
        asOf: new Date().toISOString(),
        readBoardAccess: boardId => effectiveHost.boardArtifacts.readBoardAccess(boardId, context.signal),
        readWidgetDefinition: artifactId => effectiveHost.widgetDefinitionArtifacts.get(artifactId, context.signal),
        readInstalledWidget: input => effectiveHost.readInstalledWidget?.(input, context) ?? Promise.resolve(null),
        readResource: async ({ path, ref, resource, input: resourceInput }) => {
          const analyticsSource = path === 'document' && isAnalyticsViewDocumentResourceV1(resource);
          if (quote !== undefined && !analyticsSource) return { kind: 'failure', errorCode: 'widget_resource_not_inspected' } as const;
          const slot = formatWidgetInstanceRefKeyV1(ref);
          const retained = analyticsSource ? admitted?.get(slot) : undefined;
          const parsedPricing = retained && DatabaseStatementAdmissionPricingV1ProtocolSchema.safeParse(retained.pricing);
          if (analyticsSource && admitted !== undefined && (!retained || !sameStrictJsonValue(retained.input, resourceInput)
              || !parsedPricing?.success || parsedPricing.data.kind === 'estimate')) {
            return { kind: 'failure', errorCode: 'paid_automatic_work_requires_person' } as const;
          }
          const occurrenceId = lease.registry.readPluginOccurrenceId?.(resource.pluginId);
          const readUiResource = lease.registry.readUiResource;
          if (!occurrenceId || !readUiResource) {
            if (quote !== undefined) estimateFailure ??= { ok: false, errorCode: 'widget_resource_unavailable', error: 'widget_resource_unavailable' };
            return { kind: 'failure', errorCode: 'widget_resource_unavailable' } as const;
          }
          try {
            const mountInstanceKey = `reports.board.digest:${createHash('sha256').update(slot).digest('hex')}`;
            const pricing = quote === undefined ? parsedPricing?.success ? parsedPricing.data : undefined : {
              kind: 'estimate' as const, ...(quote.maximumUsd === undefined ? {} : { maximumUsd: quote.maximumUsd }),
            };
            const launchInput = { ...resourceInput, ...(pricing === undefined ? {} : { pricing }) };
            const read = await readUiResource({ requesterAccountId: effectiveHost.accountId,
              requesterContext: projectPluginResourceRequesterContext(context, context),
              callerPluginId: resource.pluginId, expectedCallerOccurrenceId: occurrenceId, resourceId: resource.localId,
              context: { kind: 'surface', mountInstanceKey, launchInput },
              ...(context.signal ? { signal: context.signal } : {}) });
            const parsed = StrictJsonValueSchema.safeParse(JSON.parse(new TextDecoder().decode(read.bytes)));
            if (quote !== undefined) {
              const estimate = AnalyticsViewSourceEstimateV1Schema.safeParse(parsed.success ? parsed.data : null);
              if (!estimate.success) estimateFailure ??= { ok: false, errorCode: 'widget_resource_output_invalid', error: 'widget_resource_output_invalid' };
              else estimates.push({ slot, input: resourceInput, ...(estimate.data.cost ? { cost: estimate.data.cost } : {}) });
              return { kind: 'failure', errorCode: 'widget_resource_not_inspected' } as const;
            }
            return parsed.success ? { kind: 'success', output: parsed.data } as const
              : { kind: 'failure', errorCode: 'widget_resource_output_invalid' } as const;
          } catch (error) {
            context.signal?.throwIfAborted();
            const errorCode = failureCode(error, 'widget_resource_unavailable');
            if (quote !== undefined) estimateFailure ??= isPluginError(error)
              ? { ok: false, errorCode, error: error.message, failureCause: projectActionFailureCauseV1(error),
                  ...(error.details === undefined ? {} : { details: error.details }) }
              : { ok: false, errorCode, error: errorCode };
            return { kind: 'failure', errorCode } as const;
          }
        },
        persistSnapshot: async (snapshot: BoardReportSnapshotV1) => {
          try {
            const created = await effectiveHost.artifactStore.create({ creationSource: createdReportSource(context),
              header: buildReportSnapshotArtifactHeaderV1(snapshot), body: JSON.stringify(snapshot),
              ...(context.signal ? { signal: context.signal } : {}),
              authorizationHeaders: request => effectiveHost.resolveAuthorizationHeaders(context, REPORTS_BOARD_DIGEST_ACTION_ID_V1, request) });
            return { kind: 'success', artifactId: created.artifactId } as const;
          } catch (error) {
            context.signal?.throwIfAborted();
            return { kind: 'failure', errorCode: failureCode(error, 'report_snapshot_unavailable') } as const;
          }
        },
        renderArtifact: async (artifactId, snapshot) => {
          const body = {
            artifactId,
            ...(input.attachPdf === true ? { pdf: true } : {}),
            ...(input.discloseSnapshotToHomeForRender === true ? {
              oneTimeSnapshot: { consent: 'machine_discloses_snapshot_for_one_time_home_render' as const, snapshot },
            } : {}),
          };
          try {
            const response = await axios.post(`${effectiveHost.serverHttpBaseUrl}${REPORT_SNAPSHOT_RENDER_PATH_V1}`, body, {
              headers: await effectiveHost.resolveAuthorizationHeaders(context, REPORTS_BOARD_DIGEST_ACTION_ID_V1,
                { method: 'POST', path: REPORT_SNAPSHOT_RENDER_PATH_V1, body }),
              ...(context.signal ? { signal: context.signal } : {}), validateStatus: () => true,
            });
            const unavailable = ReportSnapshotRenderUnavailableV1Schema.safeParse(response.data);
            if (response.status !== 200) return { kind: 'failure', errorCode: unavailable.success ? unavailable.data.error : 'report_snapshot_unavailable' } as const;
            const rendered = ReportSnapshotRenderResponseV1Schema.safeParse(response.data);
            return rendered.success ? { kind: 'success', html: rendered.data.html, attachments: rendered.data.attachments } as const
              : { kind: 'failure', errorCode: 'report_snapshot_unavailable' } as const;
          } catch (error) {
            context.signal?.throwIfAborted();
            return { kind: 'failure', errorCode: failureCode(error, 'report_snapshot_unavailable') } as const;
          }
        },
      });
      if (estimateFailure) return estimateFailure;
      if (preparation.kind === 'inspected') return { kind: 'board-source-estimates', sources: estimates.sort((a, b) => a.slot.localeCompare(b.slot)) };
      if (preparation.kind === 'failure') return { ok: false, errorCode: preparation.errorCode, error: preparation.errorCode };
      const { kind: _kind, ...prepared } = preparation;
      return prepared;
    } finally {
      try { await lease.release(); }
      catch { logger.warnLocalFile('[Report] Board digest runtime lease release failed'); }
    }
  };
  const quote = async (input: ReportsBoardDigestInputV1, context: ActionExecutorContext, budget: Readonly<{ maximumUsd?: number }>) => {
    const result = await capture(input, context, budget);
    if ('artifactId' in result) return { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    return result;
  };
  return Object.assign(async (input: ReportsBoardDigestInputV1, context: ActionExecutorContext) => {
    if (input.pricing?.kind === 'estimate') {
      const result = await quote(input, context, {});
      if ('ok' in result) return result;
      return { kind: 'estimate' as const, estimate: summarizeBoardDigestEstimate(result.sources) };
    }
    const result = await capture(input, context);
    if ('kind' in result) return { ok: false as const, errorCode: 'invalid_action_output', error: 'invalid_action_output' };
    return result;
  }, { quote });
}

function summarizeBoardDigestEstimate(sources: ReportsBoardDigestSourceEstimatesV1['sources']): ReportsBoardDigestEstimateResultV1['estimate'] {
  let total = usageMoneyFromNumber(0);
  let kind: 'free' | 'amount' | 'upper_bound' = 'free';
  for (const { cost } of sources) {
    if (cost === undefined) continue;
    const parsed = DatabaseStatementCostV1ProtocolSchema.safeParse(cost);
    if (!parsed.success || parsed.data.estimatedUsd === undefined) return { kind: 'unavailable' };
    total = addUsageMoney(total, usageMoneyFromNumber(parsed.data.estimatedUsd));
    if (parsed.data.estimatedBytesAccuracy === 'upper_bound') kind = 'upper_bound';
    else if (kind === 'free') kind = 'amount';
  }
  return kind === 'free' ? { kind } : { kind, amountUsd: usageMoneyToNumber(total) };
}
