import { PluginError } from '@happier-dev/plugin-sdk';
import { mergeTargetedContributionManifestDeclarations, type TargetedContributionManifestDeclaration, type TargetedContributionManifestSnapshot } from '@happier-dev/cli-common/plugins/registration';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import {
    type MachineDeclarationReadFailure,
    machinePluginTargetedSourceDeclarationsRead,
    readMachineDeclarationReadFailure,
    subscribeMachineContributionRegistryProjectionInvalidation,
} from '@/sync/ops/machineContributionRegistryProjection';

/** One declaration source shared by Account Actions and mounted targeted UI. */
export function createPluginSurfaceTargetedDeclarationSource(input: Readonly<{
    pluginId: string;
    accountLifetime: ActiveServerAccountScopeLifetime;
    signal: AbortSignal;
    machine?: Readonly<{ machineId: string; serverId?: string | null }>;
    resolveMachine?(): Promise<Readonly<{ machineId: string; serverId?: string | null }> | undefined>;
    /** Connection-owner fact; an optional pending Machine cannot hold Account admission. */
    isMachineAvailable?(): boolean;
    isCurrent(): boolean;
}>) {
    const availability = readPluginAccountAvailability(input.accountLifetime.scope);
    let machine = input.machine;
    const bindMachineSubscriptions = new Set<() => void>();
    let machineSnapshot: TargetedContributionManifestSnapshot = { declarations: [] };
    let machineDeclarationReadFailure: MachineDeclarationReadFailure | null = null;
    let cachedAccountDeclarations: readonly TargetedContributionManifestDeclaration[] | null = null;
    let cachedMachineDeclarations: readonly TargetedContributionManifestDeclaration[] | null = null;
    let cachedMergedDeclarations: readonly TargetedContributionManifestDeclaration[] | null = null;
    const sameRefList = (
        left: readonly TargetedContributionManifestDeclaration[] | null,
        right: readonly TargetedContributionManifestDeclaration[],
    ): boolean => {
        if (left === right) return true;
        if (!left || left.length !== right.length) return false;
        for (let i = 0; i < left.length; i += 1) {
            if (left[i] !== right[i]) return false;
        }
        return true;
    };
    const readDeclarations = (): readonly TargetedContributionManifestDeclaration[] => {
        const accountDeclarations = availability.readCurrentAccountTargetedDeclarations(input.pluginId);
        const machineDeclarations = machineSnapshot.declarations;
        if (cachedMergedDeclarations
            && sameRefList(cachedAccountDeclarations, accountDeclarations)
            && sameRefList(cachedMachineDeclarations, machineDeclarations)) {
            return cachedMergedDeclarations;
        }
        const merged = mergeTargetedContributionManifestDeclarations({
            targetPluginId: input.pluginId,
            accountDeclarations,
            machineDeclarations,
        });
        cachedAccountDeclarations = accountDeclarations;
        cachedMachineDeclarations = machineDeclarations;
        cachedMergedDeclarations = merged;
        return merged;
    };
    const readSnapshot = (): TargetedContributionManifestSnapshot => ({ declarations: readDeclarations(),
        ...(machineSnapshot.unavailablePlugins === undefined ? {} : { unavailablePlugins: machineSnapshot.unavailablePlugins }) });
    return {
        readDeclarations,
        async readCurrentDeclarations(signal: AbortSignal = input.signal,
            onAccountReady?: (snapshot: TargetedContributionManifestSnapshot) => Promise<void>) {
            const assertCurrent = () => {
                signal.throwIfAborted();
                if (!input.accountLifetime.isCurrent() || !input.isCurrent()) {
                    throw new PluginError({ code: 'plugin_action_generation_retired' });
                }
            };
            assertCurrent();
            await availability.ensureAccountTargetDeclarations(input.pluginId, { targetedOnly: true });
            assertCurrent();
            if (input.isMachineAvailable?.() === false) return { ...readSnapshot(), machineDeclarationReadFailure };
            if (onAccountReady && (machine || input.resolveMachine)) {
                await onAccountReady(readSnapshot());
                assertCurrent();
            }
            if (!machine && input.resolveMachine) {
                machine = await input.resolveMachine();
                assertCurrent();
                if (machine) for (const bind of bindMachineSubscriptions) bind();
            }
            if (machine) {
                const result = await machinePluginTargetedSourceDeclarationsRead(machine.machineId, {
                    serverId: machine.serverId, pluginId: input.pluginId,
                    accountLifetime: input.accountLifetime, signal,
                });
                assertCurrent();
                machineSnapshot = result.supported ? { declarations: result.sourceDeclarations,
                    ...(result.unavailablePlugins === undefined ? {} : { unavailablePlugins: result.unavailablePlugins }) }
                    : { declarations: [] };
                // The page keeps its Account declarations; a typed cause for this Machine's
                // unreadable answer stays with it so its Action selection can say why.
                machineDeclarationReadFailure = result.supported ? null
                    : readMachineDeclarationReadFailure(machine.machineId, result.reason);
            }
            return { ...readSnapshot(), machineDeclarationReadFailure };
        },
        subscribe(listener: () => void) {
            const unsubscribeAccount = availability.subscribe(listener, input.pluginId);
            let unsubscribeMachine: (() => void) | undefined;
            const bind = () => {
                if (machine && !unsubscribeMachine) unsubscribeMachine = subscribeMachineContributionRegistryProjectionInvalidation({
                    machineId: machine.machineId,
                    serverId: machine.serverId ?? input.accountLifetime.scope.serverId,
                }, listener);
            };
            bindMachineSubscriptions.add(bind);
            bind();
            return () => { bindMachineSubscriptions.delete(bind); unsubscribeAccount(); unsubscribeMachine?.(); };
        },
    };
}
