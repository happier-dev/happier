import type { ServiceDatabaseFindingSealedReportV1 } from '@happier-dev/protocol/automations/serviceDatabaseFindingEvidenceV1';
import type { CapturedDatabaseFindingV1, OpenServiceDatabaseFindingPublication,
    ServiceDatabaseFindingPublicationRequest, ServiceDatabaseFindingPublicationResult } from '@happier-dev/database-protocol';

export type ServiceDatabaseFindingPublicationCommand = ServiceDatabaseFindingPublicationRequest
    | (ServiceDatabaseFindingSealedReportV1 & Readonly<{ id: string }>);

type PublicationReply = ServiceDatabaseFindingPublicationResult | Readonly<{ kind: 'opened'; id: string }>;

export interface ServiceDatabaseFindingReporter {
    (finding: CapturedDatabaseFindingV1 | ServiceDatabaseFindingSealedReportV1): Promise<ServiceDatabaseFindingPublicationResult>;
    signal: AbortSignal;
}

export async function bindServiceDatabaseFindingPublication({
    request, send, serviceSignal, isConnected, subscribe,
}: Readonly<{
    request: OpenServiceDatabaseFindingPublication;
    send(request: OpenServiceDatabaseFindingPublication | ServiceDatabaseFindingPublicationCommand): Promise<PublicationReply | undefined>;
    serviceSignal: AbortSignal;
    isConnected(): boolean;
    subscribe(connect: () => void, disconnect: () => void): () => void;
}>): Promise<ServiceDatabaseFindingReporter | undefined> {
    if (serviceSignal.aborted) return;
    let proof: OpenServiceDatabaseFindingPublication | undefined = request;
    let id: string | undefined;
    let connection = 0;
    const lifetime = new AbortController();
    function end() {
        proof = undefined;
        id = undefined;
        unsubscribe();
        serviceSignal.removeEventListener('abort', stop);
        lifetime.abort();
    }
    function stop() {
        const closing = id;
        end();
        if (closing && isConnected()) void send({ kind: 'close', id: closing });
    }
    async function open() {
        if (!proof || !isConnected()) return;
        const openingConnection = connection;
        const result = await send(proof);
        if (!result || connection !== openingConnection) return;
        if (result.kind !== 'opened') {
            end();
            return;
        }
        if (proof) id = result.id;
        else if (isConnected()) void send({ kind: 'close', id: result.id });
    }
    const unsubscribe = subscribe(() => { void open(); }, () => {
        connection++;
        id = undefined;
    });
    serviceSignal.addEventListener('abort', stop, { once: true });
    await open();
    if (!proof) return;
    return Object.assign(async (finding: CapturedDatabaseFindingV1 | ServiceDatabaseFindingSealedReportV1): Promise<ServiceDatabaseFindingPublicationResult> => {
        if (!proof) return { kind: 'closed' };
        if (!id) return { kind: 'rejected' };
        const reportingConnection = connection;
        const result = await send('kind' in finding ? { ...finding, id } : { kind: 'report', id, finding });
        if (result?.kind === 'closed' && connection === reportingConnection) end();
        return !result || result.kind === 'opened' ? { kind: 'rejected' } : result;
    }, { signal: lifetime.signal });
}

