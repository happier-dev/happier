import { useMemo } from 'react';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { resolveManagedInstallationRecovery, resolveManagedRecoveryAction, type ManagedInstallationRecoveryKind }
    from '@/components/settings/machines/managed/managedCreationPresentation';

export type MachineRecoveryRefusal = 'notManaged' | 'recoveryUnavailable';
export type MachineRecovery = Readonly<{ kind: 'unavailable'; reason: MachineRecoveryRefusal }>
    | Readonly<ReturnType<typeof resolveManagedRecoveryAction> & { kind: ManagedInstallationRecoveryKind;
        run: () => Promise<ActionExecuteResult> }>;
export type MachineRecoveryOptions = Readonly<{
    managed: ManagedMachineReadSnapshotV1 | null;
    online: boolean | null;
    /** When it last answered; one the Home just started has not since. */
    activeAt?: number;
    /** From the Home payload comparison owner, never a public release version. */
    guestPayloadStale?: boolean;
    operation?: ActionOperationProjection | null;
    providerAvailable?: boolean;
    /** Supply the page's mounted Action executor, including approval continuation and Account binding. */
    execute: (actionId: ActionId, input: unknown) => Promise<ActionExecuteResult>;
}>;

/** No reads, timers or store: consume the page's existing admitted row and presence. */
export function useMachineRecovery(options: MachineRecoveryOptions): MachineRecovery {
    const { managed, online, execute } = options;
    const kind = managed ? resolveManagedInstallationRecovery(managed, options.operation, {
        guestOnline: online, guestActiveAt: options.activeAt, guestPayloadStale: online === true && options.guestPayloadStale, providerAvailable: options.providerAvailable,
    }) : null;
    const recovery = useMemo(() => {
        if (!managed || !kind) return null;
        const action = resolveManagedRecoveryAction(managed, kind);
        return { kind, ...action, run: () => execute(action.actionId, action.input) };
    }, [execute, kind, managed]);
    if (!managed) return { kind: 'unavailable', reason: 'notManaged' };
    if (recovery) return recovery;
    return { kind: 'unavailable', reason: 'recoveryUnavailable' };
}
