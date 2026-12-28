import { expect, it } from 'vitest';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { readCliManagedAccountGuestDiagnostics } from './accountDiagnostics';

it('retains missing Account diagnostic admission without a historical descriptor', async () => {
    const launch = { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'Guest', choices: {} };
    const retention = { kind: 'until-delete' };
    const machine = ManagedMachineFullV1Schema.parse({ id: 'managed', homeId: 'home', custodianAccountId: 'owner',
        enrolledMachineId: 'guest', launch, resource: { contributionRef: launch.provider, schemaVersion: 1, value: {} },
        allocation: 'bound', creationState: 'active', desired: 'start', desiredWhen: 'now', intentRevision: 1,
        retention, wakeOnAcceptedMessage: false,
    });
    expect(await readCliManagedAccountGuestDiagnostics({ machine, context: { runtimeAccountId: 'owner' },
        credentials: { token: 'unused', encryption: null }, serverUrl: 'https://unused.invalid' }))
        .toEqual({ status: 'unavailable', code: 'admission_unavailable', phase: 'guest_collection' });
});
