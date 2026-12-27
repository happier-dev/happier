import * as React from 'react';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { usePluginExecutionOriginProjectionDemand } from '@/sync/domains/machines/administration/usePluginExecutionOriginProjectionDemand';
import { PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS, PLUGIN_UI_SECTIONS, pluginUiSections, REGISTRY_SOURCE_PROJECTION_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import { resolvePortableServerIdentityForRoutingId } from '@/sync/domains/server/resolvePortableServerIdentityForRoutingId';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { useAllMachines } from '@/sync/store/hooks';
import { useAppShellPluginUiProjection } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import type { AppShellPluginProjectionTarget } from '@/components/appShell/plugins/appShellPluginUiProjectionPublication';

import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { normalizeCredentialScopeServerId, useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { usePluginSurfaceExecutionOrigin } from './pluginSurfaceExecutionOrigin';
import type { PluginExecutionOriginContextualTarget } from '@/sync/domains/machines/administration/pluginExecutionOrigin';

const NO_TARGETS: readonly AppShellPluginProjectionTarget[] = Object.freeze([]);
const readReadySharedMachineIds = (machines: readonly Machine[]): readonly string[] => machines
    .filter(machine => machine.isShared === true && machine.access?.accessState === 'ready').map(machine => machine.id).sort();
const readNoMachineIds = (): readonly string[] => [];

/**
 * An opened Machine-backed surface needs discovery before Administration can
 * select an executable origin. Administration ranks Account descriptors into
 * one read intent before admitting that Machine's actual source. Surfaces
 * presenting every Machine's contributions ask each installation for its UI
 * sections. A directory with complete Availability declarations needs no live
 * execution facts until a contributed surface is opened.
 */
export function PluginSurfaceProjectionDemand(props: Readonly<{
    pluginId?: string;
    accountScope: ServerAccountScope | null;
    enabled?: boolean;
    contextualTarget?: PluginExecutionOriginContextualTarget;
    /** Acquire every presented installation, including declarations whose package content needs a live occurrence. */
    presents?: 'selectedOrigin' | 'allInstallations';
    /** The sections the surface actually presents. */
    sections?: readonly string[];
    /** Optional data may use already available reports while its configuration is closed. */
    observeInventoryOnly?: boolean;
}>): React.ReactElement {
    const active = useLayoutPresentationActive();
    const presented = props.enabled !== false && active;
    const selectedOrigin = props.pluginId !== undefined && props.presents !== 'allInstallations';
    const availability = usePluginAccountAvailabilityReader(props.accountScope, props.pluginId, {
        enabled: presented, observeOnly: props.observeInventoryOnly === true, exact: selectedOrigin,
    });
    const installed = presented ? availability?.readInstalledPlugins() : null;
    // A surface presenting registry sources reads every Machine the registry wait is on, also one no installation names.
    const readsRegistrySources = props.sections?.some(section => REGISTRY_SOURCE_PROJECTION_SECTIONS.includes(section as never)) === true;
    const owingRegistrySources = useAppShellPluginUiProjection(value => value.registrySourcesPendingTargets ?? NO_TARGETS,
        presented && readsRegistrySources);
    // Equal targets keep their identity (structural sharing), so a re-render or an equal republication of the
    // installations or owed Machines does not redraw the held Machine demands.
    const retainedTargets = React.useRef<readonly (readonly [string, MachineAdministrationTargetV1])[] | undefined>(undefined);
    const targets = React.useMemo(() => {
        const targets = new Map<string, MachineAdministrationTargetV1>();
        if (presented && !selectedOrigin && installed?.kind === 'available') {
            for (const plugin of installed.plugins) {
                if (props.pluginId !== undefined && plugin.pluginId !== props.pluginId) continue;
                for (const installation of plugin.installations) {
                    if (props.pluginId === undefined && props.presents !== 'allInstallations'
                        && installation.contributorDeclaration !== null) continue;
                    const { serverIdentityId, machineId } = installation.materialization;
                    const key = JSON.stringify([serverIdentityId, machineId]);
                    if (!targets.has(key)) targets.set(key, { serverIdentityId, machineId });
                }
            }
        }
        if (presented && readsRegistrySources) for (const owing of owingRegistrySources) {
            const serverIdentityId = owing.serverId ?? props.accountScope?.serverId;
            if (!serverIdentityId) continue;
            const key = JSON.stringify([serverIdentityId, owing.machineId]);
            if (!targets.has(key)) targets.set(key, { serverIdentityId, machineId: owing.machineId });
        }
        retainedTargets.current = retainDeep(retainedTargets.current, [...targets.entries()]);
        return retainedTargets.current;
    }, [installed, owingRegistrySources, presented, props.accountScope?.serverId, props.pluginId, props.presents, readsRegistrySources, selectedOrigin]);
    const sections = props.sections ?? (props.pluginId !== undefined ? pluginUiSections(props.pluginId) : PLUGIN_UI_SECTIONS);
    const hosted = useHostedDemands(targets, `presentation:${JSON.stringify(sections)}`);
    // The Account's installations leave out other people's Machines. Before one is chosen, each shared Machine is
    // asked only what it has installed, so Administration can offer or select it.
    const asksSharedMachines = selectedOrigin && presented && props.contextualTarget === undefined;
    const sharedMachineIds = useAllMachines(asksSharedMachines ? readReadySharedMachineIds : readNoMachineIds);
    const sharedTargets = React.useMemo(() => {
        const serverIdentityId = props.accountScope ? resolvePortableServerIdentityForRoutingId(props.accountScope.serverId) : null;
        return serverIdentityId ? sharedMachineIds.map(machineId =>
            [JSON.stringify([serverIdentityId, machineId]), { serverIdentityId, machineId }] as const) : [];
    }, [props.accountScope?.serverId, sharedMachineIds]);
    const hostedShared = useHostedDemands(sharedTargets, `presentation:${JSON.stringify(PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS)}`);
    // Share a selection demand only between surfaces that asked for the same context.
    const decides = selectedOrigin && presented;
    const selection = React.useMemo(() => decides && props.pluginId !== undefined
        ? [[JSON.stringify([props.pluginId, props.contextualTarget, sections]), props.pluginId] as const] : [],
    [decides, props.contextualTarget, props.pluginId, sections]);
    const hostedSelection = useHostedDemands(selection, 'selectedOrigin');
    // One credential read per surface: Machine demands borrow their Home's lifetime (null until it binds), so
    // N Machines do not each read the same credential and wake separately when it answers.
    const homeIds = React.useMemo(() => [...hosted, ...hostedShared].map(([, target]) => target.serverIdentityId), [hosted, hostedShared]);
    const bindings = useServerCredentialAccountScopeBindings(homeIds);
    // A surface render (an Availability publication) does not redraw its unchanged Machine demands.
    const sourceDemands = React.useMemo(() => hosted.map(([key, target]) => <SourceDemand key={key} target={target} sections={sections}
        accountLifetime={bindings.get(normalizeCredentialScopeServerId(target.serverIdentityId)) ?? null} />), [bindings, hosted, sections]);
    const sharedDemands = React.useMemo(() => hostedShared.map(([key, target]) => <SourceDemand key={key} target={target}
        sections={PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS}
        accountLifetime={bindings.get(normalizeCredentialScopeServerId(target.serverIdentityId)) ?? null} />), [bindings, hostedShared]);
    return <>
        {sourceDemands}
        {sharedDemands}
        {hostedSelection.map(([key, pluginId]) => <SelectedOriginDemand key={key} pluginId={pluginId}
            contextualTarget={props.contextualTarget} sections={sections} />)}
    </>;
}

function SourceDemand(props: Readonly<{ target: MachineAdministrationTargetV1;
    sections: readonly string[]; accountLifetime: ServerAccountScopeLifetime | null }>): null {
    usePluginExecutionOriginProjectionDemand(props.target, { sections: props.sections, accountLifetime: props.accountLifetime, observe: false });
    return null;
}

/** Administration's selected origin, and only it, acquires its presented UI sections. It renders no Run-on choice. */
function SelectedOriginDemand(props: Readonly<{ pluginId: string; contextualTarget?: PluginExecutionOriginContextualTarget;
    sections: readonly string[] }>): null {
    usePluginSurfaceExecutionOrigin({ pluginId: props.pluginId, projection: null, enabled: true,
        includeMachineCandidates: false, contextualTarget: props.contextualTarget, sections: props.sections });
    return null;
}

/**
 * Every presented surface states the Machines (and the plugin selection) it needs, but each demand is held
 * once: the surface that asked first hosts it, the others only count, and a surviving one takes it over when
 * the host leaves. N widget bodies of one plugin therefore add no per-Machine demand or selection of their own.
 */
const sourceDemandRegistrants = new Map<string, symbol[]>();
const sourceDemandListeners = new Set<() => void>();

function notifySourceDemandHosts(): void {
    for (const listener of [...sourceDemandListeners]) listener();
}

/** Returns whether the key gained its first registrant (a new host). */
function registerSourceDemand(key: string, owner: symbol): boolean {
    const registrants = sourceDemandRegistrants.get(key) ?? [];
    sourceDemandRegistrants.set(key, [...registrants, owner]);
    return registrants.length === 0;
}

/** Returns whether the key's host left. */
function releaseSourceDemand(key: string, owner: symbol): boolean {
    const registrants = sourceDemandRegistrants.get(key) ?? [];
    const remaining = registrants.filter(registrant => registrant !== owner);
    if (remaining.length === 0) sourceDemandRegistrants.delete(key);
    else sourceDemandRegistrants.set(key, remaining);
    return registrants[0] === owner;
}

function useHostedDemands<T>(targets: readonly (readonly [string, T])[],
    question: `presentation:${string}` | 'selectedOrigin'): readonly (readonly [string, T])[] {
    const [owner] = React.useState(() => Symbol('source-demand-surface'));
    const targetsKey = targets.map(([key]) => `${question}:${key}`).join('\n');
    // Registration follows the key set by difference, so a key the surface keeps keeps its place (and
    // its host): a changed target set never rotates the Machines it still shares with other surfaces.
    const [registered] = React.useState<{ current: ReadonlySet<string> }>(() => ({ current: new Set() }));
    React.useLayoutEffect(() => {
        const next = new Set(targetsKey ? targetsKey.split('\n') : []);
        let hostChanged = false;
        for (const key of registered.current) if (!next.has(key)) hostChanged = releaseSourceDemand(key, owner) || hostChanged;
        for (const key of next) if (!registered.current.has(key)) hostChanged = registerSourceDemand(key, owner) || hostChanged;
        registered.current = next;
        if (hostChanged) notifySourceDemandHosts();
    }, [owner, targetsKey]);
    React.useLayoutEffect(() => () => {
        let released = false;
        for (const key of registered.current) released = releaseSourceDemand(key, owner) || released;
        registered.current = new Set();
        if (released) notifySourceDemandHosts();
    }, [owner]);
    const subscribe = React.useCallback((listener: () => void) => {
        sourceDemandListeners.add(listener);
        return () => { sourceDemandListeners.delete(listener); };
    }, []);
    const readHostedKeys = React.useCallback(() => targetsKey ? targetsKey.split('\n')
        .filter(key => sourceDemandRegistrants.get(key)?.[0] === owner).join('\n') : '', [owner, targetsKey]);
    const hostedKeys = React.useSyncExternalStore(subscribe, readHostedKeys, readHostedKeys);
    return React.useMemo(() => {
        const hosted = new Set(hostedKeys ? hostedKeys.split('\n') : []);
        return targets.filter(([key]) => hosted.has(`${question}:${key}`));
    }, [hostedKeys, question, targets]);
}
