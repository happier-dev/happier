import { describe, expect, it } from 'vitest';

import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createMachineFixture } from '@/dev/testkit';
import { hasOpenedManagedMachinePresetCreationV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { missingKeepReadyStarts } from './machinePoolKeepReady';

describe('missingKeepReadyStarts', () => {
    it('does not request another start when a resumed preset already meets its retained target', async () => {
        const { opened: preset } = createPlainManagedMachinePresetFixture({ id: 'preset-home', homeId: 'home', revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' },
            launch: { provider: { pluginId: 'acme.compute', localId: 'acme' }, schemaVersion: 1, name: 'Guest', choices: {} } });
        if (!hasOpenedManagedMachinePresetCreationV1(preset)) throw new Error('Expected a preset that creates a machine');
        const member = { presetId: preset.id, priorityTier: 0, enabled: true, maximumMachines: 3, sessionsPerMachine: 1, keepReadyMachines: 1 };
        const saved = { ...member, enabled: false, machines: [{ machineId: 'stopped', state: 'offline' as const }] };

        expect(await missingKeepReadyStarts([member], [saved], new Map([[preset.id, preset]]), [])).toEqual([]);
    });

    it('requests all three starts when Save raises an encrypted preset from zero to three', async () => {
        const { opened } = createPlainManagedMachinePresetFixture({ id: 'preset-home', homeId: 'home', revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' },
            funding: { kind: 'home', size: 'small' } });
        const preset = { ...opened, contentEncryptionMode: 'e2ee' as const };
        const before = { presetId: preset.id, priorityTier: 0, enabled: true, maximumMachines: 3, sessionsPerMachine: 1, machines: [] };

        expect(await missingKeepReadyStarts([{ ...before, keepReadyMachines: 3 }], [before], new Map([[preset.id, preset]]), []))
            .toHaveLength(3);
    });

    it('does not request a start for an unchanged target while the Pool fills', async () => {
        const { opened: preset } = createPlainManagedMachinePresetFixture({ id: 'preset-home', homeId: 'home', revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' }, funding: { kind: 'home', size: 'small' } });
        const member = { presetId: preset.id, priorityTier: 0, enabled: true, maximumMachines: 3, sessionsPerMachine: 1, keepReadyMachines: 3 };
        const before = { ...member, machines: [{ machineId: 'first', state: 'connected' as const }] };

        expect(await missingKeepReadyStarts([member], [before], new Map([[preset.id, preset]]), [])).toEqual([]);
        expect(await missingKeepReadyStarts([{ ...member, keepReadyMachines: 2 }], [before], new Map([[preset.id, preset]]), [])).toEqual([]);
    });

    it('counts a stopped slot for fill and leaves restricted computers out of that count', async () => {
        const { opened: preset } = createPlainManagedMachinePresetFixture({ id: 'preset-home', homeId: 'home', revision: 1, name: 'Cloud box',
            owner: { kind: 'account', accountId: 'account-a' },
            funding: { kind: 'home', size: 'small' },
            launch: { provider: { pluginId: 'acme.compute', localId: 'acme' }, schemaVersion: 1, name: 'Guest', choices: {} } });
        if (!hasOpenedManagedMachinePresetCreationV1(preset)) throw new Error('Expected a preset that creates a machine');
        const saved = { presetId: 'preset-home', priorityTier: 0, enabled: true, maximumMachines: 5, sessionsPerMachine: 1,
            machines: [{ machineId: 'stopped', state: 'offline' as const }, { machineId: 'restricted', state: 'offline' as const }] };
        const { machines: _machines, ...member } = saved;
        const starts = await missingKeepReadyStarts([{ ...member, keepReadyMachines: 3 }], [saved], new Map([['preset-home', preset]]),
            [createMachineFixture({ id: 'stopped', accessClass: 'full' }), createMachineFixture({ id: 'restricted', accessClass: 'restricted' })]);
        expect(starts).toEqual([preset]);
    });
});
