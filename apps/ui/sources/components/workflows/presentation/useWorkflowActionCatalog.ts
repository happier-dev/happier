import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { normalizeSessionId } from '@/sync/domains/session/normalizeSessionId';
const EMPTY_SCOPED_KEYS: readonly string[] = Object.freeze([]);
import * as React from 'react';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { useStorage } from '@/sync/domains/state/storage';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { listWorkflowStepActionSpecs, type WorkflowActionCatalogPurpose, type WorkflowActionSpec } from './workflowActionCatalog';
import { getPreferredLanguage } from '@/text';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { WORKFLOW_STEP_ACTION_CATALOG_SECTIONS, WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { ActionDiscoveryDefinitionSummaryV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { acquireDaemonMergedWorkflowActionCatalog, acquireWorkflowAccountActionCatalog } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { isMachineUnreachableProjectionFailure } from '@/sync/ops/machineContributionRegistryProjection';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { retryServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useWorkflowCatalogProjection } from './useWorkflowCatalogProjection';

const EMPTY_SPECS: readonly WorkflowActionSpec[] = Object.freeze([]);
const NO_PLUGIN_IDS: readonly string[] = Object.freeze([]);
const EMPTY_ACTIONS: readonly ActionDiscoveryDefinitionSummaryV1[] = Object.freeze([]);

type WorkflowActionCatalogOptions = Readonly<{ enabled?: boolean; accountLifetime?: ServerAccountScopeLifetime | null }>;

export function useWorkflowActionCatalogScope(scope: AuthoringComposerScope | undefined, options: WorkflowActionCatalogOptions) {
    const enabled = options.enabled !== false && options.accountLifetime !== null;
    const sessionId = scope?.kind === 'session' ? scope.sessionId : null;
    const serverId = scope?.serverId ?? options.accountLifetime?.scope.serverId;
    const sessionMachineScope = React.useMemo(() => {
        if (!enabled || sessionId === null) {
            return { sessions: EMPTY_SCOPED_KEYS, sessionListRowsByServerId: EMPTY_SCOPED_KEYS, machineListByServerId: EMPTY_SCOPED_KEYS, machineListStatusByServerId: EMPTY_SCOPED_KEYS };
        }
        const homeKeys = serverId ? [serverId, resolveServerProfileScopeIdForIdentifier(serverId)].filter(Boolean) : [];
        return {
            sessions: [normalizeSessionId(sessionId)],
            ...(homeKeys.length > 0 ? { sessionListRowsByServerId: homeKeys, machineListByServerId: homeKeys, machineListStatusByServerId: homeKeys } : {}),
        };
    }, [enabled, serverId, sessionId]);
    const sessionMachineId = useStorage(React.useCallback((state) => !enabled || sessionId === null ? null
        : resolveMachineControlTargetForSessionFromState(state, serverId ? { sessionId, serverId } : sessionId)?.machineId ?? null, [enabled, sessionId, serverId]), sessionMachineScope);
    const machineId = scope?.kind === 'machine' ? scope.machineId : sessionMachineId;
    return { machineId, sessionId, serverId, enabled, accountLifetime: options.accountLifetime, runsOnPreset: scope?.runsOnPreset === true };
}

/**
 * Happier's own Actions come from the Account; a computer adds those of its plugins. So a computer that is off, or
 * can't answer, takes away only its plugins' Actions, and `phase` says that they are missing. Authored ids remain in
 * the draft.
 */
export function useWorkflowActionCatalog(scope?: AuthoringComposerScope, purpose: WorkflowActionCatalogPurpose = 'workflowStep',
    options: WorkflowActionCatalogOptions = {}) {
    const target = useWorkflowActionCatalogScope(scope, options);
    const sections = purpose === 'workflowStep' ? WORKFLOW_STEP_ACTION_CATALOG_SECTIONS : WORKFLOW_TRIGGER_ACTION_CATALOG_SECTIONS;
    const catalog = useWorkflowCatalogProjection(target, sections);
    return useProjectedWorkflowActionCatalog(target, purpose, catalog);
}

export function useProjectedWorkflowActionCatalog(
    { machineId, sessionId, serverId, enabled, accountLifetime, runsOnPreset }: ReturnType<typeof useWorkflowActionCatalogScope>,
    purpose: WorkflowActionCatalogPurpose,
    { projection, entry, refreshKey, refresh }: ReturnType<typeof useWorkflowCatalogProjection>,
) {
    const accountOnly = !machineId || projection.phase === 'error' || projection.phase === 'unsupported';
    const activeAccount = useActiveServerAccountScopeLifetime(enabled && !serverId && accountOnly);
    const accountServerId = serverId ?? activeAccount?.scope.serverId;
    const { binding: accountBinding, resolution: accountResolution } = useServerCredentialAccountScopeBinding(
        enabled && accountLifetime === undefined && accountOnly ? accountServerId : null);
    const account = accountLifetime !== undefined ? accountLifetime
        : accountBinding ? readServerAccountScopeOwnerLifetime(accountBinding) : null;
    const target = !enabled ? null : accountOnly ? account : entry?.kind === 'ready' ? entry : null;
    const [discovery, setDiscovery] = React.useState<Readonly<{
        target: typeof target;
        refreshKey: number;
        phase: 'ready' | 'error';
        specs: readonly ActionDiscoveryDefinitionSummaryV1[];
    }> | null>(null);
    React.useEffect(() => {
        if (!target) return;
        const read = 'kind' in target ? acquireDaemonMergedWorkflowActionCatalog(target)
            : acquireWorkflowAccountActionCatalog(target);
        let mounted = true;
        void read.promise.then(specs => {
            if (mounted) setDiscovery({ target, refreshKey, phase: 'ready', specs });
        }, () => {
            if (mounted) setDiscovery({ target, refreshKey, phase: 'error', specs: EMPTY_ACTIONS });
        });
        return () => { mounted = false; read.release(); };
    }, [target, refreshKey]);
    const retry = useEventCallback(() => {
        if (!enabled) return;
        if (!machineId && accountResolution.kind === 'unavailable' && accountServerId) {
            retryServerCredentialAccountScope(accountServerId);
            return;
        }
        refresh();
    });
    const currentDiscovery = discovery?.target === target && discovery.refreshKey === refreshKey ? discovery : null;
    const offered = currentDiscovery?.phase === 'ready' ? currentDiscovery.specs : EMPTY_ACTIONS;
    // The merged-projection lifecycle already subscribes this leaf to language changes.
    const language = getPreferredLanguage();
    const current = projection.phase === 'ready' ? projection.inputs?.pluginProjectionV2 ?? null : null;
    const uiProjection = projection.phase === 'ready' ? projection.inputs?.pluginUiProjection ?? null : null;
    const localize = usePluginLocalizedTextResolver({ projection: uiProjection, locale: language, enabled });
    const specs = React.useMemo(() => {
        if (!enabled) return EMPTY_SPECS;
        const listed = listWorkflowStepActionSpecs(current, uiProjection, localize, offered, purpose, { includeForms: false });
        // This Machine answers for its own plugins; of those, a preset's computer has only the ones shipped with Happier.
        return runsOnPreset ? listed.filter(spec => !spec.plugin
            || current?.installedPackagesById[spec.plugin.id]?.source.kind === 'bundled') : listed;
    }, [enabled, current, uiProjection, language, localize, offered, purpose, runsOnPreset]);
    // The computer's answer names every plugin it has, and its Actions come with the same answer: one it calls off has not
    // taken up being turned on, or is kept off there.
    const pluginIdsOff = React.useMemo(() => {
        const off = Object.values(enabled ? current?.installedPackagesById ?? {} : {})
            .filter(plugin => !plugin.enabled && (!runsOnPreset || plugin.source.kind === 'bundled'));
        return off.length === 0 ? NO_PLUGIN_IDS : off.map(plugin => plugin.id);
    }, [enabled, current, runsOnPreset]);
    const phase = !enabled ? 'idle' : !machineId && target === null
        ? accountResolution.kind === 'resolving' ? 'loading' : accountResolution.kind === 'unavailable' ? 'error' : 'unsupported'
        : !machineId || projection.phase === 'ready' ? currentDiscovery?.phase ?? 'loading' : projection.phase;
    const computerUnreachable = phase === 'error' && Boolean(machineId) && projection.phase === 'error'
        && isMachineUnreachableProjectionFailure(projection.failureReason);
    return { specs, pluginIdsOff, phase, computerUnreachable, machineId, sessionId, serverId: serverId ?? null, retry };
}
