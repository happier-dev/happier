import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    createSecretSettingsTestHarness,
    type SecretSettingsTestHarness,
} from '@/components/settings/secrets/secretSettingsTestHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import {
    ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1,
    bindMachineDriveReachPathV1,
    type MachineReachV1,
} from '@happier-dev/protocol/account/settings/sessionAgentSpawnPolicyV1';
import { settingsParse } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storage';
import * as scopedHomeActionExecutorModule from '@/sync/ops/actions/scopedHomeActionExecutor';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal),
);
installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
    (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);

vi.mock('@/text', async () =>
    (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module,
);
vi.mock('@expo/vector-icons', async () =>
    (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock(),
);
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module,
);

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

await loadSyncSingletonForTests();
await import('@/sync/ops/actions/defaultActionExecutor');
const { useMachineDriveReach } = await import('./useMachineDriveReach');

const MACHINE_ID = 'shop-prod';
let account: SecretSettingsTestHarness;
const baseline = storage.getState();

let accountRule: MachineReachV1;
let machineOverride: MachineReachV1 | null;
let observedRequests: Array<{ path: string; method: string; body: unknown }>;

beforeEach(async () => {
    scopedHomeActionExecutorModule.resetScopedHomeActionExecutorsForTests();
    accountRule = { kind: 'own_machine' };
    machineOverride = null;
    observedRequests = [];

    account = await createSecretSettingsTestHarness({
        handleRequest: async (path, init) => {
            const method = init?.method ?? 'GET';
            const body = init?.body ? JSON.parse(String(init.body)) : undefined;
            if (path === ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1) {
                observedRequests.push({ path, method, body });
                if (method === 'PUT') accountRule = body.rule ?? { kind: 'any' };
                return Response.json({ rule: accountRule, override: accountRule });
            }
            if (path === bindMachineDriveReachPathV1(MACHINE_ID)) {
                observedRequests.push({ path, method, body });
                if (method === 'PUT') machineOverride = body.rule;
                return Response.json({
                    rule: machineOverride ?? accountRule,
                    override: machineOverride,
                    accountDefault: accountRule,
                });
            }
            return null;
        },
        settings: settingsParse({}),
    });
});

afterEach(async () => {
    standardCleanup();
    await account.dispose();
    scopedHomeActionExecutorModule.resetScopedHomeActionExecutorsForTests();
    storage.setState(baseline, true);
    vi.restoreAllMocks();
});

function Probe(props: Readonly<{
    machineId?: string;
    onValue: (value: ReturnType<typeof useMachineDriveReach>) => void;
}>) {
    const value = useMachineDriveReach(props.machineId);
    props.onValue(value);
    return null;
}

describe('useMachineDriveReach', () => {
    it('loads and updates Account default drive reach via scopedHomeActionExecutor', async () => {
        const scopedSpy = vi.spyOn(scopedHomeActionExecutorModule, 'scopedHomeActionExecutor');
        let latest: ReturnType<typeof useMachineDriveReach> | null = null;
        await renderScreen(<Probe onValue={(value) => { latest = value; }} />);

        await vi.waitFor(() => {
            expect(latest?.busy).toBe(false);
            expect(latest?.failed).toBe(false);
            expect(latest?.data).toEqual({ rule: { kind: 'own_machine' }, override: { kind: 'own_machine' } });
        });
        expect(scopedSpy).toHaveBeenCalled();

        await React.act(async () => {
            latest?.update({ kind: 'any' });
        });
        await vi.waitFor(() => {
            expect(latest?.busy).toBe(false);
            expect(latest?.data).toEqual({ rule: { kind: 'any' }, override: { kind: 'any' } });
        });
        expect(observedRequests).toEqual([
            { path: ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1, method: 'GET', body: undefined },
            { path: ACCOUNT_MACHINE_DRIVE_REACH_PATH_V1, method: 'PUT', body: { rule: { kind: 'any' } } },
        ]);
    });

    it('loads and updates per-Machine drive reach via scopedHomeActionExecutor', async () => {
        const scopedSpy = vi.spyOn(scopedHomeActionExecutorModule, 'scopedHomeActionExecutor');
        let latest: ReturnType<typeof useMachineDriveReach> | null = null;
        await renderScreen(<Probe machineId={MACHINE_ID} onValue={(value) => { latest = value; }} />);

        await vi.waitFor(() => {
            expect(latest?.busy).toBe(false);
            expect(latest?.data).toEqual({
                rule: { kind: 'own_machine' },
                override: null,
                accountDefault: { kind: 'own_machine' },
            });
        });
        expect(scopedSpy).toHaveBeenCalled();

        await React.act(async () => {
            latest?.update({ kind: 'machines', machineIds: [MACHINE_ID] });
        });
        await vi.waitFor(() => {
            expect(latest?.busy).toBe(false);
            expect(latest?.data).toEqual({
                rule: { kind: 'machines', machineIds: [MACHINE_ID] },
                override: { kind: 'machines', machineIds: [MACHINE_ID] },
                accountDefault: { kind: 'own_machine' },
            });
        });
        expect(observedRequests).toEqual([
            { path: bindMachineDriveReachPathV1(MACHINE_ID), method: 'GET', body: undefined },
            { path: bindMachineDriveReachPathV1(MACHINE_ID), method: 'PUT', body: { rule: { kind: 'machines', machineIds: [MACHINE_ID] } } },
        ]);
    });
});
