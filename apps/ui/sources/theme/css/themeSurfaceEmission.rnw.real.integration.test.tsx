/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';

// RN hosts and external transport are the boundaries; every emitting owner stays real.
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/components/ui/forms/MultiTextInput', async () => import('@/components/ui/forms/MultiTextInput.web'));
vi.mock('reanimated-color-picker', async () =>
    (await import('@/dev/testkit/mocks/reanimatedColorPicker')).createReanimatedColorPickerMock());
vi.mock('react-native-enriched-markdown', async () => {
    const { enrichedMarkdownPackageFileUrl } = await import('@/dev/testkit/harness/enrichedMarkdownPackage');
    const url = enrichedMarkdownPackageFileUrl('src/index.web.tsx');
    const renderer = await import(/* @vite-ignore */ url);
    await renderer.preloadMarkdownRuntime();
    return renderer;
});
installAgentInputCommonModuleMocks({
    reactNative: async () => import('@/platform/shims/reactNativeWebShim'),
    modal: () => vi.importActual('@/modal'),
    text: () => vi.importActual('@/text'),
});
vi.doMock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const mock = createReanimatedModuleMock();
    const rn = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const hosts = { View: rn.View, ScrollView: rn.ScrollView, Text: rn.Text };
    return { ...mock, ...hosts, default: { ...mock.default, ...hosts } };
});
const { isThemeSurfaceAddress, getThemeSurfaceReference } = await import('@happier-dev/plugin-ui');
const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
const { getSessionStatus } = await import('@/utils/sessions/sessionUtils');
const { createSessionItemRowViewModel } = await import('@/components/sessions/shell/sessionItemRowViewModelTestFixture');
const { installSessionPaneRuntimeTestHarness } = await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness();
const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
const { SessionItem } = await import('@/components/sessions/shell/SessionItem');
const { UserMessageBubble } = await import('@/components/sessions/transcript/UserMessageBubble');
const { Text } = await import('@/components/ui/text/Text');
const { AppShellMaterialFrame } = await import('@/components/navigation/shell/AppShellMaterialFrame');
const { SessionPaneHeader } = await import('@/components/sessions/shell/view/SessionPaneHeader');
const { SegmentedTabBar } = await import('@/components/ui/navigation/SegmentedTabBar');
const { CockpitTabBarView } = await import('@/components/navigation/mobile/chrome/bars/CockpitTabBar');
const { resolveTabBarMetrics } = await import('@/components/ui/navigation/tabBarMetrics');
const { AppShellTitleStrip } = await import('@/components/navigation/shell/appRail/AppShellTitleStrip');
const { AppRailSurface } = await import('@/components/navigation/shell/appRail/AppRail');
const { buildAppRailEntries } = await import('@/components/navigation/shell/appRail/appRailModel');
const { resolveCompactAppDestinations } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { InboxSummaryProvider } = await import('@/hooks/inbox/useInboxSummary');
const { View } = await import('react-native');
const { CodeBlockViewFrame } = await import('@/components/ui/code/blocks/CodeBlockViewFrame');
const { ToolTimelineRowHeader } = await import('@/components/tools/shell/views/timeline/ToolTimelineRowHeader');
const { SessionModelPicker } = await import('@/components/sessions/modelPicker/SessionModelPicker');
const { SelectionList } = await import('@/components/ui/selectionList');
const { PROJECT_PICKER_THEME_SURFACE } = await import('@/components/projects/projectPickerThemeSurface');
const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { InlineCode } = await import('@/components/ui/text/InlineCode');
const { Switch } = await import('@/components/ui/forms/Switch.web');
const { AnchoredTooltipBubble } = await import('@/components/ui/overlays/AnchoredTooltip');
const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
const { ModalCardFooterActions } = await import('@/modal/components/card/ModalCardFooterActions');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { MarkdownView } = await import('@/components/markdown/MarkdownView');
const { PageHeader } = await import('@/components/ui/layout/PageHeader');
const { ItemList } = await import('@/components/ui/lists/ItemList');
const { ItemGroup } = await import('@/components/ui/lists/ItemGroup');
const { Item } = await import('@/components/ui/lists/Item');
const { SettingsShell } = await import('@/components/settings/shell/SettingsShell');
const { MultiPaneHost } = await import('@/components/ui/panels/MultiPaneHost');
const { EmbeddedTerminalPaneFrame } = await import('@/components/terminal/embedded/EmbeddedTerminalPaneFrame');
const { FileEditorPanel } = await import('@/components/workspaces/files/file/editor/FileEditorPanel');
const { WorkspaceRepositoryTreeList } = await import('@/components/projects/files/WorkspaceRepositoryTreeList');
const { StoreListingPageFrame } = await import('@/components/store/StoreListing');
const { ThemeLibrarySpecimen } = await import('@/components/dev/themes/ThemeLibrarySpecimen');
const { PresentationNoticeHost } = await import('@/components/sessions/presentation/PresentationNoticeHost');
const { publishPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { createThemeFixture } = await import('@/dev/testkit/fixtures/themeFixtures');
const { ThemeSurfaceRows, useThemeSurfaceReference } = await import('@/components/settings/appearance/themeProfiles/ThemeSurfaceReference');
const { applyThemeStylesheet } = await import('./themeStylesheet.web');
const noop = () => {};
let rowCommits = 0;
const changeCss = vi.fn();

function CssGuideFixture() {
    const { surfaces, onInsertSelector } = useThemeSurfaceReference({
        active: true, source: '', editorRef: React.useRef(null), onChange: changeCss, reveal: noop,
    });
    return <ThemeSurfaceRows surfaces={surfaces ?? []} onInsertSelector={onInsertSelector} />;
}

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    retirePresentationNotice('hook-fixture');
    applyThemeStylesheet(null, 'light');
    root = null;
    container?.remove();
    container = null;
});

