import { isAnalyticsViewWidgetV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import type { NotificationsNotifyMeInputV1 } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import type { WorkBoardArtifactRevisionV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import type { WorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { boardDigestDefaultMessageV1, type ReportsBoardDigestInputV1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { BoardReportSnapshotV1Schema, type BoardReportSnapshotV1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { captureWidgetDeclarativeSnapshotV1 } from '@happier-dev/protocol/widgets/widgetDeclarativeSnapshotCaptureV1';
import type { WidgetDefinitionV1 } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';
import type { WidgetInstanceRefV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';
import type { WidgetInputDescriptorV1 } from '@happier-dev/protocol/widgets/widgetInputAdmissionV1';
import type { PluginDeclarativeDocumentSourceV1 } from '@happier-dev/protocol/plugins/contributions/ui/v2';
import type { WidgetCatalogSourceEntryV1 } from '@happier-dev/protocol/widgets/actionsV1';

export type InstalledDigestWidgetDescriptor = WidgetInputDescriptorV1 & Readonly<{
  title?: string;
  availability: WidgetCatalogSourceEntryV1['availability'];
  documentSource?: PluginDeclarativeDocumentSourceV1;
}>;

export type BoardDigestPreparation =
  | Readonly<{ kind: 'ready'; artifactId: string; unavailableWidgets?: number; notification: NotificationsNotifyMeInputV1 }>
  | Readonly<{ kind: 'inspected' }>
  | Readonly<{ kind: 'failure'; errorCode: string }>;

export type BoardDigestPreparationRequest = Readonly<{
  boardId: string;
  channels?: readonly string[];
  channelDestinations?: Readonly<NonNullable<NotificationsNotifyMeInputV1['channelDestinations']>>;
  message?: ReportsBoardDigestInputV1['message'];
  widgets?: ReportsBoardDigestInputV1['widgets'];
  asOf: string;
  inspectSourcesOnly?: boolean;
  requireViewEstimates?: boolean;
  readBoardAccess(boardId: string): Promise<Readonly<{ board: WorkBoardV1; revision: WorkBoardArtifactRevisionV1 }> | null>;
  readWidgetDefinition(artifactId: string): Promise<WidgetDefinitionV1 | null>;
  readInstalledWidget?(input: Readonly<{ ref: WidgetInstanceRefV1; surface: PluginContributionIdentityV1 }>):
    Promise<InstalledDigestWidgetDescriptor | Readonly<{ ok: false; errorCode: string }> | null>;
  readResource(input: Readonly<{ path: string; ref: WidgetInstanceRefV1; resource: PluginContributionIdentityV1; input: Readonly<Record<string, JsonValue>> }>):
    Promise<Readonly<{ kind: 'success'; output: unknown }> | Readonly<{ kind: 'failure'; errorCode: string }>>;
  persistSnapshot(snapshot: BoardReportSnapshotV1): Promise<Readonly<{ kind: 'success'; artifactId: string }> | Readonly<{ kind: 'failure'; errorCode: string }>>;
  renderArtifact(artifactId: string, snapshot: BoardReportSnapshotV1): Promise<Readonly<{ kind: 'success'; html: string; attachments: NonNullable<NotificationsNotifyMeInputV1['attachments']> }>
    | Readonly<{ kind: 'failure'; errorCode: string }>>;
}>;

function readDefinition(instance: NonNullable<WorkBoardV1['widgets']>[number]['instance'], readArtifact: BoardDigestPreparationRequest['readWidgetDefinition']) {
  if (instance.definition.kind === 'inline') return Promise.resolve(instance.definition.definition);
  if (instance.definition.kind === 'artifact') return readArtifact(instance.definition.artifactId);
  return Promise.resolve(null);
}

function installedWidgetReadKey(
  boardSurface: WidgetInstanceRefV1['surface'],
  installedSurface: PluginContributionIdentityV1,
): string {
  const { owner } = boardSurface;
  let ownerKey: readonly (string | null)[];
  switch (owner.kind) {
    case 'home':
      ownerKey = [owner.kind];
      break;
    case 'sessionBoard':
    case 'companion':
      ownerKey = [owner.kind, owner.sessionId];
      break;
    case 'workBoard':
      ownerKey = [owner.kind, owner.boardId];
      break;
    case 'project':
      ownerKey = [owner.kind, owner.projectId, owner.layoutId ?? null];
      break;
    case 'pluginArea':
      ownerKey = [owner.kind, owner.pluginId, owner.pageId, owner.area, owner.layoutId ?? null];
      break;
    case 'corePage':
      ownerKey = [owner.kind, owner.pageId, owner.area, owner.layoutId ?? null];
      break;
  }
  return JSON.stringify([
    boardSurface.serverId,
    boardSurface.accountId,
    boardSurface.artifactId ?? null,
    ownerKey,
    installedSurface.pluginId,
    installedSurface.localId,
  ]);
}

/**
 * The native Action's one consumed vertical: read a canonical Board revision, freeze selected machine-readable
 * declarative Widget results, persist one immutable snapshot, then obtain its Home-rendered delivery body.
 */
export async function prepareBoardDigest(request: BoardDigestPreparationRequest): Promise<BoardDigestPreparation> {
  const access = await request.readBoardAccess(request.boardId);
  if (!access) return { kind: 'failure', errorCode: 'board_not_found' };

  const selections = request.widgets && new Map(request.widgets.map((selection) => [selection.widgetId, selection]));
  const boardWidgets = access.board.widgets ?? [];
  const placements = selections ? boardWidgets.filter((placement) => selections.has(placement.ref.instanceId)) : boardWidgets;
  // A chosen widget since removed from the Board gets its own failure row and the rest still send; nothing left refuses.
  if (selections && placements.length === 0) return { kind: 'failure', errorCode: 'report_widget_unavailable' };
  const placed = new Set(placements.map((placement) => placement.ref.instanceId));
  const removed = selections ? [...selections.keys()].filter((widgetId) => !placed.has(widgetId)) : [];

  const definitionsByArtifactId = new Map<string, Promise<WidgetDefinitionV1 | null>>();
  const readArtifactDefinition = (artifactId: string) => {
    let pending = definitionsByArtifactId.get(artifactId);
    if (!pending) {
      pending = request.readWidgetDefinition(artifactId);
      definitionsByArtifactId.set(artifactId, pending);
    }
    return pending;
  };

  type InstalledWidgetReadResult = Awaited<ReturnType<NonNullable<BoardDigestPreparationRequest['readInstalledWidget']>>>;
  const installedWidgetsByKey = new Map<string, Promise<InstalledWidgetReadResult | null>>();
  const readInstalledWidget = (ref: WidgetInstanceRefV1, surface: PluginContributionIdentityV1) => {
    if (!request.readInstalledWidget) return Promise.resolve(null);
    const key = installedWidgetReadKey(ref.surface, surface);
    let pending = installedWidgetsByKey.get(key);
    if (!pending) {
      pending = request.readInstalledWidget({ ref, surface });
      installedWidgetsByKey.set(key, pending);
    }
    return pending;
  };

  const widgets = await Promise.all(
    placements.map(async (placement): Promise<(BoardReportSnapshotV1['widgets'][number] & { estimateUnavailable?: true }) | null> => {
      const definition = await readDefinition(placement.instance, readArtifactDefinition);
      const installedSurface = placement.instance.definition.kind === 'installed' ? placement.instance.definition.surface
        : definition?.body.kind === 'installed' ? definition.body.surface : null;
      // A quote can only read installed View sources. A declarative preview is delivery work.
      if (request.requireViewEstimates && !installedSurface) return null;
      const estimatingView = request.requireViewEstimates && installedSurface && isAnalyticsViewWidgetV1(installedSurface);
      const installed = installedSurface ? await readInstalledWidget(placement.ref, installedSurface) : null;
      const availableInstalled = installed && !('ok' in installed) ? installed : null;
      const title = placement.instance.displayName ?? definition?.name ?? availableInstalled?.title ?? 'Widget';
      if (installed && 'ok' in installed && installed.ok === false) {
        return { kind: 'failure', ref: placement.ref, title, errorCode: installed.errorCode, ...(estimatingView ? { estimateUnavailable: true } : {}) };
      }
      if (installedSurface && (!availableInstalled || availableInstalled.availability !== 'available' || !availableInstalled.documentSource)
        || !installedSurface && !definition) {
        return { kind: 'failure', ref: placement.ref, title, errorCode: 'widget_definition_unavailable', ...(estimatingView ? { estimateUnavailable: true } : {}) };
      }
      const captureDefinition = installedSurface && availableInstalled ? {
        body: { kind: 'installed' as const, surface: installedSurface },
        inputs: availableInstalled.inputs ?? { fields: [] }, inputSchema: availableInstalled.inputSchema ?? { type: 'object' as const, properties: {}, additionalProperties: false },
      } : definition!;
      const excludeFields = selections?.get(placement.ref.instanceId)?.excludeFields;
      const captured = await captureWidgetDeclarativeSnapshotV1({ definition: captureDefinition,
        ...(installedSurface && availableInstalled?.documentSource ? { installedDocumentSource: availableInstalled.documentSource } : {}),
        ...(excludeFields ? { excludeFields } : {}),
        instance: placement.instance, surface: placement.ref.surface,
        groupBindings: access.board.context, asOf: request.asOf, provenance: [], readResource: request.readResource });
      return captured.kind === 'snapshot'
        ? { kind: 'snapshot', ref: placement.ref, title, preview: captured.preview }
        : { kind: 'failure', ref: placement.ref, title, errorCode: captured.errorCode,
          ...(estimatingView && captured.errorCode !== 'widget_resource_not_inspected' ? { estimateUnavailable: true } : {}) };
    }),
  );
  if (request.inspectSourcesOnly) {
    const unavailable = widgets.find(widget => widget?.estimateUnavailable);
    if (unavailable?.kind === 'failure') return { kind: 'failure', errorCode: unavailable.errorCode };
    return { kind: 'inspected' };
  }
  const removedRows = removed.map((instanceId): BoardReportSnapshotV1['widgets'][number] => ({ kind: 'failure',
    ref: { surface: placements[0]!.ref.surface, instanceId }, title: 'Widget', errorCode: 'report_widget_unavailable' }));
  const snapshot = BoardReportSnapshotV1Schema.parse({ v: 1, board: { id: access.board.id, name: access.board.name, revision: access.revision },
    asOf: request.asOf, widgets: [...widgets.filter(widget => widget !== null), ...removedRows] });
  const persisted = await request.persistSnapshot(snapshot);
  if (persisted.kind === 'failure') return persisted;
  const rendered = await request.renderArtifact(persisted.artifactId, snapshot);
  if (rendered.kind === 'failure') return rendered;
  const unavailableWidgets = snapshot.widgets.filter(widget => widget.kind === 'failure').length;
  return { kind: 'ready', artifactId: persisted.artifactId, ...(unavailableWidgets === 0 ? {} : { unavailableWidgets }), notification: {
    title: `${access.board.name} digest`, message: request.message?.trim() || boardDigestDefaultMessageV1(access.board.name), html: rendered.html,
    ...(request.channels ? { channels: [...request.channels] } : {}),
    ...(request.channelDestinations ? { channelDestinations: [...request.channelDestinations] } : {}),
    attachments: rendered.attachments,
  } };
}
