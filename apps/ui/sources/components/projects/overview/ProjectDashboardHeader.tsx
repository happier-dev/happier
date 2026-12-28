import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import { buildWidgetSurfaceArtifactIdV1, type WidgetAreaLayoutSummaryV1 } from '@happier-dev/protocol/widgets';

import { showDocumentShareSheet } from '@/components/sharing/documents/showDocumentShareSheet';
import type { ShareSheetAnchor } from '@/components/sharing/presentShareSheet';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Modal } from '@/modal';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';
import { t } from '@/text';

import { useProjectSources } from '../sources/useProjectSources';
import { presentProjectSourceIssue } from '../sources/projectSourceIssue';
import { formatProjectSourceAddress } from '../sources/projectSourceAddress';
import { readSourceTeamId } from '../sources/ProjectSourcesRail';
import { projectDashboardDisplayName } from '../navigation/projectPageDisplay';
import {
  WidgetAreaLayoutBar,
  type WidgetAreaLayoutActions,
  type WidgetAreaLayoutLabels,
  type WidgetAreaLayoutOption,
} from '@/components/widgets/area/WidgetAreaLayoutBar';
import { useDeviceType } from '@/utils/platform/responsive';
import { confirmDashboardDelete } from './confirmDashboardDelete';
import { isWidgetAreaLayoutOutcomeUnknown, useProjectDashboards } from './useProjectDashboards';
import type { ProjectAttachedDashboardSelection } from '../detail/projectRouteState';
import type { ProjectAttachedDashboardRead } from '@/components/widgets/area/useProjectWidgetAreaBinding';

/** A Project calls its named layouts dashboards. */
const DASHBOARD_LABELS: WidgetAreaLayoutLabels = {
  get list() { return t('projects.dashboard.label'); },
  current: (name) => t('projects.dashboard.current', { name }),
  get create() { return t('projects.dashboard.create'); },
  get createEllipsis() { return t('projects.dashboard.createEllipsis'); },
  get defaultLayout() { return t('projects.dashboard.default'); },
  actions: (name) => t('projects.dashboard.actions', { name }),
  get rename() { return t('projects.dashboard.rename'); },
  moveBefore: (name) => t('projects.dashboard.moveBefore', { name }),
  moveAfter: (name) => t('projects.dashboard.moveAfter', { name }),
  get delete() { return t('projects.dashboard.delete'); },
  get deleteLabel() { return t('projects.dashboard.deleteLabel'); },
};

/** The route's dashboard id for a summary: omitted for the default Overview (its stable identity). */
export function projectDashboardRouteId(
  dashboard: WidgetAreaLayoutSummaryV1,
): string | null {
  return dashboard.surface.owner.kind === 'project'
    ? (dashboard.surface.owner.layoutId ?? null)
    : null;
}

/**
 * The Overview's dashboard header (12s3): the bar bound to the canonical dashboard Actions and the
 * route's selection, plus the one place an unconfirmed delete says so (lab `p-overview` STATES D4).
 * Switching is route navigation only; it writes no layout and grants nothing.
 */
