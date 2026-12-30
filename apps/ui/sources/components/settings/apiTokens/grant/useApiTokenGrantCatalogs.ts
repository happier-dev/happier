import * as React from 'react';
import { getAgentStaticModels, type AgentId } from '@happier-dev/agents';
import type { ActionIdFamilyV1} from '@happier-dev/protocol/actions/actionIds';
import { DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 } from '@happier-dev/protocol/auth/apiTokenActionIdsV1';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import type { ProviderBoundModelRef } from '@happier-dev/protocol/providers/selection/v1';

import { getResolvedBackendCatalogEntries, type ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { actionIdFamilyTitleKey } from '@/components/settings/actions/actionSettingsFamily';
import { requestApprovalProfileDescriptors } from '@/sync/engine/settings/approvalProfileCatalog';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { useApprovalProfiles } from '@/hooks/approvals/useApprovalProfiles';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { useProviderSettingsTarget } from '@/providers/hooks/targetMachine';
import { useProviderModelProjection } from '@/providers/hooks/useProviderModelProjection';
import { useActiveServerAccountScope, useAutomations, useSetting } from '@/sync/domains/state/storage';
import { useEnvironmentName } from '@/components/projects/deployments/useEnvironmentName';
import { useSessionListRowsByServerId } from '@/sync/store/hooks';
import type { SessionsDomainSlice } from '@/sync/store/types';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { t } from '@/text';
import { useMachineAgentModels } from '@/components/sessions/actions/useMachineAgentModels';
import { getSessionName } from '@/utils/sessions/sessionUtils';

import {
    buildApiTokenGrantModelOptions,
    readApiTokenGrantActionCatalog,
    type ApiTokenGrantModelOption,
    type ApiTokenGrantNativeModel,
    type ApiTokenGrantProviderModelGroup,
} from './apiTokenGrantCatalog';
import { formatApiTokenApprovalProfile, readApiTokenSavedProfileId } from '../apiTokenSettingsPresentation';
import { apiTokenGrantModelKey } from './apiTokenGrantDraft';

export type { ApiTokenGrantModelOption } from './apiTokenGrantCatalog';

/** Session facts already admitted to the selected Home's list. A null selection lists all of them. */
export function useApiTokenSessionFacts(serverId: string | undefined, sessionIds: readonly string[] | null) {
    const select = React.useCallback((rows: SessionsDomainSlice['sessionListRowsByServerId']) => {
        const homeRows = serverId ? rows[serverId] : undefined;
        if (!homeRows) return [];
        const sessions = sessionIds === null
            ? Object.values(homeRows).sort((left, right) => right.updatedAt - left.updatedAt)
            : sessionIds.flatMap(id => {
                const session = homeRows[id];
                return session ? [session] : [];
            });
        return sessions.flatMap(session => [session.id, getSessionName(session, serverId), session.metadata?.machineId ?? null]);
    }, [serverId, sessionIds]);
    const homes = serverId && (sessionIds === null || sessionIds.length > 0) ? [serverId] : [];
    const flat = useSessionListRowsByServerId(homes, select);
    return React.useMemo(() => {
        const facts: Array<readonly [id: string, name: string, machineId: string | null]> = [];
        for (let index = 0; index < flat.length; index += 3) {
            facts.push([flat[index]!, flat[index + 1]!, flat[index + 2] ?? null]);
        }
        return facts;
    }, [flat]);
}

/** One Agent a grant can name models for: its catalog entry (null when this client has it off) and native models. */
export type ApiTokenGrantModelAgent = Readonly<{
    agentTargetKey: string;
    entry: ResolvedBackendCatalogEntry | null;
    title: string;
    nativeModels: readonly ApiTokenGrantNativeModel[];
}>;

export type ApiTokenGrantModelGroup = Readonly<{
    agentTargetKey: string;
    entry: ResolvedBackendCatalogEntry | null;
    title: string;
    models: readonly ApiTokenGrantModelOption[];
}>;

const NO_NATIVE_MODELS: readonly ApiTokenGrantNativeModel[] = Object.freeze([]);
const NO_PROVIDER_GROUPS: readonly ApiTokenGrantProviderModelGroup[] = Object.freeze([]);
/**
 * Every enabled Agent, with its native catalog models, plus an entry for each Agent a granted ref
 * names that this client does not have enabled (so that ref stays visible and removable).
 */
export function useApiTokenGrantModelAgents(granted: readonly ProviderBoundModelRef[] | null): readonly ApiTokenGrantModelAgent[] {
    const { snapshot: acpCatalog } = useAcpCatalog();
    const backendEnabledByTargetKey = useSetting('backendEnabledByTargetKey');
    const enabledAgents = React.useMemo(() => getResolvedBackendCatalogEntries({
        enabledAgentIds: getEnabledAgentIds({ backendEnabledByTargetKey }),
        acpCatalogSnapshot: acpCatalog?.catalog,
        backendEnabledByTargetKey,
    }).map((entry): ApiTokenGrantModelAgent => {
        const agentId = entry.agentCatalogEntry.catalogAgentId;
        return {
            agentTargetKey: entry.backendTargetKey,
            entry,
            title: entry.agentCatalogEntry.title,
            nativeModels: agentId ? readStaticModels(agentId) : NO_NATIVE_MODELS,
        };
    }), [acpCatalog, backendEnabledByTargetKey]);
    return React.useMemo(() => {
        const known = new Set(enabledAgents.map((agent) => agent.agentTargetKey));
        const orphans: ApiTokenGrantModelAgent[] = [];
        for (const ref of granted ?? []) {
            if (known.has(ref.agentTargetKey)) continue;
            known.add(ref.agentTargetKey);
            orphans.push({ agentTargetKey: ref.agentTargetKey, entry: null, title: ref.agentTargetKey, nativeModels: NO_NATIVE_MODELS });
        }
        return orphans.length === 0 ? enabledAgents : [...enabledAgents, ...orphans];
    }, [enabledAgents, granted]);
}

/**
 * Names and identities for granted models, without asking any computer: native catalog names, and
 * each granted ref under its Agent. Display only (token details, summaries); choosing models reads
 * the provider-model projection (`useApiTokenGrantProviderModelGroups`).
 */
export function useApiTokenGrantModelGroups(granted: readonly ProviderBoundModelRef[] | null): readonly ApiTokenGrantModelGroup[] {
    const agents = useApiTokenGrantModelAgents(granted);
    return React.useMemo(() => agents.flatMap((agent): ApiTokenGrantModelGroup[] => {
        const models = buildApiTokenGrantModelOptions({
            agentTargetKey: agent.agentTargetKey,
            nativeModels: agent.nativeModels,
            providerGroups: NO_PROVIDER_GROUPS,
            granted,
        });
        return models.length > 0 ? [{ agentTargetKey: agent.agentTargetKey, entry: agent.entry, title: agent.title, models }] : [];
    }), [agents, granted]);
}

/**
 * The computer whose provider-model projection lists the choosable models: the grant's creation
 * computer when it has one (chats this key creates run there), else the Provider settings target.
 */
export function useApiTokenGrantModelMachine(createMachineId: string | null): Readonly<{
    machineId: string | null;
    serverId: string | null;
    accountAddressAvailable: boolean;
}> {
    const target = useProviderSettingsTarget();
    if (createMachineId) {
        return { machineId: createMachineId, serverId: target.machineId === createMachineId ? target.accountServerId : null,
            accountAddressAvailable: target.machineId !== createMachineId || target.accountAddressAvailable };
    }
    return { machineId: target.machineId, serverId: target.accountServerId, accountAddressAvailable: target.accountAddressAvailable };
}

/** One Agent's provider-connected models, from the canonical provider-model projection. */
export function useApiTokenGrantProviderModelGroups(input: Readonly<{
    agentTargetKey: string;
    machineId: string | null;
    serverId: string | null;
    accountAddressAvailable: boolean;
}>): readonly ApiTokenGrantProviderModelGroup[] {
    const enabled = useFeatureEnabled('providers');
    const projection = useProviderModelProjection({
        enabled: enabled && input.accountAddressAvailable,
        machineId: input.machineId,
        serverId: input.serverId,
        agentTargetKey: input.agentTargetKey,
        mode: 'picker',
    });
    return projection.data?.groups ?? NO_PROVIDER_GROUPS;
}

/**
 * Native grant choices come from Session spawn's declared model option source, so the picker and
 * Agent Actions observe the same machine/account-specific catalog. A missing machine retains the
 * build catalog fallback; once a machine is known, loading or failure never manufactures choices.
 */
export function useApiTokenGrantNativeModels(input: Readonly<{
    agentTargetKey: string;
    machineId: string | null;
    serverId: string | null;
    accountAddressAvailable: boolean;
}>): readonly ApiTokenGrantNativeModel[] | null {
    return useMachineAgentModels({
        agentTargetKey: input.agentTargetKey,
        machineId: input.machineId,
        serverId: input.serverId,
        enabled: input.accountAddressAvailable,
    });
}

function readStaticModels(agentId: AgentId): readonly ApiTokenGrantNativeModel[] {
    try {
        return getAgentStaticModels(agentId, { catalogOnly: true })
            .map((model) => ({ id: model.id, name: model.name || model.id, description: model.description ?? null }));
    } catch {
        return NO_NATIVE_MODELS;
    }
}

export type ApiTokenGrantNames = Readonly<{
    familyName: (family: ActionIdFamilyV1) => string | null;
    actionName: (actionId: string) => string | null;
    modelName: (ref: ProviderBoundModelRef) => string | null;
    automationName: (automationId: string) => string | null;
}>;

/** Names for access summaries: Action families and titles, model names from the catalog, and Automation names. */
export function useApiTokenGrantNames(readAutomations = false): ApiTokenGrantNames {
    const modelGroups = useApiTokenGrantModelGroups(null);
    const automations = useAutomations({ read: readAutomations });
    return React.useMemo(() => {
        const modelNames = new Map(modelGroups.flatMap((group) => group.models.map((model) => [model.key, model.name] as const)));
        const automationNames = new Map(automations.map((automation) => [automation.id, automation.name] as const));
        return {
            familyName: (family) => t(actionIdFamilyTitleKey(family)),
            actionName: (actionId) => actionId === DEPLOYMENT_VERSION_ANSWER_GRANT_ID_V1 ? t('visitorVersions.appKey') : readApiTokenGrantActionCatalog().byId.get(actionId)?.title ?? null,
            modelName: (ref) => modelNames.get(apiTokenGrantModelKey(ref)) ?? null,
            automationName: (automationId) => automationNames.get(automationId) || null,
        };
    }, [automations, modelGroups]);
}

/** The name of the saved profile one shown grant binds: the profile owner's header read, never its rules. */
export function useApiTokenGrantProfileName(grant: ApiTokenGrantV1): string | null {
    const id = readApiTokenSavedProfileId(grant);
    return useApprovalProfiles(id, id === null ? null : undefined, { demand: false }).selectedDescriptor?.name ?? null;
}

/** The same names for a whole list, read once beside it, so one profile's change redraws only its own keys' rows. */
export function useApiTokenGrantProfileNames(grants: readonly ApiTokenGrantV1[]): (grant: ApiTokenGrantV1) => string | null {
    const idsKey = [...new Set(grants.map(readApiTokenSavedProfileId).filter((id): id is string => id !== null))].sort().join('\n');
    const { binding, displayProfiles } = useApprovalProfiles(null, idsKey ? undefined : null, { demand: false });
    React.useEffect(() => {
        if (binding && idsKey) fireAndForget(requestApprovalProfileDescriptors(binding, idsKey.split('\n')), { tag: 'ApiTokenGrant.profileNames' });
    }, [binding, idsKey]);
    const nameById = React.useMemo(
        () => new Map(displayProfiles.map((profile) => [profile.id, profile.name])),
        [displayProfiles],
    );
    return React.useCallback((grant) => {
        const id = readApiTokenSavedProfileId(grant);
        return id === null ? null : nameById.get(id) ?? null;
    }, [nameById]);
}

/** What the shown grant's bound profile is called; null when it binds none. */
export function useApiTokenGrantProfileLabel(grant: ApiTokenGrantV1): string | null {
    return formatApiTokenApprovalProfile(grant, useApiTokenGrantProfileName(grant));
}

/** The name of an Environment a grant targets, on the active server (the deployment owner's one name read). */
export function useApiTokenGrantEnvironmentName(environmentId: string | null): Readonly<{ name: string | null; settled: boolean }> {
    return useEnvironmentName(useActiveServerAccountScope()?.serverId ?? null, environmentId);
}
