import { isDeepStrictEqual } from 'node:util';

import { createExecutionRunProviderRefusal } from '@/agent/runtime/bridges/executionRun/errors';
import type { ProviderRuntimeModelProjectionReader } from '@/providers/spawn/runtimeCatalog';
import type { ActionExecutorDeps, ConnectedServiceBindingsV2, ProviderSettingsV1, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readSessionModelRefProviderConnectionId, type SessionModelRef, type SessionModelSelectionV2 } from '@happier-dev/protocol/providers/selection/v2';
import type { QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import type { SessionTeamCredentialBindingIntentV1 } from '@happier-dev/protocol/teams';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { SessionTeamCredentialBindingRejectedError } from '@/api/session/sessionCreationInitialAccess';
import { readActiveTeamCredentialGroupMember } from '@/daemon/connectedServices/accountGroups/switching/buildConnectedServiceAuthGroupSwitchState';
import { createSpawnBindingAccountApi } from '@/daemon/connectedServices/spawnBindingAccountApi';
import { prepareSessionTeamCredentialLaunch } from '@/daemon/startup/prepareSessionTeamCredentialLaunch';
import type { StoredCredentials } from '@/persistence';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';
import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { projectAgentProviderBrokerApplications } from '@/providers/broker/applicationProjection';
import { readProviderConnectedAccountSessionBindings, type ReadPoolTeamModels } from '@/providers/modelManagement/connectedAccountCatalog';
import { resolveProviderContributionRegistryView } from '@/providers/registry/contributions';
import { filterSuppressedConnectedServiceBindings } from '@/providers/spawn/authorize';
import { readSessionTeamCredentialResourceCatalog } from './sessionTeamCredentialCatalog';
import { projectTeamCredentialLaunchFailure, SessionTeamCredentialLaunchUnavailableError } from './sessionTeamCredentialLaunchError';
import type { NormalizedSessionTeamCredentialLaunch } from './sessionTeamCredentialLaunch';

type PoolTarget = Parameters<ReadPoolTeamModels>[0]['target'];
type PoolMemberCredential = NonNullable<ReturnType<typeof readActiveTeamCredentialGroupMember>>['teamCredential'];
type PurposeTarget = QualifiedConnectedAccountPurposeBindingV1['target'];

/** The model choice is the person's pool itself, or a saved gateway that can spend pools. */
type PoolChoice = Readonly<{
    contributes: Pick<ResolvedContributionRegistry, 'providersByContributionKey'>;
    /** May be omitted when a native launch names a pool and uses its default model. */
    ref?: SessionModelRef;
    connectedServices: ConnectedServiceBindingsV2 | null;
    /** The bound Account behind a pool choice, once known. */
    target?: PurposeTarget;
}>;

/** The shared Team account the person's own pool behind this choice runs on now, or null while one of their own accounts pays. */
export async function readPoolActiveTeamCredential(input: PoolChoice & Readonly<{
    /** Asked only for a gateway. Its own admission reports a catalog that can't be read. */
    readProviderSettings: () => Promise<ProviderSettingsV1 | null>;
    /** Asks the computer's model list which bound Account offers the choice, where the providers themselves aren't known. */
    readOfferingTarget?: () => Promise<PurposeTarget | undefined>;
    /** Asked only when the choice can spend a pool. */
    openHome: () => Promise<Readonly<{ token: string; homeDomainAction: ActionExecutorDeps['homeDomainAction'] }>>;
    signal?: AbortSignal;
}>): Promise<PoolMemberCredential | null> {
    const { ref, signal } = input;
    const connectionId = ref ? readSessionModelRefProviderConnectionId(ref) : null;
    const connection = connectionId === null ? undefined
        : (await input.readProviderSettings().catch(() => null))?.connections.find(candidate => candidate.id === connectionId);
    if (connectionId !== null && !connection) return null;
    const targets = connection ? Object.values(connection.purposeBindingDefaults ?? {}) : [readPoolTarget(input) ?? await input.readOfferingTarget?.()];
    const pools = targets.flatMap(target => target?.kind === 'group' ? [target] : []);
    if (!pools.length) return null;
    const { token, homeDomainAction } = await input.openHome();
    try {
        const actives = await Promise.all(pools.map(pool => readPoolTeamCredential(token, pool, signal)));
        const shared = actives.flatMap(active => active ? [active] : []);
        if (!ref || targets.length === 1 || !shared.length || !homeDomainAction) return shared[0] ?? null;
        // A gateway with several accounts: the shared one pays only for the models it offers.
        const registry = resolveProviderContributionRegistryView(input.contributes, undefined);
        const applications = projectAgentProviderBrokerApplications({ registry, agentTargetKey: ref.agentTargetKey,
            acceptedProtocols: [...new Set([...registry.providersByContributionKey.values()]
                .flatMap(provider => provider.definition.endpointTemplates.map(endpoint => endpoint.protocol)))] });
        if (!applications.length) {
            // Inside a Session's process only that Session's Agent is known, so the model list answers which account offers the model.
            const offering = await input.readOfferingTarget?.();
            return offering ? actives[pools.findIndex(pool => isDeepStrictEqual(pool, offering))] ?? null : null;
        }
        for (const candidate of shared) {
            const [resource] = await readSessionTeamCredentialResourceCatalog({ homeDomainAction, applications,
                teamIds: [candidate.teamId], resourceId: candidate.resourceId,
                brokerModel: { resourceId: candidate.resourceId, modelId: ref.modelId }, ...(signal ? { signal } : {}),
            }).catch(error => { if (error instanceof SessionTeamCredentialBindingRejectedError) return []; throw error; });
            if (resource?.providerModels.some(model => model.selection.modelId === ref.modelId)) return candidate;
        }
        return shared.length === targets.length ? shared[0]! : null;
    } catch (error) {
        if (error instanceof SessionTeamCredentialLaunchUnavailableError) throw error;
        throw projectTeamCredentialLaunchFailure(error, 'resource_catalog', 'provider_catalog_unavailable');
    }
}

async function readPoolTeamCredential(token: string, pool: Pick<PoolTarget, 'service' | 'groupId'>, signal?: AbortSignal): Promise<PoolMemberCredential | null> {
    const group = await createSpawnBindingAccountApi({ token }).readGroup({ service: pool.service, groupId: pool.groupId, ...(signal ? { signal } : {}) });
    const active = group ? readActiveTeamCredentialGroupMember(group) : undefined;
    return active && 'teamCredential' in active ? active.teamCredential : null;
}

/** The models the shared account active in a pool offers, or null while one of the pool's own accounts is active. */
export async function readPoolTeamModels(input: Parameters<ReadPoolTeamModels>[0] & Readonly<{
    credentials: StoredCredentials;
    /** The Home both reads go to. */
    serverHttpBaseUrl: string;
}>): ReturnType<ReadPoolTeamModels> {
    const { credentials, applications, signal } = input;
    return await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, async () => {
        const active = await readPoolTeamCredential(credentials.token, input.target, signal);
        if (!active) return null;
        const { createAccountServerActionDeps } = await import('@/api/accountServerActionDeps');
        const homeDomainAction = createAccountServerActionDeps({ token: credentials.token, credentials }).homeDomainAction!;
        try {
            const [resource] = await readSessionTeamCredentialResourceCatalog({ homeDomainAction, applications,
                teamIds: [active.teamId], resourceId: active.resourceId, ...(signal ? { signal } : {}) });
            return resource?.providerModels ?? [];
        } catch (error) {
            if (error instanceof SessionTeamCredentialBindingRejectedError) return [];
            throw error;
        }
    });
}