function emittedAddresses(scope: ParentNode) {
    return Array.from(scope.querySelectorAll<HTMLElement>('[data-surface]'), node => {
        expect(node.dataset.part).toBeTruthy();
        expect(node.dataset.state).toBeTruthy();
        return `${node.dataset.surface}/${node.dataset.part}/${node.dataset.state}`;
    });
}

describe('theme surface hooks on the rendered owning primitives', () => {
    beforeEach(async () => {
        rowCommits = 0;
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        const session = createSessionFixture({ id: 's1', serverId: runtime.serverId, active: true, activeAt: Date.now(),
            presence: 'online', thinking: true, thinkingAt: Date.now() });
        const calmSession = createSessionFixture({ id: 's2', serverId: runtime.serverId });
        const statusWordContext = {
            leadingMark: 'agent', leadingMarkShowsProject: false, projectPlacement: 'none',
            project: null, projectFaviconSource: null, checkout: null, machine: null, pullRequest: null, changes: null,
            pluginContext: null, pluginMark: null, accessibleLabel: '', statusWords: true, currentWork: false, progress: false,
        } as const;
        const rowViewModel = (rowSession: typeof session, selected: boolean) => createSessionItemRowViewModel({
            session: rowSession, serverId: runtime.serverId,
            overrides: { selected, sessionStatus: getSessionStatus(rowSession, Date.now()), activityAt: Date.now() - 60_000,
                rowContext: rowSession === session ? statusWordContext : null },
        });
        const railEntries = buildAppRailEntries(resolveCompactAppDestinations({
            builtins: { externalSessions: true, search: true, inbox: true, workflows: true, friends: true, bots: true }, pages: [],
        }));
        const composerProps = {
            sessionId: session.id, value: 'Hello', placeholder: 'Message', onChangeText: () => {}, onSend: () => {},
            connectionStatus: { text: 'Ready', color: 'gray', dotColor: 'gray' },
            autocompleteKinds: [], autocompleteSuggestions: async () => [],
        };
        await act(async () => {
            publishPresentationNotice({ key: 'hook-fixture', message: 'Saved', severity: 'info', sticky: true });
            root!.render(<runtime.Wrapper>
                <AppShellMaterialFrame showChrome dragEnabled={false} leftOffsetPx={384} sidebarWidth={320}
                    titleStrip={<AppShellTitleStrip columnVisible columnToggleAvailable onToggleColumn={() => {}} />}
                    rail={<InjectedAuthProvider credentials={null}><InboxSummaryProvider><AppRailSurface entries={railEntries}
                        activeId={null} onOpen={() => {}} renderFooter={item => <View testID={item.id} />} /></InboxSummaryProvider></InjectedAuthProvider>}
                    column={<div>Sessions</div>} peek={null}><div>Page</div></AppShellMaterialFrame>
                <SessionPaneHeader title="Session" subtitle="app · Development machine" showBackButton={false} />
                <SettingsShell showAccountNavigation={false}>
                    <ItemList>
                        <PageHeader testID="fixture-page-header" title="Configuration" />
                        <ItemGroup testID="fixture-settings-section" title="Preferences">
                            <React.Profiler id="settings-row" onRender={() => { rowCommits++; }}>
                                <Item testID="fixture-settings-row" title="Enabled" />
                            </React.Profiler>
                            <Item testID="fixture-disabled-settings-row" title="Unavailable" disabled selected />
                            <Item testID="fixture-selected-settings-row" title="Selected" selected />
                        </ItemGroup>
                    </ItemList>
                </SettingsShell>
                <MultiPaneHost
                    main={<Text>Main</Text>} rightPane={<Text>Side panel</Text>} detailsPane={<Text>Details</Text>}
                    layout={{ kind: 'threePane', main: 'docked', details: 'docked', right: 'docked' }}
                    rightDockWidthPx={360} detailsDockWidthPx={460}
                    onCloseRight={noop} onCloseDetails={noop} onCommitRightDockWidthPx={noop} onCommitDetailsDockWidthPx={noop}
                />
                <WorkspaceRepositoryTreeList theme={createThemeFixture()} presentation="inline" directoryListing={false}
                    scope={{ serverId: runtime.serverId, machineId: 'm1', rootPath: '/repo' }}
                    expandedPaths={[]} onExpandedPathsChange={noop} onOpenFile={noop} listEmpty={<Text>Empty folder</Text>} />
                <FileEditorPanel editorRef={{ current: null }} resetKey="example.ts" value="" language="typescript" onChange={noop}
                    renderEditor={() => <View />} />
                <EmbeddedTerminalPaneFrame title="Terminal" surface={<View />} controller={{
                    status: 'connected', error: null, detectedUrl: null, onInput: noop, onPaste: noop, onResize: noop,
                    onReady: noop, onWriteComplete: noop, clearTerminal: noop, requestRestart: noop,
                    retryConnect: noop, dismissDetectedUrl: noop,
                }} />
                <StoreListingPageFrame><Text>Listing</Text></StoreListingPageFrame>
                <ThemeLibrarySpecimen scene="E3" />
                <PresentationNoticeHost />
                <SegmentedTabBar tabs={[
                    { id: 'one', label: 'One', icon: <Text>1</Text> },
                    { id: 'two', label: 'Two', icon: <Text>2</Text> },
                    { id: 'disabled', label: 'Disabled', icon: <Text>3</Text>, disabled: true },
                ]} activeTabId="one" onSelectTab={() => {}} iconPlacement="leading" />
                <CockpitTabBarView bottomInset={0} metrics={resolveTabBarMetrics('regular', true)} activeSurface="chat"
                    barTestId="phone-tabs" tabTestIdPrefix="phone-tab:" tabs={[{ id: 'chat', label: 'Chat', icon: 'terminal' }]} onSurfacePress={() => {}} />
                <CodeBlockViewFrame code="const a = 1" language="ts"><Text>const a = 1</Text></CodeBlockViewFrame>
                <ToolTimelineRowHeader density="comfortable" icon={<Text>i</Text>} title="Read" subtitle="src/file.ts" />
                <SessionModelPicker agentTargetKey="agent:happier.agent.codex/codex" nativeSourceLabel="Codex"
                    nativeModels={[{ value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' }, { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' }]}
                    providerGroups={[]} providerProjectionAuthoritative
                    selected={{ agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'gpt-6.1-terra' }}
                    selectedOptionControls={[{ option: { id: 'reasoning_effort', name: 'Thinking', type: 'select', currentValue: 'medium',
                        options: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }] }, effectiveValue: 'medium', isPending: false }]}
                    onSelectOptionControlValue={() => {}} multiColumn onSelect={() => {}} />
                <SelectionList themeSurface={PROJECT_PICKER_THEME_SURFACE} testID="surface-project-choices"
                    listAccessibilityLabel="Projects" rootStep={{ id: 'projects', sections: [{ kind: 'static', id: 'projects',
                        options: [{ id: 'one', label: 'One' }, { id: 'two', label: 'Two' }, { id: 'disabled', label: 'Disabled', disabled: true }] }] }}
                    selectedOptionId="one" onSelect={() => {}} onRequestClose={() => {}} />
                <RoundButton title="Save" onPress={() => {}} leading={<View />} />
                <RoundButton title="Unavailable" disabled onPress={() => {}} leading={<View />} />
                <FieldTextInput value="query" onChangeText={() => {}} accessibilityLabel="Query" />
                <FieldTextInput value="locked" editable={false} onChangeText={() => {}} accessibilityLabel="Locked query" />
                <InlineCode>code</InlineCode>
                <Switch value onValueChange={() => {}} accessibilityLabel="Enabled" />
                <Switch value={false} disabled onValueChange={() => {}} accessibilityLabel="Unavailable switch" />
                <AnchoredTooltipBubble label="Details" />
                <ModalCardFrame title="Dialog" footer={<ModalCardFooterActions><RoundButton title="Done" onPress={() => {}} /></ModalCardFooterActions>}>
                    <Text>Body</Text>
                </ModalCardFrame>
                <CssGuideFixture />
                <DropdownMenu open onOpenChange={() => {}} onSelect={() => {}} separateCategories selectedId="one"
                    items={[{ id: 'one', title: 'One', category: 'First', checked: true },
                        { id: 'two', title: 'Two', category: 'Second' }]}
                    trigger={({ toggle }) => <button onClick={toggle}>Menu</button>} />
                <MarkdownView profile="assistant" markdown={'# Heading\n\nParagraph [link](https://example.com)\n\n> Quote\n\n- List\n\n1. Ordered'} />
                <div data-fixture="thinking"><MarkdownView profile="thinking" markdown="Thought" /></div>
                <div data-fixture="editable"><AgentInput {...composerProps} /></div>
                <div data-fixture="disabled"><AgentInput {...composerProps} disabled /></div>
                <div data-fixture="read-only"><AgentInput {...composerProps} onChangeText={undefined} /></div>
                {[calmSession, session].map(rowSession => [false, true].map(selected => (
                    <SessionItem key={`${rowSession.id}:${selected}`} session={rowSession} serverId={runtime.serverId}
                        rowViewModel={rowViewModel(rowSession, selected)} />
                )))}
                <div data-fixture="bubble"><UserMessageBubble><MarkdownView profile="user" markdown="Prompt" /></UserMessageBubble></div>
                <div data-fixture="attention"><UserMessageBubble attention={{ sessionAddress: { serverId: runtime.serverId, sessionId: session.id }, routeMessageId: 'message-1', radius: 12 }}><MarkdownView profile="user" markdown="Prompt" /></UserMessageBubble></div>
            </runtime.Wrapper>);
        });
    });

    it('emits real reachable owner parts and semantic states, including alternate painted roots', () => {
        const mountedContainer = container;
        if (!mountedContainer) throw new Error('Expected the mounted surface fixture');
        // Open overlays retain their real portal owner outside the root container.
        const addresses = emittedAddresses(document.body);
        expect(addresses).toContain('sidebar/root/default');
        const emitted = new Set(addresses);
        for (const address of emitted) {
            const [surface, part, state] = address.split('/');
            expect(isThemeSurfaceAddress(surface!, part, state), address).toBe(true);
        }
        // Container roots do not fabricate their children's interaction states.
        for (const part of ['root', 'title', 'meta', 'status']) {
            for (const state of ['default', 'selected']) expect(emitted.has(`session-row/${part}/${state}`)).toBe(true);
        }
        for (const part of ['tab', 'label', 'icon']) {
            for (const state of ['default', 'selected', 'disabled']) expect(emitted.has(`tab-bar/${part}/${state}`)).toBe(true);
        }
        for (const part of ['root', 'input', 'toolbar', 'send']) {
            for (const state of ['default', 'disabled']) expect(emitted.has(`composer/${part}/${state}`), `composer/${part}/${state}`).toBe(true);
        }
        for (const fixture of ['editable', 'read-only']) {
            expect(emittedAddresses(mountedContainer.querySelector(`[data-fixture="${fixture}"]`)!)).toContain('composer/root/default');
        }
        for (const fixture of ['bubble', 'attention']) {
            expect(emittedAddresses(mountedContainer.querySelector(`[data-fixture="${fixture}"]`)!)).toEqual(['user-bubble/root/default', 'user-bubble/text/default']);
        }
    });

    it('offers the actual surface addresses in the theme guide and inserts the checked menu row selector', async () => {
        const { getThemeSurfacePaintMap } = await import('@happier-dev/plugin-sdk/ui');
        const emitted = new Set(emittedAddresses(document.body));
        const addressKey = ({ surface, part, state = 'default' }: Readonly<{
            surface: string; part: string; state?: string;
        }>) => `${surface}/${part}/${state}`;
        const guide = getThemeSurfacePaintMap(() => ({ label: '', paintRoles: [] }));
        const defaultOnly = new Set(['tab-bar/root', 'menu/root', 'menu/separator']);
        for (const { id, parts } of getThemeSurfaceReference()) {
            for (const part of parts) {
                const offered = guide.filter(({ address }) => address.surface === id && address.part === part);
                const mounted = [...emitted].filter(key => key.startsWith(`${id}/${part}/`));
                expect(mounted.length, `${id}/${part}`).toBeGreaterThan(0);
                const offeredKeys = offered.map(({ address }) => addressKey(address));
                if (defaultOnly.has(`${id}/${part}`)) {
                    expect(offeredKeys).toEqual(mounted);
                } else {
                    expect(offeredKeys).toEqual(expect.arrayContaining(mounted));
                }
            }
        }
        expect(isThemeSurfaceAddress('tab-bar', 'root', 'selected')).toBe(false);
        expect(isThemeSurfaceAddress('menu', 'separator', 'checked')).toBe(false);
        const checked = document.querySelector<HTMLElement>('[data-testid="dropdown-option-one"][data-surface="menu"]')!;
        expect(checked).not.toBeNull();
        await act(async () => checked.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
        expect.soft(checked.dataset.state).toBe('checked');

        changeCss.mockClear();
        const selectorFor = (testID: string) => `[data-testid="${testID}"]`;
        const trigger = document.querySelector<HTMLElement>(selectorFor('settings-theme-surface-menu'))!;
        const measure = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 300, 44));
        try {
            await act(async () => trigger.click());
            const option = selectorFor('settings-theme-surface-menu-row-checked');
            await vi.waitFor(() => expect(document.querySelector(option)).not.toBeNull());
            expect(changeCss).not.toHaveBeenCalled();
            await act(async () => document.querySelector<HTMLElement>(option)!.click());
        } finally {
            measure.mockRestore();
        }
        await vi.waitFor(() => expect(changeCss).toHaveBeenCalledOnce());
        const selector = String(changeCss.mock.lastCall?.[0]).split('{')[0]!.trim();
        expect(document.querySelector(selector)).toBe(checked);
    });

    it('emits every registered part from its real owner', () => {
        const promised = getThemeSurfaceReference().flatMap(surface => surface.parts.map(part => `${surface.id}/${part}`));
        const actual = [...new Set(emittedAddresses(document.body).map(address => address.split('/').slice(0, 2).join('/')))];
        expect(actual.sort()).toEqual(promised.sort());
        expect(container!.querySelector('[data-testid="fixture-disabled-settings-row"]')?.getAttribute('data-state')).toBe('disabled');
        expect(container!.querySelector('[data-testid="fixture-selected-settings-row"]')?.getAttribute('data-state')).toBe('selected');
        for (const [part, tag] of Object.entries({ paragraph: 'P', heading: 'H1', link: 'A', quote: 'BLOCKQUOTE', list: 'UL' })) {
            expect(document.querySelector(`[data-surface="assistant-text"][data-part="${part}"]`)?.tagName).toBe(tag);
        }
        expect([...document.querySelectorAll('[data-surface="assistant-text"][data-part="list"]')].map(node => node.tagName)).toEqual(['UL', 'OL']);
        expect(container!.querySelector('[data-fixture="thinking"] p')?.getAttribute('data-part')).toBe('paragraph');
    });

    it('applies a stylesheet to a mounted configuration row without another React commit', async () => {
        const row = container!.querySelector('[data-testid="fixture-settings-row"]')!;
        expect(rowCommits).toBeGreaterThan(0);
        const before = rowCommits;
        const source = '[data-surface=settings-row][data-state=default] { --theme-hook-probe: 7px }';
        // JSDOM can parse a single rule through insertRule but lacks constructable sheet replacement.
        vi.stubGlobal('CSSStyleSheet', class extends CSSStyleSheet {
            replaceSync(rule: string) { this.insertRule(rule); }
        });
        try {
            await act(async () => {
                const result = applyThemeStylesheet({ source }, 'light');
                expect(result.available, result.error).toBe(true);
            });
        } finally {
            vi.unstubAllGlobals();
        }
        expect(getComputedStyle(row).getPropertyValue('--theme-hook-probe')).toBe('7px');
        expect(rowCommits - before).toBe(0);
    });
});
