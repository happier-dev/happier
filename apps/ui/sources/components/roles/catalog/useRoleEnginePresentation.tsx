import { canKeepBackgroundRunFromWritingV1 } from '@happier-dev/protocol/plugins/contributions/agentSessionCapabilities';
import * as React from 'react';
import { readBundledAgentPresentation } from '@happier-dev/agents/presentation';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { PROVIDER_REASONING_EFFORT_OPTION_ID } from '@happier-dev/protocol/providers/catalog/reasoningEffort';

import { getResolvedBackendCatalogEntries, readConfiguredAgentCatalogEntryTitle, type ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { getEnabledAgentIds } from '@/agents/catalog/enabled';
import { AgentCatalogIdentityIcon } from '@/agents/presentation/AgentCatalogIdentityIcon';
import { useMachineAgents, useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { isKnownUnavailableDefaultTarget, readPurposeDefaultTargets, resolveRunnableDefaultTarget } from '@/agents/backendCatalog/defaultSessionTarget';
import { usePreferredAuthoringPlacement } from '@/components/sessions/authoring/controls/usePreferredAuthoringPlacement';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { useScopedAccountSetting } from '@/sync/store/settingsReadHooks';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useLastUsedBackendSelection } from '@/hooks/session/useLastUsedBackendSelection';
import { useAcpCatalog } from '@/sync/store/useAcpCatalog';
import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { getModelOptionsForAgentType, type ModelOption } from '@/sync/domains/models/modelOptions';
import { resolveModelDisplayName } from '@happier-dev/protocol/models/descriptor';
import { findKnownModelName } from '@/sync/domains/models/knownModelName';
import { readProviderCatalogModel } from '@/sync/store/settings/providerCatalogSnapshot';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

/**
 * A role's stored engine key in the catalog's canonical form: a role written before the canonical
 * key shape still names the same Agent (`resolveBackendTargetKeyV2` owns that normalization).
 */
export function resolveRoleEngineTargetKey(agentTargetKey: string): string {
    try {
        return resolveBackendTargetKeyV2(agentTargetKey);
    } catch {
        return agentTargetKey;
    }
}
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

/** The Agent config option a role's `engine.effort` is (the same id `admitAgentStartV1` stamps). */
const ROLE_EFFORT_CONFIG_OPTION_ID = PROVIDER_REASONING_EFFORT_OPTION_ID;

/** The built-in Agent an engine key names, for naming its models before the Agent catalog answers. */
function readRoleEngineAgentId(agentTargetKey: string): string | null {
    try {
        const target = readBackendTargetRefV2(agentTargetKey);
        return target.sourceKind === 'configured' ? null : target.backendId;
    } catch {
        return null;
    }
}

function readEffortName(option: ModelOption | undefined, effort: string): string | null {
    const control = option?.modelOptions?.find((candidate) => candidate.id === ROLE_EFFORT_CONFIG_OPTION_ID);
    return control?.options?.find((choice) => choice.value === effort)?.name ?? null;
}

/**
 * The model and effort of a role's engine in the words the composer's picker uses: the Agent's
 * static model catalog names the model, and that model's effort option names the effort. A
 * Provider connection's model reads by that connection's own name for it, then by the name the App
 * already knows (`findKnownModelName`); an id nobody names stays as it is.
 */
export function describeRoleEngineChoice(
    agentId: string | null,
    engine: RoleEngineV1,
    scope?: ServerAccountScope | null,
): Readonly<{ model: string | null; effort: string | null }> {
    const resolvedAgentId = agentId ?? readRoleEngineAgentId(engine.agentTargetKey);
    const options = resolvedAgentId ? getModelOptionsForAgentType(resolvedAgentId) : [];
    const model = engine.modelId ? options.find((option) => option.value === engine.modelId) : undefined;
    const effort = engine.effort
        ? readEffortName(model, engine.effort)
            ?? options.map((option) => readEffortName(option, engine.effort!)).find(Boolean)
            ?? engine.effort
        : null;
    if (!engine.modelId) return { model: null, effort };
    const provided = engine.providerConnectionId ? readProviderCatalogModel(scope, engine.providerConnectionId, engine.modelId)?.name?.trim() : null;
    const known = provided || findKnownModelName({ agentId: resolvedAgentId, modelId: engine.modelId, serverId: scope?.serverId,
        agentTargetKey: resolveRoleEngineTargetKey(engine.agentTargetKey), providerConnectionId: engine.providerConnectionId });
    return { model: known ?? resolveModelDisplayName({ id: engine.modelId }, []), effort };
}

export type RoleEnginePresentation = Readonly<{
    /**
     * "Claude · Opus 5.5 · High". A role that pins no engine follows the Account's preferred agent,
     * so it is named by that agent's title ("Claude"); null only when no agent can be resolved.
     */
    label: string | null;
    /**
     * The same engine beside its own agent mark (a role row, lab `settings-R`): "Opus 5.5 · High".
     * The mark already names the agent, so only the model and effort follow it; without a model, or
     * without a mark to name the agent, it is `label`.
     */
    choiceLabel: string | null;
    configuredAgentTitle?: string;
    icon: React.ReactNode;
    /**
     * The engine names an agent this Account has not enabled: "choose an engine". Said only once the
     * Agent catalog has answered (or cannot be read here); a catalog still loading claims nothing.
     */
    unavailable: boolean;
    /**
     * A role that pins no engine, while the Agent catalog has not yet said which agent it follows:
     * the surface keeps the space and says nothing (never "Default agent" before the real name).
     */
    pending: boolean;
}>;

/**
 * Names a role's engine with the Agent catalog's own identity (title and mark). It reads only the
 * Account's enabled agents, so a picker can name every role at once.
 */
export function useRoleEngineCatalog(serverId?: string | null, accountScope?: ServerAccountScope) {
    const activeScope = useActiveServerAccountScope(serverId, accountScope === undefined);
    const scope = accountScope ?? activeScope;
    const requestScope = accountScope ?? (serverId === undefined ? undefined : scope);
    const catalogAvailable = requestScope !== null;
    const { snapshot } = useAcpCatalog(requestScope);
    const backendEnabledByTargetKey = useScopedAccountSetting(accountScope, 'backendEnabledByTargetKey');
    const ready = catalogAvailable && snapshot?.catalog.status === 'ready' && !snapshot.stale;
    const entries = React.useMemo(() => {
        // Bundled and installed identities do not depend on the configured Account row.
        return catalogAvailable ? getResolvedBackendCatalogEntries({
            enabledAgentIds: getEnabledAgentIds({ backendEnabledByTargetKey }),
            acpCatalogSnapshot: snapshot?.catalog,
            backendEnabledByTargetKey,
        }) : [];
    }, [snapshot, backendEnabledByTargetKey, catalogAvailable]);
    return { entries, ready, scope, snapshot };
}

/**
 * What a role or row without an engine runs on: the agent a new session would start with. The composer decides it from
 * the same facts: an Agent with a default account, then the one used last, then one the preferred Machine can run.
 */
type RoleEngineDefaultsInput = Pick<ReturnType<typeof useRoleEngineCatalog>, 'entries' | 'ready' | 'scope'> & Readonly<{
    enabled?: boolean;
    machineId?: string | null;
    loadInventory?: boolean;
}>;

export function useDefaultRoleEngineEntry(input: RoleEngineDefaultsInput): ResolvedBackendCatalogEntry | null {
    return useRoleEngineDefaults(input).entry;
}

export function useRoleEngineDefaults({ entries, ready, scope, enabled = true, machineId, loadInventory = true }: RoleEngineDefaultsInput) {
    const { lastUsedAgent, lastUsedBackendTarget } = useLastUsedBackendSelection();
    const purposeBindings = useConnectedAccountCatalog('purposes', scope).value;
    const purposeTargets = React.useMemo(() => readPurposeDefaultTargets(entries, purposeBindings), [entries, purposeBindings]);
    const builtInDefault = enabled && purposeTargets.length === 0 && !lastUsedAgent && !lastUsedBackendTarget;
    const preferredPlacement = usePreferredAuthoringPlacement({ scope, directory: null,
        ...(builtInDefault && machineId === undefined ? {} : { machineId: null }) });
    const preferredAgents = useMachineAgents({ serverId: scope?.serverId, machineId: preferredPlacement.machineId, load: loadInventory }).agents;
    // For a chosen placement, read the held inventory only. The chooser owns loading it.
    const chosenAgents = useObservedMachineAgents({ serverId: scope?.serverId, machineId: enabled ? machineId : null }).agents;
    const observedAgents = machineId === undefined ? preferredAgents : chosenAgents;
    return React.useMemo(() => {
        if (!enabled) return { entry: null, availableAgentTargetKeys: [], readOnlyAgentTargetKeys: [] };
        const availableAgentTargetKeys = entries.flatMap(({ backendTargetKey }) =>
            isKnownUnavailableDefaultTarget(observedAgents, backendTargetKey) ? [] : [backendTargetKey]);
        const readOnlyAgentTargetKeys = entries.flatMap(({ backendTargetKey, agentCatalogEntry }) =>
            canKeepBackgroundRunFromWritingV1(agentCatalogEntry.capabilities) ? [backendTargetKey] : []);
        // Without an explicit preference, wait for the configured rows before choosing.
        if (entries.length === 0 || (!ready && lastUsedBackendTarget == null && purposeTargets.length === 0)) {
            return { entry: null, availableAgentTargetKeys, readOnlyAgentTargetKeys };
        }
        const preferred = resolvePreferredBackendTarget({
            availableBackendTargets: purposeTargets.length > 0 ? purposeTargets : entries.map((entry) => entry.backendTarget),
            lastUsedAgent,
            lastUsedBackendTarget,
        });
        const observed = builtInDefault || machineId
            ? resolveRunnableDefaultTarget({ entries, target: preferred, observedAgents }) : null;
        const target = observed?.runnable ?? (machineId && observed?.cannotRun ? null : preferred);
        const key = target && resolveBackendTargetKeyV2(target);
        return { entry: entries.find((entry) => entry.backendTargetKey === key) ?? null, availableAgentTargetKeys, readOnlyAgentTargetKeys };
    }, [builtInDefault, enabled, entries, lastUsedAgent, lastUsedBackendTarget, machineId, observedAgents, purposeTargets, ready]);
}

/**
 * A recorded engine can still name its bundled Agent if today's launch catalog omits it.
 */
export function useRoleEnginePresentation(serverId?: string | null,
    { namesDefault: suggestDefault = true, recorded = false }: Readonly<{ namesDefault?: boolean; recorded?: boolean }> = {},
): (engine: RoleEngineV1 | undefined, iconSize?: number) => RoleEnginePresentation {
    const namesDefault = suggestDefault && !recorded;
    const { entries, ready, scope, snapshot } = useRoleEngineCatalog(serverId);
    const settled = ready || (serverId !== undefined && scope === null)
        || snapshot?.catalog.status === 'unavailable' || snapshot?.catalog.status === 'partial';
    const entriesByTargetKey = React.useMemo(() => new Map<string, ResolvedBackendCatalogEntry>(
        entries.map((entry) => [entry.backendTargetKey, entry]),
    ), [entries]);
    const defaultEntry = useDefaultRoleEngineEntry({ entries, ready, scope, enabled: namesDefault });

    return React.useCallback((engine, iconSize = 12) => {
        if (!engine) {
            return {
                pending: namesDefault && defaultEntry === null && !settled,
                label: defaultEntry?.title ?? null,
                choiceLabel: defaultEntry?.title ?? null,
                icon: defaultEntry ? (
                    <AgentCatalogIdentityIcon entry={defaultEntry.agentCatalogEntry} machineId={null} serverId={null} current={false} size={iconSize} />
                ) : null,
                unavailable: false,
            };
        }
        const entry = entriesByTargetKey.get(resolveRoleEngineTargetKey(engine.agentTargetKey)) ?? null;
        const recordedAgentId = recorded && !entry ? readRoleEngineAgentId(engine.agentTargetKey) : null;
        const title = entry?.title ?? (recordedAgentId ? readBundledAgentPresentation(recordedAgentId)?.name : null);
        const choice = describeRoleEngineChoice(entry?.agentId ?? recordedAgentId, engine, scope);
        const parts = [title, choice.model, choice.effort]
            .filter((part): part is string => Boolean(part));
        const label = parts.length > 0 ? joinHappierFacts(...parts) : null;
        const choiceParts = [choice.model, choice.effort].filter((part): part is string => Boolean(part));
        return {
            label,
            choiceLabel: entry && choice.model ? joinHappierFacts(...choiceParts) : label,
            configuredAgentTitle: readConfiguredAgentCatalogEntryTitle(entry),
            icon: entry ? (
                <AgentCatalogIdentityIcon entry={entry.agentCatalogEntry} machineId={null} serverId={null} current={false} size={iconSize} />
            ) : null,
            unavailable: !title && settled,
            pending: false,
        };
    }, [defaultEntry, entriesByTargetKey, namesDefault, recorded, scope, settled]);
}
