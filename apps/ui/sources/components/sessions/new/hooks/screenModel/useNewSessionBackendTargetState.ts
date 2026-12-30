import * as React from 'react';

import { PersistedBackendTargetRefV2Schema, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { resolveSessionStartV1 } from '@happier-dev/protocol/sessions/creation/resolveSessionStartV1';

import { isBundledAgentId, resolveBundledAgentIdFromContributionIdentity, type AgentId } from '@/agents/catalog/catalog';
import { resolvePreferredBackendTarget } from '@/agents/backendCatalog/resolvePreferredBackendTarget';
import { resolveCatalogAgentIdForBackendTarget, type ResolvedBackendCatalogEntry } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';
import { useConnectedAccountCatalog } from '@/sync/store/settings/useConnectedAccountCatalog';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useLastUsedBackendSelection } from '@/hooks/session/useLastUsedBackendSelection';
import { rememberLastUsedBackendSelection } from '@/sync/domains/state/newSessionTargetUiState';
import { backendTargetKeysMatch, resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { parseBackendTargetKeyV2, readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildLastUsedBackendTargetSettings } from '@/agents/backendCatalog/buildLastUsedBackendTargetSettings';
import { useMachineAgents, useObservedMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import { readPurposeDefaultTargets, resolveRunnableDefaultTarget } from '@/agents/backendCatalog/defaultSessionTarget';

function findEntryByTarget(
    entries: ReadonlyArray<ResolvedBackendCatalogEntry>,
    target: PersistedBackendTargetRefV2,
): ResolvedBackendCatalogEntry | null {
    const targetKey = resolveBackendTargetKeyV2(target);
    return entries.find((entry) => entry.backendTargetKey === targetKey) ?? null;
}

function isPluginLikeBackendTarget(target: PersistedBackendTargetRefV2 | null | undefined): boolean {
    if (!target) return false;
    if (target.kind === 'agent') {
        return resolveBundledAgentIdFromContributionIdentity(target.identity) === null;
    }
    return !target.configuredBackendId && !isBundledAgentId(target.backendId);
}

function isConfiguredTarget(target: PersistedBackendTargetRefV2): boolean {
    return target.kind === 'agent' ? target.definitionId !== undefined : Boolean(target.configuredBackendId);
}

function parsePreservedPluginTarget(value: unknown): PersistedBackendTargetRefV2 | null {
    const parsed = PersistedBackendTargetRefV2Schema.safeParse(value);
    return parsed.success && isPluginLikeBackendTarget(parsed.data) ? parsed.data : null;
}

function shouldPreserveUnresolvedPluginTarget(phase: 'idle' | 'loading' | 'ready' | 'unsupported' | 'error' | undefined): boolean {
    return phase !== 'ready';
}

export function useNewSessionBackendTargetState(params: Readonly<{
    entries: ReadonlyArray<ResolvedBackendCatalogEntry>;
    configuredCatalogReady?: boolean;
    routeBackendTarget?: unknown;
    persistedBackendTarget?: unknown;
    tempBackendTarget?: unknown;
    tempAgentType?: unknown;
    /** Resolver-owned Project choice; catalog availability never substitutes another Agent. */
    managedBackendTarget?: PersistedBackendTargetRefV2 | null;
    previewStart?: (choices: Readonly<{
        accountTarget: PersistedBackendTargetRefV2;
        authoredTarget: PersistedBackendTargetRefV2 | null;
    }>) => ReturnType<typeof resolveSessionStartV1> | null;
    isSending?: boolean;
    projectionPhase?: 'idle' | 'loading' | 'ready' | 'unsupported' | 'error';
    machineTarget?: Readonly<{ machineId: string | null; serverId: string; load?: boolean; inventoryDemanded?: boolean;
        /** The Home's machine list has not arrived, so no machine could be chosen yet. */
        machinesUnknown?: boolean }>;
}>): Readonly<{
    backendTarget: PersistedBackendTargetRefV2;
    authoredBackendTarget: PersistedBackendTargetRefV2 | null;
    targetStartSource: import('@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1').SessionStartComposerSourcesV1['target'];
    configuredTargetUnavailable: boolean;
    /** The Agent shown is only this device's guess: used last, or the default. */
    isDeviceDefault: boolean;
    /** Nobody chose an Agent, and what decides the default is still being read: `backendTarget` may change by itself. */
    awaitsDefaultAgent: boolean;
    previewStart: ReturnType<typeof resolveSessionStartV1> | null;
    setBackendTarget: React.Dispatch<React.SetStateAction<PersistedBackendTargetRefV2>>;
    selectedCatalogAgentId: AgentId | null;
    selectedRuntimeCarrierAgentId: string | null;
    selectedUiAgentType: string;
    machineAgents: ReturnType<typeof useMachineAgents>;
}> {
    const expectedSettingsScope = useAccountSettingsScope();
    const [hasExplicitUserSelection, setHasExplicitUserSelection] = React.useState(false);
    const explicitRouteTarget = React.useMemo(() => {
        const parsed = PersistedBackendTargetRefV2Schema.safeParse(params.routeBackendTarget);
        return parsed.success ? parsed.data : null;
    }, [params.routeBackendTarget]);
    const explicitDraftTarget = React.useMemo(() => {
        for (const candidate of [params.tempBackendTarget, params.persistedBackendTarget]) {
            const parsed = PersistedBackendTargetRefV2Schema.safeParse(candidate);
            if (parsed.success) return parsed.data;
        }
        return null;
    }, [params.tempBackendTarget, params.persistedBackendTarget]);
    const rememberedDefaults = useLastUsedBackendSelection(!hasExplicitUserSelection && !explicitRouteTarget);
    const { lastUsedAgent, lastUsedBackendTarget } = rememberedDefaults;
    const followsAccountPurposeDefault = !hasExplicitUserSelection && !explicitRouteTarget
        && !params.tempBackendTarget && !params.persistedBackendTarget && !params.tempAgentType
        && !params.managedBackendTarget;
    const { binding, resolution } = useServerCredentialAccountScopeBinding(params.machineTarget?.serverId ?? expectedSettingsScope?.serverId);
    const purposeCatalog = useConnectedAccountCatalog('purposes', binding?.scope ?? null, {
        enabled: followsAccountPurposeDefault,
    });
    const previousPurposeBindings = React.useRef(purposeCatalog.value);
    const explicitRoutePluginTarget = React.useMemo(() => {
        return parsePreservedPluginTarget(params.routeBackendTarget);
    }, [params.routeBackendTarget]);
    const preservedPluginTarget = React.useMemo(() => {
        if (explicitRoutePluginTarget) {
            return explicitRoutePluginTarget;
        }
        if (!shouldPreserveUnresolvedPluginTarget(params.projectionPhase)) {
            return null;
        }
        return (
            parsePreservedPluginTarget(params.tempBackendTarget)
            ?? parsePreservedPluginTarget(params.persistedBackendTarget)
            ?? parsePreservedPluginTarget(lastUsedBackendTarget)
        );
    }, [
        explicitRoutePluginTarget,
        lastUsedBackendTarget,
        params.persistedBackendTarget,
        params.projectionPhase,
        params.tempBackendTarget,
    ]);
    // A credential-purpose default expresses Account intent. Native probes
    // and sibling readiness never participate in choosing the target.
    const purposeBindings = purposeCatalog.value;
    const purposeDefaultTargets = React.useMemo(() => followsAccountPurposeDefault
        ? readPurposeDefaultTargets(params.entries, purposeBindings) : [], [followsAccountPurposeDefault, params.entries, purposeBindings]);
    const initialBackendTarget = React.useMemo(() => {
        if (explicitRouteTarget) return explicitRouteTarget;
        if (explicitDraftTarget) return explicitDraftTarget;
        if (isBundledAgentId(params.tempAgentType)) return { kind: 'backend' as const, backendId: params.tempAgentType };
        if (params.managedBackendTarget) return params.managedBackendTarget;
        const availableBackendTargets = params.entries.map((entry) => entry.backendTarget);
        if (preservedPluginTarget && purposeDefaultTargets.length === 0) {
            return preservedPluginTarget;
        }
        return resolvePreferredBackendTarget({
            candidateBackendTargets: [params.routeBackendTarget, params.tempBackendTarget, params.persistedBackendTarget],
            preferredBuiltInAgentIds: [params.tempAgentType],
            availableBackendTargets: purposeDefaultTargets.length > 0 ? purposeDefaultTargets : availableBackendTargets,
            lastUsedAgent,
            lastUsedBackendTarget,
        });
    }, [
        params.entries,
        params.configuredCatalogReady,
        explicitRouteTarget,
        explicitDraftTarget,
        lastUsedAgent,
        lastUsedBackendTarget,
        params.persistedBackendTarget,
        params.routeBackendTarget,
        params.tempBackendTarget,
        params.tempAgentType,
        params.managedBackendTarget,
        preservedPluginTarget,
        purposeDefaultTargets,
    ]);
    const [baseTarget, setBackendTargetState] = React.useState<PersistedBackendTargetRefV2>(() => initialBackendTarget);
    // A saved selection can arrive after mount. Hydrate it before committing
    // authoring effects; a matching fallback catalog row is not authored intent.
    if (!hasExplicitUserSelection && !params.isSending
        && (explicitRouteTarget || params.tempBackendTarget || params.persistedBackendTarget || params.tempAgentType || params.managedBackendTarget)
        && !backendTargetKeysMatch(baseTarget, initialBackendTarget)) {
        setBackendTargetState(initialBackendTarget);
    }
    // This device's memory and the Account's defaults decide the first Agent. They can arrive after the box opened.
    const awaitsRememberedAgent = followsAccountPurposeDefault && (resolution.kind === 'resolving'
        || binding !== null && (expectedSettingsScope === null || purposeCatalog.status === 'loading'));
    const [rememberedAgentRead, setRememberedAgentRead] = React.useState(!awaitsRememberedAgent);
    if (!rememberedAgentRead && !awaitsRememberedAgent) {
        setRememberedAgentRead(true);
        if (followsAccountPurposeDefault && !params.isSending && !backendTargetKeysMatch(baseTarget, initialBackendTarget)) {
            setBackendTargetState(initialBackendTarget);
        }
    }
    // Nobody chose this Agent. When the Machine says it can't run there, start on one that can.
    const isBuiltInDefault = followsAccountPurposeDefault && purposeDefaultTargets.length === 0
        && !lastUsedAgent && !lastUsedBackendTarget;
    const observed = useObservedMachineAgents({ serverId: params.machineTarget?.serverId,
        machineId: isBuiltInDefault ? params.machineTarget?.machineId : null });
    const observedAgents = observed.agents;
    const { cannotRun: defaultCannotRun, runnable: runnableTarget } = React.useMemo(() => isBuiltInDefault
        ? resolveRunnableDefaultTarget({ entries: params.entries, target: baseTarget, observedAgents })
        : { cannotRun: false, runnable: null }, [baseTarget, isBuiltInDefault, observedAgents, params.entries]);
    if (runnableTarget && !params.isSending) setBackendTargetState(runnableTarget);
    const defaultAgent = isBuiltInDefault ? findMachineAgentForBackendTargetKey(observedAgents, resolveBackendTargetKeyV2(baseTarget)) : undefined;
    const awaitsMachineAnswer = isBuiltInDefault && (params.machineTarget?.machineId
        ? observed.status === 'loading' ? !defaultAgent || defaultAgent.stale || defaultAgent.state === 'checking' || defaultCannotRun
            : observed.status === 'idle' && params.machineTarget.load === false
        : params.machineTarget?.machinesUnknown === true);
    const setBackendTarget = React.useCallback<React.Dispatch<React.SetStateAction<PersistedBackendTargetRefV2>>>((next) => {
        if (params.isSending) return;
        setHasExplicitUserSelection(true);
        // Picker rows reuse their target object. A fresh selection still owns
        // a state transition when another Session changed the remembered default.
        setBackendTargetState(previous => ({ ...(typeof next === 'function' ? next(previous) : next) }));
    }, [params.isSending]);
    const previousManagedTarget = React.useRef(params.managedBackendTarget ?? null);

    React.useEffect(() => {
        // Catalog/default hydration cannot replace authored intent. Missing
        // availability is handled by launch admission, not by choosing an Agent.
        if (params.isSending || hasExplicitUserSelection) return;
        const currentManagedTarget = params.managedBackendTarget ?? null;
        const managedChoiceChanged = !sameStrictJsonValue(previousManagedTarget.current, currentManagedTarget);
        previousManagedTarget.current = currentManagedTarget;
        const purposeDefaultChanged = purposeCatalog.value !== null
            && !sameStrictJsonValue(previousPurposeBindings.current, purposeCatalog.value);
        // A catalog refresh or an acknowledgement of the same defaults is not
        // new selection intent. Keep a pending default change through Send.
        if (purposeCatalog.value) previousPurposeBindings.current = purposeCatalog.value;
        if (explicitRouteTarget && backendTargetKeysMatch(explicitRouteTarget, baseTarget)) return;
        if (!managedChoiceChanged && (!followsAccountPurposeDefault || !purposeDefaultChanged)) {
            if (isConfiguredTarget(baseTarget) || findEntryByTarget(params.entries, baseTarget)) return;
            const shouldKeepExplicitRoutePluginTarget = explicitRoutePluginTarget
                && backendTargetKeysMatch(explicitRoutePluginTarget, baseTarget);
            if ((shouldPreserveUnresolvedPluginTarget(params.projectionPhase) || shouldKeepExplicitRoutePluginTarget) && isPluginLikeBackendTarget(baseTarget)) {
                return;
            }
        }
        if (backendTargetKeysMatch(baseTarget, initialBackendTarget)) return;
        setBackendTargetState(initialBackendTarget);
    }, [baseTarget, explicitRoutePluginTarget, explicitRouteTarget, followsAccountPurposeDefault, hasExplicitUserSelection, initialBackendTarget, params.entries, params.isSending, params.projectionPhase, params.managedBackendTarget, purposeCatalog.value]);

    const authoredBackendTarget = hasExplicitUserSelection || explicitRouteTarget || explicitDraftTarget || isBundledAgentId(params.tempAgentType)
        ? baseTarget : null;
    const previewStart = React.useMemo(() => params.previewStart?.({ accountTarget: baseTarget, authoredTarget: authoredBackendTarget }) ?? null,
        [authoredBackendTarget, baseTarget, params.previewStart]);
    // A chosen Preset, Role or Crew keeps the Agent it names when that Agent is missing. Launch admission asks for another one.
    const missingTargetKey = previewStart?.ok === false && 'agentTargetKey' in previewStart.refusal
        ? readBackendTargetKeyV2(previewStart.refusal.agentTargetKey) : null;
    const previewTarget = previewStart?.ok ? previewStart.fields.agentTarget
        : missingTargetKey ? parseBackendTargetKeyV2(missingTargetKey) : null;
    const backendTarget = previewTarget && !backendTargetKeysMatch(baseTarget, previewTarget)
        ? findEntryByTarget(params.entries, previewTarget)?.backendTarget ?? previewTarget : baseTarget;
    const matched = React.useMemo(
        () => findEntryByTarget(params.entries, backendTarget),
        [backendTarget, params.entries],
    );
    const selectedInventoryAgentId = matched && matched.kind !== 'configuredBackend' ? matched.agentId : undefined;
    // Probe the displayed choice; alternatives are demanded when the picker opens, or when the Machine's answer picks the Agent.
    const inventoryDemanded = params.machineTarget?.inventoryDemanded === true || isBuiltInDefault;
    const machineAgents = useMachineAgents({
        machineId: params.machineTarget?.machineId ?? null,
        serverId: params.machineTarget?.serverId,
        agentId: inventoryDemanded ? undefined : selectedInventoryAgentId,
        load: params.machineTarget?.load !== false && (inventoryDemanded || Boolean(selectedInventoryAgentId)),
    });
    const configuredTargetUnavailable = isConfiguredTarget(backendTarget)
        && (params.configuredCatalogReady === false || matched === null);
    const selectedCatalogAgentId = React.useMemo<AgentId | null>(() => {
        if (matched?.catalogAgentId && isBundledAgentId(matched.catalogAgentId)) {
            return matched.catalogAgentId;
        }
        if (isConfiguredTarget(backendTarget)) return null;
        if (matched?.kind === 'pluginBackend' || isPluginLikeBackendTarget(backendTarget)) {
            return null;
        }
        return backendTarget.kind === 'agent'
            ? resolveBundledAgentIdFromContributionIdentity(backendTarget.identity)
            : resolveCatalogAgentIdForBackendTarget(backendTarget);
    }, [backendTarget, matched?.catalogAgentId, matched?.kind]);
    const selectedUiAgentType = React.useMemo(() => {
        if (matched?.agentId.trim()) {
            return matched.agentId;
        }
        return backendTarget.kind === 'agent'
            ? buildQualifiedPluginContributionKey(backendTarget.identity)
            : backendTarget.backendId;
    }, [backendTarget, matched?.agentId]);
    const selectedRuntimeCarrierAgentId = React.useMemo(() => {
        if (configuredTargetUnavailable) return null;
        const shouldKeepExplicitRoutePluginTarget = explicitRoutePluginTarget
            && backendTargetKeysMatch(explicitRoutePluginTarget, backendTarget);
        if (
            !matched
            && isPluginLikeBackendTarget(backendTarget)
            && (shouldPreserveUnresolvedPluginTarget(params.projectionPhase) || shouldKeepExplicitRoutePluginTarget)
        ) {
            return null;
        }
        if (matched?.kind === 'pluginBackend') {
            // catalogAgentId is presentation/default backing only. Runtime
            // probing, scoped settings, spawn, and resume must all address the
            // operational Agent the current projection resolved.
            return matched.agentId.trim() || null;
        }
        if (matched?.kind === 'configuredBackend') {
            return matched.agentId.trim() || null;
        }
        return selectedCatalogAgentId;
    }, [backendTarget, configuredTargetUnavailable, explicitRoutePluginTarget, matched?.kind, matched?.agentId, matched?.catalogAgentId, params.projectionPhase, selectedCatalogAgentId]);
    const lastPersistedExplicitTarget = React.useRef<PersistedBackendTargetRefV2 | null>(null);
    React.useEffect(() => {
        if (configuredTargetUnavailable || !hasExplicitUserSelection) return;
        // Catalog hydration and Account preference updates are not picker intent.
        if (lastPersistedExplicitTarget.current === baseTarget) return;
        lastPersistedExplicitTarget.current = baseTarget;
        const persistedSelection = buildLastUsedBackendTargetSettings({
            backendTarget: baseTarget,
            selectedBuiltInAgentId: backendTarget === baseTarget ? selectedCatalogAgentId : resolveCatalogAgentIdForBackendTarget(baseTarget),
        });

        // The builder preserves the legacy Agent fallback for configured/plugin
        // targets; the keyed device owner suppresses unchanged observations.
        rememberLastUsedBackendSelection(expectedSettingsScope, persistedSelection);
    }, [expectedSettingsScope, backendTarget, baseTarget, configuredTargetUnavailable, hasExplicitUserSelection, selectedCatalogAgentId]);

    return {
        backendTarget,
        authoredBackendTarget,
        targetStartSource: previewStart?.ok && previewStart.provenance.target !== 'account' ? previewStart.provenance.target
            : authoredBackendTarget ? 'composer' : isBuiltInDefault ? 'none'
                : purposeDefaultTargets.length > 0 ? 'account' : 'member',
        configuredTargetUnavailable,
        isDeviceDefault: followsAccountPurposeDefault && purposeDefaultTargets.length === 0 && backendTarget === baseTarget,
        awaitsDefaultAgent: backendTarget === baseTarget && ((awaitsRememberedAgent && !lastUsedAgent && !lastUsedBackendTarget) || awaitsMachineAnswer),
        previewStart,
        setBackendTarget,
        selectedCatalogAgentId,
        selectedRuntimeCarrierAgentId,
        selectedUiAgentType,
        machineAgents,
    };
}
