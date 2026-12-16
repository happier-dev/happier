import axios from '@/api/client/credentialAxios';
import { createHash } from 'node:crypto';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { projectPluginResourceRequesterContext } from '@/plugins/runtime/invocation/services/resourceRequesterContext';
import { logger } from '@/ui/logger';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { buildReportSnapshotArtifactHeaderV1, type BoardReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1, type ReportsBoardDigestInputV1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { REPORT_SNAPSHOT_RENDER_PATH_V1, ReportSnapshotRenderResponseV1Schema, ReportSnapshotRenderUnavailableV1Schema } from '@happier-dev/protocol/reports/reportRenderV1';
import type { WorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import type { WidgetDefinitionArtifactPortV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { formatWidgetInstanceRefKeyV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';
import type { WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import { prepareBoardDigest, type InstalledDigestWidgetDescriptor } from './reportBoardDigest';

type ReportSnapshotArtifactWriter = Readonly<{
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
  return async (input: ReportsBoardDigestInputV1, context: ActionExecutorContext) => {
    const effectiveHost = context.externalActionExecutionAuthorization ? host.resolveRequesterHost?.(context) ?? null : host;
    if (!effectiveHost) return { ok: false, errorCode: 'requester_account_context_unavailable', error: 'requester_account_context_unavailable' };
    const acquireLease = effectiveHost.acquirePluginRuntimeRegistryLease ?? acquireAuthoritativePluginRuntimeRegistryLease;
    const lease = await acquireLease();
    try {
      const preparation = await prepareBoardDigest({
        boardId: input.boardId,
        ...(input.channels === undefined ? {} : { channels: input.channels }),
        ...(input.channelDestinations === undefined ? {} : { channelDestinations: input.channelDestinations }),
        ...(input.message === undefined ? {} : { message: input.message }),
        ...(input.widgets === undefined ? {} : { widgets: input.widgets }),
        asOf: new Date().toISOString(),
        readBoardAccess: boardId => effectiveHost.boardArtifacts.readBoardAccess(boardId, context.signal),
        readWidgetDefinition: artifactId => effectiveHost.widgetDefinitionArtifacts.get(artifactId, context.signal),
        readInstalledWidget: input => effectiveHost.readInstalledWidget?.(input, context) ?? Promise.resolve(null),
        readResource: async ({ ref, resource, input: resourceInput }) => {
          const occurrenceId = lease.registry.readPluginOccurrenceId?.(resource.pluginId);
          const readUiResource = lease.registry.readUiResource;
          if (!occurrenceId || !readUiResource) return { kind: 'failure', errorCode: 'widget_resource_unavailable' } as const;
          try {
            const mountInstanceKey = `reports.board.digest:${createHash('sha256').update(formatWidgetInstanceRefKeyV1(ref)).digest('hex')}`;
            const read = await readUiResource({ requesterAccountId: effectiveHost.accountId,
              requesterContext: projectPluginResourceRequesterContext(context, context),
              callerPluginId: resource.pluginId, expectedCallerOccurrenceId: occurrenceId, resourceId: resource.localId,
              context: { kind: 'surface', mountInstanceKey, launchInput: resourceInput },
              ...(context.signal ? { signal: context.signal } : {}) });
            const parsed = StrictJsonValueSchema.safeParse(JSON.parse(new TextDecoder().decode(read.bytes)));
            return parsed.success ? { kind: 'success', output: parsed.data } as const
              : { kind: 'failure', errorCode: 'widget_resource_output_invalid' } as const;
          } catch (error) {
            context.signal?.throwIfAborted();
            return { kind: 'failure', errorCode: failureCode(error, 'widget_resource_unavailable') } as const;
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
      return preparation.kind === 'ready'
        ? { artifactId: preparation.artifactId, notification: preparation.notification }
        : { ok: false, errorCode: preparation.errorCode, error: preparation.errorCode };
    } finally {
      try { await lease.release(); }
      catch { logger.warnLocalFile('[Report] Board digest runtime lease release failed'); }
    }
  };
}