export const ProjectDashboardHeader = React.memo(function ProjectDashboardHeader(
  props: Readonly<{
    workspaceRef: WorkspaceRefV1;
    activeRootPath: string;
    activeWorktreeId?: string | null;
    projectName: string;
    /** The route's selected named dashboard; null is the default Overview. */
    layoutId: string | null;
    attachedDashboard?: ProjectAttachedDashboardSelection;
    sharedDashboard?: ProjectAttachedDashboardRead;
  }>,
) {
  const serverId = props.workspaceRef.serverId;
  const projectKey = React.useMemo(
    () => projectWorkspaceRefV1(props.workspaceRef).projectKey,
    [props.workspaceRef, serverId],
  );
  // The mounted area owns selection; this bar sends its canonical Action only.
    const phone = useDeviceType() === 'phone';
    const dashboards = useProjectDashboards({
      serverId: serverId,
      projectKey,
    });
    const { lifetime } = dashboards;
    const scope = lifetime?.scope ?? null;
    const destination = React.useMemo(() => ({}), [scope?.accountId, scope?.serverId, projectKey,
      props.workspaceRef.id, props.workspaceRef.serverId, props.workspaceRef.machineId,
      props.activeRootPath, props.activeWorktreeId, props.layoutId,
      props.attachedDashboard?.sourceId, props.attachedDashboard?.artifactId]);
    const currentDestination = React.useRef(destination);
    currentDestination.current = destination;
    const mounted = React.useRef(true);
    React.useEffect(() => {
      mounted.current = true;
      return () => { mounted.current = false; };
    }, []);
    const captureDestination = React.useCallback(() => {
      if (!lifetime?.isCurrent()) return null;
      const isCurrent = () => mounted.current && currentDestination.current === destination && lifetime.isCurrent();
      return isCurrent() ? { isCurrent } : null;
    }, [destination, lifetime]);
    const [unconfirmedDelete, setUnconfirmedDelete] = React.useState<
      Readonly<{ name: string; destination: object }> | null
    >(null);
    // A refused create, rename, move or delete changed nothing: the one notice owner (the dashboards
    // hook) says why and offers Retry on the same dashboard. A rename re-asks with the name that
    // was typed. Only a delete that got no answer is reported here, as possibly done.
    const [sourcesDemanded, setSourcesDemanded] = React.useState(false);
    const sources = useProjectSources(
      scope ?? { serverId: serverId, accountId: '' },
      { enabled: sourcesDemanded && scope !== null, lifetime },
    );
    const list = dashboards.state.dashboards;
    const selected = props.attachedDashboard ? null :
      list.find(
        (entry) => projectDashboardRouteId(entry) === props.layoutId,
      ) ??
      null;
    const unavailableId = !props.attachedDashboard && props.layoutId !== null && scope && projectKey ? buildWidgetSurfaceArtifactIdV1({
      ...scope, owner: { kind: 'project', projectId: projectKey, layoutId: props.layoutId },
    }) : null;

    const stockName = projectDashboardDisplayName();
    // The default Overview is always an entry, even before the inventory answers: nothing jumps on arrival.
  // A preset this viewer has made their own carries the quiet dot (lab wgsaved R).
  const options = React.useMemo((): readonly WidgetAreaLayoutOption[] => [
    ...(list.length > 0
      ? list.map((entry) => ({ id: entry.artifactId, name: projectDashboardDisplayName(entry), isDefault: entry.isDefault, ...(entry.isEdited ? { edited: true } : {}) }))
      : [{ id: 'default', name: stockName, isDefault: true }]),
    // Until the inventory answers, the routed dashboard is unknown, not unavailable: it keeps its tab, pending.
    ...(!selected && unavailableId ? [dashboards.state.status === 'loading'
      ? { id: unavailableId, name: t('common.loading') }
      : { id: unavailableId, name: t('projects.dashboard.unavailable'), unavailable: true }] : []),
    ...(props.attachedDashboard && !list.some(entry => entry.artifactId === props.attachedDashboard?.artifactId)
      ? [{ id: props.attachedDashboard.artifactId, name: props.sharedDashboard ? projectDashboardDisplayName(props.sharedDashboard) : t('projects.dashboard.unavailable'),
          ...(props.sharedDashboard ? {} : { unavailable: true }) }] : []),
  ], [list, selected, unavailableId, dashboards.state.status, props.attachedDashboard?.artifactId, props.sharedDashboard, stockName]);

  const select = React.useCallback(
      async (artifactId: string) => {
        const captured = captureDestination();
        if (!captured) return;
        const entry = list.find(
          (candidate) => candidate.artifactId === artifactId,
        );
        if (entry) await dashboards.select(entry);
      },
      [captureDestination, dashboards, list],
    );

    const create = React.useCallback(async (draft?: string): Promise<void> => {
      const captured = captureDestination();
      if (!captured) return;
      const name = (
        await Modal.prompt(
          t('projects.dashboard.create'),
          t('projects.dashboard.createBody', { project: props.projectName }),
          {
            ...(draft ? { defaultValue: draft } : {}),
            placeholder: t('projects.dashboard.namePlaceholder'),
            confirmText: t('common.create'),
          },
        )
      )?.trim();
      if (!name || !captured.isCurrent()) return;
      const outcome = await dashboards.create(name, undefined, () => { void create(name); });
      if (outcome.ok && outcome.dashboard && captured.isCurrent()) await dashboards.select(outcome.dashboard);
    }, [captureDestination, dashboards, props.projectName]);

    const shared = props.attachedDashboard && props.sharedDashboard?.artifactId === props.attachedDashboard.artifactId
      ? props.sharedDashboard : null;
    const readDashboard = useEventCallback((artifactId: string) => list.find(entry => entry.artifactId === artifactId));
    const readSharedDashboard = useEventCallback(() => shared);
    const actions = React.useMemo((): WidgetAreaLayoutActions | null => {
      if (!scope) return null;
      // An attached shared dashboard offers only what this viewer's own access to that document admits:
      // edit renames it in place, owner/admin also share it. Its owner's inventory (attach, order,
      // delete) is never this viewer's to change.
      if (shared) {
        const canEdit = shared.access !== 'view';
        const canShare = shared.access === 'owner' || shared.access === 'admin';
        if (!canEdit) return null;
        const displayName = projectDashboardDisplayName(shared);
        const renameShared = async (dashboard: ProjectAttachedDashboardRead, draft?: string): Promise<void> => {
          const captured = captureDestination();
          if (!captured) return;
          const currentName = projectDashboardDisplayName(dashboard);
          const name = (await Modal.prompt(t('projects.dashboard.renameTitle'), undefined, {
            defaultValue: draft ?? currentName, placeholder: t('projects.dashboard.namePlaceholder'), confirmText: t('common.rename'),
          }))?.trim();
          if (!name || name === currentName || name === dashboard.name || !captured.isCurrent()) return;
          await dashboards.rename(dashboard, name, () => {
            const current = readSharedDashboard();
            if (current?.artifactId === dashboard.artifactId && current.access !== 'view'
                && areServerAccountScopesEqual(current.viewerScope, dashboard.viewerScope)) void renameShared(current, name);
          });
        };
        return {
          ...(canShare ? { share: (anchor?: ShareSheetAnchor) => {
            if (!captureDestination()) return;
            showDocumentShareSheet({ kind: 'widget-area-layout.v1', artifactId: shared.artifactId, scope: shared.viewerScope, name: displayName,
              ...(shared.access === 'owner' && projectKey ? { projectKey } : {}),
              subtitle: `${t('projects.dashboard.label')} · ${props.projectName}`, ...(anchor ? { anchor } : {}) });
          } } : {}),
          rename: () => renameShared(shared),
        };
      }
      if (!selected) return null;
      const displayName = projectDashboardDisplayName(selected);
      const at = list.indexOf(selected);
      const previous = at > 0 ? list[at - 1] : null;
      const next = at >= 0 && at < list.length - 1 ? list[at + 1] : null;
      const teamSources = sources.state.rows.filter(
        (source) =>
          readSourceTeamId(source) !== null,
      );
      return {
        share: async (anchor?: ShareSheetAnchor) => {
          const captured = captureDestination();
          if (!captured) return;
          const outcome = await dashboards.materializePreset(selected);
          if (!captured.isCurrent()) return;
          if (!outcome.ok) return;
          if (outcome.approvalPending || !outcome.dashboard) return;
          showDocumentShareSheet({
            kind: 'widget-area-layout.v1',
            artifactId: outcome.dashboard.artifactId,
            scope,
            name: projectDashboardDisplayName(outcome.dashboard),
            ...(projectKey ? { projectKey } : {}),
            subtitle: `${t('projects.dashboard.label')} · ${props.projectName}`,
            ...(anchor ? { anchor } : {}),
          });
        },
        attach: {
          header: t('projects.dashboard.attachHeaderAny'),
          sources: teamSources.map((source) => ({
            id: source.id,
            name: source.name,
            address: source.repository ? formatProjectSourceAddress(source.repository) : source.name,
            attached: (source.attachments ?? []).some(
              (attachment) =>
                attachment.purpose === 'dashboard' &&
                attachment.ref.artifactId === selected.artifactId,
            ),
          })),
          onToggle: async (sourceId) => {
            const captured = captureDestination();
            if (!captured) return;
            const source = teamSources.find(
              (candidate) => candidate.id === sourceId,
            );
            if (!source) return;
            const attached = (source.attachments ?? []).some(
              (attachment) =>
                attachment.purpose === 'dashboard' &&
                attachment.ref.artifactId === selected.artifactId,
            );
            let artifactId = selected.artifactId;
            if (!attached) {
              const outcome = await dashboards.materializePreset(selected);
              if (!outcome.ok || !outcome.dashboard || !captured.isCurrent()) return;
              artifactId = outcome.dashboard.artifactId;
            }
            const ref = { kind: 'doc' as const, artifactId };
            const outcome = await sources.controller.updateSource({
              attachment: attached ? { kind: 'detach', purpose: 'dashboard', ref }
                : { kind: 'attach', attachment: { purpose: 'dashboard', ref } },
            }, source);
            if (!outcome || outcome.ok || !captured.isCurrent() || isActionApprovalDeclinedErrorCode(outcome.error)) return;
            const issue = presentProjectSourceIssue(outcome.error, getServerProfileById(scope.serverId)?.name ?? scope.serverId);
            publishPresentationNotice({ key: 'widget-area-layout:attachment', severity: 'error',
              message: issue?.title ?? t('projects.sources.saveFailed') });
          },
          onDemand: () => setSourcesDemanded(true),
        },
        rename: () => {
          const rename = async (dashboard: WidgetAreaLayoutSummaryV1, draft?: string): Promise<void> => {
            const captured = captureDestination();
            if (!captured) return;
            const currentName = projectDashboardDisplayName(dashboard);
            const name = (
              await Modal.prompt(t('projects.dashboard.renameTitle'), undefined, {
                defaultValue: draft ?? currentName,
                placeholder: t('projects.dashboard.namePlaceholder'),
                confirmText: t('common.rename'),
              })
            )?.trim();
            if (!name || name === currentName || name === dashboard.name || !captured.isCurrent()) return;
            await dashboards.rename(dashboard, name, () => {
              const current = readDashboard(dashboard.artifactId);
              if (current) void rename(current, name);
            });
          };
          return rename(selected);
        },
        ...(previous
          ? {
              moveBefore: {
                name: projectDashboardDisplayName(previous),
                onPress: () => { void move(selected, previous.artifactId, 'before'); },
              },
            }
          : {}),
        ...(next
          ? {
              moveAfter: {
                name: projectDashboardDisplayName(next),
                onPress: () => { void move(selected, next.artifactId, 'after'); },
              },
            }
          : {}),
        delete: selected.isDefault
          ? { disabledReason: t('projects.dashboard.defaultProtected') }
          : {
              onPress: () => deleteSelected(selected),
            },
      };
      async function move(dashboard: WidgetAreaLayoutSummaryV1, anchorId: string, placement: 'before' | 'after'): Promise<void> {
        if (!captureDestination()) return;
        await dashboards.reorder(dashboard, { anchorId, placement }, () => {
          const current = readDashboard(dashboard.artifactId);
          if (current && readDashboard(anchorId)) void move(current, anchorId, placement);
        });
      }
      async function deleteSelected(dashboard: WidgetAreaLayoutSummaryV1): Promise<void> {
        const captured = captureDestination();
        if (!captured) return;
        const name = projectDashboardDisplayName(dashboard);
        if (!await confirmDashboardDelete(name) || !captured.isCurrent()) return;
        const outcome = await dashboards.remove(dashboard, () => {
          const current = readDashboard(dashboard.artifactId);
          if (current) void deleteSelected(current);
        }, true);
        if (!captured.isCurrent()) return;
        if (outcome.ok && outcome.approvalPending) return;
        if (!outcome.ok) {
          if (isWidgetAreaLayoutOutcomeUnknown(outcome.errorCode)) setUnconfirmedDelete({ name, destination });
          return;
        }
        setUnconfirmedDelete(null);
      }
    }, [
      captureDestination,
      destination,
      dashboards,
      list,
      props,
      readDashboard,
      readSharedDashboard,
      scope,
      selected,
      sources.controller,
      sources.state.rows,
      shared,
      stockName,
    ]);

    return (
      <View style={styles.header}>
        <WidgetAreaLayoutBar
          // A phone has no top tab naming the page, so the dashboard's name does.
          // Elsewhere the Project's tab already names the page: a dashboard's name is one section of it, never a second page title.
          heading={phone ? 'page' : 'section'}
          layouts={options}
          labels={DASHBOARD_LABELS}
          selectedId={props.attachedDashboard?.artifactId ?? selected?.artifactId ?? unavailableId ?? 'default'}
          onSelect={select}
          onCreate={
            scope
              ? () => {
                  void create();
                }
              : null
          }
          actions={actions}
          readFailure={dashboards.readFailure}
          testID="project-dashboards"
        />
        {unconfirmedDelete?.destination === destination ? (
          <AttentionBanner
            testID="project-dashboards.deleteUnknown"
            placement="inline"
            title={t('projects.dashboard.deleteUnknown', {
              name: unconfirmedDelete.name,
            })}
            description={t('projects.dashboard.deleteUnknownBody')}
            action={{
              label: t('projects.dashboard.check'),
              onPress: () => {
                setUnconfirmedDelete(null);
                void dashboards.reload();
              },
            }}
          />
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create(() => ({
  header: { gap: 12, minWidth: 0 },
}));
