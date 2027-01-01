import * as React from 'react';
import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import type { ComposerScopeKindV1 } from '@happier-dev/protocol/plugins/ui/composer';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';

import { useDaemonMergedProjectionInputs, type DaemonMergedProjectionInputsState } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { useMachinePresenceSummary, type MachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS, PLUGIN_UI_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';
import type { PluginAccountInstalledPluginsAdmission } from '@/sync/domains/plugins/availability/reader';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { getPluginExecutionOriginCandidateOrigin, isPluginExecutionOriginCandidateAwaitingSource, type PluginExecutionOriginCandidateV1 } from './pluginExecutionOrigin';

export const PLUGIN_COMPOSER_PROJECTION_SECTIONS = [...PLUGIN_UI_SECTIONS,
    'familiesById.composerControls', 'familiesById.composerRegions',
    'contributionIntrospection', 'composerSurfaceCatalog'] as const;

/** Discovery reads declared contributors; it neither selects nor admits an executable source. */
export function readPluginComposerProjectionDemandTargets(
    installed: PluginAccountInstalledPluginsAdmission | null,
    scope: ComposerScopeKindV1,
): readonly MachineAdministrationTargetV1[] {
    if (installed?.kind !== 'available') return [];
    const targets = new Map<string, MachineAdministrationTargetV1>();
    for (const plugin of installed.plugins) for (const installation of plugin.installations) {
        const contributes = installation.declaration?.contributes;
        const declarations = [...contributes?.composerControls ?? [], ...contributes?.composerRegions ?? []];
        if (!declarations.some(entry => !entry.scopes || entry.scopes.includes(scope))) continue;
        const { serverIdentityId, machineId } = installation.materialization;
        const key = JSON.stringify([serverIdentityId, machineId]);
        if (!targets.has(key)) targets.set(key, Object.freeze({ serverIdentityId, machineId }));
    }
    return [...targets.values()];
}

// Unknown presence needs the first acquisition; execution still requires
// the canonical reachable verdict. Offline and absent Machines stay passive.
function isMachineProjectionDemandable(presence: MachinePresenceSummary): boolean {
    return presence.machineIsKnown === true && presence.reachability !== 'unreachable';
}

/** Demand reads only this verdict, so a rename or an unknown-to-reachable report wakes no demand. */
function sameProjectionDemand(left: MachinePresenceSummary, right: MachinePresenceSummary): boolean {
    return isMachineProjectionDemandable(left) === isMachineProjectionDemandable(right);
}

/** Selected targets and presented picker rows share the same acquisition owner. */
export function usePluginExecutionOriginProjectionDemand(target: MachineAdministrationTargetV1 | null,
    options: Readonly<{ sections?: readonly string[]; accountLifetime?: ActiveServerAccountScopeLifetime | null;
        /** `false`: the caller only acquires and reads no answer back, so answers do not re-render it. */
        observe?: boolean }> = {},
): DaemonMergedProjectionInputsState {
    // A caller's admitted lifetime is the same Home authority: no per-instance credential read here.
    const presence = useMachinePresenceSummary(target?.serverIdentityId, target?.machineId, options.accountLifetime, sameProjectionDemand);
    return useDaemonMergedProjectionInputs({ serverId: target?.serverIdentityId, machineId: target?.machineId,
        enabled: target !== null && isMachineProjectionDemandable(presence),
        accountLifetime: options.accountLifetime, sections: options.sections ?? PLUGIN_UI_SECTIONS, observe: options.observe });
}

/** Portable releases already have Account declarations unless their source still has to answer; source rows need their owning Machine. */
export function readPluginPresentedExecutionOriginProjectionTargets(
    candidates: readonly PluginExecutionOriginCandidateV1[],
): readonly MachineAdministrationTargetV1[] {
    const targets = new Map<string, MachineAdministrationTargetV1>();
    for (const candidate of candidates) {
        if (!('source' in candidate) && candidate.materialization.portableRelease
            && !isPluginExecutionOriginCandidateAwaitingSource(candidate)) continue;
        const origin = getPluginExecutionOriginCandidateOrigin(candidate);
        const target = { serverIdentityId: origin.serverIdentityId, machineId: getPluginMachineExecutionOriginRef(origin).machineId };
        targets.set(JSON.stringify([target.serverIdentityId, target.machineId]), target);
    }
    return [...targets.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([, target]) => target);
}

function PluginOriginProjectionDemand(props: Readonly<{
    target: MachineAdministrationTargetV1;
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
}>) {
    usePluginExecutionOriginProjectionDemand(props.target, {
        sections: PLUGIN_EXECUTION_ORIGIN_CANDIDATE_SECTIONS, observe: false, accountLifetime: props.accountLifetime,
    });
    return null;
}

/** An open picker retains its presented read intent through temporary candidate withdrawal. */
export function PluginPresentedExecutionOriginProjectionDemand(props: Readonly<{
    targets: readonly MachineAdministrationTargetV1[];
    accountLifetime?: ActiveServerAccountScopeLifetime | null;
}>) {
    const [targets, setTargets] = React.useState(props.targets);
    React.useLayoutEffect(() => {
        setTargets(previous => {
            const keys = new Set(previous.map(target => JSON.stringify([target.serverIdentityId, target.machineId])));
            const added = props.targets.filter(target => !keys.has(JSON.stringify([target.serverIdentityId, target.machineId])));
            return added.length === 0 ? previous : [...previous, ...added];
        });
    }, [props.targets]);
    return React.createElement(React.Fragment, null, targets.map(target => React.createElement(PluginOriginProjectionDemand, {
        key: JSON.stringify([target.serverIdentityId, target.machineId]), target, accountLifetime: props.accountLifetime,
    })));
}
