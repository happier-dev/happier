import type { PluginServiceLaunchEnvironmentInputV1, PluginServiceLaunchEnvironmentResultV1 } from '@happier-dev/plugin-sdk';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ResolvedActivationTarget } from '../../../projection/registry/types';
import type { ActivatedPluginRuntimeRegistry } from '../manager';
import type { PluginRuntimeOccurrenceId } from '../../runtimeSlots';

export type ServiceLaunchEnvironmentHostInput = Omit<PluginServiceLaunchEnvironmentInputV1, 'readEnvironment' | 'readWorktreeDatabaseMembers' | 'readAccountKv'> & Readonly<{
    /** Reattach database readers without rewriting an already-running process's environment or opening listeners. */
    restoreDatabaseMembersOnly?: true;
    readEnvironment(names: readonly string[]): ReturnType<PluginServiceLaunchEnvironmentInputV1['readEnvironment']>;
}>;
export type PreparedServiceLaunchEnvironmentContribution = Readonly<{
    contribution: PluginContributionIdentityV1;
    result: PluginServiceLaunchEnvironmentResultV1;
}>;
/** Local preparation only: missing activation never blocks ordinary service startup. */
export async function prepareServiceLaunchEnvironments(params: Readonly<{
    targets: readonly ResolvedActivationTarget[];
    registry: Pick<ActivatedPluginRuntimeRegistry, 'targetRegistrations' | 'isPluginOccurrenceCurrent'>;
    /** Only the foreground owner needs to acquire declarations deferred at startup. */
    activateContributionsOnDemand?: ActivatedPluginRuntimeRegistry['activateContributionsOnDemand'];
    input: ServiceLaunchEnvironmentHostInput;
    bindAccountKv?(pluginId: string, occurrenceId: PluginRuntimeOccurrenceId): PluginServiceLaunchEnvironmentInputV1['readAccountKv'];
}>): Promise<readonly PreparedServiceLaunchEnvironmentContribution[]> {
    const { restoreDatabaseMembersOnly, ...launchInput } = params.input;
    const declarations = params.targets.flatMap(target => target.manifest.contributes.serviceLaunchEnvironments.map(declaration => ({
        contribution: { pluginId: target.pluginId, localId: declaration.id }, declaration,
    })));
    if (params.activateContributionsOnDemand && declarations.length > 0) {
        await params.activateContributionsOnDemand(declarations.map(({ contribution }) => ({
            ...contribution, family: 'serviceLaunchEnvironments' as const,
        })));
    }
    const entries = declarations.map(({ contribution, declaration }) => {
        const entry = params.registry.targetRegistrations.find(candidate => candidate.pluginId === contribution.pluginId
            && candidate.registration.family === 'serviceLaunchEnvironments' && candidate.registration.localId === declaration.id);
        const active = entry?.registration.family === 'serviceLaunchEnvironments'
            && params.registry.isPluginOccurrenceCurrent(contribution.pluginId, entry.occurrenceId) ? { runtime: entry.registration.value, occurrenceId: entry.occurrenceId } : undefined;
        return { contribution, declaration, active };
    }).filter(entry => !restoreDatabaseMembersOnly || entry.active?.runtime.providesWorktreeDatabaseMembers);
    async function prepare({ contribution, declaration, active }: (typeof entries)[number],
        readWorktreeDatabaseMembers?: PluginServiceLaunchEnvironmentInputV1['readWorktreeDatabaseMembers'],
    ): Promise<PreparedServiceLaunchEnvironmentContribution> {
        if (!active) {
            return { contribution, result: { kind: 'unavailable', code: 'service_launch_environment_unavailable' } } as const;
        }
        try {
            const requestListenerPorts = params.input.requestListenerPorts;
            const listenerPrefix = `${contribution.pluginId}/${declaration.id}/`;
            const result = await active.runtime.prepare({ ...launchInput, readWorktreeDatabaseMembers,
                readAccountKv: params.bindAccountKv?.(contribution.pluginId, active.occurrenceId),
                assignedPorts: Object.fromEntries(Object.entries(params.input.assignedPorts)
                    .filter(([name]) => name.startsWith(listenerPrefix))
                    .map(([name, port]) => [name.slice(listenerPrefix.length), port])),
                readEnvironment: () => params.input.readEnvironment(declaration.environmentNames),
                ...(requestListenerPorts ? { async requestListenerPorts(keys: readonly string[]) {
                    // Stable contributor-local keys prevent independent contributions from sharing a listener accidentally.
                    const names = [...new Set(keys)];
                    const qualified = names.map(name => `${listenerPrefix}${name}`);
                    const ports = await requestListenerPorts(qualified);
                    return ports.kind === 'ready' ? { ...ports, assignment: { ...ports.assignment,
                        listenerPorts: Object.fromEntries(names.map((name, index) => [name, ports.assignment.listenerPorts[qualified[index]!]!])) } } : ports;
                } } : {}),
            });
            return { contribution, result };
        } catch {
            // A plugin exception may contain an upstream URL or password.
            return { contribution, result: { kind: 'unavailable', code: 'service_launch_environment_failed' } } as const;
        }
    }
    const discovery = new Map(entries.filter(entry => entry.active?.runtime.providesWorktreeDatabaseMembers).map(entry => [entry, prepare(entry)]));
    const discoverMembers = () => Promise.all(discovery.values()).then(results => results.flatMap(({ result }) =>
        result.kind === 'unchanged' ? result.worktreeDatabaseMembers ?? [] : []));
    let members: ReturnType<typeof discoverMembers> | undefined;
    return Promise.all(entries.map(entry => discovery.get(entry) ?? prepare(entry, () => members ??= discoverMembers())));
}
