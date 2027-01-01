import type { ScmBackendId, ScmCapabilities, ScmRepoMode } from '@happier-dev/protocol';
import { readScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';

import { runWithScmBackendRegistryLease } from '../scmBackendCatalog';
import type { ScmBackendRegistry } from '../registry';
import { resolveScmSelectionOutcome } from '../resolveScmSelection';
import type {
    ScmWorkspaceIntegrationCheckoutDiscovery,
    ScmWorkspaceIntegrationWorkspaceLocationInspection,
} from '../types';
import type { ScmWorkspaceIntegrationWorkspaceLocationInspection as ScmWorkspaceIntegrationWorkspaceInspection } from '../types';

export type ScmWorkspaceIntegrationWorkspaceLocationResult = Readonly<{
    backendId: ScmBackendId;
    mode: ScmRepoMode;
    capabilities: ScmCapabilities;
    inspection: ScmWorkspaceIntegrationWorkspaceLocationInspection;
    repositoryIdentity?: ScmHostingRepositoryIdentityV1;
    parentRootPath?: string;
    workspaceLocationScm?: Readonly<{
        provider: NonNullable<ScmWorkspaceIntegrationWorkspaceInspection['scmProvider']>;
        rootPath: string;
    }>;
    checkoutDiscovery: readonly ScmWorkspaceIntegrationCheckoutDiscovery[];
    checkoutProviderKinds: readonly NonNullable<ScmWorkspaceIntegrationWorkspaceInspection['checkoutProviderKinds']>[number][];
}>;

function normalizeCheckoutDiscovery(
    inspection: ScmWorkspaceIntegrationWorkspaceInspection,
): readonly ScmWorkspaceIntegrationCheckoutDiscovery[] {
    if (inspection.checkoutDiscovery) {
        return inspection.checkoutDiscovery.map((entry) => {
            if (!entry.parentRootPath || entry.path
                && getPathRemainderWithinBase(entry.path, inspection.rootPath) === '') return entry;
            const { parentRootPath: _parentRootPath, ...discovery } = entry;
            return discovery;
        });
    }

    return (inspection.checkoutProviderKinds ?? []).map((kind) => ({ kind }));
}

type InspectionInput = Readonly<{
    candidatePath: string;
    registry?: ScmBackendRegistry;
    /** Accepted checkout registration requests hosting facts; ordinary location probes stay cheap. */
    includeRepositoryIdentity?: boolean;
    includeHostingProviders?: false;
    signal?: AbortSignal;
}>;

export type WorkspaceLocationInspectionOutcome =
    | Readonly<{ kind: 'inspected'; location: ScmWorkspaceIntegrationWorkspaceLocationResult }>
    | Readonly<{ kind: 'not_a_repository' | 'undetermined' }>;

export async function inspectWorkspaceLocationWithScmWorkspace(input: InspectionInput): Promise<ScmWorkspaceIntegrationWorkspaceLocationResult | null> {
    const outcome = await inspectWorkspaceLocationOutcome(input);
    return outcome.kind === 'inspected' ? outcome.location : null;
}

export async function inspectWorkspaceLocationOutcome(input: InspectionInput): Promise<WorkspaceLocationInspectionOutcome> {
    return runWithScmBackendRegistryLease(input.registry, async (registry) => {
        const resolved = await resolveScmSelectionOutcome({
            workingDirectory: input.candidatePath,
            cwd: input.candidatePath,
            registry,
        });
        if (resolved.kind !== 'selected') return { kind: resolved.kind };

        const workspaceIntegration = resolved.selection.backend.workspaceIntegration;
        if (!workspaceIntegration?.inspectWorkspaceLocation) {
            return { kind: 'undetermined' };
        }

        const inspection = await workspaceIntegration.inspectWorkspaceLocation({
            context: { ...resolved.context, ...(input.signal ? { signal: input.signal } : {}) },
        });
        if (!inspection) {
            return { kind: 'undetermined' };
        }

        const checkoutDiscovery = normalizeCheckoutDiscovery(inspection);
        const parentRootPath = checkoutDiscovery.find(entry => entry.parentRootPath)?.parentRootPath;
        let repositoryIdentity: ScmHostingRepositoryIdentityV1 | null = null;
        if (input.includeRepositoryIdentity) {
            const status = await resolved.selection.backend.statusSnapshot({
                context: { ...resolved.context, ...(input.signal ? { signal: input.signal } : {}) },
                request: { cwd: input.candidatePath, includeWorktreeStatus: false },
            });
            const snapshot = status.success ? status.snapshot : undefined;
            if (snapshot?.repo.isRepo && snapshot.repo.rootPath
                && getPathRemainderWithinBase(snapshot.repo.rootPath, inspection.rootPath) === '') {
                repositoryIdentity = readScmHostingRepositoryIdentity(snapshot.hostingProvider);
            }
        }

        const location: ScmWorkspaceIntegrationWorkspaceLocationResult = {
            backendId: resolved.selection.backend.id,
            mode: resolved.selection.mode,
            capabilities: resolved.selection.backend.getCapabilities({
                mode: resolved.selection.mode,
            }),
            inspection,
            ...(repositoryIdentity ? { repositoryIdentity } : {}),
            ...(parentRootPath ? { parentRootPath } : {}),
            workspaceLocationScm: inspection.scmProvider ? {
                provider: inspection.scmProvider,
                rootPath: inspection.rootPath,
            } : undefined,
            checkoutDiscovery,
            checkoutProviderKinds: checkoutDiscovery.map(({ kind }) => kind),
        };
        return { kind: 'inspected', location };
    }, {
        includeHostingProviders: input.includeRepositoryIdentity === true && input.includeHostingProviders !== false,
        cwd: input.candidatePath,
    });
}
