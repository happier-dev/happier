import * as React from 'react';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { PendingActivationAuthorizationV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { followSignal } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

const ALWAYS_ACTIVE = Object.freeze({ get: () => true, subscribe: () => () => {} });

type ManagedPendingWakeObservation = Readonly<
    | { kind: 'loading'; machine: null }
    | { kind: 'read'; machine: ManagedMachineV1 | null }
>;

/** Projects the shared protected inventory row for this Session’s admitted wake target. */
export function useManagedPendingWakeObservation(input: Readonly<{
    sessionId: string;
    authorization: PendingActivationAuthorizationV1 | null | undefined;
    accountLifetime: ServerAccountScopeLifetime | null;
    /** Its host's presentation, followed by subscription: a hidden host stops observing and keeps the last read. */
    active?: Readonly<{ get: () => boolean; subscribe: (listener: () => void) => () => void }>;
}>): ManagedPendingWakeObservation {
    const active = input.active ?? ALWAYS_ACTIVE;
    const target = input.authorization?.managedWakeTargetV1;
    const qualified = target?.origin.kind === 'session-input'
        && target.origin.session.sessionId === input.sessionId
        && target.origin.session.homeId === target.homeId
        && target.origin.pendingRequestId === input.authorization?.requestId
        && target.origin.requestedAt === input.authorization?.requestedAt;
    const { homeId, managedId, enrolledMachineId } = target ?? {};
    const identityKey = qualified && homeId && managedId && enrolledMachineId ? JSON.stringify([homeId, managedId, enrolledMachineId]) : null;
    const lifetime = input.accountLifetime;
    const [read, setRead] = React.useState<Readonly<{
        identityKey: string;
        lifetime: ServerAccountScopeLifetime;
        machine: ManagedMachineV1 | null;
    }> | null>(null);
    React.useEffect(() => {
        if (!homeId || !managedId || !identityKey || !lifetime?.isCurrent()) return;
        const retirement = lifetime.onRetire(() => setRead(null));
        const stop = followSignal(active, (isActive) => {
            if (!isActive) return;
            const settle = (machine: ManagedMachineV1 | null) => setRead(previous =>
                previous?.identityKey === identityKey && previous.lifetime === lifetime && previous.machine === machine
                    ? previous : { identityKey, lifetime, machine });
            try {
                const inventory = retainManagedMachineInventory(lifetime, entry => {
                    // A refresh retains the last settled row. An unsettled read cannot establish machine absence.
                    if (entry.status === 'loading') return;
                    const row = entry.status === 'ready' ? entry.machines[0] : null;
                    settle(row && row.enrolledMachineId === enrolledMachineId && row.creationState === 'active' ? row : null);
                }, { managedId, expectedHomeId: homeId });
                return () => inventory.dispose();
            } catch {
                settle(null);
            }
        });
        return () => { stop(); retirement.dispose(); };
    }, [active, enrolledMachineId, homeId, identityKey, lifetime, managedId]);
    if (!identityKey || lifetime && !lifetime.isCurrent()) return { kind: 'read', machine: null };
    if (!read || read.identityKey !== identityKey || read.lifetime !== lifetime) return { kind: 'loading', machine: null };
    return { kind: 'read', machine: read.machine };
}
