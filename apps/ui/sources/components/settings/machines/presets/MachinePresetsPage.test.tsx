// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';

const probe = vi.hoisted(() => ({ width: 390 }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/machines/presets' }).module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    useWindowDimensions: () => ({ width: probe.width, height: 844, scale: 1, fontScale: 1 }),
    Dimensions: { get: () => ({ width: probe.width, height: 844, scale: 1, fontScale: 1 }),
        addEventListener: () => ({ remove: () => {} }) },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
const { MachinePresetsPage } = await import('./MachinePresetsIndex');
const { machinePresetCollectionRowKey } = await import('../collection/machineCollectionModel');
const { buildManagedConfigurationReceipt } = await import('../managed/managedConfigurationPresentation');

afterEach(() => { standardCleanup(); });

const section = { key: 'home-a', serverId: 'home-a', title: 'Home', rows: [], archivedRows: [] } as unknown as
    React.ComponentProps<typeof MachinePresetsPage>['sections'][number];

async function mount(width: number, state: Record<string, unknown>) {
    probe.width = width;
    const screen = await renderScreen(<MachinePresetsPage grouped={false} activeServerId="home-a" sections={[section]}
        states={{ 'home-a': state as never }} />);
    onTestFinished(() => screen.unmount());
    return screen;
}

it('a phone Presets page, which Machines pushes, has its own way back', async () => {
    const screen = await mount(390, { loading: false, value: [] });
    expect(screen.findByTestId('machine-presets.back')).not.toBeNull();
});

it('a wide Presets page beside the Machines list draws no Back', async () => {
    const screen = await mount(1440, { loading: false, value: [] });
    expect(screen.findByTestId('machine-presets.back')).toBeNull();
});

it('a settled empty page offers the first preset and draws no table', async () => {
    const screen = await mount(1440, { loading: false, value: [] });
    expect(screen.findByTestId('machine-presets.empty.new')).not.toBeNull();
    expect(screen.findByTestId('machine-presets.table')).toBeNull();
});

it('a failed read says so and never claims there are no presets', async () => {
    const screen = await mount(1440, { loading: false, value: null, error: 'unavailable' });
    expect(screen.findByTestId('machine-presets.error.home-a')).not.toBeNull();
    expect(screen.findByTestId('machine-presets.empty')).toBeNull();
});

it.each([1440, 390])('shows the configured Docker image in the Presets list at %i px', async (width) => {
    probe.width = width;
    const image = 'node:24-bookworm-slim';
    const launch = { provider: { pluginId: 'happier.devcontainer', localId: 'devcontainer' }, schemaVersion: 1,
        name: 'Docker container', choices: { configuration: { kind: 'image', image } } };
    const { opened } = createPlainManagedMachinePresetFixture({ id: 'docker', homeId: 'home', revision: 1, name: 'Docker',
        owner: { kind: 'account', accountId: 'owner' }, launch });
    const reviewedFacts = {
        launch, optionStatus: 'current', prerequisites: [],
        billing: { location: 'local', stoppedBilling: 'not-billed' },
        retentionCapabilities: { supportedIntents: ['delete'] }, retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false, prices: [],
        nativeFacts: { image: { id: image, title: image } },
    } satisfies ManagedConfigurationFactsV1;
    const row = { serverId: 'home-a', presetId: 'docker', title: 'Docker', audience: 'Yours',
        preset: { ...opened, reviewedFacts } };
    const screen = await renderScreen(<MachinePresetsPage grouped={false} activeServerId="home-a"
        sections={[{ ...section, rows: [row] } as never]} states={{ 'home-a': { loading: false, value: [] } as never }} />);
    onTestFinished(() => screen.unmount());
    const fromReceipt = buildManagedConfigurationReceipt({ launch, reviewedFacts, providerTitle: 'Docker' })
        .facts.find(fact => fact.id === 'image')?.value;
    expect(fromReceipt).toBe(image);
    const stage = screen.findByTestId('machine-presets.table:stage');
    if (!stage) throw new Error('Missing Presets table stage');
    await act(async () => {
        stage.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width, height: 844 } } });
    });

    const rowKey = machinePresetCollectionRowKey(row);
    const cell = screen.findByTestId(`preset-table.image.${rowKey}`);
    if (width === 1440) {
        expect(cell?.findAll(node => node.children.includes(image)).length).toBeGreaterThan(0);
    } else {
        expect(cell).toBeNull();
    }
    expect.soft(screen.getTextContent().split(image)).toHaveLength(2);
    expect(screen.findByTestId(`preset-table.row.${rowKey}`)?.props.accessibilityLabel).toBe(`Docker, ${image}`);
});

it.each([[390, 'account', 'settingsPlugins.surfaces.setupNeedsAccount'], [1440, 'account', 'settingsPlugins.surfaces.setupNeedsAccount'],
    [390, 'cloudRuns', 'machinePresets.cloudRunsEnded'], [1440, 'cloudRuns', 'machinePresets.cloudRunsEnded']] as const)('says on its row what a preset needs, at %i px (%s)', async (width, need, word) => {
    probe.width = width;
    const rows = ['gone', 'fine'].map(id => ({ serverId: 'home-a', presetId: id, title: id, audience: 'Yours',
        preset: createPlainManagedMachinePresetFixture({ id, homeId: 'home', revision: 1, name: id, owner: { kind: 'account', accountId: 'owner' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'cloud' }, schemaVersion: 1, name: 'Guest', choices: {} } }) }));
    const screen = await renderScreen(<MachinePresetsPage grouped={false} activeServerId="home-a"
        sections={[{ ...section, rows } as never]} states={{ 'home-a': { loading: false, value: [] } as never }}
        needsByKey={new Map([[machinePresetCollectionRowKey({ serverId: 'home-a', presetId: 'gone' }), need]])} />);
    onTestFinished(() => screen.unmount());
    expect(screen.getTextContent()).toContain('fine');
    expect(screen.getTextContent().split(word)).toHaveLength(2);
});
