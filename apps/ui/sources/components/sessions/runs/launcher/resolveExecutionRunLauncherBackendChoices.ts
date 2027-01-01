import { BackendTargetKeyV2Schema, buildBackendTargetKeyV2, parseBackendTargetKeyV2, type PersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { isBundledAgentId, resolveBundledAgentIdFromContributionIdentity } from '@happier-dev/agents';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readLegacyConfiguredAcpBackendId } from '@happier-dev/protocol/backends/targets/compat/customAcp';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { isMachineAgentExecutionStateBlockingV1 } from '@happier-dev/protocol/capabilities/machineAgentInventory';
import { t } from '@/text';
import { formatMachineAgentExecutionState } from '@/components/machines/agents/machineAgentCopy';
import { isBackendTargetDisabledByAccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { REVIEW_ENGINE_SCOPE_UNSUPPORTED, type ReviewEngineListItem } from '@happier-dev/protocol/reviews/reviewEngines';

import {
    getResolvedBackendCatalogEntries,
} from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import type {
    MergedBackendProjectionEntry,
    MergedProviderProjectionEntry,
} from '@/agents/backendCatalog/mergedProjectionTypes';
import {
    LEGACY_COMPAT_PRIMARY_AGENT_ID,
} from '@/agents/backendCatalog/legacyCompatAgents';
import { backendTargetKeysMatch, resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { resolveReviewEngineTarget, type ExecutionRunsBackendSnapshotEntry } from '@/sync/domains/reviews/reviewEngineCatalog';
import { resolveExecutionRunAvailableBackends } from '@/sync/domains/executionRuns/resolveExecutionRunAvailableBackends';
import { findMachineAgentForBackendTargetKey } from '@/agents/machineAgents/machineAgentCatalog';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import { resolveMachineAgentSetupRow, type MachineAgentSetupRow } from '@/components/sessions/agentPicker/machineAgentSetupRow';
import { resolveAgentCatalogProjection, type ResolvedAgentCatalogEntry } from '@/agents/backendCatalog/agentCatalogProjection';

export type ExecutionRunLauncherBackendChoice = Readonly<{
    backendTarget: PersistedBackendTargetRefV2;
    targetKey: string;
    backendId: string;
    /** Exact id admitted by the review inventory; configured engines retain their Agent target. */
    reviewEngineId?: string;
    reviewInventoryItem?: ReviewEngineListItem;
    /** Engine-declared runners use catalog presentation, independent of standalone reviewer readiness. */
    reviewRunnerChoices?: readonly ExecutionRunLauncherReviewRunnerChoice[];
    /** Operational Agent identity that owns this selected backend. */
    agentId: string;
    /** The Agent owner's native Account purposes and exact identity. */
    agentCatalogEntry?: ResolvedAgentCatalogEntry;
    title: string;
    disabled: boolean;
    searchOnly?: true;
    /** The daemon inventory's prerequisite reason, even without a MachineAgent setup descriptor. */
    unavailableReason?: string;
    /**
     * The Machine's own inventory says this Agent is not ready there: the shared Agent-picker rule
     * presents it placed and opening setup. It is never a fresh choice, but a saved one stays chosen.
     */
    setup?: MachineAgentSetupRow;
}>;

type ExecutionRunLauncherReviewRunnerChoice = NonNullable<ReviewEngineListItem['runnerAgents']>[number] & Readonly<{
    choice: ExecutionRunLauncherBackendChoice;
}>;

/** A choice a person (or a default) may newly pick: run-capable here and ready on the Machine. */
export function isFreshExecutionRunBackendChoice(choice: ExecutionRunLauncherBackendChoice): boolean {
    return choice.disabled !== true && choice.setup === undefined;
}

/** Whether a choice runs the Agent a role's engine names (by canonical target identity). */
export function choiceRunsAgent(choice: ExecutionRunLauncherBackendChoice, agentTargetKey: string): boolean {
    return backendTargetKeysMatch(choice.targetKey, agentTargetKey)
        || backendTargetKeysMatch(choice.backendTarget, agentTargetKey);
}

export function resolveInitialExecutionRunBackendTargetKey(
    initialTarget: PersistedBackendTargetRefV2 | null,
    choices: readonly ExecutionRunLauncherBackendChoice[],
): string | null {
    if (!initialTarget) return null;
    const canonicalTargetKey = buildBackendTargetKeyV2(initialTarget);
    return choices.find((choice) => (
        isFreshExecutionRunBackendChoice(choice)
        && buildBackendTargetKeyV2(choice.backendTarget) === canonicalTargetKey
    ))?.targetKey ?? null;
}

function isCanonicalCatalogBackendId(value: string): boolean {
    return value.length > 0 && value !== LEGACY_COMPAT_PRIMARY_AGENT_ID && !readLegacyConfiguredAcpBackendId(value)
        && !BackendTargetKeyV2Schema.safeParse(value).success;
}

function hasLegacyCompatExecutionRunAvailabilityCarrier(
    availableBackendIds: ReadonlySet<string>,
    configuredBackendId?: string | null,
): boolean {
    if (availableBackendIds.has(LEGACY_COMPAT_PRIMARY_AGENT_ID)) {
        return true;
    }
    if (!configuredBackendId) {
        return false;
    }
    return Array.from(availableBackendIds).some((backendId) => readLegacyConfiguredAcpBackendId(backendId) === configuredBackendId);
}

type ResolveBackendChoicesParams = Readonly<{
    enabledAgentIds: readonly string[];
    executionRunsBackends: Readonly<Record<string, ExecutionRunsBackendSnapshotEntry>> | null | undefined;
    reviewEngines?: readonly ReviewEngineListItem[];
    acpCatalogSnapshot?: AcpCatalogSnapshotV1;
    intent: string;
    mergedBackendProjectionById?: Readonly<Record<string, MergedBackendProjectionEntry>> | null;
    mergedProviderProjectionById?: Readonly<Record<string, MergedProviderProjectionEntry>> | null;
    /** The Machine's own Agent inventory, once it has answered. */
    machineAgents?: readonly MachineAgent[] | null;
    /** The person's own custom Agents come along with a start on this computer, which never lists them. */
    bringsOwnAgents?: boolean;
    /** Nobody has read this sleeping computer yet, and the start wakes it. */
    startsUnreadMachine?: boolean;
    /** Agents the person switched off. */
    backendEnabledByTargetKey?: Readonly<Record<string, boolean>> | null;
}>;

/**
 * A choice is not offered while the Machine has not told us what it offers (an unread Machine says
 * neither yes nor no), unless the start is what wakes it: then its own answer decides. An Agent its
 * inventory says is not ready there follows the one Agent-picker rule (`resolveMachineAgentSetupRow`), so every picker names the same Agents the same way.
 */
function applyMachineFacts(
    choices: readonly ExecutionRunLauncherBackendChoice[],
    params: Pick<ResolveBackendChoicesParams, 'executionRunsBackends' | 'machineAgents' | 'startsUnreadMachine'>,
): readonly ExecutionRunLauncherBackendChoice[] {
    const unread = params.executionRunsBackends == null;
    return choices.map((choice) => {
        const setup = resolveMachineAgentSetupRow(findMachineAgentForBackendTargetKey(params.machineAgents ?? [], choice.targetKey));
        return {
            ...choice,
            disabled: unread ? params.startsUnreadMachine !== true : choice.disabled,
            ...(setup ? { setup } : choice.disabled && !unread ? { unavailableReason: t('machineAgents.cantRunOnThisMachine') } : {}),
        };
    });
}

export function resolveExecutionRunLauncherBackendChoices(params: ResolveBackendChoicesParams): readonly ExecutionRunLauncherBackendChoice[] {
    if (params.intent === 'review') {
        return (params.reviewEngines ?? []).map((item) => {
            const backendTarget = resolveReviewEngineTarget(item.value ?? item.engineId);
            const targetKey = resolveBackendTargetKeyV2(backendTarget);
            const accountDisabled = params.bringsOwnAgents
                ? isBackendTargetDisabledByAccountSettings({ backendEnabledByTargetKey: params.backendEnabledByTargetKey }, backendTarget)
                : item.unavailableCode === 'account_disabled';
            const canonicalTarget = parseBackendTargetKeyV2(targetKey);
            const backendId = item.backendId ?? (backendTarget.kind === 'backend'
                ? backendTarget.backendId : backendTarget.definitionId ?? item.engineId);
            const agentId = canonicalTarget.kind === 'agent'
                ? resolveBundledAgentIdFromContributionIdentity(canonicalTarget.identity) ?? buildQualifiedPluginContributionKey(canonicalTarget.identity)
                : params.mergedBackendProjectionById?.[backendId]?.agentId ?? backendId;
            const machineAgent = findMachineAgentForBackendTargetKey(params.machineAgents ?? [], targetKey);
            // Restricted discovery can omit native sign-in readiness. The picker has the requester's Machine Agent view.
            const reviewInventoryItem = !params.bringsOwnAgents && item.readiness === undefined && machineAgent?.state === 'needsSignIn'
                ? { ...item, readiness: machineAgent.state } : item;
            const setup = item.enabled || item.unavailableCode === REVIEW_ENGINE_SCOPE_UNSUPPORTED
                ? undefined : resolveMachineAgentSetupRow(machineAgent);
            return {
                reviewEngineId: item.engineId,
                reviewInventoryItem,
                ...(item.runnerAgents ? { reviewRunnerChoices: item.runnerAgents.map(runner => {
                    const runnerAgentId = resolveBundledAgentIdFromContributionIdentity(runner.agentTarget.identity)
                        ?? buildQualifiedPluginContributionKey(runner.agentTarget.identity);
                    const catalog = resolveAgentCatalogProjection(runnerAgentId, params);
                    return { ...runner, choice: {
                        backendTarget: runner.agentTarget,
                        targetKey: buildBackendTargetKeyV2(runner.agentTarget),
                        backendId: runnerAgentId,
                        agentId: runnerAgentId,
                        agentCatalogEntry: catalog,
                        title: catalog.title,
                        disabled: !item.enabled,
                    } };
                }) } : {}),
                backendTarget,
                targetKey,
                backendId,
                agentId,
                agentCatalogEntry: resolveAgentCatalogProjection(agentId, {
                    enabledAgentIds: params.enabledAgentIds,
                    acpCatalogSnapshot: params.acpCatalogSnapshot,
                    mergedBackendProjectionById: params.mergedBackendProjectionById,
                    mergedProviderProjectionById: params.mergedProviderProjectionById,
                }),
                title: item.label,
                disabled: !item.enabled || accountDisabled,
                ...(accountDisabled ? { searchOnly: true as const } : {}),
                ...(item.unavailableCode === REVIEW_ENGINE_SCOPE_UNSUPPORTED
                    // The engine's declared scopes say where it can be chosen instead (U8 R9 P4).
                    ? { unavailableReason: item.reviewScopes?.includes('repository') && item.reviewScopes.every(scope => scope === 'repository')
                        ? t('reviewWalkthrough.start.scopeRepositoryOnly') : t('reviewWalkthrough.start.scopeChangesOnly') }
                    : !item.enabled && item.readiness && (item.unavailableCode === item.readiness
                        || isMachineAgentExecutionStateBlockingV1(item.readiness))
                        ? { unavailableReason: formatMachineAgentExecutionState(item.readiness) } : {}),
                ...(setup ? { setup } : {}),
            };
        });
    }
    return applyMachineFacts(resolveCatalogBackendChoices(params), params);
}

function resolveCatalogBackendChoices(params: ResolveBackendChoicesParams): readonly ExecutionRunLauncherBackendChoice[] {
    const availableBackendIds = new Set(
        resolveExecutionRunAvailableBackends(params.executionRunsBackends, params.intent),
    );
    const catalogEntries = getResolvedBackendCatalogEntries({
        enabledAgentIds: params.enabledAgentIds,
        acpCatalogSnapshot: params.acpCatalogSnapshot,
        backendEnabledByTargetKey: params.backendEnabledByTargetKey,
        discoveredBackendIds: Object.keys(params.executionRunsBackends ?? {}).map((id) => String(id ?? '').trim()).filter(isCanonicalCatalogBackendId),
        mergedBackendProjectionById: params.mergedBackendProjectionById ?? null,
        mergedProviderProjectionById: params.mergedProviderProjectionById ?? null,
    });

    const otherLegacyKeys = new Set(catalogEntries.filter(entry => entry.kind !== 'configuredBackend').map(entry => entry.backendId));
    const hasUnambiguousLegacyAvailability = (id: string) => !isBundledAgentId(id) && !otherLegacyKeys.has(id) && availableBackendIds.has(id);
    return catalogEntries.map((entry) => {
        const backendId = entry.backendId;
        const catalogAgentId = entry.catalogAgentId;
        const bringsAgent = entry.kind === 'configuredBackend' && params.bringsOwnAgents === true;
        const isAvailable = !bringsAgent && Object.hasOwn(params.executionRunsBackends ?? {}, entry.backendTargetKey)
            ? availableBackendIds.has(entry.backendTargetKey)
            : entry.kind === 'configuredBackend'
                ? bringsAgent || hasUnambiguousLegacyAvailability(backendId)
                    || (catalogAgentId ? hasUnambiguousLegacyAvailability(catalogAgentId) : false)
                    || hasLegacyCompatExecutionRunAvailabilityCarrier(availableBackendIds, backendId)
                : availableBackendIds.has(backendId);
        return {
            backendTarget: entry.backendTarget,
            targetKey: entry.backendTargetKey,
            backendId,
            agentId: entry.agentId,
            agentCatalogEntry: entry.agentCatalogEntry,
            title: entry.title,
            disabled: !isAvailable,
        };
    });
}
