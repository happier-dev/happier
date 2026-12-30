import * as React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderInCollectionLayout, renderScreen, type CollectionLayoutHarnessMode } from '@/dev/testkit';
import { findLast } from '@/utils/findLast';
import {
    installPromptTemplatesCommonModuleMocks,
    promptTemplatesRouterPushSpy,
} from '../templates/promptTemplatesScreenTestHelpers';


Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const routerReplaceSpy = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => ({ setOptions: vi.fn() }));
const pathnameState = vi.hoisted(() => ({ value: '/settings/prompts/templates' }));

installPromptTemplatesCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            ScrollView: 'ScrollView',
            View: 'View',
            Platform: {
                OS: 'web',
                select: ({ web, default: defaultValue }: { web?: unknown; default?: unknown }) =>
                    web ?? defaultValue,
            },
        });
    },
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock({
            theme: {
                colors: {
                    groupped: { background: 'white' },
                    accent: { blue: '#00f' },
                    textSecondary: '#999',
                },
            },
        });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const routerMock = createExpoRouterMock({
            router: { push: promptTemplatesRouterPushSpy, replace: routerReplaceSpy },
            pathname: () => pathnameState.value,
            navigation,
        });
        return routerMock.module;
    },
    modal: async () => vi.importActual('@/modal'),
    text: async () => vi.importActual('@/text'),
    storage: importOriginal => importOriginal(),
});

vi.mock('@/components/ui/popover', async importOriginal =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));

const { storage } = await import('@/sync/domains/state/storageStore');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { applyPromptLibraryCatalogSnapshot, resetPromptLibraryCatalogSnapshotsForTests } = await import('@/sync/store/settings/promptLibraryCatalogSnapshot');
const { resetPromptLibraryCatalogEngineForTests } = await import('@/sync/engine/settings/promptLibraryCatalogEngine');
const scope = { serverId: 'prompt-collection-home', accountId: 'prompt-collection-account' };

vi.mock('@expo/vector-icons', () => ({
    Ionicons: 'Ionicons',
}));


async function renderIndex(mode: CollectionLayoutHarnessMode) {
    const { PromptCollectionIndex } = await import('./PromptCollectionList');
    return renderInCollectionLayout(<PromptCollectionIndex kind="template" />, mode);
}

