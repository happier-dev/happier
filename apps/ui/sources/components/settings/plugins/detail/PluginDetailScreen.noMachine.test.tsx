import * as React from 'react';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PluginPortableReleaseManifestV1Schema, type PluginMachineMaterializationV1, type PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { CompactAppDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { createPluginAccountAvailabilityReaderStore, type PluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/reader';
import { readIndexedBundledDeclarationManifest } from '../../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createMachineAdministrationTargetSelectionFixture } from '@/dev/testkit/fixtures/machineAdministrationTargetSelectionFixtures';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { PluginSettingsScreenState } from '../model/usePluginSettingsScreenState';

installSettingsViewCommonModuleMocks();
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
const account = vi.hoisted(() => ({
    reader: null as PluginAccountAvailabilityReader | null, destinations: [] as CompactAppDestination[], activate: vi.fn(),
}));
// The Home's plugin inventory and the shell's destinations arrive from outside this page.
vi.mock('@/sync/domains/plugins/availability/projection', async original => ({
    ...await original<typeof import('@/sync/domains/plugins/availability/projection')>(),
    useActivePluginAccountAvailabilityReader: () => account.reader,
}));
vi.mock('@/components/appShell/destinations/compactAppDestinationCatalog', async original => ({
    ...await original<typeof import('@/components/appShell/destinations/compactAppDestinationCatalog')>(),
    useCompactAppDestinations: () => account.destinations,
    useActivateAppDestination: () => account.activate,
}));
afterEach(async () => {
    await standardCleanup();
    account.reader = null;
    account.destinations = [];
    account.activate.mockClear();
});

const { PluginDetailView } = await import('./PluginDetailScreen');
const { pluginNeedsMachine } = await import('../model/pluginNeedsMachine');
const { PluginDetailInvocationLogsUnavailableSection } = await import('./PluginDetailInvocationLogsSection');
const { PluginMachineMatrixSection } = await import('../machines/PluginMachineMatrixSection');
const { BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION } = await import('@/agents/registry/generatedBundledPluginEntries');

function unselectedState(need: Readonly<{ kind: 'choose' | 'noMachine' }>): PluginSettingsScreenState {
    const unselected = {
        installedPluginById: new Map(),
        installedPlugins: [],
        pluginProjectionById: {},
        readOnlySnapshotNotice: { reason: 'noTarget', need },
        pluginTruthSettled: true,
        refreshPluginTruth: vi.fn(async () => {}),
        administrationTargetSelection: createMachineAdministrationTargetSelectionFixture({
            machines: need.kind === 'choose' ? [{ machineId: 'studio', displayName: 'Studio' }] : [], selectedMachineId: null,
        }),
    } satisfies Pick<PluginSettingsScreenState, 'installedPluginById' | 'installedPlugins' | 'pluginProjectionById'
        | 'readOnlySnapshotNotice' | 'pluginTruthSettled' | 'refreshPluginTruth' | 'administrationTargetSelection'>;
    // Boundary fixture: this no-target arm reads only the typed fields above.
    return unselected as unknown as PluginSettingsScreenState;
}

/** The declaration this App ships for a plugin, as the Account answers it. */
function shippedManifest(name: string): PluginPortableReleaseManifestV1 {
    return PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(
        resolve(import.meta.dirname, `../../../../../../cli/assets/bundled-plugin-manifests/${name}.json`)));
}

/** The included plugins on this page all name their description by key. */
function shippedDescription(pluginId: string): string {
    const description = BUNDLED_FIRST_PARTY_PLUGIN_PRESENTATION[pluginId]?.description;
    if (!description || typeof description === 'string') throw new Error(`Missing localized description: ${pluginId}`);
    return description.fallback;
}

function reported(declaration: PluginPortableReleaseManifestV1): PluginMachineMaterializationV1 {
    return { pluginId: declaration.id, version: declaration.version, serverIdentityId: 'server-a', machineId: 'studio',
        materializationId: 'studio-copy', sourceClass: 'versionedArchive', portableRelease: true, uiArtifacts: [],
        enabled: true, trustState: 'trusted', observedAt: 1 };
}

function answerAccount(name: string, reportedByComputer = false): string {
    const declaration = shippedManifest(name);
    account.reader = {
        ...createPluginAccountAvailabilityReaderStore().bind({ serverId: 'server-a', accountId: 'account-a' }),
        readCurrentSettingsDeclaration: () => ({ kind: 'available', availabilityCursor: 1, declaration }),
        readMaterializations: () => ({ kind: 'available', availabilityCursor: 1, intentReads: [], snapshots: [],
            materializations: reportedByComputer ? [reported(declaration)] : [] }),
    } as PluginAccountAvailabilityReader;
    return declaration.id;
}

function appPage(pluginId: string, localId: string, title: string, contextual?: true): CompactAppDestination {
    return { contextual, kind: 'plugin', container: 'appPage', id: `plugin:${pluginId}:${localId}`, destination: { pluginId, localId },
        title, icon: 'puzzle-piece', order: 0, placement: { kind: 'rail', region: 'plugins' }, activation: 'navigate',
        routePath: `/plugins/${pluginId}/${localId}`, availability: 'available' };
}

const renderPage = (pluginId: string, state = unselectedState({ kind: 'noMachine' })) => renderScreen(
    <ListPresentationProvider value="page" pageNoticeActive={false}>
        <PluginDetailView pluginId={pluginId} state={state} presentation="page" />
    </ListPresentationProvider>,
);

describe('a plugin that ships with Happier, in a Home with no computer', () => {
    it('says what it does, with nothing about computers, logs or erasing on show', async () => {
        const id = answerAccount('klipy');
        const screen = await renderPage(id);
        const text = screen.getTextContent();
        expect(text).toContain('KLIPY');
        expect(text).toContain(shippedDescription(id));
        expect(text).not.toContain('common.unavailable');
        // GIF search runs from the App: nothing to add first.
        expect(screen.findByTestId('settings.plugins.detail.readOnlySnapshot')).toBeNull();
        expect(screen.findAllByType(PluginMachineMatrixSection)).toHaveLength(0);
        expect(screen.findAllByType(PluginDetailInvocationLogsUnavailableSection)).toHaveLength(0);
        expect(screen.findByTestId(`settings.plugins.detail.${id}.accountDataErase`)).toBeNull();
        await screen.pressByTestIdAsync(`settings.plugins.detail.${id}.technicalDetails.header`);
        expect(screen.getTextContent()).toContain(id);
        expect(screen.findByTestId(`settings.plugins.detail.${id}.accountDataErase`)).not.toBeNull();
    });

    it('asks for a computer when the plugin does nothing without one', async () => {
        const id = answerAccount('channels');
        account.destinations = [appPage(id, 'conversations', 'Channels')];
        const screen = await renderPage(id);
        expect(screen.findByTestId('settings.plugins.detail.readOnlySnapshot')).not.toBeNull();
        // Its page would only ask for the same computer.
        expect(screen.findByTestId(`settings.plugins.detail.${id}.open`)).toBeNull();
    });

    it('leads to the page the App has for it when that page works without a computer', async () => {
        const id = answerAccount('triage');
        const destination = appPage(id, 'triage', 'PRs & Issues');
        account.destinations = [destination];
        const screen = await renderPage(id);
        expect(screen.findByTestId('settings.plugins.detail.readOnlySnapshot')).toBeNull();
        await screen.pressByTestIdAsync(`settings.plugins.detail.${id}.open`);
        expect(account.activate).toHaveBeenCalledWith(destination);
    });

    it('does not offer a page that only shows something chosen elsewhere', async () => {
        const id = answerAccount('scm-github');
        account.destinations = [appPage(id, 'github-resource-run', 'Workflow run', true)];
        const screen = await renderPage(id);
        expect(screen.findByTestId(`settings.plugins.detail.${id}.open`)).toBeNull();
    });

    it('keeps where it is installed once a computer has reported it', async () => {
        const screen = await renderPage(answerAccount('klipy', true));
        expect(screen.findAllByType(PluginMachineMatrixSection)).toHaveLength(1);
        expect(screen.findByTestId('settings.plugins.detail.happier.klipy.accountDataErase')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('common.unavailable');
    });
});

describe('which shipped plugins need a computer', () => {
    it.each([
        ['channels', true], ['social', false], ['database-workbench', false], ['telemetry', true], ['document-previews', true],
        ['klipy', false], ['triage', false], ['design', false], ['linear', false], ['scm-github', false], ['deploy-railway', false],
    ])('%s: %s', (name, needed) => {
        expect(pluginNeedsMachine(shippedManifest(name))).toBe(needed);
    });
});

describe('plugin detail with no Machine chosen', () => {
    it('keeps the plugin id under Technical details when the Home has no Machine to choose', async () => {
        const screen = await renderPage(answerAccount('channels'));
        expect(screen.findByTestId('settings.plugins.detail.happier.channels.recoveryHeader')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.detail.readOnlySnapshot')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.detail.administration.target.chip')).toBeNull();
        expect(screen.getTextContent()).toContain('Channels');
        expect(screen.getTextContent()).not.toContain('happier.channels');
        await screen.pressByTestIdAsync('settings.plugins.detail.happier.channels.technicalDetails.header');
        expect(screen.getTextContent()).toContain('happier.channels');
    });

    it('keeps the plugin named and the Machine choice on the page that asks for it', async () => {
        const state = unselectedState({ kind: 'choose' });
        const screen = await renderScreen(
            <ListPresentationProvider value="page" pageNoticeActive={false}>
                <PluginDetailView pluginId="happier.channels" state={state} presentation="page" />
            </ListPresentationProvider>,
        );
        expect(screen.findByTestId('settings.plugins.detail.happier.channels.recoveryHeader')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Channels');
        expect(screen.findByTestId('settings.plugins.detail.administration.target.chip')).not.toBeNull();
    });
});
