import * as React from 'react';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows';

import { useLocalSearchParams, useOpenAppSection, usePathname } from '@/components/appShell/workspace/destinationRoute';
import { WorkflowsGate } from '@/components/workflows/gating/WorkflowsGate';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { readTeamRouteAddress } from '@/components/settings/teams/teamRouteParams';
import { WorkflowBuiltinEditorHostScreen, WorkflowPluginEditorHostScreen } from './WorkflowCatalogEditorHostScreen';
import { WorkflowEditorHostScreen, type WorkflowEditorSource, type WorkflowSavedEntryIntent } from './WorkflowEditorHostScreen';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';
import { WorkflowRepositoryAddressRoute } from './WorkflowRepositoryAddressRoute';
import { readSessionRouteServerId } from '@/hooks/session/sessionRouteServerScope';
import { ServerCredentialAccountScopeBindingProvider, useServerCredentialAccountScopeDisplayBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';
import { WORKFLOW_IMPORT_LINK_PARAM } from '../preview/workflowImportLink';
import { WorkflowAccountLifetimeProvider } from '../workflowAccountScope';

const LazyWorkflowRepositoryEditorRoute = retryableLazy(() => import('./WorkflowRepositoryEditor')
    .then(module => ({ default: module.WorkflowRepositoryEditorRoute })));

/** Create and saved URLs are two identities of the same mounted editor. */
export function WorkflowEditorRoute(): React.ReactElement {
    const openSection = useOpenAppSection();
    const pathname = usePathname();
    const params = useLocalSearchParams<{
        id?: string | string[]; intent?: string | string[]; importJson?: string;
        reviewedRunSeedId?: string; newSessionDraftSeedId?: string; triggerWorkflowSeedId?: string;
        definitionDraftSeedId?: string; repositoryEditorSeedId?: string; repositoryEditorContextId?: string;
        projectSourceId?: string; machineId?: string; rootPath?: string; workflow?: string; purpose?: string; example?: string; builtin?: string;
        agentRevisionSeedId?: string; debugRunSeedId?: string;
        serverId?: string | string[]; teamId?: string | string[];
    }>();
    const serverId = readSessionRouteServerId(params);
    // A same-Account credential recheck retires authority, not the mounted draft.
    // Unknown, signed-out and different-Account resolutions cannot inherit its bytes.
    const home = useServerCredentialAccountScopeDisplayBinding(serverId);
    const { displayBinding, resolution } = home;
    if (serverId && !displayBinding) return <WorkflowsGate>{resolution.kind === 'resolving'
        ? <SurfaceStateCard kind="loading" title={t('workflows.editor.loadingTitle')} />
        : <WorkflowMissingDefinitionState testID="workflow-detail-unavailable"
            onOpenCollection={() => openSection('/workflows', true)} />}</WorkflowsGate>;
    let source: WorkflowEditorSource;
    if (pathname === '/workflows/new') {
        const projectSourceId = typeof params.projectSourceId === 'string' ? params.projectSourceId : undefined;
        const machineId = typeof params.machineId === 'string' ? params.machineId : undefined;
        if (projectSourceId !== undefined || machineId !== undefined) {
            const workflow = typeof params.workflow === 'string' ? params.workflow : undefined;
            const contextId = typeof params.repositoryEditorContextId === 'string' ? params.repositoryEditorContextId : undefined;
            const validSource = workflow !== undefined ? parseWorkflowDefinitionRefV1(workflow)?.kind === 'repo'
                : params.workflow === undefined && (params.purpose === 'suite' || params.purpose === 'test' && contextId !== undefined);
            const onOpenCollection = () => openSection('/workflows', true);
            return <WorkflowsGate>{displayBinding && validSource
                ? <WorkflowRepositoryAddressRoute projectSourceId={projectSourceId} machineId={machineId}
                    rootPath={params.rootPath} lifetime={displayBinding} onOpenCollection={onOpenCollection}>
                    {project => <React.Suspense fallback={<SurfaceStateCard kind="loading" title={t('common.loading')} />}>
                        <LazyWorkflowRepositoryEditorRoute
                            key={JSON.stringify([displayBinding.scope.serverId, displayBinding.scope.accountId, project.machineId, project.directory,
                                project.workspaceRefId, workflow, contextId])}
                            project={project} workflow={workflow} contextId={contextId} lifetime={displayBinding} />
                    </React.Suspense>}
                </WorkflowRepositoryAddressRoute>
                : <WorkflowMissingDefinitionState testID="workflow-detail-unavailable" onOpenCollection={onOpenCollection} />}</WorkflowsGate>;
        }
        if (typeof params.repositoryEditorSeedId === 'string') {
            return <WorkflowsGate>{displayBinding ? <React.Suspense fallback={<SurfaceStateCard kind="loading" title={t('common.loading')} />}>
                <LazyWorkflowRepositoryEditorRoute seedId={params.repositoryEditorSeedId} lifetime={displayBinding} />
            </React.Suspense>
                : <WorkflowMissingDefinitionState testID="workflow-detail-unavailable"
                    onOpenCollection={() => openSection('/workflows', true)} />}</WorkflowsGate>;
        }
        // Only opaque seed handles travel in the URL; private definition and
        // placement remain in the existing Account-scoped temporary store.
        const seed = (value: string | undefined) => typeof value === 'string' && value.length > 0 ? value : undefined;
        const reviewedRunSeedId = seed(params.reviewedRunSeedId);
        const newSessionDraftSeedId = seed(params.newSessionDraftSeedId);
        const triggerWorkflowSeedId = seed(params.triggerWorkflowSeedId);
        const teamCreation = readTeamRouteAddress({ serverId: serverId ?? undefined, teamId: params.teamId });
        source = {
            kind: 'new',
            ...(params.purpose === 'suite' ? { purpose: 'suite' as const } : {}),
            ...(teamCreation ? { teamCreation } : {}),
            ...(typeof params.example === 'string' ? { exampleKey: params.example } : {}),
            ...(typeof params.builtin === 'string' ? { builtinId: params.builtin } : {}),
            ...(params.importJson === '1' ? { requestImport: true as const }
                : params.importJson === WORKFLOW_IMPORT_LINK_PARAM ? { requestImport: true as const, importFromLink: true as const } : {}),
            ...(reviewedRunSeedId === undefined ? {} : { reviewedRunSeedId }),
            ...(newSessionDraftSeedId === undefined ? {} : { newSessionDraftSeedId }),
            ...(triggerWorkflowSeedId === undefined ? {} : { triggerWorkflowSeedId }),
            ...(typeof params.definitionDraftSeedId === 'string' ? { definitionDraftSeedId: params.definitionDraftSeedId } : {}),
        };
    } else {
        const definitionId = Array.isArray(params.id) ? params.id[0] : params.id;
        const rawIntent = Array.isArray(params.intent) ? params.intent[0] : params.intent;
        const intent: WorkflowSavedEntryIntent | undefined = rawIntent === 'run' || rawIntent === 'schedule' ? rawIntent : undefined;
        if (definitionId === undefined || definitionId.length === 0) {
            return <WorkflowsGate><WorkflowMissingDefinitionState testID="workflow-detail-invalid"
                onOpenCollection={() => openSection('/workflows', true)} /></WorkflowsGate>;
        }
        const reference = parseWorkflowDefinitionRefV1(definitionId);
        if (reference?.kind === 'plugin') {
            return <WorkflowsGate><WorkflowAccountLifetimeProvider value={serverId ? displayBinding : undefined}>
                <WorkflowPluginEditorHostScreen workflow={definitionId} {...(intent === 'run' ? { intent } : {})} />
            </WorkflowAccountLifetimeProvider></WorkflowsGate>;
        }
        if (reference?.kind === 'builtin') {
            return <WorkflowsGate><WorkflowAccountLifetimeProvider value={serverId ? displayBinding : undefined}>
                <WorkflowBuiltinEditorHostScreen workflow={definitionId} {...(intent === 'run' ? { intent } : {})} />
            </WorkflowAccountLifetimeProvider></WorkflowsGate>;
        }
        source = {
            kind: 'saved', definitionId,
            ...(intent === undefined ? {} : { intent }),
            ...(typeof params.agentRevisionSeedId === 'string' ? { agentRevisionSeedId: params.agentRevisionSeedId } : {}),
            ...(typeof params.debugRunSeedId === 'string' && params.debugRunSeedId.length > 0
                ? { debugRunSeedId: params.debugRunSeedId } : {}),
        };
    }
    const editor = <WorkflowEditorHostScreen source={source}
        {...(serverId ? { accountLifetime: displayBinding } : {})} />;
    return <WorkflowsGate>{serverId ? <ServerCredentialAccountScopeBindingProvider serverId={serverId} state={home}>
        {editor}
    </ServerCredentialAccountScopeBindingProvider> : editor}</WorkflowsGate>;
}
