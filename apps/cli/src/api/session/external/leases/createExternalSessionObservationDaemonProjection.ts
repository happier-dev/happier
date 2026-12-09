import type {
    OccurrenceBoundExternalSessionObservation,
} from '@/plugins/runtime/lifecycle/contributions/targetAgents';
import { ExternalAgentObservationResourceDescriptorV1Schema } from '@happier-dev/protocol/sessions/external/externalAgentObservationV1';
import type { ExternalAgentObservationResourceDescriptorV1 } from '@happier-dev/protocol';
import type { PluginSourceCustodyV1 } from '@happier-dev/protocol';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import type { ConnectedServiceMaterializedStateObservationBinding } from '@/daemon/connectedServices/materialization/materializer';

import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { activateAgentRuntimeContributionOnDemand } from '@/agent/runtime/registry/activationDemand';
import {
    validateExternalSessionObservationWatchFileChanges,
} from '@/session/external/observationFileSetPathValidation';

import {
    createExternalSessionObservationProjection,
} from './createExternalSessionObservationProjection';
import {
    createExternalSessionObservationReconciler,
    type ExternalSessionObservationLinkIdentity,
    type ExternalSessionObservationResourceIdentity,
} from './createExternalSessionObservationReconciler';
import {
    createExternalAgentObservationFieldPublisher,
    type PublishExternalAgentObservationFieldInput,
} from './publishExternalAgentObservationField';

type ObservationContributionLease = Readonly<{
    contribution: OccurrenceBoundExternalSessionObservation;
    filesystemReadAllowedPaths?: ReadonlySet<string>;
    agentId?: string;
    sourceCustody?: PluginSourceCustodyV1;
    retirementSignal?: AbortSignal;
    release(): Promise<void>;
}>;

type CreateExternalSessionObservationDaemonProjectionParams = Readonly<{
    readMaterializedStateObservationBinding?: (sessionId: string) => ConnectedServiceMaterializedStateObservationBinding | null;
    acquireObservationContribution?: (
        resource: ExternalSessionObservationResourceIdentity,
    ) => Promise<ObservationContributionLease | null>;
    publishField?: (input: PublishExternalAgentObservationFieldInput) => Promise<void>;
    now?: () => number;
    setTimer?: typeof setTimeout;
    clearTimer?: typeof clearTimeout;
    watchFile?: (file: string, onChange: (file: string) => void) => () => void;
    watchTopologyDirectory?: (
        directory: string,
        onStructuralChange: (changedPath?: string) => void,
    ) => () => void;
    shouldSendReadyNotification?: (sessionId: string) => boolean;
    requestTranscriptRefresh?: (input: Readonly<{
        sessionId: string;
        resource: Readonly<{
            linkGeneration: string;
            occurrenceId: string;
        }>;
    }>) => unknown | Promise<unknown>;
    isTranscriptRefreshDemanded?: (input: Readonly<{
        sessionId: string;
        resource: Readonly<{
            linkGeneration: string;
            occurrenceId: string;
        }>;
    }>) => boolean;
}>;

function admitExternalSessionObservationResourceDescriptor(params: Readonly<{
    descriptorInput: unknown;
    link: Pick<
        ExternalSessionObservationLinkIdentity,
        'linkedSource' | 'watchFileChanges'
    >;
    filesystemReadAllowedPaths: ReadonlySet<string>;
    materializedStateObservationBinding?: ConnectedServiceMaterializedStateObservationBinding;
}>): ExternalAgentObservationResourceDescriptorV1 {
    const descriptor = ExternalAgentObservationResourceDescriptorV1Schema.parse(
        params.descriptorInput,
    );
    const requestedWatchFileChanges =
        descriptor.changeObservation === 'watch_file_changes'
            ? descriptor.watchFileChanges
            : undefined;
    const watchFileChanges = validateExternalSessionObservationWatchFileChanges({
        requested: requestedWatchFileChanges,
        linkedSource: params.link.linkedSource,
        filesystemReadAllowedPaths: params.filesystemReadAllowedPaths,
        materializedStateObservationBinding: params.materializedStateObservationBinding,
        previouslyAuthorizedFiles: new Set(
            params.link.watchFileChanges?.files ?? [],
        ),
    });
    if (requestedWatchFileChanges && !watchFileChanges) {
        throw new TypeError(
            'External Agent observation descriptor requested an unauthorized file set',
        );
    }
    if (descriptor.changeObservation === 'watch_file_changes') {
        if (!watchFileChanges) {
            throw new TypeError(
                'External Agent observation descriptor requested an unauthorized file set',
            );
        }
        return {
            resourceKey: descriptor.resourceKey,
            linkKey: descriptor.linkKey,
            changeObservation: descriptor.changeObservation,
            watchFileChanges,
        };
    }
    return {
        resourceKey: descriptor.resourceKey,
        linkKey: descriptor.linkKey,
        changeObservation: descriptor.changeObservation,
    };
}

