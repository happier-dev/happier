import * as React from 'react';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginProjectedActionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { useAppShellPluginUiProjection, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { subscribeCommittedAppShellPluginUiExecutionOriginCandidates } from '@/components/appShell/plugins/committedPluginUiProjection';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { usePluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';
import { usePluginUiClientExecutableRegistrationRevision } from '@/components/plugins/reactNative/clientExecutableContributions';
import { createPluginContributedActionController, type PluginContributedActionController, type PluginContributedActionCurrentSnapshot, type PluginContributedActionDescriptor } from '@/components/plugins/actions/pluginContributedActionController';
import { useSessionMachineControlTarget } from '@/components/sessions/model/useSessionMachineTarget';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { buildV2PluginProjectionById } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { resolvePreferredServerIdForSessionId } from '@/sync/runtime/orchestration/serverScopedRpc/resolvePreferredServerIdForSessionId';
import { hasPluginKeyboardPlacement } from '@/keyboard/pluginCommands';
import { createPluginUiProjectedActionResolver } from '@/sync/domains/plugins/ui/projection';
import { readPluginUiContributionOrigin } from '@/sync/domains/plugins/ui/projectionUnion';
import { readPluginUiAccountExecutableOrigin } from '@/sync/domains/plugins/ui/projectionOrigins';
import { PRESENTED_PLUGIN_SLICE_SECTIONS, SESSION_COMMAND_PALETTE_PROJECTION_SECTIONS, slicePluginSections } from '@/sync/domains/plugins/ui/projectionSections';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readPluginAccountAvailability, usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { usePluginExecutionOriginProjectionDemand } from '@/sync/domains/machines/administration/usePluginExecutionOriginProjectionDemand';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useMachineListForServerSelection } from '@/sync/domains/state/storage';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { fireAndForget } from '@/utils/system/fireAndForget';

const selectAccountLifetime = (value: AppShellPluginUiProjectionValue) => value.accountLifetime;
const selectManageAffordances = (machines: readonly Machine[]) => JSON.stringify(machines.map(machine => [machine.id, canManageMachine(machine)]));
const selectNoManageAffordances = () => '';
const selectProjectedActions = (value: AppShellPluginUiProjectionValue) => value.pluginUiProjection?.actionsById;

function hasGlobalPalettePlacement(action: Pick<PluginProjectedActionV2, 'scopes' | 'surfaces' | 'placementBindings'>): boolean {
    return action.scopes.includes('global') && hasPluginKeyboardPlacement(action);
}

export function CommandPalettePluginActionProjectionDemand({ boundPluginIds }: Readonly<{
    boundPluginIds?: readonly string[];
}>) {
    return React.createElement(React.Fragment, null,
        React.createElement(GlobalPaletteActionOriginDemands),
        React.createElement(PluginPaletteActionDeclarationDemand, { scope: 'global' }),
        boundPluginIds?.map(pluginId => React.createElement(BoundPluginActionDeclarationDemand, { key: pluginId, pluginId })),
    );
}

function BoundPluginActionDeclarationDemand({ pluginId }: Readonly<{ pluginId: string }>): null {
    const accountLifetime = useAppShellPluginUiProjection(selectAccountLifetime);
    const availability = usePluginAccountAvailabilityReader(accountLifetime?.scope ?? null, pluginId, { observeOnly: true });
    const admission = availability?.readCurrentAccountExecution(pluginId);
    const declarationPending = admission?.kind === 'unavailable' && admission.code === 'plugin_ui_declaration_pending';
    // The global catalog already demands the Account census. A saved binding additionally needs
    // its full bundled declaration so AppShell can publish the Action to that catalog.
    React.useEffect(() => {
        if (!accountLifetime?.isCurrent() || !declarationPending) return;
        fireAndForget(readPluginAccountAvailability(accountLifetime.scope).ensureCurrentAccountExecution(pluginId), {
            tag: 'CommandPalette.boundPluginActionDeclaration',
        });
    }, [accountLifetime, declarationPending, pluginId]);
    return null;
}

/** Read the slices needed for discovery while AppShell owns their publication. */
export function PluginPaletteActionDeclarationDemand({ scope }: Readonly<{ scope: 'global' | 'all' }>) {
    const accountLifetime = useAppShellPluginUiProjection(selectAccountLifetime);
    const availability = usePluginAccountAvailabilityReader(accountLifetime?.scope ?? null);
    const installed = availability?.readInstalledPlugins();
    const demands = React.useMemo(() => {
        const isEligible = scope === 'global' ? hasGlobalPalettePlacement : hasPluginKeyboardPlacement;
        const byTarget = new Map<string, { target: MachineAdministrationTargetV1; sections: Set<string> }>();
        if (installed?.kind === 'available') for (const plugin of installed.plugins) for (const installation of plugin.installations) {
            const { actionPlacements } = installation;
            // A missing placement index cannot prove that a source-bound plugin has no palette Actions.
            if (actionPlacements && !actionPlacements.some(isEligible)) continue;
            const { serverIdentityId, machineId } = installation.materialization;
            const key = JSON.stringify([serverIdentityId, machineId]);
            let demand = byTarget.get(key);
            if (!demand) {
                demand = { target: { serverIdentityId, machineId }, sections: new Set() };
                byTarget.set(key, demand);
            }
            for (const section of slicePluginSections(PRESENTED_PLUGIN_SLICE_SECTIONS, plugin.pluginId)) {
                demand.sections.add(section);
            }
        }
        return [...byTarget].map(([key, { target, sections }]) => ({ key, target, sections: [...sections].sort() }));
    }, [installed, scope]);
    return demands.map(demand => React.createElement(CommandPaletteMachineActionProjectionDemand, {
        key: demand.key, target: demand.target, sections: demand.sections, accountLifetime,
    }));
}

function GlobalPaletteActionOriginDemands() {
    const actions = useAppShellPluginUiProjection(selectProjectedActions);
    const pluginIds = React.useMemo(() => new Set(Object.values(actions ?? {})
        .filter(action => hasGlobalPalettePlacement(action) && !readPluginUiAccountExecutableOrigin(action))
        .map(action => action.pluginId)), [actions]);
    return React.createElement(React.Fragment, null, [...pluginIds].map(pluginId =>
        React.createElement(GlobalPaletteActionOriginDemand, { key: pluginId, pluginId })));
}

function GlobalPaletteActionOriginDemand({ pluginId }: Readonly<{ pluginId: string }>): null {
    // Keep Administration's selected origin published while this palette can invoke its Actions.
    React.useEffect(() => subscribeCommittedAppShellPluginUiExecutionOriginCandidates(pluginId, () => {}), [pluginId]);
    return null;
}

type MachineActionProjectionDemandProps = Readonly<{
    target: MachineAdministrationTargetV1;
    sections: readonly string[];
    accountLifetime: ActiveServerAccountScopeLifetime | null;
}>;

const CommandPaletteMachineActionProjectionDemand = React.memo(function CommandPaletteMachineActionProjectionDemand(props: MachineActionProjectionDemandProps) {
    usePluginExecutionOriginProjectionDemand(props.target, {
        accountLifetime: props.accountLifetime,
        sections: props.sections,
        observe: false,
    });
    return null;
}, (left: MachineActionProjectionDemandProps, right: MachineActionProjectionDemandProps) => left.accountLifetime === right.accountLifetime
    && left.target.serverIdentityId === right.target.serverIdentityId && left.target.machineId === right.target.machineId
    && left.sections.length === right.sections.length && left.sections.every((section, index) => section === right.sections[index]));

/**
 * Home Search consumes the AppShell's selected Action union. Each Action keeps
 * that publication's exact host; a Session route keeps its own Machine instead.
 */
export type CommandPalettePluginActionPresentation = Readonly<{
    controller: PluginContributedActionController;
    scope: 'global' | 'session';
    descriptors?: readonly PluginContributedActionDescriptor[];
    signal: AbortSignal;
}>;

/** The AppShell facts the palette reads: Home, Account and the projection model (never executable diagnostics). */
const selectPaletteAppShellFacts = (value: AppShellPluginUiProjectionValue) => ({
    serverId: value.serverId,
    accountLifetime: value.accountLifetime,
    pluginUiProjection: value.pluginUiProjection,
});

/**
 * Search and bound shortcuts demand the list. An Action still preparing or showing its form
 * keeps its selected Session projection current after that list closes.
 */
export function useCommandPalettePluginActionPresentation(activeSessionId: string | null, presented: boolean,
    demanded: boolean): CommandPalettePluginActionPresentation | undefined {
    const appShellProjection = useAppShellPluginUiProjection(selectPaletteAppShellFacts, demanded);
    const currentUiContextReader = useOptionalCurrentUiContextReader();
    const destinationNavigation = usePluginSurfaceDestinationNavigationBinding();
    const clientExecutableRegistrationRevision = usePluginUiClientExecutableRegistrationRevision();
    const snapshotRef = React.useRef<PluginContributedActionCurrentSnapshot | null>(null);
    const [openActions, setOpenActions] = React.useState(0);
    const sessionActionOpen = activeSessionId !== null && openActions > 0
        && snapshotRef.current?.host.sessionId === activeSessionId;
    const sessionDemanded = demanded || sessionActionOpen;
    const sessionMachineTarget = useSessionMachineControlTarget(activeSessionId ?? '');
    const scope = activeSessionId ? 'session' as const : 'global' as const;
    const machineId = activeSessionId ? sessionMachineTarget?.machineId ?? null : null;
    const serverId = activeSessionId
        ? resolvePreferredServerIdForSessionId(activeSessionId) ?? null
        : appShellProjection.serverId;
    const routedBindings = useServerCredentialAccountScopeBindings(activeSessionId && serverId ? [serverId] : []);
    // The Machine manage facts only re-key the controller of a demanded presentation.
    const manageAffordances = useMachineListForServerSelection(demanded ? serverId ?? '' : '',
        demanded ? selectManageAffordances : selectNoManageAffordances);
    const accountLifetime = activeSessionId ? routedBindings.values().next().value ?? null : appShellProjection.accountLifetime;
    const projection = useDaemonMergedProjectionInputs({
        accountLifetime,
        machineId,
        serverId,
        sections: SESSION_COMMAND_PALETTE_PROJECTION_SECTIONS,
        enabled: sessionDemanded && activeSessionId !== null && machineId !== null,
        load: sessionDemanded,
    });
    const pluginUiProjection = activeSessionId
        ? sessionDemanded && projection.phase === 'ready' ? projection.inputs?.pluginUiProjection ?? null : null
        : demanded ? appShellProjection.pluginUiProjection : null;
    // Keyed by the app projection alone: entering or leaving a Session does not change it, so it must not
    // rebuild (a full presentation/schema pass over every projected Action) on each Session switch.
    const appUiProjection = demanded ? appShellProjection.pluginUiProjection : null;
    const appPluginProjectionById = React.useMemo(() => appUiProjection
        ? buildV2PluginProjectionById({ generation: appUiProjection.generation,
            actionsById: appUiProjection.actionsById, installedPackagesById: appUiProjection.installedPackagesById,
            resourcesById: appUiProjection.resourcesById }) : null,
    [appUiProjection?.actionsById, appUiProjection?.installedPackagesById, appUiProjection?.resourcesById]);
    // A Session palette never reads the app-scope map; its changes must not republish the Session snapshot.
    const globalPluginProjectionById = activeSessionId ? null : appPluginProjectionById;
    const localize = usePluginLocalizedTextResolver({ projection: pluginUiProjection });
    const appShellProjectionRef = React.useRef(appShellProjection);
    appShellProjectionRef.current = appShellProjection;
    // This scope follows authority identity, not catalog metadata. The shared
    // controller re-resolves metadata/availability at open time, while a
    // target or Account transition retires any live form/action.
    const actionScope = React.useMemo(() => new AbortController(), [
        activeSessionId,
        accountLifetime,
        machineId,
        activeSessionId ? projection.phase : null,
        serverId,
    ]);
    React.useEffect(() => () => actionScope.abort(), [actionScope]);
    const snapshot = React.useMemo<PluginContributedActionCurrentSnapshot | null>(() => {
        const inputs = projection.inputs;
        const generation = inputs?.pluginProjectionV2?.generation;
        if (activeSessionId && (
            machineId === null
            || projection.phase !== 'ready'
            || !inputs
            || generation === null
            || generation === undefined
        )) {
            return null;
        }
        const pluginProjectionById = activeSessionId ? inputs?.pluginProjectionById : globalPluginProjectionById;
        if (!pluginProjectionById || !pluginUiProjection || !accountLifetime) return null;
        const resolveContributedAction = createPluginUiProjectedActionResolver(pluginUiProjection.actionsById);
        const current: PluginContributedActionCurrentSnapshot = {
            pluginProjectionById,
            pluginUiProjection,
            localize,
            resolveContributedAction,
            host: {
                machineId,
                serverId,
                ...(activeSessionId ? { sessionId: activeSessionId } : {}),
                signal: actionScope.signal,
                accountLifetime,
                ...(destinationNavigation ? { openSurface: destinationNavigation.openSurface } : {}),
                ...(currentUiContextReader
                    ? { readCurrentUiContext: currentUiContextReader.readCurrentUiContext }
                    : {}),
                isCurrent: () => (
                    snapshotRef.current?.host.signal === actionScope.signal
                    && actionScope.signal.aborted === false
                    && accountLifetime?.isCurrent() !== false
                ),
                // The app palette consumes an Action only from its selected
                // app-scope origin. A Session palette already has its exact
                // Session machine/currentness owner and must not acquire a
                // second app-scope selection gate.
                isActionCurrent: (identity: Readonly<{ pluginId: string; localId: string }>) => {
                    const action = resolveContributedAction(identity);
                    if (!action || snapshotRef.current?.resolveContributedAction?.(identity) !== action) return false;
                    if (activeSessionId) return true;
                    const projectedAction = appShellProjectionRef.current.pluginUiProjection?.actionsById[
                        buildQualifiedPluginContributionKey(identity)
                    ];
                    // Account release custody is already selected by AppShell;
                    // it does not borrow a Machine execution origin.
                    if (readPluginUiAccountExecutableOrigin(projectedAction)) return true;
                    const origin = readPluginUiContributionOrigin(projectedAction);
                    const exactRef = origin?.executionOrigin ? getPluginMachineExecutionOriginRef(origin.executionOrigin) : null;
                    return origin?.interactionEnabled === true && origin.phase === 'current'
                        && exactRef?.pluginId === identity.pluginId && exactRef.machineId === origin.machineId;
                },
            },
        };
        return current;
    }, [
        accountLifetime,
        globalPluginProjectionById,
        actionScope,
        activeSessionId,
        currentUiContextReader,
        destinationNavigation,
        localize,
        machineId,
        projection.inputs,
        projection.phase,
        pluginUiProjection,
        serverId,
    ]);
    // The chosen Action retains its presentation through Search's dismissal. The Account,
    // target and exact execution origin still own currentness until the Action or form ends.
    if (snapshot || openActions === 0) snapshotRef.current = snapshot;
    const controller = React.useMemo(() => {
        const base = createPluginContributedActionController({
            resolveCurrent: identity => {
                const current = snapshotRef.current;
                if (!current || current.host.sessionId || !identity) return current;
                const action = current.resolveContributedAction?.(identity);
                const accountOrigin = readPluginUiAccountExecutableOrigin(action);
                if (accountOrigin) return { ...current, host: { ...current.host, machineId: null, serverId: accountOrigin.serverId } };
                const origin = readPluginUiContributionOrigin(action);
                return origin ? { ...current, host: { ...current.host, machineId: origin.machineId, serverId: origin.serverId } } : null;
            },
        });
        return {
            ...base,
            async open(action, anchor, dismiss) {
                setOpenActions(count => count + 1);
                const current = snapshotRef.current;
                const projected = current?.resolveContributedAction?.(action.identity);
                // Closing Search releases the list's origin demand. Keep only the selected
                // Machine origin alive for this invocation or form.
                const releaseOrigin = dismiss && projected && !current?.host.sessionId && !readPluginUiAccountExecutableOrigin(projected)
                    ? subscribeCommittedAppShellPluginUiExecutionOriginCandidates(action.identity.pluginId, () => {})
                    : undefined;
                let ended = false;
                const end = () => {
                    if (ended) return;
                    ended = true;
                    setOpenActions(count => count - 1);
                    releaseOrigin?.();
                };
                try {
                    const outcome = await base.open(action, anchor, dismiss);
                    if (outcome.kind !== 'form') {
                        end();
                        return outcome;
                    }
                    const { form } = outcome;
                    let unsubscribe = () => {};
                    const endWhenRetired = () => {
                        if (!form.isRetired()) return;
                        unsubscribe();
                        end();
                    };
                    unsubscribe = form.subscribe(endWhenRetired);
                    endWhenRetired();
                    return outcome;
                } catch (error) {
                    end();
                    throw error;
                }
            },
        } satisfies PluginContributedActionController;
    }, [clientExecutableRegistrationRevision, manageAffordances]);

    return React.useMemo(() => {
        if (!demanded || !snapshot) return undefined;
        // The modal's command publisher runs after commit. Resolve the visible
        // descriptors here so the translation owner sees demand in this render.
        const descriptors = presented ? controller.list({ placement: 'commandPalette', scope }) : undefined;
        return { controller, scope, descriptors, signal: actionScope.signal };
    }, [actionScope.signal, controller, demanded, presented, scope, snapshot]);
}

