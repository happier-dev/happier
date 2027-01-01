import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { DeploymentOwnServerContentV1Schema, type DeploymentOwnServerContentV1, type DeploymentEnvironmentDetailV1, type DeploymentMachineResultV1, type DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import { createNativeComposeLifecycle } from '@/daemon/local/services/launch/nativeComposeLifecycle';
import { deploymentSecretMarkForEnvironment } from '@/deployments/secrets/environmentSecretAnchor';
import { createDeploymentExecEnvPortForHost } from '@/deployments/secrets/deploymentExecEnvPort';
import { prepareEnvironmentSecretBindingsForLaunch } from '@/deployments/secrets/prepareEnvironmentSecretBindingsForLaunch';
import { createDeploymentSourceMaterializationPort } from './exactCommitRelease';
import type { OwnServerDeploymentRuntime, OwnServerDeploymentTargetHostInput } from './ownServerDeploymentTarget';
import { createOwnServerNativeImageAcquisition } from './nativeImageAcquisition';
import { admitOwnServerDeploymentTargetLink } from './ownServerTargetAdmission';
import { DEFAULT_DEPLOYMENT_ON_FAILURE_V1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { settleDeploymentCleanup } from '@/deployments/settleDeploymentCleanup';
import { requireOpenedDeploymentEnvironmentForHost } from '../../readEnvironmentForHost';

export const DEFAULT_OWN_SERVER_DEPLOYMENT_ON_FAILURE = DEFAULT_DEPLOYMENT_ON_FAILURE_V1;

/** Prepare an admitted candidate with the same installed acquisition and native codec as review. */
export async function prepareOwnServerDeploymentCandidate(input: Readonly<{
    environment: DeploymentEnvironmentDetailV1; targetLinkId: string; machineId: string;
    sourceIntent?: DeploymentSourceIntentV1;
    services?: string[];
    sha?: string;
    retainedFolderReceipt?: import('./ownServerDeploymentTarget').OwnServerDeploymentReceipt;
    onFailure?: DeploymentOwnServerContentV1['onFailure'];
    stageContent(sourceIntent: DeploymentSourceIntentV1, sourceRepository?: DeploymentOwnServerContentV1['sourceRepository']): Promise<string>;
    runtime: OwnServerDeploymentRuntime; context: ActionExecutorContext;
    readReferenceEnvironment?: OwnServerDeploymentTargetHostInput['readEnvironment'];
    readPreviewDomain?: OwnServerDeploymentTargetHostInput['readPreviewDomain'];
    machineResults?: readonly DeploymentMachineResultV1[];
}>): Promise<DeploymentOwnServerContentV1> {
    const refuse = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    const environment = requireOpenedDeploymentEnvironmentForHost(input.environment);
    const link = environment.targetLinks.find(item => item.targetLink.id === input.targetLinkId)?.targetLink;
    if (!link) return refuse('target_mismatch');
    admitOwnServerDeploymentTargetLink(link, input.machineId, environment.environment.buildMachineId);
    if (environment.environment.buildMachineId !== input.machineId) return refuse('unsupported');
    if (!input.runtime.acquireCandidate) return refuse('unsupported');
    const runtime = await input.runtime.acquireCandidate({ environmentId: environment.environment.id, targetLinkId: input.targetLinkId,
        ...(input.sourceIntent ? { sourceIntent: input.sourceIntent } : {}), ...(input.sha ? { sha: input.sha } : {}),
        retainedFolderReceipt: input.retainedFolderReceipt, stageContent: input.stageContent, context: input.context, readReferenceEnvironment: input.readReferenceEnvironment,
        readPreviewDomain: input.readPreviewDomain }, environment);
    try {
        const port = createDeploymentSourceMaterializationPort({ admit: async () => ({ ...runtime.source,
            assertCurrent: runtime.assertSourceCurrent }) });
        const signal = input.context.signal ?? new AbortController().signal;
        const source = await port.materialize({ environmentId: environment.environment.id, deploymentId: runtime.source.deploymentId }, signal ? { signal } : undefined);
        try {
            const intent = runtime.sourceIntent;
            const railpack = intent.kind === 'repository' ? intent.railpack : undefined;
            const envPort = createDeploymentExecEnvPortForHost({ source, phase: 'build', signal,
                isCurrent: () => !signal?.aborted,
                prepare: ({ phase }: Readonly<{ phase: 'build' | 'runtime'; signal: AbortSignal }>) => prepareEnvironmentSecretBindingsForLaunch({ ...runtime.secrets,
                    environmentId: environment.environment.id, machineId: input.machineId, installationId: source.installationId,
                    phase, bindings: environment.content.bindings, assertCurrent: runtime.assertCurrent,
                    ...(railpack === undefined ? {} : { railpack: true, buildVariableAliases: new Map() }) }),
            });
            const compose = intent.kind === 'stored' ? { ...intent, path: 'compose.yaml' } : intent.compose;
            const project = createNativeComposeLifecycle({ kind: 'environmentProject', phase: 'build', exec: runtime.exec, envPort, source,
                ...(runtime.buildExecutionDirectory ? { executionDirectory: runtime.buildExecutionDirectory } : {}),
                files: [compose.path], profiles: compose.profiles, services: input.services ?? compose.services, sourceKind: intent.kind,
                ...(railpack === undefined ? {} : { railpack }),
                images: [], imageAcquisition: createOwnServerNativeImageAcquisition({ runtime, source,
                    environment: environment.content, targetLinkId: link.id, operation: 'deploy', signal,
                    assertCurrent: runtime.assertCurrent }), storage: { runtimeMachineCount: link.machines.length },
                io: runtime.nativeIo, settleNative: runtime.settleNative });
            try {
                const { images } = await project.prepareImages({ planOnly: true, signal });
                await runtime.assertCurrent();
                const folderSnapshot = intent.kind === 'folder' && link.machines.some(machine => machine !== input.machineId)
                    ? await runtime.publishFolderSnapshot?.(source) : undefined;
                return DeploymentOwnServerContentV1Schema.parse({ sourceIntent: intent, machines: link.machines,
                    ...(folderSnapshot ? { folderSnapshot } : {}),
                    ...(input.context.invocationServices?.deploymentPreviewDomain
                        ? { previewDomain: input.context.invocationServices.deploymentPreviewDomain } : {}),
                    ...(input.context.invocationServices?.deploymentDomainUrlFacts
                        ? { domainUrlFacts: input.context.invocationServices.deploymentDomainUrlFacts } : {}),
                    ...(input.services ? { services: input.services } : {}),
                    ...deploymentSecretMarkForEnvironment(environment.content.secretAnchor),
                    buildMachineId: environment.environment.buildMachineId,
                    ...(environment.content.ingress ? { ingress: environment.content.ingress } : {}),
                    onFailure: input.onFailure ?? DEFAULT_OWN_SERVER_DEPLOYMENT_ON_FAILURE, images, machineResults: input.machineResults ?? [], steps: [] });
            } finally {
                await settleDeploymentCleanup('candidate_project', () => project.dispose(), 'deployment.candidate.cleanup');
            }
        } finally {
            await settleDeploymentCleanup('candidate_source_abort', () => source.abort(), 'deployment.candidate.cleanup');
        }
    } finally {
        await settleDeploymentCleanup('candidate_runtime_release', () => runtime.release(), 'deployment.candidate.cleanup');
    }
}
