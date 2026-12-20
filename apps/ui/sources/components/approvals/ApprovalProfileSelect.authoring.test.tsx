import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import 'fake-indexeddb/auto';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, ApprovalProfileArtifactV1Schema, buildApprovalProfileArtifactHeaderV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';

import { createSecretSettingsTestHarness, type SecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainArtifactHttpFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { settingsParse } from '@/sync/domains/settings/settings';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@/components/ui/popover/Popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
const shown = vi.hoisted(() => [] as unknown[]);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal'))
    .createModalModuleMock({ spies: { show: (config: unknown) => { shown.push(config); return 'modal'; } } }).module);
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const router = vi.hoisted(() => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn(), setParams: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router }).module);

await loadSyncSingletonForTests();
const { ApprovalProfileSelect } = await import('./ApprovalProfileSelect');
const { useApprovalProfiles } = await import('@/hooks/approvals/useApprovalProfiles');

let account: SecretSettingsTestHarness;
beforeEach(async () => {
    account = await createSecretSettingsTestHarness({ settings: settingsParse({ actionsSettingsV1: { v: 1 } }) });
    const content = ApprovalProfileArtifactV1Schema.parse({ kind: APPROVAL_PROFILE_ARTIFACT_KIND_V1, profile: { name: 'Careful agent' } });
    account.artifacts.replaceStoredRow(createPlainArtifactHttpFixture({ id: 'careful', isDecrypted: true, title: 'Careful agent',
        rawHeader: buildApprovalProfileArtifactHeaderV1(content), body: JSON.stringify(content), headerVersion: 1, bodyVersion: 1, seq: 1,
        createdAt: 1, updatedAt: 1 }, account.scope.accountId));
});
afterEach(async () => { standardCleanup(); await account.dispose(); router.push.mockReset(); shown.length = 0; });

function Select(props: Readonly<{ home?: { serverId: string; accountId: string }; onChange: (value: string | null) => void }>) {
    const source = useApprovalProfiles('careful', props.home, { demand: true });
    return <ApprovalProfileSelect mode="machine" presentation="chips" testID="profile" value="careful" source={source} onChange={props.onChange} />;
}

it('opens the chosen profile and makes a new one from the same list, choosing it once made', async () => {
    const onChange = vi.fn();
    const screen = await renderScreen(<Select onChange={onChange} />);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Careful agent'));
    await screen.pressByTestIdAsync('profile-chip');
    await vi.waitFor(() => expect(screen.findByTestId('profile:edit')).not.toBeNull());
    await screen.pressByTestIdAsync('profile:edit');
    await vi.waitFor(() => expect(router.push).toHaveBeenCalledWith('/settings/actions/profiles/careful'));
    await screen.pressByTestIdAsync('profile-chip');
    await vi.waitFor(() => expect(screen.findByTestId('profile:new')).not.toBeNull());
    await screen.pressByTestIdAsync('profile:new');
    await vi.waitFor(() => expect(shown).toHaveLength(1));
    (shown.at(-1) as { props: { onCreated: (profile: unknown, row: { id: string }) => void } }).props.onCreated({}, { id: 'custom:new' });
    expect(onChange).toHaveBeenCalledWith('custom:new');
});

it('offers neither for a Session or Machine on another Home or Account', async () => {
    const screen = await renderScreen(<Select home={{ serverId: 'other-home', accountId: account.scope.accountId }} onChange={vi.fn()} />);
    await screen.pressByTestIdAsync('profile-chip');
    await vi.waitFor(() => expect(screen.findByTestId('profile:account_settings')).not.toBeNull());
    expect(screen.findByTestId('profile:edit')).toBeNull();
    expect(screen.findByTestId('profile:new')).toBeNull();
});