import { createActionExecuteFailureError, isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { resolveSessionMetadataCryptoFromCredentials } from '@/session/transport/encryption/sessionEncryptionContext';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { MachineServiceObservationV1, ProjectScriptFailedObservationV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { projectMachineServiceObservation, projectMachineServiceObservationForSource, projectNativeEventObservationAdmissionInput } from '@happier-dev/plugins-machine-services/native-events';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { StoredCredentials } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '../reload/runtimeLease';
import { createRequesterAutomationEventPublication } from './requesterAutomationEventPublication';

/** A finite admitted native operation borrows the installed writer and the
 * requester's ordinary E3/E2 owners. It creates no observer or Account registry. */
export async function publishRequesterMachineServiceObservation(input: Readonly<{
    publisherCredentials: Pick<StoredCredentials, 'token'>;
    authorization: ExternalActionExecutionAuthorizationV1;
    observation: MachineServiceObservationV1 | ProjectScriptFailedObservationV1;
}>): Promise<void> {
    const requester = readRequesterAccountActionContext(input.authorization);
    if (!requester) throw new Error('automation_event_host_evidence_unavailable');
    const observation = projectMachineServiceObservation(input.observation, Date.now());
    if (!observation) return;
    await runWithServerHttpBaseUrl(requester.serverHttpBaseUrl, async () => {
        const lease = await acquireAuthoritativePluginRuntimeRegistryLease();
        try {
            const pluginId = observation.eventRef.pluginId;
            const declaration = lease.registry.contributes.events?.find(entry => entry.pluginId === pluginId
                && entry.definition.localId === observation.eventRef.localId);
            const setup = declaration?.definition.kind === 'event'
                ? declaration.definition.automation?.source.setupActionRef : null;
            if (!setup) throw new Error('automation_event_host_evidence_unavailable');
            // Declarative Events have no runtime registration. Their own setup
            // Action is the exact existing activation right; publication never runs it.
            await lease.registry.activateContributionsOnDemand([{ pluginId: setup.pluginId, family: 'actions', localId: setup.localId }]);
            const caller = lease.resolveCurrentPluginMaterializationRef?.(pluginId);
            const occurrenceId = lease.registry.readPluginOccurrenceId(pluginId);
            const sourceCustody = lease.registry.readPluginSourceCustody?.(pluginId);
            if (!caller || !occurrenceId || !sourceCustody) throw new Error('automation_event_host_evidence_unavailable');
            const revalidateMaterialization = async (candidate: typeof caller) => {
                const current = lease.resolveCurrentPluginMaterializationRef?.(pluginId);
                return current !== null && current !== undefined && arePluginMachineMaterializationRefsEqual(current, candidate);
            };
            const revalidateOccurrence = async (candidate: Readonly<{ pluginId: string; occurrenceId: string }>) =>
                lease.registry.isPluginOccurrenceCurrent(candidate.pluginId, candidate.occurrenceId);
            const { definitionSet: owner, requesterOperation } = createRequesterAutomationEventPublication(
                input.authorization, input.publisherCredentials, {
                credentials: requester.credentials, caller, occurrenceId, sourceCustody,
                occurrenceSignal: new AbortController().signal,
                isOccurrenceCurrent: () => lease.registry.isPluginOccurrenceCurrent(pluginId, occurrenceId),
                revalidateCallerMaterialization: revalidateMaterialization,
                revalidateCallerOccurrence: revalidateOccurrence,
            });
            const execute = createCliActionDeps({ credentials: requester.credentials, token: requester.credentials.token,
                ...resolveSessionMetadataCryptoFromCredentials(requester.credentials),
                sessionId: '', serverId: input.authorization.binding.serverIdentityId, serverHttpBaseUrl: requester.serverHttpBaseUrl,
                automationEventPublisher: { credentials: input.publisherCredentials, requesterOperation },
                resolveAuthenticatedAccountId: async () => input.authorization.binding.accountId,
                acquireAutomationEventObservationRegistry: acquireAuthoritativePluginRuntimeRegistryLease,
                revalidatePluginActionCallerMaterialization: revalidateMaterialization,
                revalidatePluginActionCallerOccurrence: revalidateOccurrence,
                resolveAutomationEventAdoptedDefinitionSet: (candidate, candidateOccurrence, transport) =>
                    arePluginMachineMaterializationRefsEqual(candidate, caller) && candidateOccurrence === occurrenceId
                        && transport.kind === 'checkpointedPull' ? owner : null,
            }).automationEventAction;
            if (!execute) throw new Error('automation_event_host_evidence_unavailable');
            const actionCaller = { kind: 'plugin' as const, pluginId, occurrenceId, sourceCustody, materialization: caller };
            // Native completion and configured Event triggers share the owner's
            // normal occurrence admission, as in the installed source adapter.
            const [completion] = await Promise.all([
                execute({ actionId: 'automation.event.admit', caller: actionCaller,
                    input: { ...projectNativeEventObservationAdmissionInput(observation), definitions: [] } }),
                owner.refresh(),
            ]);
            const projection = owner.readPublicProjection();
            if (projection.kind !== 'available') throw new Error('automation_event_adopted_definitions_unavailable');
            const matchedDefinitions = projection.definitions.flatMap((definition) => {
                const selected = projectMachineServiceObservationForSource(input.observation, definition, observation.observationReceivedAt);
                return selected ? [{ definition, selected }] : [];
            });
            if (matchedDefinitions.length > 0) {
                const results = await Promise.all(matchedDefinitions.map(({ definition, selected }) =>
                    execute({ actionId: 'automation.event.admit', caller: actionCaller,
                        input: { ...projectNativeEventObservationAdmissionInput(selected), definitions: [{ automationId: definition.automationId,
                            triggerId: definition.triggerId, triggerRevision: definition.triggerRevision, sourceSelectorId: definition.sourceSelectorId }] } }),
                ));
                for (const result of results) {
                    if (isActionExecuteFailure(result)) throw createActionExecuteFailureError(result);
                }
            }
            if (isActionExecuteFailure(completion)) throw createActionExecuteFailureError(completion);
        } finally { await lease.release(); }
    });
}
