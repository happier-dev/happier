import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';
import { DESIGN_STUDIO_ID, resolveDesignStudioArtifactPath } from '@happier-dev/plugins-design/studio-paths';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';

import { useOpenPageEditor, type OpenPageEditor } from '@/components/browser/pageEditor/openPageEditor';
import type { PageEditorOperationResult } from '@/sync/domains/browser/pageEdits/types';
import type { PluginSurfaceOpenHandler, PluginSurfaceOpenOutcome } from '@/components/plugins/surfaces/openPluginSurface';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createFrontDoorActionExecute, type FrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { DeploymentTestAddress } from './useDeploymentTestLinks';
import type { DeploymentVersionView } from './deploymentVersionViews';

type VisitorTest = Readonly<{ key: string; environment: DeploymentEnvironmentRefV1; comparisonVersionId: string; reach?: 'page'; pageAddress?: string }>;
type UnavailableReason = 'action_account_scope_changed' | 'deployment_access_denied' | 'version_unavailable'
    | 'design_not_kept' | 'design_on_another_home' | 'design_session_unavailable' | 'design_frame_unavailable'
    | 'design_surface_unavailable' | 'page_unavailable';

type Unavailable = Readonly<{ kind: null; reason: UnavailableReason }>;
type OpenOutcome = PluginSurfaceOpenOutcome | ActionExecuteFailure | Unavailable;
export type DeploymentAnotherRound = Unavailable
    | Readonly<{ kind: 'design'; open(): Promise<OpenOutcome> }>
    | Readonly<{ kind: 'livePage'; open(): Promise<PageEditorOperationResult> }>;

type Version = Pick<DeploymentVersionView, 'key' | 'environmentId' | 'mayChange' | 'choices' | 'links' | 'pageAddress'>;
type Input = Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    address: DeploymentTestAddress;
    version: Version;
    versionId: string;
}>;

function unavailable(reason: UnavailableReason): Unavailable {
    return { kind: null, reason };
}

function readFrameIds(result: unknown): readonly string[] {
    if (!result || typeof result !== 'object' || !('work' in result)) return [];
    const { work } = result;
    if (!work || typeof work !== 'object' || !('frames' in work)) return [];
    const { frames } = work;
    return frames && typeof frames === 'object' && !Array.isArray(frames) ? Object.keys(frames) : [];
}

export function prepareDeploymentAnotherRound(
    { lifetime, address, version, versionId }: Input,
    { openSurface, openPageEditor, execute }: Readonly<{ openSurface?: PluginSurfaceOpenHandler; openPageEditor: OpenPageEditor; execute: (...args: Parameters<FrontDoorActionExecute>) => Promise<ActionExecuteResult> }>,
): DeploymentAnotherRound {
    if (!lifetime?.isCurrent()) return unavailable('action_account_scope_changed');
    if (!version.mayChange || version.environmentId !== address.environmentId) return unavailable('deployment_access_denied');
    const choice = version.choices.find(({ id }) => id === versionId);
    if (!choice) return unavailable('version_unavailable');
    const { serverId, accountId } = lifetime.scope;
    const visitorTest: VisitorTest = { key: version.key, environment: { ...address, serverId }, comparisonVersionId: versionId,
        // What stands on the live page goes on there.
        ...(choice.value.kind === 'page' && version.pageAddress ? { reach: 'page' as const, pageAddress: version.pageAddress } : {}) };
    const design = version.links?.designs?.find(link => link.versionId === versionId);
    if (design) {
        if (!areServerProfileIdentifiersEquivalent(design.ref.serverId, serverId)) return unavailable('design_on_another_home');
        const subPath = resolveDesignStudioArtifactPath(DESIGN_WORK_ARTIFACT_KIND_V1, design.ref.artifactId);
        if (!openSurface || !subPath) return unavailable('design_surface_unavailable');
        return { kind: 'design', async open() {
            if (!lifetime.isCurrent()) return unavailable('action_account_scope_changed');
            const abort = new AbortController();
            const retirement = lifetime.onRetire(() => abort.abort());
            try {
                const read = await execute(ACTION_INVOKE_ACTION_ID_V1, {
                    action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.read },
                    input: { ref: design.ref, revision: design.revision },
                }, { surface: 'ui', serverId, expectedAccountId: accountId, signal: abort.signal });
                if (!read.ok) return read;
                if (abort.signal.aborted) return unavailable('action_account_scope_changed');
                const frames = readFrameIds(read.result);
                const frameId = design.frameId ?? (frames.length === 1 ? frames[0] : undefined);
                if (!frameId || !frames.includes(frameId)) return unavailable('design_frame_unavailable');
                const sessionId = version.links?.session?.id;
                if (!sessionId) return unavailable('design_session_unavailable');
                return await openSurface({
                    destination: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_STUDIO_ID },
                    subPath,
                    input: { visitorImprovement: { sessionId, revision: design.revision, frameId, visitorTest } },
                }, lifetime.scope);
            } finally {
                retirement.dispose();
            }
        } };
    }
    if (choice.value.kind !== 'page') return unavailable('design_not_kept');
    const pageAddress = version.pageAddress;
    if (!pageAddress) return unavailable('page_unavailable');
    return { kind: 'livePage', open: () => openPageEditor({
        ...address, address: pageAddress, from: { key: version.key, versionId },
        visitorTest: { ...visitorTest, reach: 'page', pageAddress },
    }) };
}

const executeAnotherRoundAction = createFrontDoorActionExecute();

/** What going on from each version of this test opens. */
export function useDeploymentAnotherRound(input: Omit<Input, 'versionId'>): (versionId: string) => DeploymentAnotherRound {
    const openSurface = usePluginSurfaceDestinationNavigationBinding()?.openSurface;
    const openPageEditor = useOpenPageEditor(input.lifetime);
    return (versionId) => prepareDeploymentAnotherRound({ ...input, versionId }, { openSurface, openPageEditor, execute: executeAnotherRoundAction });
}
