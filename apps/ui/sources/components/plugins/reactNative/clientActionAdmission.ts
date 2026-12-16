import type { PluginContributionClientPlatform } from '@happier-dev/protocol/plugins/contributions/catalog';
import type { AppShellClientExecutableActivationState } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { subscribeCommittedAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginConnectionSettlement } from '@/components/plugins/surfaces/connectionSettlement';
import { isPluginProjectedActionExecutable, type PluginUiActionProjection, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { resolvePluginUiExecutionDeclaration } from '@/sync/domains/plugins/ui/projectionUnion';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getInstalledPluginUiClientExecutableComposition, resolvePluginUiClientActionRegistration,
    resolvePluginUiClientActionRefusal } from './clientExecutableContributions';
import { isProjectedPluginUiClientActionTarget, type PluginUiClientExecutableProjectionSource } from './clientExecutableProjection';

export type PluginUiClientActionAdmission = Readonly<{
    projection: PluginUiProjectionModel | null;
    accountCensusPending?: boolean;
    mountedActionProjections?: readonly PluginUiClientExecutableProjectionSource[];
    platform: PluginContributionClientPlatform;
    activation: AppShellClientExecutableActivationState;
    accountLifetime: ActiveServerAccountScopeLifetime | null;
}>;

export type PluginUiClientActionAdmissionSource = Readonly<{
    read(): PluginUiClientActionAdmission | null;
    subscribe(listener: () => void): () => void;
}>;

export function isPluginUiClientExecutableAccountCurrent(
    owner: ActiveServerAccountScopeLifetime | null | undefined,
    caller: ActiveServerAccountScopeLifetime | null | undefined,
): boolean {
    // Routed credentials and the active Account have independent lifetimes.
    return owner?.isCurrent() === true && caller?.isCurrent() === true
        && areServerAccountScopesEqual(owner.scope, caller.scope);
}

/** AppShell is still activating this Account's executables. Each caller adds whether its own target is the one missing. */
export function isPluginUiClientActivationEstablishing(
    admission: PluginUiClientActionAdmission | null | undefined,
    accountLifetime: ActiveServerAccountScopeLifetime | null | undefined,
): admission is PluginUiClientActionAdmission {
    return admission?.activation.status === 'establishing'
        && isPluginUiClientExecutableAccountCurrent(admission.accountLifetime, accountLifetime);
}

/**
 * The one wait for AppShell's activation, shared by contributed Actions and Account Resources. It borrows the running
 * activation and never starts one. Null when nothing is pending; the caller re-reads its own target afterwards.
 */
export function waitForPluginUiClientActivation(input: Readonly<{
    source: PluginUiClientActionAdmissionSource;
    lifetimes: readonly ServerAccountScopeLifetime[];
    isPending(): boolean;
    isCurrent(): boolean;
    signal?: AbortSignal;
    /** Another publisher this target's discovery depends on. */
    subscribe?: (listener: () => void) => () => void;
}>): Promise<void> | null {
    const settlement = createPluginConnectionSettlement();
    const pending = settlement.wait(input);
    if (!pending) return null;
    const releases: (() => void)[] = [];
    return (async () => {
        try {
            for (const lifetime of input.lifetimes) {
                const retirement = lifetime.onRetire(settlement.notify);
                releases.push(() => retirement.dispose());
            }
            releases.push(input.source.subscribe(settlement.notify));
            releases.push(getInstalledPluginUiClientExecutableComposition().subscribe(settlement.notify));
            releases.push(subscribeCommittedAppShellPluginUiProjection(settlement.notify));
            if (input.subscribe) releases.push(input.subscribe(settlement.notify));
            // Close the read/subscribe gap through the same push-driven waiter.
            settlement.notify();
            await pending;
        } finally {
            for (const release of releases) release();
            settlement.dispose();
        }
    })();
}

/** Pending is a positive exact-target fact, never inferred from missing registration. */
export function isPluginUiClientActionPending(input: Readonly<{
    admission: PluginUiClientActionAdmission | null | undefined;
    accountLifetime: ActiveServerAccountScopeLifetime | null | undefined;
    action: PluginUiActionProjection | null | undefined;
    currentAction: PluginUiActionProjection | null | undefined;
}>): boolean {
    const { admission, action, currentAction } = input;
    if (!isPluginUiClientActivationEstablishing(admission, input.accountLifetime)
        || !action || action.execution.target === 'daemon'
        || !isPluginProjectedActionExecutable(currentAction)
        || !resolvePluginUiExecutionDeclaration(action, { current: currentAction })
        || resolvePluginUiClientActionRegistration({ action, platform: admission.platform })
        || resolvePluginUiClientActionRefusal({ action, platform: admission.platform })) return false;
    return [...(admission.projection ? [{ projection: admission.projection }] : []), ...(admission.mountedActionProjections ?? [])]
        .some(source => isProjectedPluginUiClientActionTarget({ action, source, platform: admission.platform }));
}
