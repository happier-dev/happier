import * as React from 'react';
import { act } from 'react-test-renderer';
import { ListSelectionActionBar } from '@happier-dev/plugin-ui/components';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { PluginProjectionInstalledPackageV2Schema, type PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { measureMountedCollections, renderScreen, standardCleanup } from '@/dev/testkit';
import { activateStorageAccountScope } from '@/dev/testkit/mocks/storage';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';
import type { InstalledPluginEntry } from './model/pluginMarketplaceModel';
import type { PluginsCollectionState } from './model/pluginsCollectionState';
import type { PluginSettingsScreenState } from './model/usePluginSettingsScreenState';

installSettingsViewCommonModuleMocks();
vi.mock('expo-image', () => ({ Image: 'ExpoImage' }));
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
const { InstalledPluginsSection } = await import('./PluginMarketplaceSections');

function installed(pluginId: string, overrides: Partial<InstalledPluginEntry> = {}): InstalledPluginEntry {
    return {
        pluginId, title: pluginId, description: 'Does a thing', version: '1.0.0', enabled: true,
        source: { kind: 'npm', locator: `@acme/${pluginId}` }, install: { mode: 'copy', manifestVersion: '1.0.0' },
        compatibility: { status: 'compatible', diagnostics: [] }, diagnostics: [],
        ...overrides,
    };
}

async function renderInstalled(params: Readonly<{
    collectionState: PluginsCollectionState;
    plugins?: readonly InstalledPluginEntry[];
    presentation?: 'grid' | 'list';
    searchText?: string;
    filtering?: boolean;
    onClearSearch?: () => void;
    onRetry?: () => void;
    onNavigateToPlugin?: (pluginId: string) => void;
    onRunAction?: PluginSettingsScreenState['runInstalledPluginAction'];
    machineCoverageByPluginId?: Readonly<Record<string, string>>;
    projectionByPluginId?: Readonly<Record<string, Readonly<{
        iconAgentId?: string | null;
        contributionKinds?: readonly string[];
        installedPackage?: PluginProjectionInstalledPackageV2;
    }>>>;
    /** Leave what ships with Happier behind its "Show" line, as the page opens. Default: opened. */
    includedClosed?: boolean;
    machineAnswered?: boolean;
}>) {
    const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
    // The Installed collection always renders inside the Plugins page, where sections carry their actions. It is
    // one Collection, which lays its grid out at the width it measured, as the page does on its first layout.
    const screen = await renderScreen(<ListPresentationProvider value="page"><InstalledPluginsSection
        collectionState={params.collectionState}
        installedPlugins={params.plugins ?? []}
        presentation={params.presentation ?? 'grid'}
        searchText={params.searchText ?? ''}
        filtering={params.filtering ?? false}
        machineCoverageByPluginId={params.machineCoverageByPluginId}
        {...(params.machineAnswered === undefined ? {} : { machineAnswered: params.machineAnswered })}
        projectionByPluginId={params.projectionByPluginId as never}
        onClearSearch={params.onClearSearch ?? (() => {})}
        onRetry={params.onRetry ?? (() => {})}
        onAdd={() => {}}
        canRunActions
        isPluginActionInFlight={() => false}
        onNavigateToPlugin={params.onNavigateToPlugin ?? (() => {})}
        onRunAction={params.onRunAction ?? (() => {})}
    /></ListPresentationProvider>);
    await measureMountedCollections(screen);
    if (!params.includedClosed && screen.findByTestId(INCLUDED_ACTION) && !params.filtering) {
        await screen.pressByTestIdAsync(INCLUDED_ACTION);
        await measureMountedCollections(screen);
    }
    return screen;
}

const INCLUDED_ACTION = 'settings.plugins.marketplace.installed:group:included:action';

describe('Installed plugins collection', () => {
    afterEach(standardCleanup);

    it.each(['machine_unavailable', 'action_forbidden'])('discloses original per-plugin cause %s through the settlement presenter', async errorCode => {
        const { Modal } = await import('@/modal');
        const { PluginRoutineOperationSettlementRow } = await import('./PluginMarketplaceSections');
        const screen = await renderScreen(<PluginRoutineOperationSettlementRow scope="installed" settlement={{
            scope: 'installed', pluginId: 'example.compute', outcome: 'failed', message: 'Plugin action failed', errorCode,
        }} />);
        expect(screen.findByTestId('settings.plugins.installed.operationSettlement.details')).not.toBeNull();
        await screen.pressByTestIdAsync('settings.plugins.installed.operationSettlement.details');
        expect(vi.mocked(Modal.alert).mock.calls.at(-1)?.[1]).toContain(errorCode);
    });

    it.each(['update', 'uninstall'] as const)('offers selected %s once and keeps mixed per-plugin outcomes', async action => {
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockResolvedValue(true);
        const onRunAction = vi.fn<PluginSettingsScreenState['runInstalledPluginAction']>(async (_action, pluginId) => ({
            scope: 'installed', pluginId, message: pluginId === 'first' ? 'common.done' : 'machine_unavailable',
            ...(pluginId === 'first' ? {} : { outcome: 'failed', errorCode: 'machine_unavailable' }),
        }));
        const screen = await renderInstalled({ collectionState: 'ready', presentation: 'list',
            plugins: [installed('first'), installed('second'), installed('included', { source: { kind: 'bundled', locator: 'included' } })], onRunAction });
        const collection = screen.findAll(node => node.props.testID === 'settings.plugins.marketplace.installed' && node.props.model).at(0)!;
        expect(collection.props.selection?.multiple).toBeDefined();
        await act(async () => collection.props.selection.multiple.store.setSelectedKeys(['first', 'second']));
        const bars = screen.findAll(node => node.type === ListSelectionActionBar && node.props.testID === 'settings.plugins.installed.selection');
        expect(bars).toHaveLength(1);
        await act(async () => { await bars[0]!.props.onAction(action, ['first', 'second']); });
        expect(onRunAction.mock.calls).toEqual([[action, 'first'], [action, 'second']]);
        expect(screen.getTextContent()).toContain('machine_unavailable');
        expect(screen.findByTestId('settings.plugins.installed.selection.outcome.first')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.installed.selection.outcome.second')).not.toBeNull();
        expect([...collection.props.selection.multiple.store.getSnapshot().selectedKeys]).toEqual(['second']);
        expect(collection.props.selection.multiple.isItemSelectable({ entry: installed('included', { source: { kind: 'bundled', locator: 'included' } }) })).toBe(false);
        if (action === 'uninstall') expect(Modal.confirm).toHaveBeenCalledWith(
            expect.any(String), expect.stringContaining('2'), expect.objectContaining({ destructive: true }));
    });

    it('draws no switch for a plugin the organization decides and says who did', async () => {
        const screen = await renderInstalled({ collectionState: 'ready', plugins: [
            installed('required', { machineEnabled: true, organizationPolicy: { rule: 'required', organization: 'Example' } }),
            installed('blocked', { enabled: false, machineEnabled: true, organizationPolicy: { rule: 'blocked', organization: 'Example' } }),
            installed('optional', { machineEnabled: true }),
        ] });
        const row = (id: string) => screen.findByTestId(`settings.plugins.marketplace.installed.${id}:card`)!;
        const switches = (id: string) => row(id).findAll(node => typeof node.props.onValueChange === 'function').length;
        expect(switches('required')).toBe(0);
        expect(switches('blocked')).toBe(0);
        expect(switches('optional')).toBeGreaterThan(0);
        expect(screen.getTextContent()).toContain('organizationPolicy.managedBy');
        expect(screen.getTextContent()).toContain('organizationPolicy.pluginBlocked');
    });

    it('keeps admitted Agent artwork when the same included items gain their by-kind Machine projection', async () => {
        const active = await activateStorageAccountScope({ serverId: 'server-a', accountId: 'account-a' });
        const agentIds = ['claude', 'codex', 'coderabbit'] as const;
        const plugins = agentIds.map(agentId => {
            const pluginId = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[agentId].pluginId;
            return installed(pluginId, { title: agentId, source: { kind: 'bundled', locator: pluginId } });
        });
        try {
            const flat = await renderInstalled({ collectionState: 'ready', plugins });
            const artwork = (screen: typeof flat, entry: InstalledPluginEntry): unknown => {
                const row = screen.findByTestId(`settings.plugins.marketplace.installed.${entry.pluginId}:card`)!;
                const images = row.findAll(node => (node.type as unknown) === 'img' || (node.type as unknown) === 'ExpoImage');
                expect(images).toHaveLength(1);
                const image = images[0]!;
                return image.props.src ?? image.props.source;
            };
            const sources = await vi.waitFor(() => plugins.map(entry => artwork(flat, entry)));
            await flat.unmount();
            const grouped = await renderInstalled({ collectionState: 'ready', plugins,
                projectionByPluginId: Object.fromEntries(plugins.map((entry, index) => [entry.pluginId, {
                    iconAgentId: agentIds[index], contributionKinds: ['agent'],
                    installedPackage: PluginProjectionInstalledPackageV2Schema.parse({
                        id: entry.pluginId, displayName: entry.title, version: entry.version, enabled: true,
                        source: entry.source,
                    }),
                }])),
            });
            await vi.waitFor(() => {
                for (const [index, entry] of plugins.entries()) {
                    expect(artwork(grouped, entry)).toBe(sources[index]);
                }
            });
        } finally {
            active.dispose();
        }
    });

    it('keeps the switch independent and opens the plugin from the card body', async () => {
        const onNavigateToPlugin = vi.fn();
        const onRunAction = vi.fn();
        const screen = await renderInstalled({ collectionState: 'ready', plugins: [installed('alpha')], onNavigateToPlugin, onRunAction });
        await screen.pressByTestIdAsync('settings.plugins.marketplace.installed.alpha');
        expect(onNavigateToPlugin).toHaveBeenCalledWith('alpha');
        const toggle = screen.findByTestId('settings.plugins.marketplace.installed.alpha.action.disable');
        expect(toggle?.props.disabled).toBe(false);
        // The shared card draws the native control once, outside its body-open target.
        const { Switch } = await import('@/components/ui/forms/Switch');
        expect(screen.root.findAll((node) => node.type === Switch
            && node.props.testID === 'settings.plugins.marketplace.installed.alpha.action.disable')).toHaveLength(1);
        expect(onRunAction).not.toHaveBeenCalled();
        await React.act(async () => { toggle!.props.onValueChange(false); });
        expect(onRunAction).toHaveBeenCalledExactlyOnceWith('disable', 'alpha');
        expect(onNavigateToPlugin).toHaveBeenCalledTimes(1);
    });

    it('controls the bundled Machine setting even when the Account setting makes the plugin inactive', async () => {
        const onRunAction = vi.fn();
        const screen = await renderInstalled({
            collectionState: 'ready', onRunAction,
            plugins: [installed('bundled', { enabled: false, accountEnabled: false, machineEnabled: true,
                source: { kind: 'bundled', locator: 'bundled' } })],
        });
        const toggle = screen.findByTestId('settings.plugins.marketplace.installed.bundled.action.disable')!;
        expect(toggle.props.value).toBe(true);
        expect(toggle.props.disabled).toBe(false);
        // The switch is on, so the row names the scope that keeps the plugin inactive.
        expect(screen.getTextContent()).toContain('settingsPlugins.rowStatus.offInAccount');
        await React.act(async () => { toggle.props.onValueChange(false); });
        expect(onRunAction).toHaveBeenCalledExactlyOnceWith('disable', 'bundled');
    });

    it('puts Review where the switch was for a plugin that needs a decision', async () => {
        const screen = await renderInstalled({
            collectionState: 'ready',
            plugins: [installed('broken', { diagnostics: [{ code: 'x', message: 'Needs a repository to watch' }] })],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.broken.fix')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.broken.action.disable')).toBeNull();
        expect(screen.getTextContent()).toContain('Needs a repository to watch');
    });

    it('keeps last-known plugins while the machine is offline, with every control off', async () => {
        const screen = await renderInstalled({ collectionState: 'offline', plugins: [installed('alpha')] });
        expect(screen.getTextContent()).toContain('settingsPlugins.surfaces.lastKnown');
        expect(screen.findByTestId('settings.plugins.marketplace.installed.alpha.action.disable')?.props.disabled).toBe(true);
    });

    it('says the read failed and offers Retry instead of loading forever', async () => {
        const onRetry = vi.fn();
        const screen = await renderInstalled({ collectionState: 'readFailed', onRetry });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.loading')).toBeNull();
        await screen.pressByTestIdAsync('settings.plugins.marketplace.installed.readFailed-action');
        expect(onRetry).toHaveBeenCalledTimes(1);
    });

    it('names the absence of retained details when an offline machine has no snapshot', async () => {
        const screen = await renderInstalled({ collectionState: 'offline', presentation: 'list' });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.noSnapshot')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.empty')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.loading')).toBeNull();
        const retained = await renderInstalled({ collectionState: 'offline', presentation: 'list', plugins: [installed('alpha')] });
        expect(retained.findByTestId('settings.plugins.marketplace.installed.noSnapshot')).toBeNull();
    });

    it('answers a search that hid every plugin inline, naming it, with Clear', async () => {
        const onClearSearch = vi.fn();
        const screen = await renderInstalled({ collectionState: 'noMatch', searchText: 'jira', onClearSearch });
        expect(screen.getTextContent()).toContain('settingsPlugins.surfaces.noMatch');
        expect(screen.getTextContent()).not.toContain('settingsPlugins.surfaces.emptyTitle');
        await screen.pressByTestIdAsync('settings.plugins.marketplace.installed.clearSearch');
        expect(onClearSearch).toHaveBeenCalledTimes(1);
    });

    it('lists the same plugins as rows with the same targets', async () => {
        const onNavigateToPlugin = vi.fn();
        const screen = await renderInstalled({ collectionState: 'ready', presentation: 'list', plugins: [installed('alpha')], onNavigateToPlugin });
        await screen.pressByTestIdAsync('settings.plugins.marketplace.installed.alpha');
        expect(onNavigateToPlugin).toHaveBeenCalledWith('alpha');
        expect(screen.findByTestId('settings.plugins.marketplace.installed.alpha.action.disable')).not.toBeNull();
    });

    it('lists what ships with Happier as its own section below the plugins the user added', async () => {
        const bundled = (pluginId: string) => installed(pluginId, { version: '0.0.0', source: { kind: 'bundled', locator: pluginId } });
        const screen = await renderInstalled({ collectionState: 'ready', plugins: [installed('mine'), bundled('claude'), bundled('codex')] });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.mine')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.codex')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.included.toggle')).toBeNull();
        expect(screen.getTextContent()).not.toContain('0.0.0');
    });

    it('shows included plugins as cards in the grid, each with where it runs unless it needs attention', async () => {
        const bundled = (pluginId: string, overrides: Partial<InstalledPluginEntry> = {}) => installed(pluginId, {
            source: { kind: 'bundled', locator: pluginId }, ...overrides,
        });
        const screen = await renderInstalled({
            collectionState: 'ready',
            presentation: 'grid',
            plugins: [bundled('claude'), bundled('codex', { enabled: false })],
            machineCoverageByPluginId: { claude: 'On 3 machines', codex: 'On 2 machines' },
        });
        const cards = [...new Set(screen.root.findAll((node) => typeof node.props.testID === 'string'
            && node.props.testID.endsWith(':card')).map((card) => card.props.testID as string))];
        expect(cards).toEqual([
            'settings.plugins.marketplace.installed.claude:card',
            'settings.plugins.marketplace.installed.codex:card',
        ]);
        const text = screen.getTextContent();
        expect(text).toContain('On 3 machines');
        // A plugin switched off on this machine says so rather than where else it runs.
        expect(text).not.toContain('On 2 machines');
    });

    it('gives every grid card its status footer without repeating its source or inventing a purpose', async () => {
        const bundled = (pluginId: string, overrides: Partial<InstalledPluginEntry> = {}) => installed(pluginId, {
            source: { kind: 'bundled', locator: pluginId }, ...overrides,
        });
        const screen = await renderInstalled({
            collectionState: 'ready',
            presentation: 'grid',
            plugins: [installed('mine'), bundled('claude', { description: null }), bundled('codex', { enabled: false })],
            machineCoverageByPluginId: { mine: 'On 3 machines' },
        });
        const { t } = await import('@/text');
        const text = screen.getTextContent();
        // The section header names the source once; its cards do not repeat it.
        expect(text.split(t('settingsPlugins.rowSource.bundled'))).toHaveLength(2);
        // A healthy included plugin's switch conveys its setting without repeated status text.
        expect(text).not.toContain(t('settingsPlugins.rowStatus.enabled'));
        expect(text).toContain(t('settingsPlugins.rowStatus.disabled'));
        expect(text).toContain('On 3 machines');
        // The empty description declares the two-line slot, not invented copy.
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude:description')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.mine:description')).not.toBeNull();
    });

    it('keeps an Account installation whose machine has not described it quiet, never loading forever', async () => {
        const observed = installed('elsewhere', {
            source: { kind: 'bundled', locator: '' }, install: { mode: 'observed', manifestVersion: '' },
            accountInstallations: [{ declarationState: 'preparing' }] as never,
        });
        const screen = await renderInstalled({ collectionState: 'ready', presentation: 'grid', plugins: [observed] });
        const { t } = await import('@/text');
        const text = screen.getTextContent();
        // In the Installed view, "Installed" on every card says nothing; it never reads as loading either.
        expect(text).not.toContain(t('settingsPlugins.surfaces.installed'));
        expect(text).not.toContain(t('common.loading'));
    });

    // Every card carries the Enabled switch in its footer (lab cplugins G1/G2), decided by the same owner as the
    // detail head: an Account installation this machine has not described shows it, unavailable (ORCH 2026-12-05).
    it('gives an Account installation card the same Enabled switch the detail head decides, unavailable here', async () => {
        const observed = installed('elsewhere', {
            source: { kind: 'bundled', locator: '' }, install: { mode: 'observed', manifestVersion: '' },
            accountInstallations: [{ declarationState: 'preparing' }] as never,
        });
        const { resolveInstalledPluginEnablementToggle } = await import('./model/pluginMarketplaceModel');
        const decided = resolveInstalledPluginEnablementToggle(observed);
        const screen = await renderInstalled({ collectionState: 'ready', presentation: 'grid', plugins: [observed] });
        const toggle = screen.findByTestId(`settings.plugins.marketplace.installed.elsewhere.action.${decided.action}`);
        expect(toggle).not.toBeNull();
        expect(toggle?.props.value).toBe(decided.value);
        expect(toggle?.props.disabled).toBe(true);
    });

    it('draws a card with no purpose without an empty description band, while healthy list rows stay quiet', async () => {
        const bundled = installed('quiet', { description: null, source: { kind: 'bundled', locator: 'quiet' } });
        const described = await renderInstalled({ collectionState: 'ready', plugins: [{ ...bundled, description: 'Does a thing' }] });
        const undescribed = await renderInstalled({ collectionState: 'ready', plugins: [bundled] });
        expect(described.findByTestId('settings.plugins.marketplace.installed.quiet:description')).not.toBeNull();
        expect(undescribed.findByTestId('settings.plugins.marketplace.installed.quiet:description')).toBeNull();
        const { t } = await import('@/text');
        expect(undescribed.getTextContent()).not.toContain(t('settingsPlugins.rowStatus.enabled'));
        const list = await renderInstalled({ collectionState: 'ready', presentation: 'list', plugins: [bundled] });
        expect(list.getTextContent()).not.toContain(t('settingsPlugins.rowStatus.enabled'));
    });

    it('shelves what ships with Happier by the kind of thing it adds, after what the user added', async () => {
        const bundled = (pluginId: string) => installed(pluginId, { description: null, source: { kind: 'bundled', locator: pluginId } });
        const screen = await renderInstalled({
            collectionState: 'ready',
            presentation: 'grid',
            plugins: [bundled('github'), installed('mine'), bundled('claude'), bundled('quiet'), bundled('auggie')],
            projectionByPluginId: {
                auggie: { contributionKinds: ['agent'] },
                claude: { contributionKinds: ['managedDependencies', 'agent'] },
                github: { contributionKinds: ['scmHostingProviders'] },
                quiet: { contributionKinds: [] },
            },
        });
        const { t } = await import('@/text');
        const text = screen.getTextContent();
        const at = (label: string) => text.indexOf(label);
        const agents = t('settingsPlugins.surfaces.kinds.agent');
        const codeHosting = t('settingsPlugins.surfaces.kinds.scmHostingProviders');
        const other = t('settingsPlugins.surfaces.kinds.other');
        // Added first, then the included line, then one shelf per kind in the kinds' order, then the rest.
        const lastAt = (label: string) => text.lastIndexOf(label);
        expect(at(t('settingsPlugins.surfaces.addedGroup'))).toBeGreaterThanOrEqual(0);
        expect(at(t('settingsPlugins.rowSource.bundled'))).toBeGreaterThan(at(t('settingsPlugins.surfaces.addedGroup')));
        expect(lastAt(agents)).toBeGreaterThan(at(t('settingsPlugins.rowSource.bundled')));
        expect(lastAt(codeHosting)).toBeGreaterThan(lastAt(agents));
        expect(at(other)).toBeGreaterThan(lastAt(codeHosting));
        // The shelf names the kind; a card never repeats it as its purpose.
        const description = (pluginId: string) => screen.findByTestId(`settings.plugins.marketplace.installed.${pluginId}:description`);
        expect(description('auggie')).toBeNull();
        expect(description('github')).toBeNull();
    });

    it('opens on the plugins the user added, with what ships with Happier behind one quiet line', async () => {
        const bundled = (pluginId: string) => installed(pluginId, { description: null, source: { kind: 'bundled', locator: pluginId } });
        const screen = await renderInstalled({
            collectionState: 'ready',
            includedClosed: true,
            plugins: [installed('mine'), bundled('claude'), bundled('auggie'), bundled('github')],
            projectionByPluginId: {
                auggie: { contributionKinds: ['agent'] }, claude: { contributionKinds: ['agent'] },
                github: { contributionKinds: ['scmHostingProviders'] },
            },
        });
        const { t } = await import('@/text');
        expect(screen.findByTestId('settings.plugins.marketplace.installed.mine')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.github')).toBeNull();
        const text = screen.getTextContent();
        // The line names what it holds: the kinds, once.
        expect(text).toContain(t('settingsPlugins.rowSource.bundled'));
        expect(text.split(t('settingsPlugins.surfaces.kinds.scmHostingProviders'))).toHaveLength(2);
        const includedCount = () => screen.findByTestId('settings.plugins.marketplace.installed:shelf:included')!
            .findAll((node) => node.props.children === '3');
        // Closed, the number of all included plugins stands once, in the action that shows them.
        expect(screen.findByTestId(INCLUDED_ACTION)!.findAll((node) =>
            node.props.children === t('settingsPlugins.surfaces.includedShow', { count: 3 })).length).toBeGreaterThan(0);
        expect(includedCount()).toHaveLength(0);

        await screen.pressByTestIdAsync(INCLUDED_ACTION);
        await measureMountedCollections(screen);
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.github')).not.toBeNull();
        // Open, the action no longer says it, so the title counts all of them, even those in separate kind shelves.
        expect(includedCount().length).toBeGreaterThan(0);
    });

    it('never leaves the closed included line empty: with no kinds known it names what it holds', async () => {
        const bundled = (pluginId: string, title: string) => installed(pluginId, { title, description: null, source: { kind: 'bundled', locator: pluginId } });
        const screen = await renderInstalled({
            collectionState: 'ready',
            includedClosed: true,
            plugins: [bundled('claude', 'Claude Code'), bundled('codex', 'Codex'), bundled('github', 'GitHub'), bundled('fly', 'Fly Machines'), bundled('ollama', 'Ollama')],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).toBeNull();
        const text = screen.getTextContent();
        expect(text).toContain('Claude Code');
        expect(text).toContain('Codex');
        expect(text).toContain('GitHub');
        expect(text).not.toContain('Ollama');
    });

    it('says quietly that none was added, and still keeps the included ones one press away', async () => {
        const screen = await renderInstalled({
            collectionState: 'ready',
            includedClosed: true,
            plugins: [installed('claude', { source: { kind: 'bundled', locator: 'claude' } })],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.nothingAdded')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.empty')).toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).toBeNull();
        await screen.pressByTestIdAsync(INCLUDED_ACTION);
        await measureMountedCollections(screen);
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).not.toBeNull();
    });

    it('never claims nothing was added while the machine is offline', async () => {
        const screen = await renderInstalled({
            collectionState: 'offline',
            includedClosed: true,
            plugins: [installed('claude', { source: { kind: 'bundled', locator: 'claude' } })],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.nothingAdded')).toBeNull();
    });

    it('never claims nothing was added when the machine could not describe its plugins', async () => {
        const screen = await renderInstalled({
            collectionState: 'ready',
            includedClosed: true,
            machineAnswered: false,
            plugins: [installed('claude', { source: { kind: 'bundled', locator: 'claude' } })],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.nothingAdded')).toBeNull();
    });

    it('leads each included shelf with the plugins that say what they are for, so tiles share rows', async () => {
        const bundled = (pluginId: string, description: string | null) => installed(pluginId, { description, source: { kind: 'bundled', locator: pluginId } });
        const screen = await renderInstalled({
            collectionState: 'ready',
            plugins: [bundled('alpha', null), bundled('beta', 'Does beta'), bundled('gamma', null), bundled('delta', 'Does delta')],
            projectionByPluginId: Object.fromEntries(['alpha', 'beta', 'gamma', 'delta'].map((id) => [id, { contributionKinds: ['agent'] }])),
        });
        const cards = [...new Set(screen.root.findAll((node) => typeof node.props.testID === 'string'
            && node.props.testID.endsWith(':card')).map((card) => card.props.testID as string))]
            .map((id) => id.replace('settings.plugins.marketplace.installed.', '').replace(':card', ''));
        expect(cards).toEqual(['beta', 'delta', 'alpha', 'gamma']);
    });

    it('shows the included plugins, not an empty page, when only those are installed', async () => {
        const screen = await renderInstalled({
            collectionState: 'ready',
            plugins: [installed('claude', { source: { kind: 'bundled', locator: 'claude' } })],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).not.toBeNull();
    });

    it('opens the included group while a search or filter is on, so a match is never hidden', async () => {
        const screen = await renderInstalled({
            collectionState: 'ready',
            filtering: true,
            searchText: 'cla',
            plugins: [installed('claude', { source: { kind: 'bundled', locator: 'claude' } })],
        });
        expect(screen.findByTestId('settings.plugins.marketplace.installed.claude')).not.toBeNull();
        expect(screen.findByTestId('settings.plugins.marketplace.installed.nothingAdded')).toBeNull();
    });

    it('retains installed row and selection identities across unrelated parent re-renders', async () => {
        const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
        const plugins = [installed('alpha'), installed('beta')];
        const noop = () => {};
        const isInFlight = () => false;
        let rerenderParent!: () => void;
        function Wrapper() {
            const [, setTick] = React.useState(0);
            rerenderParent = () => setTick((n) => n + 1);
            return (
                <ListPresentationProvider value="page">
                    <InstalledPluginsSection
                        collectionState="ready"
                        installedPlugins={plugins}
                        presentation="list"
                        searchText=""
                        filtering={false}
                        onClearSearch={noop}
                        onRetry={noop}
                        onAdd={noop}
                        canRunActions
                        isPluginActionInFlight={isInFlight}
                        onNavigateToPlugin={noop}
                        onRunAction={noop}
                    />
                </ListPresentationProvider>
            );
        }
        const screen = await renderScreen(<Wrapper />);
        const getCollection = () => screen.findAll(node => node.props.testID === 'settings.plugins.marketplace.installed' && node.props.model).at(0)!;
        const firstItems = getCollection().props.model.items;
        const firstSelection = getCollection().props.selection;

        await act(async () => { rerenderParent(); });
        await act(async () => { rerenderParent(); });

        expect(getCollection().props.model.items).toBe(firstItems);
        expect(getCollection().props.selection).toBe(firstSelection);
    });
});
