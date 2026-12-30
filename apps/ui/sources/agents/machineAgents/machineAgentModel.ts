import { buildMachineAgentInventoryKey, type MachineAgentInventoryItem } from '@happier-dev/protocol/capabilities';
import type { MachineAgent, MachineAgentConnectedService, MachineAgentSignIn } from './machineAgentTypes';
import { resolveMachineAgentState } from './resolveMachineAgentState';
import { compareMachineAgentToStableVersionV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import type { ConnectedServicesAccountGroupOption, ConnectedServicesAccountGroupOptionsByServiceId } from '@happier-dev/agents';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams';
import { readTeamCredentialDeliveryReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';
import { isSessionModelRefSourceBound, type SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';
import { areTeamResourceConnectedServiceSelectionsEqual } from '@/sync/domains/connectedServices/connectedServicesAgentOptionStateBindings';
import { readAuthoredSessionModelRef } from '@/sync/domains/teams/teamCredentialProviderModelSelection';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { formatConnectedAccountNameInline, presentConnectedAccountName } from '@/sync/domains/connectedServices/qualifiedConnectedAccountTargetPresentation';

const NATIVE_LOGIN = { login_terminal: 'terminal', status_only: 'statusOnly', manual_only: 'manual', unsupported: 'unsupported' } as const;

export function isSharedPoolMemberAvailable(
    { teamId, resourceId }: NonNullable<ConnectedServicesAccountGroupOption['activeSharedSource']>,
    resources: readonly TeamCredentialResourceCatalogEntryV1[] | undefined,
): boolean {
    const resource = resources?.find(candidate => candidate.id === resourceId && candidate.teamId === teamId);
    return resource != null && readTeamCredentialDeliveryReadinessV1(resource.readiness, 'brokered').kind === 'available'
        && resource.connectedServiceSelections.some(selection => selection.deliveryMode === 'brokered');
}

export function resolveMachineAgentSignIn(input: Readonly<{
    native: MachineAgentInventoryItem['signIn'];
    connectedServices: readonly MachineAgentConnectedService[];
    /** Omitted only for raw availability; inventory/Session readers pass their selection (null for native). */
    credentialBindings?: ConnectedServiceBindingsV2 | null;
    /** An unread Account default must not be represented as native or as any available account. */
    credentialBindingsReady?: boolean;
    groupOptionsByServiceId?: ConnectedServicesAccountGroupOptionsByServiceId;
    teamCredentialResources?: readonly TeamCredentialResourceCatalogEntryV1[];
    /** Services replaced by the admitted selected Provider's Agent adapter. */
    suppressedServiceIds?: ReadonlySet<string>;
}>): MachineAgentSignIn {
    const services = input.connectedServices.filter(service => !input.suppressedServiceIds?.has(service.serviceId));
    const selected = input.credentialBindings === undefined ? services : services.map((service) => {
        const binding = input.credentialBindings?.bindingsByServiceId[service.serviceId];
        if (!binding || binding.source === 'native') return { ...service, connected: false, healthy: false };
        if (binding.source === 'team_resource') {
            const resource = input.teamCredentialResources?.find((resource) => resource.id === binding.resourceId
                && readTeamCredentialDeliveryReadinessV1(resource.readiness, binding.deliveryMode).kind === 'available'
                && resource.connectedServiceSelections.some((selection) => selection.resourceId === binding.resourceId
                    && areTeamResourceConnectedServiceSelectionsEqual(selection, binding)));
            return { ...service, connected: true, healthy: Boolean(resource) };
        }
        const group = binding.selection === 'group'
            ? input.groupOptionsByServiceId?.[service.serviceId]?.find(group => group.groupId === binding.groupId)
            : undefined;
        if (group?.activeSharedSource) {
            const healthy = isSharedPoolMemberAvailable(group.activeSharedSource, input.teamCredentialResources);
            return { ...service, connected: true, healthy, profileLabel: group.label };
        }
        const profileId = binding.selection === 'profile' ? binding.profileId : group?.activeProfileId;
        const profile = service.profiles?.find((profile) => profile.profileId === profileId);
        return { ...service, connected: Boolean(profile), healthy: profile?.healthy === true,
            profileLabel: profile?.providerEmail ? formatConnectedAccountNameInline(presentConnectedAccountName({
                serviceTitle: service.title, userLabel: profile.profileLabel, email: profile.providerEmail,
            })) : profile?.profileLabel ?? null };
    });
    const connected = selected.find((service) => service.connected && service.healthy);
    const selectedBindings = Object.entries(input.credentialBindings?.bindingsByServiceId ?? {})
        .filter(([serviceId, binding]) => binding.source !== 'native' && !input.suppressedServiceIds?.has(serviceId));
    const usesConnected = selectedBindings.length > 0;
    // Absent profile rows or a Team catalog mean the projection could not evaluate authentication,
    // unlike an evaluated empty list or a known unhealthy selected profile.
    const unknown = selectedBindings.some(([serviceId, binding]) => {
        const service = input.connectedServices.find((service) => service.serviceId === serviceId);
        const activeShared = binding.source === 'connected' && binding.selection === 'group'
            && input.groupOptionsByServiceId?.[serviceId]?.find(group => group.groupId === binding.groupId)?.activeSharedSource;
        return !service || (binding.source === 'connected' && !activeShared && service.profiles === undefined)
            || ((binding.source === 'team_resource' || activeShared) && input.teamCredentialResources === undefined);
    });
    const status = input.credentialBindingsReady === false ? 'unknown'
        : connected ? 'signedIn' : usesConnected ? unknown ? 'unknown' : 'signedOut' : input.native.status;
    const rejected = status === 'signedOut' ? selectedBindings.flatMap(([serviceId, binding]) => {
        if (binding.source !== 'connected') return [];
        const profileId = binding.selection === 'profile' ? binding.profileId
            : input.groupOptionsByServiceId?.[serviceId]?.find(group => group.groupId === binding.groupId)?.activeProfileId;
        const profile = input.connectedServices.find(service => service.serviceId === serviceId)?.profiles
            ?.find(profile => profile.profileId === profileId);
        return profile?.reconnectRequired ? [{ serviceId, profileId: profile.profileId }] : [];
    })[0] : undefined;
    return {
        ...(rejected ? { connectedAccountFailure: { code: 'connected_service_credential_reconnect_required' as const, ...rejected } } : {}),
        native: input.native,
        status,
        via: status === 'signedIn' && connected
            ? { kind: 'connected', serviceId: connected.serviceId, title: connected.title, profileLabel: connected.profileLabel }
            : status === 'signedIn' ? { kind: 'native', accountLabel: input.native.accountLabel ?? null } : null,
        nativeLogin: NATIVE_LOGIN[input.native.loginSupport],
        connectedServices: input.connectedServices,
    };
}

export type MachineAgentCredentialSelection = Readonly<{
    /** Omission retains the evaluated Account default; null explicitly selects native authentication. */
    credentialBindings?: ConnectedServiceBindingsV2 | null;
    /** Selected model intent; authentication stays unknown until its route has been evaluated. */
    modelRef?: SessionModelRef | null;
    providerRoute?: Readonly<{
        ready: boolean;
        suppressedConnectedServiceIds: readonly string[];
        /** Exact current Agent declaration, for non-React diagnostic readers that do not hydrate Account profiles. */
        acceptedConnectedServiceIds?: readonly string[];
    }> | null;
    /** The person's own Provider connection this Agent can use on this Machine; asked only while its sign-in is missing. */
    readOwnConnection?: () => Readonly<{ label: string | null }> | null;
}> & Pick<Parameters<typeof resolveMachineAgentSignIn>[0], 'credentialBindingsReady' | 'groupOptionsByServiceId' | 'teamCredentialResources'>;

/**
 * What the Agent can do with its own models, its default model included: an own Provider connection starts the Agent,
 * never those models. For a start that has no model of a source.
 */
export function projectMachineAgentForOwnModels<T extends Pick<MachineAgent, 'state' | 'ownConnection'>>(agent: T): T {
    return agent.ownConnection?.startsAgent
        ? { ...agent, ownConnection: { label: agent.ownConnection.label }, state: 'needsSignIn' } : agent;
}

/** Account-default inventory and explicit Session selection share the same credential decision. */
export function projectMachineAgentForCredential(agent: MachineAgent | null | undefined, selection: MachineAgentCredentialSelection): MachineAgent | null {
    if (!agent) return null;
    const modelRef = selection.modelRef;
    const unreadRoute = selection.providerRoute == null && modelRef != null
        && isSessionModelRefSourceBound(modelRef);
    // `undefined` asks about the Agent; `null` and a native ref ask about its own models.
    const ownModels = modelRef !== undefined && !(modelRef && isSessionModelRefSourceBound(modelRef));
    if (selection.credentialBindings === undefined && selection.providerRoute == null
        && !unreadRoute && selection.credentialBindingsReady !== false) return ownModels ? projectMachineAgentForOwnModels(agent) : agent;
    const suppressedServiceIds = new Set((selection.providerRoute?.ready ? selection.providerRoute.suppressedConnectedServiceIds : [])
        .map(resolveQualifiedConnectedAccountServiceKey).filter((key): key is string => key !== null));
    // The selected route's exact declaration owns accepted services. Inventory
    // rows can retain an earlier declaration and must not add authentication requirements.
    const acceptedServiceIds = new Set((selection.providerRoute?.acceptedConnectedServiceIds
        ?? agent.signIn.connectedServices.map(service => service.serviceId))
        .map(resolveQualifiedConnectedAccountServiceKey).filter((key): key is string => key !== null));
    // A Provider-purpose Account binding is admitted by the selected route. Only
    // bindings in the Agent's declaration belong to native authentication.
    const credentialBindings = modelRef && 'source' in modelRef && modelRef.source === 'connected_account'
        && selection.providerRoute?.ready && selection.providerRoute.acceptedConnectedServiceIds !== undefined
        && selection.credentialBindings
        ? { ...selection.credentialBindings, bindingsByServiceId: Object.fromEntries(
            Object.entries(selection.credentialBindings.bindingsByServiceId).filter(([serviceId]) => acceptedServiceIds.has(serviceId)),
        ) }
        : selection.credentialBindings;
    // Selected credentials and an admitted Provider route override native policy;
    // the shared execution-state resolver owns native authentication requirements.
    const chosenAccount = Object.entries(credentialBindings?.bindingsByServiceId ?? {})
        .some(([serviceId, binding]) => binding.source !== 'native' && !suppressedServiceIds.has(serviceId));
    const authenticationRequired = chosenAccount
        ? true : [...acceptedServiceIds].some(serviceId => suppressedServiceIds.has(serviceId))
            ? false : undefined;
    const signIn = resolveMachineAgentSignIn({
        native: agent.signIn.native ?? { status: agent.signIn.via?.kind === 'connected' ? 'unknown' : agent.signIn.status, loginSupport: 'unsupported' },
        connectedServices: agent.signIn.connectedServices,
        ...selection,
        credentialBindings,
        suppressedServiceIds,
    });
    const facts = { ...agent, signIn,
        // An unread default can make authentication unknown without withdrawing known installation facts.
        known: !agent.unavailableReason && ((agent.installed && agent.signIn.native !== undefined) || (agent.state !== 'unknown' && agent.state !== 'checking')),
        checking: agent.state === 'checking',
        credentialRouteReady: selection.credentialBindingsReady === false || unreadRoute ? false : selection.providerRoute?.ready,
        authenticationRequired };
    const state = resolveMachineAgentState(facts);
    const ownConnection = agent.signIn.native?.status === 'signedOut' ? agent.ownConnection ?? selection.readOwnConnection?.() : null;
    // An account chosen for the Agent that stopped working stays the person's to repair.
    const startsAgent = Boolean(ownConnection) && state === 'needsSignIn' && !ownModels && !chosenAccount;
    const { ownConnection: _previous, ...rest } = agent;
    return { ...rest, signIn: { ...signIn, native: agent.signIn.native },
        ...(!ownConnection ? {} : { ownConnection: { label: ownConnection.label, ...(startsAgent ? { startsAgent: true as const } : {}) } }),
        state: startsAgent ? resolveMachineAgentState({ ...facts, authenticationRequired: false }) : state };
}

/** Project a held row using the review's selection before its route has been admitted. */
export function projectMachineAgentForAuthoredSelection(
    agent: MachineAgent | null | undefined,
    selection: Parameters<typeof readAuthoredSessionModelRef>[0] & Readonly<{ connectedServices?: ConnectedServiceBindingsV2 | null }>,
): MachineAgent | null {
    if (!agent || agent.stale) return null;
    return projectMachineAgentForCredential(agent, {
        credentialBindings: selection.connectedServices,
        modelRef: readAuthoredSessionModelRef(selection),
        groupOptionsByServiceId: selection.connectedServices
            ? Object.fromEntries(agent.signIn.connectedServices.map(service => [service.serviceId, service.groups ?? []]))
            : undefined,
    });
}

export function projectMachineAgent(input: Readonly<{
    agentId: string;
    definitionId?: string;
    title: string;
    facts: MachineAgentInventoryItem | null;
    supportsDeviceCodeSignIn?: boolean;
    /** Machine-published installation is useful independently of requester probe facts. */
    installed?: boolean;
    checking: boolean;
    stale: boolean;
    staleReason?: MachineAgent['staleReason'];
    unavailableReason?: MachineAgent['unavailableReason'];
    connectedServices: readonly MachineAgentConnectedService[];
    credentialSelection?: MachineAgentCredentialSelection;
    job: MachineAgent['job'];
    /** When this job's installation scope was checked (daemon clock, like the job's start). */
    installedCheckedAt?: number;
    /** When this Agent's own facts, its version included, were probed (daemon clock). */
    factsCheckedAt?: number;
    dependencyTitlesByKey?: Readonly<Record<string, string>>;
}>): MachineAgent {
    const facts = input.facts;
    // A succeeded job verified its executable. A later check in that same scope supersedes it.
    const observedScope = facts?.install.executionScope;
    const settled = input.job?.outcome?.kind === 'succeeded'
        && (observedScope === undefined || input.job.executionScope === undefined || input.job.executionScope === observedScope)
        && !(input.installedCheckedAt !== undefined && input.installedCheckedAt > input.job.startedAtMs)
        ? { installed: input.job.intent !== 'uninstall', version: input.job.intent === 'uninstall' ? null : input.job.outcome.version }
        : null;
    const version = settled ? settled.version ?? (settled.installed ? facts?.version ?? null : null) : facts?.version ?? null;
    const latestVersion = facts?.latestVersion ?? null;
    const versionOrder = compareMachineAgentToStableVersionV1({ version, latestVersion });
    const stale = input.stale || Boolean(input.unavailableReason);
    // The daemon keeps its last job. A failed install or update has nothing left to recover once a later probe reports
    // what it was for, which is how work done outside Happier shows up. An unread version proves nothing.
    const recoveredOutsideJob = input.job?.outcome?.kind === 'failed' && !stale && facts?.installed === true && facts.version !== null
        && input.factsCheckedAt !== undefined && input.factsCheckedAt > input.job.startedAtMs
        && (input.job.intent === 'install' && facts.dependencies.every(dependency => dependency.installed)
            || input.job.intent === 'update' && (version === latestVersion || versionOrder === 0 || versionOrder === 1))
        && (observedScope === undefined || input.job.executionScope === undefined || input.job.executionScope === observedScope);
    const agent = {
        agentId: input.agentId, title: input.title,
        ...(input.definitionId ? { definitionId: input.definitionId } : {}),
        ...(facts?.managed !== undefined ? { managed: facts.managed } : {}),
        ...(facts?.fit ? { fit: facts.fit } : {}),
        ...(facts?.runsInSessionTarget !== undefined ? { runsInSessionTarget: facts.runsInSessionTarget } : {}),
        installed: settled ? settled.installed : input.installed ?? facts?.installed ?? false,
        version, latestVersion,
        ...(versionOrder === -1 ? { updateAvailable: true as const } : {}),
        update: facts?.update ?? null,
        // An absent probe must remain absent; the fallback only supplies display defaults.
        signIn: { ...resolveMachineAgentSignIn({ native: facts?.signIn ?? { status: 'unknown', loginSupport: 'unsupported' }, connectedServices: input.connectedServices }), native: facts?.signIn },
        ...(input.supportsDeviceCodeSignIn ? { supportsDeviceCodeSignIn: true } : {}),
        platform: facts?.platform ?? { supported: true as const },
        install: { ...(facts?.install ?? { available: false, mode: 'none' as const, sizeBytes: null, guideUrl: null }), requiresVendorConsent: facts?.install.mode === 'vendor_recipe' },
        dependencies: (facts?.dependencies ?? []).map((dependency) => ({ ...dependency, title: input.dependencyTitlesByKey?.[dependency.key] ?? dependency.key })),
        job: recoveredOutsideJob ? null : input.job, stale,
        // A stale row without a reason is pending its re-check on an answering Machine; never assume offline.
        ...(input.staleReason ? { staleReason: input.staleReason } : input.unavailableReason ? { staleReason: 'error' as const } : {}),
        ...(input.unavailableReason ? { unavailableReason: input.unavailableReason } : {}),
    };
    const projected = { ...agent, state: resolveMachineAgentState({ ...agent, known: facts !== null && !input.unavailableReason, checking: input.checking }) };
    // The credential projection receives a concrete Agent, so its null-input branch is unreachable.
    return input.credentialSelection ? projectMachineAgentForCredential(projected, input.credentialSelection)! : projected;
}

/** Keep unchanged agent rows and nested facts stable across refresh and unrelated agent updates. */
export function reconcileMachineAgents(previous: readonly MachineAgent[], incoming: readonly MachineAgent[]): readonly MachineAgent[] {
    const previousById = new Map(previous.map((agent) => [buildMachineAgentInventoryKey(agent), agent]));
    const reconciled = incoming.map((agent) => {
        const prior = previousById.get(buildMachineAgentInventoryKey(agent));
        return prior && JSON.stringify(prior) === JSON.stringify(agent) ? prior : Object.freeze(agent);
    });
    return previous.length === reconciled.length && reconciled.every((agent, index) => agent === previous[index]) ? previous : Object.freeze(reconciled);
}
