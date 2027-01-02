import { resolveProjectDefinitionV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectDefinitionCompositionV1';
import type { ProjectSetupReadV1 } from '@happier-dev/protocol/projects/projectSetupV1';
import type { ProjectManifestInspectionSnapshot } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import type { ProjectAccountOrganizationV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import type { ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import type { HomeReadConnection } from '@/api/client/retryHomeOperation';
import { readProjectManifest } from './projectManifestFile';
import { readAcceptedProjectSetupForProject } from './projectAcceptedSetup';

export type PendingProjectSharedSetupInput = NonNullable<Parameters<typeof resolveProjectDefinitionV1>[0]['pendingSharedSetup']>;

/** Raw repository authoring and effective execution share one selected protected-detail read. */
export async function readProjectEffectiveDefinition(input: Readonly<{
    root: string; serverHttpBaseUrl: string;
    project: Readonly<{ serverId: string; projectId: string }>; signal?: AbortSignal;
    homeConnection?: HomeReadConnection;
    /** The Project's organization row when its caller already read it, null when there is none. */
    organization?: ProjectAccountOrganizationV1 | null;
    repositorySnapshot?: ProjectManifestInspectionSnapshot | Promise<ProjectManifestInspectionSnapshot>;
    pendingSharedSetup?: PendingProjectSharedSetupInput;
}> & (Readonly<{ acceptedSetup: ProjectSetupReadV1; account?: ProjectAccountRowsInput }>
    | Readonly<{ acceptedSetup?: undefined; account: ProjectAccountRowsInput }>)) {
    const [snapshotOutcome, acceptedSetupOutcome] = await Promise.allSettled([
        input.repositorySnapshot ? Promise.resolve(input.repositorySnapshot) : readProjectManifest({ root: input.root }),
        input.acceptedSetup ? Promise.resolve(input.acceptedSetup) : readAcceptedProjectSetupForProject(input),
    ]);
    if (snapshotOutcome.status === 'rejected') throw snapshotOutcome.reason;
    const snapshot = snapshotOutcome.value;
    if (snapshot.document?.status === 'invalid') throw Object.assign(new Error('invalid_manifest'), { code: 'invalid_manifest' });
    if (acceptedSetupOutcome.status === 'rejected') throw acceptedSetupOutcome.reason;
    const acceptedSetup = acceptedSetupOutcome.value;
    if (acceptedSetup.kind === 'unavailable') throw Object.assign(new Error(acceptedSetup.code), { code: acceptedSetup.code });
    const effectiveDefinition = resolveProjectDefinitionV1({ repositoryManifest: snapshot.document?.manifest ?? null, ...acceptedSetup,
        ...(input.pendingSharedSetup ? { pendingSharedSetup: input.pendingSharedSetup } : {}) });
    return { snapshot, acceptedSetup, effectiveDefinition };
}
