import { createDeploymentMoveWorkflowV1, createDeploymentDataMoveWorkflowV1,
    type StatefulDeploymentMoveWorkflowInputV1 } from '@happier-dev/protocol/workflows/builtins/deploymentMoveV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import type { DeploymentEnvironmentContentV1, DeploymentEnvironmentDetailV1, DeploymentTargetLinkHeaderV1, DeploymentOwnServerContentV1, DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';

export type StatelessDeploymentMoveSourceIntentV1 = Extract<
    DeploymentOwnServerContentV1['sourceIntent'],
    { kind: 'repository' | 'stored' }
>;

/** The exact serving source (repository SHA or retained stored definition) and the service used to verify destination health. */
export function resolveStatelessDeploymentMoveSourceV1(receipt: DeploymentReceiptDetailV1,
    environment: Pick<DeploymentEnvironmentContentV1, 'template'>, selectedService: string | null = null): Readonly<{
    sourceIntent: StatelessDeploymentMoveSourceIntentV1;
    services: readonly string[];
    primaryService: string | null;
}> | Readonly<{ errorCode: 'deployment_move_has_local_data' }> | null {
    const content = receipt.content;
    if (content.platform !== undefined || (content.sourceIntent.kind !== 'repository' && content.sourceIntent.kind !== 'stored')) return null;
    if (environment.template?.data?.length || content.ownServer?.sources?.some(source =>
        source.namedVolumes?.length || source.sharedBinds.length)) {
        return { errorCode: 'deployment_move_has_local_data' };
    }
    // These are the effective services captured by native review, rather than the wizard's optional selectors.
    const services = [...new Set(content.ownServer?.approvedInputBasis?.services ?? [])];
    if (!services.length) return null;
    const primaryService = selectedService && services.includes(selectedService) ? selectedService
        : services.length === 1 ? services[0]! : null;
    return { sourceIntent: content.sourceIntent, services, primaryService };
}

export type StatelessDeploymentMoveWorkflowInput = Readonly<{
    kind?: 'stateless';
    serverId: string;
    environment: DeploymentEnvironmentDetailV1;
    sourceLink: DeploymentTargetLinkHeaderV1 & { source: { kind: 'host'; id: string } };
    sourceDeploymentId: string;
    sourceIntent: StatelessDeploymentMoveSourceIntentV1;
    primaryService: string;
    sourceMachineId: string;
    destination: Readonly<{ machineId: string; installationId: string }>;
    requestId: string;
}>;
export type { StatefulDeploymentMoveWorkflowInputV1 };
export type DeploymentMoveWorkflowInput = StatelessDeploymentMoveWorkflowInput | StatefulDeploymentMoveWorkflowInputV1;

function buildStatefulMove(input: StatefulDeploymentMoveWorkflowInputV1) {
    const reviewed = { ...input, deploy: { ...input.deploy, requestKey: input.deploy.requestKey ?? `${input.requestId}:deploy` },
        ...(input.teardown ? { teardown: { ...input.teardown, requestKey: input.teardown.requestKey ?? `${input.requestId}:teardown` } } : {}) };
    return { definition: createDeploymentDataMoveWorkflowV1(reviewed),
        inputs: { dataMove: projectNativeJsonValueForTransport(reviewed) } };
}

/** Author the public Move starter; all effects and continuation stay Workflow-owned. */
export function buildMoveWorkflowDefinition(input: StatelessDeploymentMoveWorkflowInput): ReturnType<typeof buildStatelessMove>;
export function buildMoveWorkflowDefinition(input: StatefulDeploymentMoveWorkflowInputV1): ReturnType<typeof buildStatefulMove>;
export function buildMoveWorkflowDefinition(input: DeploymentMoveWorkflowInput): ReturnType<typeof buildStatelessMove> | ReturnType<typeof buildStatefulMove>;
export function buildMoveWorkflowDefinition(input: DeploymentMoveWorkflowInput) {
    return input.kind === 'stateful' ? buildStatefulMove(input) : buildStatelessMove(input);
}

function buildStatelessMove(input: StatelessDeploymentMoveWorkflowInput) {
    const { environment, sourceLink, destination, requestId } = input;
    return {
        definition: createDeploymentMoveWorkflowV1(),
        inputs: { noLocalData: true, move: {
            serverId: input.serverId, environmentId: environment.environment.id,
            expectedRevision: environment.environment.revision, targetId: sourceLink.source.id,
            sourceLinkId: sourceLink.id, sourceLinkRevision: sourceLink.revision,
            sourceDeploymentId: input.sourceDeploymentId, sourceMachineId: input.sourceMachineId,
            destinationMachineId: destination.machineId, destinationInstallationId: destination.installationId,
            machines: sourceLink.members.map(member => member.machineId === input.sourceMachineId
                ? destination : { machineId: member.machineId, installationId: member.installationId }),
            sourceIntent: input.sourceIntent, primaryService: input.primaryService,
            bindings: environment.content?.bindings ?? [],
            linkRequestKey: `${requestId}:link`, deployRequestKey: `${requestId}:deploy`,
            teardownRequestKey: `${requestId}:teardown`, unlinkRequestKey: `${requestId}:unlink`,
        } },
    };
}
