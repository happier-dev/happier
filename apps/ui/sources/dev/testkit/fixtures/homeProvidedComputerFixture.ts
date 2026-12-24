import type { ManagedOpaquePresetReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { openManagedMachineReadSnapshotsAtCustody } from '@/sync/ops/machines/machinePresetCollectionClient';

/**
 * What a Home answers for a computer it made with a provider key of its own, recorded from a running one. It carries
 * `homePower`, never `homeStop`: that one is only for computers paid through the Broker.
 */
const answered = {
    machine: {
        id: 'cloud', homeId: 'home', custodianAccountId: 'owner', enrollmentAccountId: 'owner', intentRevision: 1,
        allocation: 'bound', creationState: 'active', enrolledMachineId: 'guest', guestActivityRole: 'manage', desired: 'start', desiredWhen: 'now',
        hostedLifecycle: { state: 'running', deleteAt: null }, retention: { kind: 'unused', afterMs: 3_600_000, effect: 'stop' },
        wakeOnAcceptedMessage: true, homePower: true, homeCreation: {},
        preset: { id: 'cloud-computer', revision: 0, configurationRevision: 0, setupRevision: 0, contentEncryptionMode: 'plain' },
        observation: { observedAt: 1, availability: 'present', power: 'running' },
    },
    presetContent: {
        content: { t: 'plain', v: { v: 1, name: 'Cloud computer', funding: { kind: 'home', size: 'small' },
            launch: { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, schemaVersion: 1, name: 'Cloud computer',
                choices: { size: 'small', source: { kind: 'blank' } } } } },
        recipientEnvelope: null,
    },
} satisfies ManagedOpaquePresetReadV1;

type Facts = Partial<ManagedOpaquePresetReadV1['machine']>;
export function answerHomeProvidedComputer(facts: Facts = {}): ManagedOpaquePresetReadV1 {
    return { ...answered, machine: { ...answered.machine, ...facts } };
}

/** The same computer as this app reads it. */
export async function openHomeProvidedComputer(facts: Facts = {}) {
    return (await openManagedMachineReadSnapshotsAtCustody([answerHomeProvidedComputer(facts)], null))[0]!;
}
