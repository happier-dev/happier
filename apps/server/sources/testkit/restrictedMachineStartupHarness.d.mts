import type { RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';
import type { MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

interface RestrictedMachineStartupHome {
    readonly origin: string;
    createSignIn(installationId: string): Promise<Readonly<{
        accountId: string;
        scope: RestrictedMachineCredentialScopeV1;
        token: string;
        signInId: string;
    }>>;
    publishMachine(input: Readonly<{
        binding: MachineInstallationBindingV1;
        signInId: string;
        envelope: Uint8Array;
        metadata: string;
        daemonState: string;
    }>): Promise<string>;
}

export function withRestrictedMachineStartupHome<T>(
    homeId: string,
    run: (home: RestrictedMachineStartupHome) => Promise<T>,
): Promise<T>;
