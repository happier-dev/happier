import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { AutomationEventActionHttpCallerV1 } from '@happier-dev/protocol';

import { fetchAccountEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { normalizeServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readRetainedVerifiedExternalActionRequester } from '@/daemon/agentIsolation/verifiedExternalActionRequester';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { requireSignedRequesterAccountContentCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import type { StoredCredentials } from '@/persistence';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';

import {
    createAutomationEventAdoptedDefinitionSetHostV1,
    createAutomationEventStoredDefinitionsHttpTransportV1,
} from './automationEventAdoptedDefinitionSetHost';

type Authorization = NonNullable<RpcActionExecutorContext['externalActionExecutionAuthorization']>;
type EventOwnerOptions = Parameters<typeof createAutomationEventAdoptedDefinitionSetHostV1>[0];

export function createRequesterAutomationEventPublication(
    authorization: Authorization,
    publisherCredentials: Pick<StoredCredentials, 'token'>,
    owner: Omit<EventOwnerOptions, 'readStoredDefinitions' | 'transport'>,
) {
    const requesterOperation = {
        authorizationToken: authorization.token,
        requestId: authorization.binding.requestId,
    };
    const transport = createAutomationEventStoredDefinitionsHttpTransportV1({
        credentials: publisherCredentials,
        requesterOperation,
        revalidateCaller: async (caller, signal) =>
            await owner.revalidateCallerMaterialization(caller.materialization, signal)
            && await owner.revalidateCallerOccurrence(caller, signal),
    });
    const definitionSet = createAutomationEventAdoptedDefinitionSetHostV1({
        ...owner,
        transport: { kind: 'checkpointedPull' },
        readStoredDefinitions: transport.read,
    });
    return { requesterOperation, definitionSet };
}

type PluginEventPublisher = ReturnType<typeof createRequesterAutomationEventPublication> & {
    caller: AutomationEventActionHttpCallerV1;
    accountId: string;
};

// The SDK lists, reports and admits within one signed Action. Its separate
// child invocations share that Action's adopted set and release it with the proof.
const invocationPublishers = new WeakMap<Authorization, PluginEventPublisher>();

/** Host reads inside that Action borrow the set its own source list adopted. */
export function readRequesterPluginEventDefinitionSet(authorization: Authorization | undefined) {
    return authorization ? invocationPublishers.get(authorization)?.definitionSet ?? null : null;
}

export async function resolveRequesterPluginEventPublication(input: Readonly<{
    context: RpcActionExecutorContext;
    caller: AutomationEventActionHttpCallerV1;
    publisherCredentials: Pick<StoredCredentials, 'token'>;
    revalidateCallerMaterialization: EventOwnerOptions['revalidateCallerMaterialization'];
    revalidateCallerOccurrence: EventOwnerOptions['revalidateCallerOccurrence'];
    signal: AbortSignal;
}>): Promise<PluginEventPublisher | null> {
    const { caller, context, signal } = input;
    const authorization = context.externalActionExecutionAuthorization;
    if (!authorization || !caller.contributionLocalId) return null;
    const { binding, requesterHttpProjection } = authorization;
    if (binding.machineId !== caller.materialization.machineId || binding.contributedActionId !== formatQualifiedPluginActionId({
        pluginId: caller.pluginId, localId: caller.contributionLocalId,
    })) return null;
    const requester = readRequesterAccountActionTransportContext(authorization);
    const proof = readRetainedVerifiedExternalActionRequester(authorization);
    const tokenRoot = 'credentialId' in binding;
    const home = tokenRoot ? requesterHttpProjection?.serverHttpBaseUrl : requester?.serverHttpBaseUrl;
    const isCurrent = tokenRoot ? proof?.isCurrent : requester?.isCurrent;
    if (!home || normalizeServerHttpBaseUrl(home) !== resolveServerHttpBaseUrl() || !isCurrent
        || !await isCurrent()) return null;
    signal.throwIfAborted();
    const content = requireSignedRequesterAccountContentCredentials(authorization);
    if (!content.ok) return null;
    const cached = invocationPublishers.get(authorization);
    if (cached) {
        return cached.caller.occurrenceId === caller.occurrenceId
            && arePluginMachineMaterializationRefsEqual(cached.caller.materialization, caller.materialization) ? cached : null;
    }
    const publication = createRequesterAutomationEventPublication(authorization, input.publisherCredentials, {
        credentials: content.credentials,
        caller: caller.materialization,
        occurrenceId: caller.occurrenceId,
        sourceCustody: caller.sourceCustody,
        occurrenceSignal: new AbortController().signal,
        isOccurrenceCurrent: () => true,
        revalidateCallerMaterialization: input.revalidateCallerMaterialization,
        revalidateCallerOccurrence: input.revalidateCallerOccurrence,
        ...(tokenRoot && requesterHttpProjection ? {
            resolveAccountEncryptionCurrentness: async (operationSignal) => {
                const authorizationHeaders = await requesterHttpProjection.createRequestHeaders({
                    method: 'GET', path: ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, effectActionId: binding.actionId,
                    signal: operationSignal,
                });
                if (!authorizationHeaders) throw new Error('automation_event_requester_unavailable');
                return await fetchAccountEncryptionCurrentness({
                    token: content.credentials.token, authorizationHeaders, serverBaseUrl: home, signal: operationSignal,
                });
            },
        } : {}),
    });
    const publisher = { ...publication, caller, accountId: binding.accountId };
    invocationPublishers.set(authorization, publisher);
    return publisher;
}
