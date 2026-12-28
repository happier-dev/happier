/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { AIBackendProfileSchema } from '@happier-dev/protocol/profiles/backendProfileSchema';
import { renderScreen } from '@/dev/testkit';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'ios' });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-file-system', async () => (await import('@/dev/testkit/mocks/expoFileSystem')).createExpoFileSystemFileMock().module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);
vi.mock('expo-router', async () =>
    (await import('@/dev/testkit/mocks/router')).loadActualExpoRouterModule('expo-router/build/index'));
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    await vi.importActual('expo-router/build/react-navigation/native/index'));
const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { ExpoRoot, Stack } = await import('expo-router');
const { getMockContext } = await import('expo-router/build/testing-library/mock-config');
const { Stack: DestinationStack } = await import('@/components/appShell/workspace/destinationRoute');
const { WorkspaceRootStack } = await import('@/components/appShell/workspace/WorkspaceRootStack');
const { default: PreviewMachinePickerScreen } = await import('@/app/(app)/new/pick/preview-machine');
const { LegacyProfileEditForm } = await import('./LegacyProfileEditForm');
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { applyAcpCatalogSnapshot } = await import('@/sync/store/settings/acpCatalogSnapshot');
const { Item } = await import('@/components/ui/lists/Item');
const { ModalProvider } = await import('@/modal');
const { MachineSelector } = await import('@/components/sessions/new/components/MachineSelector');
const { t } = await import('@/text');

const profile = AIBackendProfileSchema.parse({
    id: 'legacy-profile', name: 'Profile', createdAt: 1, updatedAt: 1, version: '1.0.0',
});

function Editor() {
    return <LegacyProfileEditForm profile={profile} machineId={null} onSave={() => true} onCancel={() => {}} />;
}

it.each([
    ['/new/pick/profile-edit'],
    ['/settings/profiles/new'],
])('returns the native preview Machine to the editor at %s', async path => {
    const home = await createSecretSettingsTestHarness();
    try {
        applyAcpCatalogSnapshot(home.scope, { status: 'ready', revision: 1,
            record: AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [] }) }, true);
        const machine = createMachineFixture({ id: 'preview-machine', storageMode: 'plain', activeAt: Date.now() });
        const displayName = 'Preview workstation';
        await publishMachineInventoryForTest(home.scope, [
            { ...machine, metadata: { ...machine.metadata!, displayName } },
        ]);

        // Match the native route ownership. New is an App screen, while the
        // Settings editor is a screen in Profiles, inside the Settings stack.
        const context = getMockContext({
            _layout: () => <Stack screenOptions={{ headerShown: false }} />,
            '(app)/_layout': () => <WorkspaceRootStack screenOptions={{ headerShown: false }} />,
            '(app)/index': () => null,
            '(app)/settings/_layout': () => <DestinationStack screenOptions={{ headerShown: false }} />,
            '(app)/settings/profiles/_layout': () => <DestinationStack screenOptions={{ headerShown: false }} />,
            '(app)/settings/profiles/new': Editor,
            '(app)/new/pick/profile-edit': Editor,
            '(app)/new/pick/preview-machine': () => <PreviewMachinePickerScreen />,
        });
        const screen = await renderScreen(<ModalProvider>
            <ExpoRoot context={context} location={new URL('http://localhost' + path)} />
        </ModalProvider>);
        try {
            const previewRow = () => screen.findAllByType(Item).find(node => node.props.title === t('profiles.previewMachine.itemTitle'));
            await vi.waitFor(() => expect(previewRow()?.props.onPress).toBeTypeOf('function'));
            await act(async () => previewRow()!.props.onPress());

            await vi.waitFor(() => expect(screen.findAllByType(MachineSelector)).toHaveLength(1));
            const selector = screen.findByType(MachineSelector);
            const machines: readonly (typeof machine)[] = selector.props.machines;
            const choice = machines.find(candidate => candidate.id === machine.id);
            expect(choice).toBeDefined();
            await act(async () => selector.props.onSelect(choice!));

            await vi.waitFor(() => expect(screen.findAllByType(MachineSelector)).toHaveLength(0));
            expect(previewRow()?.props.detail).toBe(displayName);
        } finally { await screen.unmount(); }
    } finally { await home.dispose(); }
});
