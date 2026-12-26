import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { machinePoolActionEndpointPathV1 } from '@happier-dev/protocol/machines/pools/actionsV1';

import { createMachineFixture, createRootLayoutFeaturesResponse, renderScreen, standardCleanup } from '@/dev/testkit';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachinePoolPrivateViewFixture, createMachinePoolViewFixture } from '@/dev/testkit/fixtures/machinePoolFixtures';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('@/components/ui/popover', async original => (await import('@/dev/testkit/mocks/popover'))
    .createInlinePopoverModuleMock(original));

vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList'))
    .createLegendListModuleMock({ renderItems: true, memoizeItems: true }));

// The Home is the HTTP boundary; the row, the picker, the Pool projection and the Account mode run for real.
const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
const { TriggerRunsOnRow } = await import('./TriggerRunsOnRow');
const { useTriggerPresetCustody } = await import('./TriggerArmCustodyRow');
const { t } = await import('@/text');

const HOME_ID = 'srv_trigger_pools';
type Target = React.ComponentProps<typeof TriggerRunsOnRow>['target'];

afterEach(async () => {
    standardCleanup();
    await account.reset();
    rpc.reset();
});

describe('trigger Runs on a Machine Pool', () => {
    it.each(['value', 'field'] as const)('lists the Pools of the Home and keeps the chosen one (%s)', async (presentation) => {
        const pool = createMachinePoolViewFixture({ name: 'Build farm', memberMachineIds: ['machine-1'] });
        const features = createRootLayoutFeaturesResponse({ features: { machines: { pools: { enabled: true } } },
            capabilities: { serverIdentity: { serverIdentityId: HOME_ID } } });
        await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines: [], features, httpAnswers: {
            [machinePoolActionEndpointPathV1('machines.pools.list')]: { body: { pools: [createMachinePoolPrivateViewFixture(pool)] } } } });
        const onChange = vi.fn();
        const row = (target: Target) => <TriggerRunsOnRow testID="trigger-runs-on" target={target} onChange={onChange}
            presentation={presentation} description="Where this trigger runs" />;
        const screen = await renderScreen(row(null));
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        const option = `trigger-runs-on-machine-pool-option:${HOME_ID}:${pool.pool.id}`;
        await vi.waitFor(() => expect(screen.findByTestId(option)).not.toBeNull());
        await screen.pressByTestIdAsync(option);
        const chosen = { directory: '~', sessionPlacement: { kind: 'pool', homeId: HOME_ID, poolId: pool.pool.id, projectFiles: { kind: 'none' } } } as const;
        expect(onChange.mock.calls).toEqual([[chosen]]);
        await screen.update(row(chosen));
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Build farm'));
        expect(screen.getTextContent()).toContain(t('newSession.folder.noFolder'));
        // The Home is listed under another of its identifiers here; the chosen Pool is still the marked row.
        await screen.pressByTestIdAsync('agent-input-machine-chip');
        await vi.waitFor(() => expect(screen.findByTestId(option)?.props.accessibilityState).toMatchObject({ selected: true }));
        await screen.unmount();
    });

    it.each(['e2ee', 'plain'] as const)('says before the save which machines an encrypted account can use (%s)', async (mode) => {
        const secret = mode === 'e2ee' ? new Uint8Array(32).fill(9) : undefined;
        const { serverId } = await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines: [],
            ...(secret ? { e2eeSecret: secret, httpAnswers: { '/v1/account/encryption/currentness': {
                body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: HOME_ID, accountId: 'account-a' }) } } } : {}) });
        const credentials = await TokenStorage.getCredentialsForServerUrl(getServerProfileById(serverId)!.serverUrl, { serverId });
        const row = (target: Target) => <InjectedAuthProvider credentials={credentials}>
            <TriggerRunsOnRow testID="trigger-runs-on" target={target} onChange={vi.fn()} presentation="value" description="" />
        </InjectedAuthProvider>;
        const screen = await renderScreen(row({ directory: '~', sessionPlacement: { kind: 'pool', homeId: HOME_ID, poolId: '8f1c2d34-5a6b-4c7d-8e9f-0a1b2c3d4e5f' } }));
        const hint = t('workflows.triggers.composerSentence.poolOnlyExisting');
        const { getCachedAccountEncryptionMode } = await import('@/sync/api/account/apiAccountEncryptionMode');
        await vi.waitFor(() => expect(getCachedAccountEncryptionMode(credentials!)).toBe(mode));
        if (mode === 'e2ee') await vi.waitFor(() => expect(screen.getTextContent()).toContain(hint));
        else expect(screen.getTextContent()).not.toContain(hint);
        await screen.update(row({ machineId: 'studio', directory: '/repo' }));
        expect(screen.getTextContent()).not.toContain(hint);
        await screen.unmount();
    });

    it.each(['e2ee', 'plain'] as const)('names the step another person\'s computer would refuse before the save (%s)', async (mode) => {
        const secret = mode === 'e2ee' ? new Uint8Array(32).fill(9) : undefined;
        const studio = createMachineFixture({ id: 'studio', access: { custodian: { accountId: 'ada', displayName: 'Ada' }, role: 'use',
            resourceMode: 'plain', accessState: 'ready' } });
        const { serverId } = await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines: [studio],
            ...(secret ? { e2eeSecret: secret, httpAnswers: { '/v1/account/encryption/currentness': {
                body: await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: HOME_ID, accountId: 'account-a' }) } } } : {}) });
        const credentials = await TokenStorage.getCredentialsForServerUrl(getServerProfileById(serverId)!.serverUrl, { serverId });
        const custody: { current: ReturnType<typeof useTriggerPresetCustody> } = { current: null };
        const withPreset = { defaults: {}, blocks: [{ kind: 'step' as const, id: 'list', document: { text: 'Review', references: [], attachments: [] },
            input: [], result: { kind: 'text' as const }, execution: { executionTarget: { kind: 'session' as const }, profileId: 'private-session-preset' } }] };
        const readsSession = { defaults: {}, blocks: [{ kind: 'action' as const, id: 'read', actionId: 'session.status.get' as const,
            input: { sessionId: { kind: 'literal' as const, value: 'origin' }, live: { kind: 'literal' as const, value: true } } }] };
        function Probe({ definition }: Pick<Parameters<typeof useTriggerPresetCustody>[0], 'definition'>) {
            custody.current = useTriggerPresetCustody({ target: { machineId: 'studio', directory: '/repo' }, definition });
            return null;
        }
        const probe = (definition: React.ComponentProps<typeof Probe>['definition']) =>
            <InjectedAuthProvider credentials={credentials}><Probe definition={definition} /></InjectedAuthProvider>;
        const screen = await renderScreen(probe(readsSession));
        const { getCachedAccountEncryptionMode } = await import('@/sync/api/account/apiAccountEncryptionMode');
        await vi.waitFor(() => expect(getCachedAccountEncryptionMode(credentials!)).toBe(mode));
        if (mode === 'e2ee') await vi.waitFor(() => expect(custody.current).toMatchObject({ cannotStart: true,
            description: expect.stringContaining(t('workflows.problem.placementRequiresSessionMachine')) }));
        else expect(custody.current).toBeNull();
        // The person's device sends a private Preset along when it saves.
        await screen.update(probe(withPreset));
        expect(custody.current).toBeNull();
        await screen.unmount();
    });

    it('asks the Account being edited, not the one in front, and says it right under the chosen Pool', async () => {
        await account.restore({ currentAccount: true, serverIdentityId: HOME_ID, machines: [] });
        const otherHome = await account.addHome({ name: 'Other Home', serverUrl: 'https://other-home.example.test', accountId: 'account-b',
            serverIdentityId: 'srv_other_home', accountEncryptionMode: 'e2ee' });
        const row = (scope: Readonly<{ serverId: string; accountId: string }>) => <TriggerRunsOnRow testID="trigger-runs-on"
            target={{ directory: '~', sessionPlacement: { kind: 'pool', homeId: 'srv_other_home', poolId: '8f1c2d34-5a6b-4c7d-8e9f-0a1b2c3d4e5f' } }}
            accountLifetime={{ scope, isCurrent: () => true, onRetire: () => ({ dispose: () => undefined }) }}
            onChange={vi.fn()} presentation="field" description="Where this trigger runs" />;
        const screen = await renderScreen(row({ serverId: otherHome, accountId: 'account-b' }));
        const hint = t('workflows.triggers.composerSentence.poolOnlyExisting');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(hint));
        expect(screen.getTextContent().indexOf(hint)).toBeLessThan(screen.getTextContent().indexOf(t('newSession.folder.noFolder')));
        await screen.unmount();
    });
});
