import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { storeKinds, type StoreInstalledInput } from '@/components/store/catalog/storeKinds';
import { useInstalledScope } from '@/components/store/catalog/storeAccountAdmission';
import { captureStoreUpdateBasis, readStoreProjectRegistryKeys } from '@/components/store/updates/storeUpdatesModel';
import { useStorePluginUpdates } from '@/components/store/updates/useStorePluginUpdates';
import { useStoreUpdates } from '@/components/store/updates/useStoreUpdates';
import { useRegistryUpdateCheck, type RegistryUpdateCheckState } from '@/registries/useRegistryUpdateCheck';

const NO_REFRESH = () => {};

function useUpdateInventory(query: StoreInstalledInput, presented: boolean, admitted: ReturnType<typeof useInstalledScope>) {
    const demand = React.useMemo(() => ({ presented }), [presented]);
    const app = storeKinds.app.useInstalled(query, demand, admitted);
    const mcpServer = storeKinds.mcpServer.useInstalled(query, demand, admitted);
    const skill = storeKinds.skill.useInstalled(query, demand, admitted);
    const agent = storeKinds.agent.useInstalled(query, demand, admitted);
    const browserExtension = storeKinds.browserExtension.useInstalled(query, demand, admitted);
    const plugin = storeKinds.plugin.useInstalled(query, demand, admitted);
    const theme = storeKinds.theme.useInstalled(query, demand, admitted);
    const rows = React.useMemo(() => [...app.rows, ...mcpServer.rows, ...agent.rows, ...skill.rows, ...browserExtension.rows, ...plugin.rows, ...theme.rows],
        [app.rows, mcpServer.rows, agent.rows, skill.rows, browserExtension.rows, plugin.rows, theme.rows]);
    const ready = [app, mcpServer, skill, agent, browserExtension, plugin, theme].every(family => family.coverage === 'available');
    return { rows, ready, app, mcpServer, skill, agent, browserExtension, plugin, theme };
}

type UpdateInventory = ReturnType<typeof useUpdateInventory>;
type ExternalActionTarget = ActionExecutorContext['externalActionTarget'];

function useUpdateChecks(query: StoreInstalledInput, presented: boolean, externalActionTarget: ExternalActionTarget, inventory: UpdateInventory) {
    const { rows, app, browserExtension, skill } = inventory;
    const { scope, machine, projectKey } = query;
    const execution = useMountedActionExecution(scope);
    const execute = React.useCallback<typeof execution.execute>((actionId, input, options) =>
        execution.execute(actionId, input, { ...options, externalActionTarget }), [execution.execute, externalActionTarget]);
    const refreshSkills = skill.continuation;
    const refreshExtensions = browserExtension.continuation;
    const retry = React.useCallback(() => { refreshSkills?.(); refreshExtensions?.(); }, [refreshSkills, refreshExtensions]);
    const captureBasis = React.useCallback(() => captureStoreUpdateBasis(rows), [rows]);
    const scopeKey = JSON.stringify([scope, machine, projectKey, externalActionTarget]);
    const projectKeys = React.useMemo(() => projectKey === null ? null : readStoreProjectRegistryKeys(rows), [projectKey, rows]);
    const environments = React.useMemo(() => Array.from(
        new Map(app.rows.map(row => [row.native.environment.id, row.native.environment.revision])),
        ([environmentId, expectedRevision]) => ({ environmentId, expectedRevision }),
    ), [app.rows]);
    // The unfiltered request fans out to other Machines for extensions and plugins.
    // A Project checks only its Apps and the registry-backed entries in its Installed rows.
    const hasOrdinary = projectKeys === null || projectKeys.mcpServer.length > 0;
    const hasSkills = (projectKeys?.skill.length ?? 0) > 0;
    const hasApps = environments.length > 0;
    const checkOptions = { scopeKey, execute, isCurrent: execution.isCurrent, captureBasis };
    const ordinary = useRegistryUpdateCheck({ ...checkOptions, enabled: presented && hasOrdinary, retry,
        kind: projectKeys ? 'mcpServer' : undefined, keys: projectKeys?.mcpServer });
    const skills = useRegistryUpdateCheck({ ...checkOptions, enabled: presented && hasSkills, retry: hasOrdinary ? NO_REFRESH : retry,
        kind: 'skill', keys: projectKeys?.skill });
    const apps = useRegistryUpdateCheck({ ...checkOptions, enabled: presented && hasApps, retry: NO_REFRESH, kind: 'app', scope, environments });
    const check = React.useMemo<RegistryUpdateCheckState>(() => {
        const checks = [hasOrdinary ? ordinary.check : null, hasSkills ? skills.check : null, hasApps ? apps.check : null]
            .filter(check => check !== null);
        const first = checks[0];
        if (!first) return ordinary.check;
        if (checks.length === 1) return first;
        const checkedAt = checks.map(check => check.checkedAt);
        return {
            checking: checks.some(check => check.checking),
            checkedAt: checkedAt.every(at => at !== null) ? Math.min(...checkedAt) : null,
            attemptedAt: Math.max(...checks.map(check => check.attemptedAt ?? 0)) || null,
            failed: checks.some(check => check.failed),
            code: checks.find(check => check.code !== null)?.code ?? null,
            results: checks.flatMap(check => check.results),
            basis: new Map(checks.flatMap(check => [...(check.basis ?? [])])),
        };
    }, [ordinary.check, skills.check, apps.check, hasOrdinary, hasSkills, hasApps]);
    const checkNow = React.useCallback(async () => {
        if (!presented || !execution.isCurrent()) return;
        if (!hasOrdinary && !hasSkills) retry();
        await Promise.all([
            ...(hasOrdinary ? [ordinary.checkNow()] : []),
            ...(hasSkills ? [skills.checkNow()] : []),
            ...(hasApps ? [apps.checkNow()] : []),
        ]);
    }, [presented, execution.isCurrent, ordinary.checkNow, skills.checkNow, apps.checkNow, hasOrdinary, hasSkills, hasApps, retry]);
    return { check, checkNow, execution };
}

function useInventoryUpdateView(inventory: UpdateInventory, check: RegistryUpdateCheckState) {
    const pluginUpdates = useStorePluginUpdates({ rows: inventory.plugin.rows, check });
    return useStoreUpdates(inventory.rows, check, inventory.ready, pluginUpdates.entries);
}

/** Machine Updates uses the same inventory and finite checks as Store Updates. */
export function useInstalledUpdates(query: StoreInstalledInput, presented: boolean, externalActionTarget?: ExternalActionTarget) {
    const inventory = useUpdateInventory(query, presented, useInstalledScope(query));
    const checks = useUpdateChecks(query, presented, externalActionTarget, inventory);
    const view = useInventoryUpdateView(inventory, checks.check);
    return { ...inventory, ...checks, view };
}
