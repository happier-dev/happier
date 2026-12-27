import { arePluginMachineExecutionOriginsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { resolvePluginUiClientActionRegistration, resolvePluginUiClientActionRefusal, type PluginUiClientActionRegistration } from '@/components/plugins/reactNative/clientExecutableContributions';
import { isPluginUiClientActionPending, isPluginUiClientExecutableAccountCurrent, waitForPluginUiClientActivation,
    type PluginUiClientActionAdmissionSource } from '@/components/plugins/reactNative/clientActionAdmission';
import { readPluginUiAccountExecutableOrigin, type PluginUiAccountExecutableOrigin } from '@/components/plugins/reactNative/executableModuleHost';
import { createPluginUiProjectedActionResolver, type PluginUiActionProjection, type PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { readPluginUiContributionOrigin, resolvePluginUiExecutionDeclaration, type PluginUiContributionOriginV1 } from '@/sync/domains/plugins/ui/projectionUnion';
import { resolvePluginUiClientExecutablePlatform } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import { areServerAccountScopesEqual, type ServerAccountScope, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readCurrentAppShellDeclarationsPending, readCurrentAppShellPluginUiExecutionOriginSelectionPending } from './committedPluginUiProjection';

export type CurrentContributedAction = Readonly<{ action: PluginUiActionProjection }> & (
    | Readonly<{ kind: 'machine'; origin: PluginUiContributionOriginV1 }>
    | Readonly<{ kind: 'account'; origin: PluginUiAccountExecutableOrigin; accountRegistration: PluginUiClientActionRegistration }>
);

/** Both mounted and captured-scope invocations borrow the producer's exact current registration. */
export function resolveCurrentContributedAction(readProjection: () => PluginUiProjectionModel | null,
    identity: PluginContributionIdentityV1): CurrentContributedAction | null {
    return resolveDeclaredContributedAction(createPluginUiProjectedActionResolver(readProjection()?.actionsById)(identity));
}

export function resolveDeclaredContributedAction(action: PluginUiActionProjection | null): CurrentContributedAction | null {
    const machineOrigin = action ? readPluginUiContributionOrigin(action) : null;
    if (action && ('hostAccountOrigin' in action || !machineOrigin && action.execution.target === 'account' && action.execution.invokingUi)) {
        const origin = readPluginUiAccountExecutableOrigin(action);
        const accountRegistration = resolvePluginUiClientActionRegistration({ action, platform: resolvePluginUiClientExecutablePlatform() });
        if (!origin || !accountRegistration || accountRegistration.registration.accountLifetime?.isCurrent() === false
            || accountRegistration.registration.lifecycle.signal.aborted || !accountRegistration.registration.lifecycle.isCurrent()) return null;
        return Object.freeze({ kind: 'account', action, origin, accountRegistration });
    }
    if (!action || machineOrigin?.phase !== 'current' || machineOrigin.interactionEnabled !== true) return null;
    // A Machine can publish its new declaration before AppShell registers its executable.
    if (action.execution.target === 'client' && !resolvePluginUiClientActionRegistration({
        action, platform: resolvePluginUiClientExecutablePlatform(),
    })) return null;
    return Object.freeze({ kind: 'machine', action, origin: machineOrigin });
}

/** Wait for AppShell discovery, then borrow its exact lazy activation without starting another. */
export async function acquireCurrentContributedAction(input: Readonly<{
    readProjection(): PluginUiProjectionModel | null;
    machineAction?: true;
    preparedProjection?: PluginUiProjectionModel;
    identity: PluginContributionIdentityV1;
    admission?: PluginUiClientActionAdmissionSource;
    expectedAction?: PluginUiActionProjection;
    waitForExpectedDeclaration?: true;
    callerLifetime?: ServerAccountScopeLifetime;
    scope?: ServerAccountScope | null;
    signal?: AbortSignal;
    isCurrent(): boolean;
}>): Promise<CurrentContributedAction | null> {
    if (input.signal?.aborted || !input.isCurrent()) return null;
    const readAction = () => createPluginUiProjectedActionResolver(input.readProjection()?.actionsById)(input.identity);
    const readExpectedAction = (action: PluginUiActionProjection | null) => input.expectedAction
        ? resolvePluginUiExecutionDeclaration(input.expectedAction, { current: action }) : action;
    const declaration = readAction();
    const resolved = resolveDeclaredContributedAction(readExpectedAction(declaration));
    if (resolved) return resolved;
    const source = input.admission;
    const owner = source?.read()?.accountLifetime;
    if (!source || !owner || !owner.isCurrent()
        || input.scope && !areServerAccountScopesEqual(input.scope, owner.scope)) return null;
    const isCurrent = () => !input.signal?.aborted && input.isCurrent() && owner.isCurrent();
    const availability = input.scope && (input.waitForExpectedDeclaration || (!declaration && !input.expectedAction))
        ? (await import('@/sync/domains/plugins/availability/projection')).readPluginAccountAvailability(owner.scope) : null;
    if (availability && !input.expectedAction && isCurrent()) {
        // First-paint bindings can name a Client Action whose declaration is
        // lazy. Waiting for registration alone cannot start that load.
        await availability.ensureCurrentAccountExecution(input.identity.pluginId);
    }
    if (!isCurrent()) return null;
    const isPending = () => {
        const admission = source.read();
        if (!isPluginUiClientExecutableAccountCurrent(admission?.accountLifetime, owner)) return false;
        const currentAction = readAction();
        const action = readExpectedAction(currentAction);
        const projectionScope = { scope: owner.scope, declarationsOnly: true } as const;
        // The Account declaration can still be queued for AppShell while a
        // different Machine's declaration occupies the same qualified Action.
        if (!action && availability) {
            const accountProjection = availability.readAccountUiProjection();
            if (accountProjection && readExpectedAction(createPluginUiProjectedActionResolver(accountProjection.actionsById)(input.identity))
                && readCurrentAppShellDeclarationsPending(projectionScope, accountProjection)) return true;
        }
        if (input.expectedAction && !action) {
            return input.waitForExpectedDeclaration === true && !currentAction
                && readCurrentAppShellDeclarationsPending(projectionScope);
        }
        if (resolveDeclaredContributedAction(action)) return false;
        // Administration's selected source can still be answering the surface's
        // declaration demand. Unopened alternative Machines never hold this wait.
        if (!input.machineAction && readCurrentAppShellPluginUiExecutionOriginSelectionPending(input.identity.pluginId, projectionScope)) return true;
        // A committed Machine publication can precede the AppShell value that
        // owns its executable activation. Borrow that publication's settlement.
        if (action && (input.machineAction
            ? input.preparedProjection && !admission?.mountedActionProjections?.some(source => source.projection === input.preparedProjection)
            : action !== createPluginUiProjectedActionResolver(admission?.projection?.actionsById)(input.identity))) return true;
        if (admission?.accountCensusPending) {
            return !action || !resolvePluginUiClientActionRefusal({ action, platform: admission.platform });
        }
        return isPluginUiClientActionPending({ admission, accountLifetime: owner, action, currentAction: action });
    };
    const pending = waitForPluginUiClientActivation({ source, isPending, isCurrent, signal: input.signal,
        lifetimes: input.callerLifetime && input.callerLifetime !== owner ? [owner, input.callerLifetime] : [owner],
        ...(availability ? { subscribe: listener => availability.subscribe(listener, input.identity.pluginId) } : {}) });
    if (pending) await pending;
    if (!isCurrent()) return null;
    // Borrow only the registration current after the settlement await;
    // no earlier declaration owns this not-yet-started observation.
    return resolveDeclaredContributedAction(readExpectedAction(readAction()));
}

export function isResolvedContributedActionCurrent(readProjection: () => PluginUiProjectionModel | null,
    identity: PluginContributionIdentityV1, resolved: CurrentContributedAction): boolean {
    const current = resolveCurrentContributedAction(readProjection, identity);
    if (!current || !resolvePluginUiExecutionDeclaration(resolved.action, { current: current.action })) return false;
    if (resolved.kind === 'account') return current.kind === 'account'
        && current.accountRegistration.registration === resolved.accountRegistration.registration;
    return current.kind === 'machine' && current.origin.machineId === resolved.origin.machineId
        && current.origin.serverId === resolved.origin.serverId
        && (current.origin.executionOrigin === resolved.origin.executionOrigin
            || (current.origin.executionOrigin !== null && resolved.origin.executionOrigin !== null
                && arePluginMachineExecutionOriginsEqual(current.origin.executionOrigin, resolved.origin.executionOrigin)));
}
