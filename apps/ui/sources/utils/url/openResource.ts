import { buildTriageResourceSubPathV1, TRIAGE_APP_PAGE_DESTINATION_V1 } from '@happier-dev/triage-protocol/v1';
import type { PluginUiHostOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/contributions/ui/resourceLinks';
import * as React from 'react';
import type { PluginUiResourceIntentV1, PluginUiOpenResourceIntentV1 } from '@happier-dev/protocol/plugins/ui';
import { qualifyPluginContributionReferenceV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import {
  usePluginSurfaceDestinationNavigationBinding,
  type PluginSurfaceDestinationNavigationBinding,
} from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { selectPluginSurfacePlacementsByDestination, selectRenderablePluginResourceLinkPlacements } from '@/sync/domains/plugins/ui/surfacePlacementSelectors';
import { storage } from '@/sync/domains/state/storageStore';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveWorkspaceRefById } from '@/sync/domains/workspaces/workspaceRefs';
import { readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { requestOpenExternalUrl } from './requestOpenExternalUrl';
import { useDestinationInstanceKey } from '@/components/appShell/workspace/destinationInstanceContext';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { readBrowserLoopbackAddressPort, resolveExternalUrlTargetFromInput } from '@/sync/domains/browser/shell/address';
import { selectChatLinkEngineOverride } from '@/sync/domains/browser/adapters/selection';
import { BrowserWorkspaceOpenResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { buildCredentialsSecretRoute } from '@/components/settings/connectedServices/collection/connectedServicesCollectionRoutes';
import { artifactResourceRoute, automationResourceRoute } from './resourceRoute';
import { reviewViewRoute } from '@/components/artifacts/artifactViewRoute';
import { WorkspaceFileOpenInputSchema } from '@happier-dev/protocol/actions/workspaceActionFamily';

const execute = createFrontDoorActionExecute();
let chatLinkSequence = 0;

const RESOURCE_LINK_PATTERN_CACHE_LIMIT = 64;
const resourceLinkPatternCache = new Map<string, RegExp>();

function getCachedResourceLinkPattern(pattern: string): RegExp {
  const existing = resourceLinkPatternCache.get(pattern);
  if (existing) {
    existing.lastIndex = 0;
    return existing;
  }
  const compiled = new RegExp(pattern);
  if (resourceLinkPatternCache.size >= RESOURCE_LINK_PATTERN_CACHE_LIMIT) {
    const oldestKey = resourceLinkPatternCache.keys().next().value;
    if (oldestKey !== undefined) resourceLinkPatternCache.delete(oldestKey);
  }
  resourceLinkPatternCache.set(pattern, compiled);
  return compiled;
}

export type OpenResourceContext = Readonly<{
  sessionId?: string;
  serverId?: string;
  accountScope?: ServerAccountScope;
  chatLink?: boolean;
  scopeId?: string;
  navigation?: Pick<PluginSurfaceDestinationNavigationBinding, 'targetKind' | 'projection' | 'openSurface'> | null;
  /** An explicit catalog overrides the navigation scope's resource catalog. */
  projection?: PluginUiProjectionModel | null;
  openExternal?: (url: string) => Promise<boolean>;
}>;

export function hasInAppResourceHandler(projection: PluginUiProjectionModel | null): boolean {
  return projection !== null && selectRenderablePluginResourceLinkPlacements(projection).length > 0;
}

export type OpenResourceOutcome = Readonly<{ status: 'inApp' | 'external' | 'unavailable' }>;

/** Resolve the requested checkout in the admitted requester's Account census. */
export function resolveWorkspaceFileResource(resource: Extract<PluginUiHostOpenResourceIntentV1, { kind: 'workspace_file' }>, scope: ServerAccountScope | undefined) {
  if (!scope) return null;
  const rows = readCurrentProjectAccountRows(storage.getState());
  if (!rows || !areServerAccountScopesEqual(rows.scope, scope)) return null;
  const checkout = resolveWorkspaceRefById(rows.workspaceRefs, resource.workspaceId, scope.serverId);
  if (checkout.kind !== 'resolved' || checkout.ref.machineId !== resource.machineId) return null;
  const { id, rootPath, serverId, machineId } = checkout.ref;
  const file = WorkspaceFileOpenInputSchema.safeParse({
    target: { kind: 'project', workspaceRefId: id, serverId, machineId, rootPath },
    // A viewer names a file by its full path when its Session works further down in the checkout.
    path: resolvePathRelativeToRoot({ path: resource.path, root: rootPath, preservePathSpelling: true }) ?? resource.path,
    view: 'view', ...(resource.viewer ? { viewer: resource.viewer } : {}),
    ...(resource.filePosition ? { filePosition: resource.filePosition } : {}),
  });
  return file.success ? file.data : null;
}

type PullRequestPublicationRouteV1 = Extract<
  PluginUiHostOpenResourceIntentV1,
  { kind: 'pullRequest'; publishReview: unknown }
> & Readonly<{ publishReview: Readonly<{ roundOrdinal?: number; verdict?: 'requestChanges' }> }>;
type ReviewTaskRouteV1 = Extract<PluginUiHostOpenResourceIntentV1, { kind: 'artifact'; task: unknown }>;

async function openResourceUrl(
  url: string,
  kind: PluginUiResourceIntentV1['kind'] | undefined,
  context?: OpenResourceContext,
): Promise<OpenResourceOutcome> {
  const external = async (): Promise<OpenResourceOutcome> => {
    const opened = await (context?.openExternal ? context.openExternal(url) : requestOpenExternalUrl(url));
    return { status: opened ? 'external' : 'unavailable' };
  };
  const chatContext = kind === undefined && context?.chatLink ? context : undefined;
  const target = chatContext ? resolveExternalUrlTargetFromInput(url) : null;
  // Machine-local chat URLs belong to the Session's browser, even if a link pattern matches.
  if (target?.kind !== 'externalUrl' || !readBrowserLoopbackAddressPort(target.url)) {
    const contributed = await openContributedResource(url, kind, context);
    if (contributed) return contributed;
  }
  if (chatContext) {
    const unavailable = async (): Promise<OpenResourceOutcome> => {
      const [{ Modal }, { t }] = await Promise.all([import('@/modal'), import('@/text')]);
      Modal.alert(t('common.error'), t('browserLaunchpad.status.unavailableGeneric'));
      return { status: 'unavailable' };
    };
    const engineOverride = target && selectChatLinkEngineOverride(target, storage.getState().localSettings.chatLinkOpenLocation);
    if (!target || !engineOverride) return external();
    if (!chatContext.scopeId) return unavailable();
    try {
      const result = await execute('browser.workspace.open', {
        scopeId: chatContext.scopeId, commandId: `chat-link:${Date.now()}:${++chatLinkSequence}`, target, engineOverride,
      }, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: chatContext.serverId, defaultSessionId: chatContext.sessionId });
      if (!result.ok) {
        const { presentActionTurnedOffNoticeIfOff } = await import('@/sync/ops/actions/actionTurnedOffNotice');
        return presentActionTurnedOffNoticeIfOff(result, 'browser.workspace.open')
          ? { status: 'unavailable' } : unavailable();
      }
      const opened = BrowserWorkspaceOpenResultV1Schema.safeParse(result.result);
      if (!opened.success || opened.data.status !== 'dispatched') return unavailable();
      return { status: opened.data.outcome === 'workspaceTab' ? 'inApp' : 'external' };
    } catch {
      return unavailable();
    }
  }
  return external();
}

async function openContributedResource(
  url: string,
  kind: PluginUiResourceIntentV1['kind'] | undefined,
  context?: OpenResourceContext,
): Promise<OpenResourceOutcome | undefined> {
  if (!context?.navigation || storage.getState().settings.scmResourceOpenLocation === 'github') return undefined;
  const scopedProjection = context.projection === undefined ? context.navigation.projection : context.projection;
  const scoped = scopedProjection === undefined ? readCurrentAppShellPluginUiProjection() : scopedProjection;
  const matchesIn = (catalog: PluginUiProjectionModel, targetKind: 'session' | 'app') => selectRenderablePluginResourceLinkPlacements(catalog)
    .filter(placement => placement.binding.targetKind === targetKind)
    .flatMap(placement => (placement.resourceLinks ?? []).flatMap(link => {
      if (kind !== undefined && link.kind !== kind) return [];
      const match = getCachedResourceLinkPattern(link.urlPattern).exec(url);
      return match?.[0] === url ? [{ pluginId: placement.pluginId, ...link }] : [];
    }));
  // A Session handler wins. A Session scope's catalog holds only that Session's handlers, so an app handler
  // comes from the app catalog; the Session binding opens it through its enclosing app navigation.
  const sessionScope = context.navigation.targetKind === 'session';
  const sessionMatches = sessionScope && scoped ? matchesIn(scoped, 'session') : [];
  const projection = sessionMatches.length > 0 ? scoped : sessionScope ? readCurrentAppShellPluginUiProjection() : scoped;
  if (!projection) return undefined;
  const matches = sessionMatches.length > 0 ? sessionMatches : matchesIn(projection, 'app');
  // Contributions offer a handler; declaration order never appoints a winner.
  if (matches.length !== 1) return undefined;
  const match = matches[0]!;
  const destination = qualifyPluginContributionReferenceV1(match.destination, match.pluginId);
  const placements = selectPluginSurfacePlacementsByDestination(projection, destination);
  if (placements.length !== 1) return undefined;
  try {
    const result = await context.navigation.openSurface({
      destination,
      ...(placements[0]!.binding.instancePolicy === 'multiple' ? { instanceKey: url } : {}),
      input: { resource: { kind: match.kind, url } },
    });
    if (result.ok) return { status: 'inApp' };
    // A refusal (for example a cancelled handoff) is not an unavailable renderer.
    if (result.code !== 'unavailable') return { status: 'unavailable' };
  } catch {
    return { status: 'unavailable' };
  }
  return undefined;
}

export async function requestOpenResourceUrl(url: string, context?: OpenResourceContext): Promise<boolean> {
  return (await openResourceUrl(url, undefined, context)).status !== 'unavailable';
}

export async function requestOpenResource(
  resource: PluginUiOpenResourceIntentV1 | PullRequestPublicationRouteV1 | ReviewTaskRouteV1,
  context?: OpenResourceContext,
): Promise<boolean> {
  return (await requestOpenResourceOutcome(resource, context)).status !== 'unavailable';
}

/** Preserve the actual destination for Actions; an external recovery did not open a workspace tab. */
export async function requestOpenResourceOutcome(
  resource: PluginUiOpenResourceIntentV1 | PullRequestPublicationRouteV1 | ReviewTaskRouteV1,
  context?: OpenResourceContext,
): Promise<OpenResourceOutcome> {
  if (resource.kind === 'external_url') {
    const opened = await (context?.openExternal ?? requestOpenExternalUrl)(resource.url);
    return { status: opened ? 'external' : 'unavailable' };
  }
  // A share sheet belongs to the plugin page that asks for it, not to an address.
  if (resource.kind === 'design_repo_work' || resource.kind === 'artifact_shared_folder' || (resource.kind === 'artifact' && 'presentation' in resource)) return { status: 'unavailable' };
  if (resource.kind === 'workspace_source_control') {
    const scope = context?.accountScope;
    if (!scope) return { status: 'unavailable' };
    const [{ router }, { buildProjectRouteHref }] = await Promise.all([
      import('expo-router'),
      import('@/components/projects/detail/projectRouteState'),
    ]);
    const rows = readCurrentProjectAccountRows(storage.getState());
    if (!rows || !areServerAccountScopesEqual(rows.scope, scope)) return { status: 'unavailable' };
    const checkout = resolveWorkspaceRefById(rows.workspaceRefs, resource.workspaceId, scope.serverId);
    if (checkout.kind !== 'resolved' || checkout.ref.machineId !== resource.machineId) return { status: 'unavailable' };
    const { id, rootPath, serverId } = checkout.ref;
    if (resource.folderPath !== undefined) {
      const [{ selectWorkspaceFolderForCommit }, { workspaceScopeFromProject }] = await Promise.all([
        import('@/hooks/workspaces/scm/workspaceScmSnapshot'),
        import('@/sync/domains/workspaces/workspaceScope'),
      ]);
      await selectWorkspaceFolderForCommit(workspaceScopeFromProject(checkout.ref, rootPath), resource.folderPath);
    }
    router.push(buildProjectRouteHref({
      workspaceRefId: id, serverId, segment: 'changes',
      ...(resource.folderPath === undefined ? { companion: 'git' as const } : { commitFolder: resource.folderPath }),
      activeRootPath: rootPath, defaultRootPath: rootPath,
    }));
    return { status: 'inApp' };
  }
  if (resource.kind === 'saved_secret') {
    if (!context?.serverId) return { status: 'unavailable' };
    const { router } = await import('expo-router');
    router.push(buildCredentialsSecretRoute({ ref: resource.ref, serverId: context.serverId }) as never);
    return { status: 'inApp' };
  }
  if (resource.kind === 'artifact' && 'task' in resource) {
    if (!context?.serverId) return { status: 'unavailable' };
    const { router } = await import('expo-router');
    router.push(reviewViewRoute(resource.artifactId, { serverId: context.serverId, task: resource.task }) as never);
    return { status: 'inApp' };
  }
  if (resource.kind === 'artifact' || resource.kind === 'automation') {
    const { router } = await import('expo-router');
    router.push((resource.kind === 'artifact' ? artifactResourceRoute(resource, context?.serverId)
      : automationResourceRoute(resource, context?.serverId)) as never);
    return { status: 'inApp' };
  }
  if (resource.kind === 'pullRequest' && 'publishReview' in resource) {
    // The publication form is a specific App destination, independent of the preference for ordinary PR links.
    const { reviewId, commentIds, roundOrdinal, verdict } = resource.publishReview;
    // Keep the strictly parsed resource compatible with existing Triage builds.
    const opened = await context?.navigation?.openSurface({
      destination: TRIAGE_APP_PAGE_DESTINATION_V1,
      subPath: buildTriageResourceSubPathV1({ kind: resource.kind, url: resource.url }),
      input: {
        resource: { ...resource, publishReview: { reviewId, commentIds } },
        ...(roundOrdinal === undefined && verdict === undefined ? {} : { reviewPublication: {
          ...(roundOrdinal === undefined ? {} : { roundOrdinal }),
          ...(verdict === undefined ? {} : { verdict }),
        } }),
      },
    }, context.accountScope);
    return { status: opened?.ok ? 'inApp' : 'unavailable' };
  }
  return openResourceUrl(resource.url, resource.kind, context);
}

export function useOpenResource(context?: Readonly<{ sessionId?: string; serverId?: string; expectedAccountId?: string; chatLink?: boolean }>) {
  const navigation = usePluginSurfaceDestinationNavigationBinding();
  const sessionId = context?.sessionId;
  const serverId = context?.serverId;
  const expectedAccountId = context?.expectedAccountId;
  const chatLink = context?.chatLink;
  const instanceKey = useDestinationInstanceKey();
  const scopeId = sessionId ? createSessionPaneScopeId(sessionId, serverId, instanceKey) : undefined;
  const openResource = React.useCallback((resource: PluginUiOpenResourceIntentV1 | PullRequestPublicationRouteV1) => {
    return requestOpenResource(resource, { navigation, sessionId, serverId,
      ...(serverId && expectedAccountId ? { accountScope: { serverId, accountId: expectedAccountId } } : {}),
      ...(expectedAccountId === undefined ? {} : { openExternal: (url) => requestOpenExternalUrl(url, { serverId, expectedAccountId }) }) });
  }, [navigation, serverId, sessionId, expectedAccountId]);
  const openResourceUrl = React.useCallback((url: string) => (
    requestOpenResourceUrl(url, { navigation, sessionId, serverId, chatLink, scopeId })
  ), [navigation, serverId, sessionId, chatLink, scopeId]);
  return { openResource, openResourceUrl };
}
