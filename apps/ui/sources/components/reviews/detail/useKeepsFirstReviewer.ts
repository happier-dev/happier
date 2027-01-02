import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { isForeignMachineRestricted } from '@/sync/domains/machines/canManageMachine';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachine } from '@/sync/domains/state/storage';

/**
 * A directly started Review in a Session on another person's Restricted computer, with an encrypted Account: that
 * computer goes on only with the reviewer the Review was admitted with, so nothing offers another one there.
 */
export function useKeepsFirstReviewer(reference: Readonly<{ machineId: string; sessionId?: string }> | undefined,
    lifetime: ServerAccountScopeLifetime | null): boolean {
    const accountId = lifetime?.scope.accountId;
    const restricted = useServerScopedMachine(lifetime?.scope.serverId, lifetime && reference?.sessionId ? reference.machineId : null,
        machine => isForeignMachineRestricted(machine, accountId));
    return useAccountEncryptionMode({ enabled: restricted, binding: restricted ? lifetime : null }) === 'e2ee';
}
