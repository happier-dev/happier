import * as React from 'react';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { storeKinds, type StoreInstalledInput } from '@/components/store/catalog/storeKinds';
import { useInstalledScope } from '@/components/store/catalog/storeAccountAdmission';
import { captureStoreUpdateBasis } from '@/components/store/updates/storeUpdatesModel';
import { useStorePluginUpdates } from '@/components/store/updates/useStorePluginUpdates';
import { useStoreUpdates } from '@/components/store/updates/useStoreUpdates';
import { useRegistryUpdateCheck, type RegistryUpdateCheckState } from '@/registries/useRegistryUpdateCheck';

const NO_REFRESH = () => {};
const UNPRESENTED = { presented: false } as const;

function useUpdateInventory(query: StoreInstalledInput, presented: boolean, admitted: ReturnType<typeof useInstalledScope>,
    includeBrowserExtensions = true) {
    const demand = React.useMemo(() => ({ presented }), [presented]);
    const app = storeKinds.app.useInstalled(query, demand, admitted);
    const mcpServer = storeKinds.mcpServer.useInstalled(query, demand, admitted);
    const skill = storeKinds.skill.useInstalled(query, demand, admitted);
    const agent = storeKinds.agent.useInstalled(query, demand, admitted);
    const browserExtension = storeKinds.browserExtension.useInstalled(query, includeBrowserExtensions ? demand : UNPRESENTED, admitted);
    const plugin = storeKinds.plugin.useInstalled(query, demand, admitted);
    const theme = storeKinds.theme.useInstalled(query, demand, admitted);
    const rows = React.useMemo(() => [...app.rows, ...mcpServer.rows, ...agent.rows, ...skill.rows, ...browserExtension.rows, ...plugin.rows, ...theme.rows],
        [app.rows, mcpServer.rows, agent.rows, skill.rows, browserExtension.rows, plugin.rows, theme.rows]);
    const ready = [app, mcpServer, skill, agent, browserExtension, plugin, theme].every(family => family.coverage === 'available');
    return { rows, ready, app, mcpServer, skill, agent, browserExtension, plugin, theme };
}

type UpdateInventory = ReturnType<typeof useUpdateInventory>;
type ExternalActionTarget = ActionExecutorContext['externalActionTarget'];

function useUpdateChecks(scope: StoreInstalledInput['scope'], presented: boolean, externalActionTarget: ExternalActionTarget,
    inventory: UpdateInventory, scoped?: UpdateInventory) {
    const { rows, app, browserExtension } = inventory;
    const execution = useMountedActionExecution(scope);
    const execute = React.useCallback<typeof execution.execute>((actionId, input, options) =>
        execution.execute(actionId, input, { ...options, externalActionTarget }), [execution.execute, externalActionTarget]);
    const refreshSkills = (scoped ?? inventory).skill.continuation;
    const refreshExtensions = browserExtension.continuation;
    const retry = React.useCallback(() => { refreshSkills?.(); refreshExtensions?.(); }, [refreshSkills, refreshExtensions]);
    const scopedRows = scoped?.rows;
    const captureBasis = React.useCallback(() => captureStoreUpdateBasis(scopedRows ? [...rows, ...scopedRows] : rows), [rows, scopedRows]);
    const scopeKey = JSON.stringify([scope, externalActionTarget]);
    const ordinary = useRegistryUpdateCheck({ scopeKey, execute, isCurrent: execution.isCurrent, retry,
        enabled: presented, captureBasis });
    const scopedApps = scoped?.app.rows;
    const environments = React.useMemo(() => {
        const environments = new Map(app.rows.map(row => [row.native.environment.id, row.native.environment.revision]));
        for (const { native: { environment } } of scopedApps ?? []) environments.set(environment.id, environment.revision);
        return Array.from(environments, ([environmentId, expectedRevision]) => ({ environmentId, expectedRevision }));
    }, [app.rows, scopedApps]);
    const apps = useRegistryUpdateCheck({ scopeKey, execute, isCurrent: execution.isCurrent, retry: NO_REFRESH,
        enabled: presented && environments.length > 0, kind: 'app', environments, captureBasis });
    const hasApps = environments.length > 0;
    const check = React.useMemo<RegistryUpdateCheckState>(() => {
        if (!hasApps) return ordinary.check;
        const other = ordinary.check;
        const application = apps.check;
        return { checking: other.checking || application.checking,
            checkedAt: other.checkedAt === null || application.checkedAt === null ? null : Math.min(other.checkedAt, application.checkedAt),
            attemptedAt: Math.max(other.attemptedAt ?? 0, application.attemptedAt ?? 0) || null,
            failed: other.failed || application.failed, code: other.code ?? application.code,
            results: [...other.results, ...application.results],
            basis: new Map([...(other.basis ?? []), ...(application.basis ?? [])]) };
    }, [ordinary.check, apps.check, hasApps]);
    const checkNow = React.useCallback(async () => {
        await Promise.all([ordinary.checkNow(), ...(hasApps ? [apps.checkNow()] : [])]);
    }, [ordinary.checkNow, apps.checkNow, hasApps]);
    return { check, checkNow, execution };
}

const NO_CHECK: RegistryUpdateCheckState = { checking: false, checkedAt: null, failed: false, code: null, results: [] };

function useInventoryUpdateView(inventory: UpdateInventory, check: RegistryUpdateCheckState) {
    const pluginUpdates = useStorePluginUpdates({ rows: inventory.plugin.rows, check });
    return useStoreUpdates(inventory.rows, check, inventory.ready, pluginUpdates.entries);
}

/** Machine Updates uses the same inventory and finite checks as Store Updates. */
export function useInstalledUpdates(query: StoreInstalledInput, presented: boolean, externalActionTarget?: ExternalActionTarget) {
    const inventory = useUpdateInventory(query, presented, useInstalledScope(query));
    const checks = useUpdateChecks(query.scope, presented, externalActionTarget, inventory);
    const view = useInventoryUpdateView(inventory, checks.check);
    return { ...inventory, ...checks, view };
}

/** The list uses Installed's Project inventory. The badge uses the unfiltered inventory and the same check. */
export function useStoreInstalledUpdates(query: StoreInstalledInput, presented: boolean, externalActionTarget?: ExternalActionTarget) {
    const admitted = useInstalledScope(query);
    const unfilteredQuery = React.useMemo(() => ({ scope: query.scope, machine: query.machine, projectKey: null }), [query.scope, query.machine]);
    const hasProject = query.projectKey !== null;
    const unfiltered = useUpdateInventory(unfilteredQuery, presented, admitted, !hasProject);
    const scoped = useUpdateInventory(query, presented && hasProject, admitted);
    const checks = useUpdateChecks(query.scope, presented, externalActionTarget, unfiltered, hasProject ? scoped : undefined);
    const allUpdates = useInventoryUpdateView(unfiltered, checks.check);
    const projectUpdates = useInventoryUpdateView(scoped, hasProject ? checks.check : NO_CHECK);
    return { ...(hasProject ? scoped : unfiltered), ...checks,
        view: hasProject ? projectUpdates : allUpdates, globalCount: allUpdates.count };
}