describe('PromptCollectionIndex', () => {
    beforeEach(() => {
        resetPromptLibraryCatalogEngineForTests();
        resetPromptLibraryCatalogSnapshotsForTests();
        for (const id of Object.keys(storage.getState().artifacts)) storage.getState().deleteArtifact(id);
        storage.setState({ settings: settingsDefaults, settingsVersion: 7, settingsScope: scope, profileScope: scope, isDataReady: true, artifactsLoaded: true, artifacts: {} });
        publishAppliedActiveServerSnapshot({ serverId: scope.serverId, serverUrl: 'https://prompt-collection.invalid', generation: 1 });
        applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 4,
            record: { key: 'invocations', value: { v: 1, entries: [{ id: 'template-1', token: '/daily', title: 'Daily',
                target: { kind: 'doc', artifactId: 'doc-1' }, behavior: 'insert', allowArgs: false, availableIn: 'global' }] } } }],
            tombstones: [], diagnostics: [] }, rawSettings: {}, sourceSettingsVersion: 7 }, true);
        promptTemplatesRouterPushSpy.mockClear();
        routerReplaceSpy.mockClear();
        pathnameState.value = '/settings/prompts/templates';
    });

    it('beside the rail, lands on an item instead of leaving the detail empty', async () => {
        const screen = await renderIndex('split');

        const redirect = screen.findAllByType('Redirect' as never)[0] as unknown as { props: { href: string } } | undefined;
        expect(redirect?.props.href).toBe('/settings/prompts/templates/template-1');
    });

    it('where no rail shows, lists the templates with their command and adds a draft from the header', async () => {
        const screen = await renderIndex('stacked');

        const row = screen.tree.root.findAll((node) => node.props?.testID === 'promptLibrary.collection.template.row.template-1')[0];
        expect(row?.props.title).toBe('Daily');
        expect(row?.props.subtitle).toBe('/daily');
        // The row offers the template it opens to the workspace (open in tab/split, drag).
        const { WorkspaceDestinationRow } = await import('@/components/appShell/workspace/WorkspaceDestinationRow');
        expect(screen.tree.root.findAllByType(WorkspaceDestinationRow).map(node => node.props.href))
            .toContain('/settings/prompts/templates/template-1');

        await act(async () => {
            screen.findByTestId('promptLibrary.collection.template.add')?.props.onPress();
        });
        expect(promptTemplatesRouterPushSpy).toHaveBeenCalledWith('/settings/prompts/templates/new');
    });

    it('on a phone, offers New template in words in the page menu and to the tab bar\'s "+"', async () => {
        const { PromptCollectionIndex } = await import('./PromptCollectionList');
        const { NavigationTitleChromeProvider } = await import('@/components/ui/layout/PageHeader');
        const { readPageCreateAction } = await import('@/components/navigation/mobile/chrome/pageCreateAction');
        const { t } = await import('@/text');
        navigation.setOptions.mockClear();
        await renderInCollectionLayout(
            <NavigationTitleChromeProvider showsTitle><PromptCollectionIndex kind="template" /></NavigationTitleChromeProvider>, 'stacked');
        const options = findLast(navigation.setOptions.mock.calls.map(([value]) => value as { headerRight?: () => React.ReactElement }), value => value.headerRight !== undefined)!;
        // The navigator mounts the bar outside the page.
        const bar = await renderScreen(options.headerRight!());
        const menu = bar.tree.root.findAll(node => typeof node.type !== 'string' && Array.isArray(node.props.actions))[0]!;
        expect(menu.props.content).toBeUndefined();
        expect(menu.props.actions.map((action: { title: string }) => action.title)).toEqual([t('promptLibrary.surface.addTemplate')]);
        await act(async () => { await menu.props.actions[0].onSelect(); });
        expect(promptTemplatesRouterPushSpy).toHaveBeenCalledWith('/settings/prompts/templates/new');
        // Nothing of the page is mounted in the closed menu, so the page itself lends the bar's "+" its action.
        promptTemplatesRouterPushSpy.mockClear();
        expect(readPageCreateAction()).toMatchObject({ label: t('promptLibrary.surface.addTemplate') });
        await act(async () => { readPageCreateAction()!.onPress(); });
        expect(promptTemplatesRouterPushSpy).toHaveBeenCalledWith('/settings/prompts/templates/new');
    });

    it.each(['stacked', 'split'] as const)('does not report an empty %s collection before the authoritative catalog arrives', async (mode) => {
        resetPromptLibraryCatalogSnapshotsForTests();
        const screen = await renderIndex(mode);
        expect(screen.findByTestId('promptLibrary.collection.template.empty') !== null).toBe(false);
        expect(screen.findByTestId('promptLibrary.collection.template.readState-loading-spinner')).not.toBeNull();
        expect(screen.findAllByType('Redirect' as never)).toHaveLength(0);

        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 5,
                record: { key: 'invocations', value: { v: 1, entries: [{ id: 'template-1', token: '/daily', title: 'Daily',
                    target: { kind: 'doc', artifactId: 'doc-1' }, behavior: 'insert', allowArgs: false, availableIn: 'global' }] } } }],
                tombstones: [], diagnostics: [] }, rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        if (mode === 'stacked') {
            expect(screen.findByTestId('promptLibrary.collection.template.row.template-1')).not.toBeNull();
        } else {
            const redirect = screen.findAllByType('Redirect' as never)[0] as unknown as { props: { href: string } } | undefined;
            expect(redirect?.props.href).toBe('/settings/prompts/templates/template-1');
        }

        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 6,
                record: { key: 'invocations', value: { v: 1, entries: [] } } }], tombstones: [], diagnostics: [] },
                rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        expect(screen.findByTestId('promptLibrary.collection.template.empty')).not.toBeNull();
        expect(screen.findByTestId('promptLibrary.collection.template.empty-scene')).not.toBeNull();
    });

    it('groups Documents using the loaded owner facts and filters both the rail and narrow page', async () => {
        const { PromptCollectionIndex, PromptCollectionRail } = await import('./PromptCollectionList');
        const { t } = await import('@/text');
        const base = { isDecrypted: true as const, body: '', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        storage.getState().applyArtifacts([
            { ...base, id: 'release-doc', title: 'Release notes', header: { kind: 'prompt_doc.v2', title: 'Release notes' },
                owner: { kind: 'team', teamId: 'release-team' }, ownerDisplayName: 'Release', access: 'view' },
            { ...base, id: 'personal-doc', title: 'Personal notes', header: { kind: 'prompt_doc.v2', title: 'Personal notes' },
                access: 'owner' },
            ...Array.from({ length: 10 }, (_, index) => ({
                ...base, id: `journal-${index}`, title: `Journal ${index}`,
                header: { kind: 'prompt_doc.v2', title: `Journal ${index}` }, access: 'owner' as const,
            })),
        ]);
        pathnameState.value = '/settings/prompts/docs';
        const rail = await renderInCollectionLayout(<PromptCollectionRail kind="doc" />, 'split');
        const page = await renderInCollectionLayout(<PromptCollectionIndex kind="doc" />, 'stacked');
        const key = 'promptLibrary.collection.doc';
        for (const screen of [rail, page]) {
            expect(screen.getTextContent()).toContain(t('crews.fromTeam', { name: 'Release' }));
            await screen.pressByTestIdAsync(key + '.ownerFilter');
            await screen.pressByTestIdAsync(key + '.ownerFilter:team:release-team');
            expect(screen.findByTestId(key + '.row.release-doc')).not.toBeNull();
            expect(screen.findByTestId(key + '.row.personal-doc')).toBeNull();
            const search = (value: string) => act(async () => {
                const input = screen.find(node => node.props?.testID === key + '.search'
                    && typeof node.props.onChangeText === 'function');
                input.props.onChangeText(value);
            });
            await search('Personal');
            expect.soft(screen.findByTestId(key + '.ownerFilter')).not.toBeNull();
            expect.soft(screen.findByTestId(key + '.row.personal-doc')).toBeNull();
            expect.soft(screen.getTextContent()).toContain(t('common.noMatches'));
            await search('');
            expect.soft(screen.findByTestId(key + '.row.release-doc')).not.toBeNull();
            expect.soft(screen.findByTestId(key + '.row.personal-doc')).toBeNull();
            await screen.unmount();
        }
        await act(async () => storage.getState().deleteArtifact('release-doc'));
        const personalRail = await renderInCollectionLayout(<PromptCollectionRail kind="doc" />, 'split');
        const personalPage = await renderInCollectionLayout(<PromptCollectionIndex kind="doc" />, 'stacked');
        for (const screen of [personalRail, personalPage]) {
            expect(screen.findByTestId(key + '.ownerFilter')).toBeNull();
            expect(screen.findByTestId(key + '.row.personal-doc')).not.toBeNull();
            await screen.unmount();
        }
    });

    it('names the person who shared a prompt on its row, and nobody on own or Team rows', async () => {
        const { PromptCollectionIndex, PromptCollectionRail } = await import('./PromptCollectionList');
        const base = { isDecrypted: true as const, body: '', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
        const doc = (id: string) => ({ ...base, id, title: id, header: { kind: 'prompt_doc.v2', title: id } });
        storage.getState().applyArtifacts([
            { ...doc('own-doc'), access: 'owner', ownerDisplayName: 'Leeroy' },
            { ...doc('shared-doc'), access: 'view', owner: { kind: 'account', accountId: 'maya' }, ownerDisplayName: 'Maya Rowan' },
            { ...doc('team-doc'), access: 'view', owner: { kind: 'team', teamId: 'release-team' }, ownerDisplayName: 'Release' },
        ]);
        pathnameState.value = '/settings/prompts/docs';
        for (const screen of [
            await renderInCollectionLayout(<PromptCollectionRail kind="doc" />, 'split'),
            await renderInCollectionLayout(<PromptCollectionIndex kind="doc" />, 'stacked'),
        ]) {
            const subtitle = (id: string) => screen.find(node => node.props?.testID === `promptLibrary.collection.doc.row.${id}`
                && node.props.title === id).props.subtitle;
            expect(subtitle('shared-doc')).toBe('Maya Rowan');
            expect(subtitle('own-doc')).toBeUndefined();
            expect(subtitle('team-doc')).toBeUndefined();
            await screen.unmount();
        }
    });

    it('does not report an empty authored collection before its artifact read completes', async () => {
        storage.setState({ artifactsLoaded: false, artifactBrowserLoaded: false,
            artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: [] });
        const { PromptCollectionIndex } = await import('./PromptCollectionList');
        const screen = await renderInCollectionLayout(<PromptCollectionIndex kind="doc" />, 'stacked');
        expect(screen.findByTestId('promptLibrary.collection.doc.empty') !== null).toBe(false);
        expect(screen.findByTestId('promptLibrary.collection.doc.readState-loading-spinner')).not.toBeNull();
        await act(async () => { storage.setState({ artifactsLoaded: true }); });
        expect(screen.findByTestId('promptLibrary.collection.doc.empty')).not.toBeNull();
        expect(screen.findByTestId('promptLibrary.collection.doc.empty-scene')).not.toBeNull();
    });

    it('keeps an unresolved Documents collection open until its first membership is known', async () => {
        const { PROMPT_LIBRARY_ARTIFACT_KINDS } = await import('@/sync/domains/artifacts/artifactInventory');
        const { PromptCollectionIndex } = await import('./PromptCollectionList');
        storage.setState({ artifactsLoaded: false, artifactBrowserLoaded: false,
            artifactInventoryKindsLoaded: [], artifactInventoryKindsPartial: PROMPT_LIBRARY_ARTIFACT_KINDS });
        pathnameState.value = '/settings/prompts/docs';
        const screen = await renderInCollectionLayout(<PromptCollectionIndex kind="doc" />, 'stacked');
        const collection = 'promptLibrary.collection.doc';
        expect(screen.findByTestId(`${collection}.empty`)).toBeNull();
        expect(screen.findByTestId(`${collection}.readState`)).not.toBeNull();

        await act(async () => {
            storage.getState().applyArtifacts([{ id: 'revealed-doc', title: 'Revealed', isDecrypted: true,
                header: { kind: 'prompt_doc.v2', title: 'Revealed' }, body: '', headerVersion: 1, bodyVersion: 1,
                seq: 1, createdAt: 1, updatedAt: 1 }], storage.getState().artifacts, PROMPT_LIBRARY_ARTIFACT_KINDS);
        });
        expect(screen.findByTestId(`${collection}.row.revealed-doc`)).not.toBeNull();
        expect(screen.findByTestId(`${collection}.readState`)).toBeNull();
        await screen.unmount();
    });

    it('says an empty rail is empty once the collection is known, as the MCP and Skills rails do', async () => {
        const { PromptCollectionRail } = await import('./PromptCollectionList');
        const screen = await renderInCollectionLayout(<PromptCollectionRail kind="template" />, 'split');
        expect(screen.findByTestId('promptLibrary.collection.template.railEmpty')).toBeNull();

        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'ready', rows: [{ revision: 6,
                record: { key: 'invocations', value: { v: 1, entries: [] } } }], tombstones: [], diagnostics: [] },
                rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        expect(screen.findByTestId('promptLibrary.collection.template.railEmpty')).not.toBeNull();
    });

    it('retains known templates during revalidation but withdraws them when access is refused', async () => {
        const screen = await renderIndex('stacked');
        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'loading' }, rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        expect(screen.findByTestId('promptLibrary.collection.template.row.template-1')).not.toBeNull();
        expect(screen.findByTestId('promptLibrary.collection.template.freshness')).not.toBeNull();
        await act(async () => {
            applyPromptLibraryCatalogSnapshot(scope, { catalog: { status: 'unavailable', reason: 'forbidden' }, rawSettings: {}, sourceSettingsVersion: 7 }, true);
        });
        expect(screen.findByTestId('promptLibrary.collection.template.row.template-1') !== null).toBe(false);
        expect(screen.findByTestId('promptLibrary.collection.template.empty') !== null).toBe(false);
        expect(screen.findByTestId('promptLibrary.collection.template.readState')).not.toBeNull();
        expect(screen.findByTestId('promptLibrary.collection.template.readState-loading-spinner') !== null).toBe(false);
        expect(screen.findByTestId('promptLibrary.collection.template.readState-action')).not.toBeNull();
    });
});
