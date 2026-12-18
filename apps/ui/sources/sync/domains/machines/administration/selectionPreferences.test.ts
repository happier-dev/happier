import { afterEach, describe, expect, it } from 'vitest';

import { clearPersistenceStorage } from '@/sync/domains/state/persistenceStorage';
import { storage } from '@/sync/domains/state/storageStore';
import { readMachineAdministrationTargetObservation, readMachineAdministrationTargetPreferenceFromDevice,
    writeMachineAdministrationTargetPreferenceToDevice } from '@/sync/domains/state/machineAdministrationUiState';

import { persistMachineAdministrationTargetSelection, persistPluginMachineExecutionOriginSelection,
    pluginRunOnSelectionKey, readPluginMachineExecutionTargetPreference } from './selectionPreferences';

describe('machine administration selection preferences', () => {
    const scope = { serverId: 'srv_one', accountId: 'account-one' };
    const otherScope = { serverId: 'srv_two', accountId: 'account-one' };
    const target = { serverIdentityId: 'srv_one', machineId: 'machine-a' };
    const pluginId = 'acme.plugin';
    const origin = { serverIdentityId: 'srv_one', sourceRef: { machineId: 'machine-a', pluginId,
        sourceCustody: { kind: 'development' as const, registeredRootId: '/registered/source' } } };
    const previous = storage.getState();

    afterEach(() => {
        clearPersistenceStorage();
        storage.setState(previous, true);
    });

    it('keeps explicit choices separate by exact Home/Account without making an observation explicit', () => {
        expect(writeMachineAdministrationTargetPreferenceToDevice(scope, 'machines.managed', target)).toBe(true);
        expect(writeMachineAdministrationTargetPreferenceToDevice(otherScope, 'machines.managed',
            { serverIdentityId: 'srv_two', machineId: 'machine-b' })).toBe(true);

        expect(readMachineAdministrationTargetPreferenceFromDevice(scope, 'machines.managed')).toEqual(target);
        expect(readMachineAdministrationTargetPreferenceFromDevice(otherScope, 'machines.managed'))
            .toEqual({ serverIdentityId: 'srv_two', machineId: 'machine-b' });
        expect(readMachineAdministrationTargetObservation(scope, 'machines.managed')).toBeNull();
    });

    it('writes a declared Administration action only for its current scoped Account', () => {
        storage.setState({ settingsScope: scope });
        expect(persistMachineAdministrationTargetSelection({ selectionKey: 'agents', target, expectedSettingsScope: scope })).toBe(true);
        expect(readMachineAdministrationTargetPreferenceFromDevice(scope, 'agents')).toEqual(target);
        expect(persistMachineAdministrationTargetSelection({ selectionKey: 'agents', target: null, expectedSettingsScope: otherScope })).toBe(false);
        expect(readMachineAdministrationTargetPreferenceFromDevice(scope, 'agents')).toEqual(target);
    });

    it('persists a plugin origin only when the action admission remains current', async () => {
        storage.setState({ settingsScope: scope });
        await expect(persistPluginMachineExecutionOriginSelection({
            pluginId,
            origin,
            expectedSettingsScope: scope,
            isOriginCurrent: () => true,
        })).resolves.toEqual({ status: 'applied' });
        expect(readPluginMachineExecutionTargetPreference(scope, pluginId)).toEqual(target);
        expect(readMachineAdministrationTargetPreferenceFromDevice(scope, pluginRunOnSelectionKey(pluginId))).toEqual(target);

        await expect(persistPluginMachineExecutionOriginSelection({
            pluginId,
            origin: { ...origin, sourceRef: { ...origin.sourceRef, pluginId: 'other.plugin' } },
            expectedSettingsScope: scope,
            isOriginCurrent: () => true,
        })).resolves.toEqual({ status: 'unavailable' });
    });
});