function readPoolTarget(input: PoolChoice): PurposeTarget | undefined {
    if (input.target) return input.target;
    if (!input.ref || !('source' in input.ref) || input.ref.source !== 'connected_account') return undefined;
    return readProviderConnectedAccountSessionBindings({
        registry: resolveProviderContributionRegistryView(input.contributes, undefined),
        connectedServices: input.connectedServices, purpose: input.ref.purpose,
    })[0]?.binding.target;
}

/** Reads from the computer's model list which bound Account offers the choice. A list that can't be read says why. */
export async function readOfferingPoolTarget(input: Readonly<{
    ref: SessionModelRef;
    connectedServices: ConnectedServiceBindingsV2 | null;
    machineId: string;
    readModelProjection: ProviderRuntimeModelProjectionReader;
    signal: AbortSignal;
}>): Promise<PurposeTarget | undefined> {
    const { ref, signal } = input;
    const connectionId = readSessionModelRefProviderConnectionId(ref);
    const managed = 'source' in ref && ref.source === 'connected_account';
    if (connectionId === null && !(managed && input.connectedServices)) return undefined;
    const response = await input.readModelProjection({ machineId: input.machineId, agentTargetKey: ref.agentTargetKey,
        ...(connectionId !== null ? { sourceConnectionId: connectionId }
            : managed ? { connectedServices: input.connectedServices!, connectedAccountSourcePurpose: ref.purpose } : {}) }, signal);
    if (response.status === 'error') throw createExecutionRunProviderRefusal(response.error);
    for (const group of response.groups) {
        const row = group.rows.find(candidate => candidate.ref.modelId === ref.modelId);
        if (row) return row.gatewaySlots?.[0]?.target ?? group.connectedAccountTarget;
    }
    return undefined;
}

/** While a shared account pays, the pool's own accounts must not also sign the Agent in. A gateway never does. */
function withoutPoolService(input: PoolChoice): ConnectedServiceBindingsV2 | null {
    const target = readPoolTarget(input);
    return target && input.connectedServices ? filterSuppressedConnectedServiceBindings({ bindings: input.connectedServices,
        suppressConnectedServiceIds: [buildQualifiedPluginContributionKey(target.kind === 'group' ? target.service : target.account.service)],
    }).bindings : input.connectedServices;
}

