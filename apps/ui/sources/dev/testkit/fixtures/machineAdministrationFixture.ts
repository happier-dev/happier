import type { MachineAdministrationTargetV1 } from '@happier-dev/protocol/account/settings/machineAdministrationSelectionsV1';
import { getPluginMachineExecutionOriginRef, type PluginMachineExecutionOriginV1 } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { onTestFinished } from 'vitest';

import { removeServerProfile, setServerProfileIdentityForUrl, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { serverAccountScopeKeySuffix, serverAccountScopedResourceKey, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storageStore';
import {
    machineAdministrationTargetPreferencesState,
    selectionKeyFromScopedResourceKey,
    writeMachineAdministrationTargetPreferenceToDevice,
} from '@/sync/domains/state/machineAdministrationUiState';

import { createMachineFixture } from './machineFixtures';

/** Replaces a test's explicit Administration choices through the live device owner. */
export function replaceMachineAdministrationTargetPreferencesFixture(
    scope: ServerAccountScope,
    targets: Readonly<Record<string, MachineAdministrationTargetV1>>,
): void {
    const prefix = serverAccountScopeKeySuffix(scope);
    const desiredResourceKeys = new Set(Object.keys(targets).map(key => serverAccountScopedResourceKey(scope, key)));
    for (const resourceKey of Object.keys(machineAdministrationTargetPreferencesState.observe(prefix).read())) {
        if (!desiredResourceKeys.has(resourceKey)) machineAdministrationTargetPreferencesState.remove(resourceKey);
    }
    for (const [selectionKey, target] of Object.entries(targets)) {
        if (!writeMachineAdministrationTargetPreferenceToDevice(scope, selectionKey, target)) {
            throw new Error('Administration fixture target could not be persisted');
        }
    }
}

/**
 * A concise fixture for settings-shaped test setup.  The empty projection keeps
 * the retired field out of the Settings blob while the side effect uses the
 * canonical device owner.
 */
export function machineAdministrationTargetPreferencesFixture(
    targets: Readonly<Record<string, MachineAdministrationTargetV1>>,
    scope: ServerAccountScope | null = storage.getState().settingsScope ?? storage.getState().profileScope,
): Record<never, never> {
    if (!scope) throw new Error('Administration fixture requires a settings scope');
    replaceMachineAdministrationTargetPreferencesFixture(scope, targets);
    return {};
}

/** Reads a test assertion through the same scoped device owner as production. */
export function readMachineAdministrationTargetPreferenceFixture(
    scope: ServerAccountScope,
    selectionKey: string,
): MachineAdministrationTargetV1 | null {
    return machineAdministrationTargetPreferencesState.read(serverAccountScopedResourceKey(scope, selectionKey)) ?? null;
}

/** Test-only map shaping for fixtures that immediately commit through the device owner. */
export function setMachineAdministrationTargetPreferenceFixture(
    current: Readonly<Record<string, MachineAdministrationTargetV1>>,
    selectionKey: string,
    target: MachineAdministrationTargetV1,
): Record<string, MachineAdministrationTargetV1> {
    return { ...current, [selectionKey]: target };
}

export function clearMachineAdministrationTargetPreferenceFixture(
    current: Readonly<Record<string, MachineAdministrationTargetV1>>,
    selectionKey: string,
): Record<string, MachineAdministrationTargetV1> {
    const next = { ...current };
    delete next[selectionKey];
    return next;
}

export function setPluginMachineExecutionOriginPreferenceFixture(
    current: Readonly<Record<string, MachineAdministrationTargetV1>>,
    pluginId: string,
    origin: PluginMachineExecutionOriginV1,
): Record<string, MachineAdministrationTargetV1> {
    const ref = getPluginMachineExecutionOriginRef(origin);
    if (ref.pluginId !== pluginId) throw new Error('Plugin execution origin does not match its plugin');
    return setMachineAdministrationTargetPreferenceFixture(current, `plugin.runOn:${pluginId}`, {
        serverIdentityId: origin.serverIdentityId,
        machineId: ref.machineId,
    });
}

export function clearPluginMachineExecutionOriginPreferenceFixture(
    current: Readonly<Record<string, MachineAdministrationTargetV1>>,
    pluginId: string,
): Record<string, MachineAdministrationTargetV1> {
    return clearMachineAdministrationTargetPreferenceFixture(current, `plugin.runOn:${pluginId}`);
}

export function readMachineAdministrationTargetPreferenceFixtureMap(
    current: Readonly<Record<string, MachineAdministrationTargetV1>>,
    selectionKey: string,
): MachineAdministrationTargetV1 | null {
    return current[selectionKey] ?? null;
}

export function readPluginMachineExecutionTargetPreferenceFixture(
    current: Readonly<Record<string, MachineAdministrationTargetV1>>,
    pluginId: string,
): MachineAdministrationTargetV1 | null {
    return readMachineAdministrationTargetPreferenceFixtureMap(current, `plugin.runOn:${pluginId}`);
}

export function readMachineAdministrationTargetPreferencesFixture(
    scope: ServerAccountScope | null = storage.getState().settingsScope ?? storage.getState().profileScope,
): Readonly<Record<string, MachineAdministrationTargetV1>> {
    if (!scope) return {};
    const targets = machineAdministrationTargetPreferencesState.observe(serverAccountScopeKeySuffix(scope)).read();
    return Object.fromEntries(Object.entries(targets).flatMap(([resourceKey, target]) => {
        const key = selectionKeyFromScopedResourceKey(scope, resourceKey);
        return key === null ? [] : [[key, target] as const];
    }));
}

/** Restore choices for the mounted Account even if the Home disconnects before test cleanup. */
export function bindMachineAdministrationTargetPreferencesFixture(scope: ServerAccountScope) {
    const read = () => readMachineAdministrationTargetPreferencesFixture(scope);
    const replace = (targets: Readonly<Record<string, MachineAdministrationTargetV1>>) =>
        replaceMachineAdministrationTargetPreferencesFixture(scope, targets);
    const previous = read();
    onTestFinished(() => replace(previous));
    return { read, replace };
}

/** Real Administration selection/inventory state for screen subscription tests. */
export async function createMachineAdministrationFixture(selectionKey: string) {
    const previousState = storage.getState();
    const profiles = await Promise.all([1, 2].map(async (index) => {
        const serverUrl = `https://prompt-administration-${index}.example.test`;
        await upsertServerProfile({ serverUrl, name: `Prompt Administration ${index}` });
        const profile = await setServerProfileIdentityForUrl(serverUrl, `srv_prompt_administration_${index}`);
        if (!profile) throw new Error('Administration test profile was not created');
        return profile;
    }));
    const targets = profiles.map((profile, index): MachineAdministrationTargetV1 => ({
        serverIdentityId: profile.serverIdentityId!,
        machineId: `machine-${index + 1}`,
    }));
    const machines = targets.map((target, index) => {
        const machine = createMachineFixture({ id: target.machineId, activeAt: Date.now() });
        return {
            ...machine,
            metadata: {
                ...machine.metadata!,
                displayName: index === 0 ? 'Laptop' : 'Desktop',
                host: index === 0 ? 'laptop.local' : 'desktop.local',
                homeDir: index === 0 ? '/Users/test' : '/Users/desktop',
            },
        };
    });
    const selectTarget = (target: MachineAdministrationTargetV1 | null) => {
        const scope = storage.getState().settingsScope ?? { serverId: profiles[0]!.id, accountId: 'account-a' };
        if (!writeMachineAdministrationTargetPreferenceToDevice(scope, selectionKey, target)) {
            throw new Error('Administration fixture target could not be persisted');
        }
    };
    storage.setState({
        isDataReady: true,
        machineListByServerId: Object.fromEntries(profiles.map((profile, index) => [profile.id, [machines[index]]])),
        machineListStatusByServerId: Object.fromEntries(profiles.map((profile) => [profile.id, 'idle' as const])),
    });
    selectTarget(targets[0]);

    return {
        targets,
        serverIds: profiles.map((profile) => profile.id),
        selectTarget,
        async cleanup() {
            storage.setState(previousState);
            for (const profile of profiles) await removeServerProfile(profile.id);
        },
    };
}