async function acquireCurrentObservationContribution(
    resource: ExternalSessionObservationResourceIdentity,
): Promise<ObservationContributionLease | null> {
    const registryLease = await acquireAuthoritativePluginRuntimeRegistryLease();
    try {
        const agentDefinition = [...registryLease.registry.contributes.agentDefinitionsById.values()]
            .find((candidate) => (
                candidate.identity?.pluginId === resource.pluginId
                && candidate.identity.localId === resource.agentLocalId
            ));
        if (agentDefinition) {
            await activateAgentRuntimeContributionOnDemand(
                registryLease.registry,
                agentDefinition.id,
            );
        }
        const runtimeLease = agentDefinition
            ? registryLease.registry.agentRuntimesByAgentId.get(agentDefinition.id)
            : undefined;
        if (
            !agentDefinition
            || !runtimeLease
            || !runtimeLease.isCurrent()
            || runtimeLease.agentId !== agentDefinition.id
            || runtimeLease.pluginId !== resource.pluginId
            || registryLease.registry.readPluginOccurrenceId?.(resource.pluginId)
                !== resource.occurrenceId
            || !runtimeLease.externalSessionObservation
        ) {
            await registryLease.release();
            return null;
        }
        return {
            contribution: runtimeLease.externalSessionObservation,
            agentId: runtimeLease.agentId,
            sourceCustody: runtimeLease.sourceCustody,
            filesystemReadAllowedPaths: new Set(
                registryLease.registry.filesystemReadAllowedPathsByPluginId?.get(
                    runtimeLease.pluginId,
                ) ?? [],
            ),
            retirementSignal: runtimeLease.retirementSignal,
            release: async () => await registryLease.release(),
        };
    } catch (error) {
        await registryLease.release();
        throw error;
    }
}

/**
 * Composes the daemon's generation-bound Agent leaf with the single admission,
 * reduction, expiry, and canonical session-state publication path.
 */
export function createExternalSessionObservationDaemonProjection(
    params: CreateExternalSessionObservationDaemonProjectionParams = {},
) {
    const publishField = params.publishField
        ?? createExternalAgentObservationFieldPublisher({
            shouldSendReadyNotification:
                params.shouldSendReadyNotification ?? (() => false),
        });
    const acquireContribution = params.acquireObservationContribution
        ?? acquireCurrentObservationContribution;
    const withContribution = async <T>(
        resource: ExternalSessionObservationResourceIdentity,
        operation: (
            contribution: OccurrenceBoundExternalSessionObservation,
            lease: Pick<
                ObservationContributionLease,
                'filesystemReadAllowedPaths' | 'retirementSignal' | 'agentId' | 'sourceCustody'
            >,
        ) => Promise<T>,
    ): Promise<T> => {
        const lease = await acquireContribution(resource);
        if (!lease) {
            throw new Error('External Agent observation contribution is unavailable');
        }
        // Snapshot the generation-bound facade, then release registry custody
        // before invoking it. The facade's retirement signal owns cancellation;
        // retaining the registry lease across a pending leaf call would prevent
        // the controller from reaching that retirement.
        const contribution = lease.contribution;
        const leaseContext = {
            filesystemReadAllowedPaths: lease.filesystemReadAllowedPaths,
            retirementSignal: lease.retirementSignal,
            agentId: lease.agentId,
            sourceCustody: lease.sourceCustody,
        };
        await lease.release();
        return await operation(contribution, leaseContext);
    };
    const reconciler = createExternalSessionObservationReconciler({
        acquireObserver: async (input) => await withContribution(
            input.resource,
            async (contribution) => {
                const request = {
                    resourceKey: input.resource.resourceKey,
                    managedEndpointSource: input.managedEndpointSource,
                    signal: input.signal,
                    emit: input.emit,
                    requestReconcile: input.requestReconcile,
                    requestTranscriptRefresh: input.requestTranscriptRefresh,
                };
                return await contribution.observeResource(request);
            },
        ),
        requestTranscriptRefresh: params.requestTranscriptRefresh,
        isTranscriptRefreshDemanded: params.isTranscriptRefreshDemanded,
        reconcileResource: async (input) => await withContribution(
            input.resource,
            async (contribution, lease) => {
                const result = await contribution.reconcileResource({
                    purpose: input.purpose,
                    resourceKey: input.resource.resourceKey,
                    links: input.links.map((link) => ({
                        linkKey: link.linkKey,
                        linkedSource: link.linkedSource,
                    })),
                    signal: input.signal,
                    observation: input.observation,
                });
                if (result.purpose !== 'resource_descriptors') {
                    return result;
                }
                return {
                    purpose: result.purpose,
                    outcomes: result.outcomes.map((outcome, index) => {
                        const binding = params.readMaterializedStateObservationBinding?.(
                            input.links[index]!.sessionId,
                        );
                        const materializedStateObservationBinding = binding
                            && !lease.retirementSignal?.aborted
                            && binding.agentId === lease.agentId
                            && binding.pluginId === input.resource.pluginId
                            && lease.sourceCustody
                            && pluginSourceCustodyV1Equal(binding.sourceCustody, lease.sourceCustody)
                            ? binding : undefined;
                        return outcome.kind === 'unavailable'
                            ? outcome
                            : {
                                kind: outcome.kind,
                                descriptor:
                                    admitExternalSessionObservationResourceDescriptor({
                                        descriptorInput: outcome.descriptor,
                                        link: input.links[index]!,
                                        materializedStateObservationBinding,
                                        filesystemReadAllowedPaths:
                                            lease.filesystemReadAllowedPaths
                                            ?? new Set(),
                                    }),
                            }
                    }),
                };
            },
        ),
        ...(params.watchFile ? { watchFile: params.watchFile } : {}),
        ...(params.watchTopologyDirectory
            ? { watchTopologyDirectory: params.watchTopologyDirectory }
            : {}),
    });

    const projection = createExternalSessionObservationProjection({
        reconciler,
        publishField,
        ...(params.now ? { now: params.now } : {}),
        ...(params.setTimer ? { setTimer: params.setTimer } : {}),
        ...(params.clearTimer ? { clearTimer: params.clearTimer } : {}),
    });
    return {
        ...projection,
        registerAccountingSource: reconciler.registerAccountingSource,
    };
}