/**
 * The same decision for a Run, whose own record names the shared account that pays. Opening the Team's broker
 * checks the model and the account's readiness, as it does when the person picks that account for a Run.
 */
export async function resolvePoolRunTeamAccount(input: Parameters<typeof readPoolActiveTeamCredential>[0] & Readonly<{
    ref: SessionModelRef;
}>): Promise<Readonly<{
    teamCredentialModel: TeamCredentialProviderModelSelectionV1 | undefined;
    /** Only when the shared account changes them; otherwise the Run keeps its own choice, or its defaults. */
    connectedServices?: ConnectedServiceBindingsV2 | null;
}>> {
    const { ref } = input;
    const isPool = readSessionModelRefProviderConnectionId(ref) === null;
    const target = isPool ? readPoolTarget(input) ?? await input.readOfferingTarget?.() : undefined;
    const active = isPool && !target ? null : await readPoolActiveTeamCredential({ ...input, target });
    if (!active) return { teamCredentialModel: undefined };
    const { homeDomainAction } = await input.openHome();
    if (!homeDomainAction) throw new SessionTeamCredentialLaunchUnavailableError();
    const [resource] = await readSessionTeamCredentialResourceCatalog({ homeDomainAction,
        teamIds: [active.teamId], resourceIds: [active.resourceId], applications: [], ...(input.signal ? { signal: input.signal } : {}) });
    if (!resource) throw new SessionTeamCredentialBindingRejectedError('access_removed');
    return {
        teamCredentialModel: { kind: 'team_credential_provider_model', ...active, expectedResourceRevision: resource.resourceRevision,
            deliveryMode: 'brokered', agentTargetKey: ref.agentTargetKey, modelId: ref.modelId },
        ...(input.connectedServices ? { connectedServices: withoutPoolService({ ...input, target }) } : {}),
    };
}

/**
 * Admits a shared account that is active in a pool exactly as if the person had picked it as the model source.
 * The pool stays their choice; the result only says what pays for this start.
 */
export async function preparePoolTeamCredentialLaunch(input: Readonly<{
    active: PoolMemberCredential;
    ref?: SessionModelRef;
    preferredModelId?: string;
    target?: PurposeTarget;
    connectedServices: ConnectedServiceBindingsV2 | null;
    lease: PluginRuntimeRegistryLease;
    homeDomainAction: ActionExecutorDeps['homeDomainAction'];
    privateLabelOpen?: ActionExecutorDeps['privateLabelOpen'];
    directory: string;
    agentId: string | null;
    agentTargetKey: string;
    executionMachineId?: string;
    signal?: AbortSignal;
}>): Promise<Readonly<{
    binding: Exclude<SessionTeamCredentialBindingIntentV1, { resourceId: null }>;
    modelSelection: SessionModelSelectionV2 & Readonly<{ ref: Extract<SessionModelSelectionV2['ref'], { source: 'team_resource' }> }>;
    teamModelRow: NonNullable<NormalizedSessionTeamCredentialLaunch['teamModelRow']>;
    agentConnectedServices: ConnectedServiceBindingsV2 | null;
}>> {
    const { active, ref } = input;
    const { options, teamModelRow } = await prepareSessionTeamCredentialLaunch({
        // A borrowed member runs only through its Team's broker. The current revision is the offered one.
        options: { directory: input.directory, ...(ref ? { modelSelection: { v: 2, updatedAt: 0, ref: {
            source: 'team_resource', teamId: active.teamId, resourceId: active.resourceId, expectedResourceRevision: 0,
            deliveryMode: 'brokered', agentTargetKey: ref.agentTargetKey, modelId: ref.modelId } } }
            : { teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, ...active,
                expectedResourceRevision: 0, deliveryMode: 'brokered' }] }) },
        ...(!ref ? { resolveDefaultBrokeredPoolModel: { preferredModelId: input.preferredModelId } } : {}),
        agentId: input.agentId, agentTargetKey: input.agentTargetKey, lease: input.lease,
        homeDomainAction: input.homeDomainAction, privateLabelOpen: input.privateLabelOpen, executionMachineId: input.executionMachineId,
        ...(input.signal ? { signal: input.signal } : {}),
    });
    const binding = options.teamCredentialBindings?.find(candidate => candidate.slot.kind === 'provider_model');
    const selection = options.modelSelection;
    if (!teamModelRow || !binding || binding.resourceId === null || selection?.v !== 2 || selection.ref.source !== 'team_resource') {
        throw new SessionTeamCredentialLaunchUnavailableError();
    }
    return { binding, modelSelection: { ...selection, ref: selection.ref }, teamModelRow,
        agentConnectedServices: withoutPoolService({ ...input, contributes: input.lease.registry.contributes }) };
}
