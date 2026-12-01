import * as React from 'react';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen as renderScreenWithTestkit, standardCleanup } from '@/dev/testkit';
import { installNewSessionComponentsCommonModuleMocks } from '@/components/sessions/new/components/newSessionComponentsTestHelpers';
import { createTextModuleMock } from '@/dev/testkit/mocks/text';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import type { Command } from '@/components/appShell/commandPalette/types';
import * as commandPaletteSections from '@/components/appShell/commandPalette/buildCommandPaletteSelectionListSections';

installNewSessionComponentsCommonModuleMocks({ text: () => createTextModuleMock({
    translate: key => key === 'tools.names.search' ? 'Search' : key,
}) });
vi.unmock('@/sync/domains/state/storage');
const network = await installSessionOpsNetworkBoundary();
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
await loadSyncSingletonForTests();
const { UniversalSearchController } = await import('./UniversalSearchController');
const { SelectionList } = await import('@/components/ui/selectionList');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const AppProviders = ({ children }: React.PropsWithChildren) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>;
function renderScreen(element: React.ReactElement) { return renderScreenWithTestkit(element, { wrapper: AppProviders }); }

afterAll(() => network.dispose());
afterEach(() => {
    standardCleanup();
});

function buildLargeCatalog(count: number): Command[] {
    const commands: Command[] = [
        { id: 'choose-model', title: 'Choose a model', category: 'Actions', emptyQuerySuggested: true, action: vi.fn() },
        { id: 'release-notes', title: 'Release notes', category: 'Help', emptyQuerySuggested: true, action: vi.fn() },
    ];
    for (let index = 0; index < count; index += 1) {
        commands.push({
            id: `cmd-${index}`,
            title: `Workspace command ${index}`,
            category: index % 2 === 0 ? 'Workspace' : 'Navigation',
            action: vi.fn(),
        });
    }
    return commands;
}

describe('UniversalSearchController keystroke descriptor stability', () => {
    it('keeps command selection descriptors stable across keystrokes and derives highlights on mounted rows, while inserting late commands cleanly', async () => {
        const catalog = buildLargeCatalog(200);
        const buildSpy = vi.spyOn(commandPaletteSections, 'buildCommandPaletteSelectionListSections');
        const screen = await renderScreen(
            <UniversalSearchController
                commands={catalog}
                onRequestClose={vi.fn()}
                presentation="modal"
            />,
        );
        try {
            const input = screen.find(node => typeof node.props?.onChangeText === 'function');

            const readCommandOption = (optionId: string) => {
                const selectionList = screen.findByType(SelectionList);
                const sections = selectionList.props.rootStep.sections as ReadonlyArray<{
                    kind: string;
                    options?: ReadonlyArray<{ id: string; label: string; labelHighlightQuery?: string }>;
                }>;
                return sections.flatMap(section => section.kind === 'static' ? (section.options ?? []) : [])
                    .find(option => option.id === optionId);
            };

            // First keystroke transitions from empty-query suggested view to full typed-query view.
            buildSpy.mockClear();
            await act(async () => {
                input.props.onChangeText('m');
            });
            expect(buildSpy.mock.calls.length).toBeLessThanOrEqual(1);
            const optionAfterFirstKey = readCommandOption('command:choose-model');
            expect(optionAfterFirstKey).toBeDefined();
            expect(optionAfterFirstKey?.labelHighlightQuery).toBeUndefined();

            // Subsequent keystrokes with unchanged catalog/context must NOT rebuild command descriptors.
            buildSpy.mockClear();
            for (const nextQuery of ['mo', 'mod', 'mode', 'model']) {
                await act(async () => {
                    input.props.onChangeText(nextQuery);
                });
            }
            expect(buildSpy.mock.calls.length).toBe(0);
            expect(readCommandOption('command:choose-model')).toBe(optionAfterFirstKey);
            expect(screen.findByType(SelectionList).props.highlightLabelQueryMatches).toBe(true);

            // Late-arriving command (e.g. from deferred Settings/Voice declarations) inserts cleanly
            // without losing the already-typed query.
            const updatedCatalog: Command[] = [
                ...catalog,
                { id: 'voice-model-settings', title: 'Voice model settings', category: 'Settings', action: vi.fn() },
            ];
            await act(async () => {
                screen.update(
                    <UniversalSearchController
                        commands={updatedCatalog}
                        onRequestClose={vi.fn()}
                        presentation="modal"
                    />,
                );
            });
            expect(readCommandOption('command:voice-model-settings')?.label).toBe('Voice model settings');
            expect(screen.find(node => typeof node.props?.onChangeText === 'function').props.value).toBe('model');
        } finally {
            buildSpy.mockRestore();
            await screen.unmount();
        }
    });

    it('derives titleHighlightQuery on mounted SelectionList rows from the live filter query without baking it into descriptors', async () => {
        const option = { id: 'command:choose-model', testID: 'command-palette:option:choose-model', label: 'Choose a model' };
        const screen = await renderScreen(
            <SelectionList
                rootStep={{
                    id: 'test-highlights',
                    virtualization: 'never',
                    sections: [{ kind: 'static', id: 'commands', options: [option] }],
                }}
                inputValue="model"
                onChangeInputValue={vi.fn()}
                onSelect={vi.fn()}
                onRequestClose={vi.fn()}
                highlightLabelQueryMatches
                disableTransitions
            />,
        );
        try {
            const highlighted = screen.findAll(node => node.props?.titleHighlightQuery === 'model');
            expect(highlighted.length).toBeGreaterThan(0);
        } finally {
            await screen.unmount();
        }
    });

    it('skips full session-entity derivation on Cmd+P / empty Ctrl+K and avoids duplicate rankHappierQueryMatches per keystroke (L9)', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
        const searchTextModule = await import('@/components/sessions/shell/useSessionListSearchTextByKey');
        const queryMatchModule = await import('@happier-dev/plugin-ui/presentation');

        const { serverId } = getActiveServerSnapshot();
        const rows: Record<string, any> = {};
        for (let i = 0; i < 30; i += 1) {
            rows[`sess-${i}`] = {
                id: `sess-${i}`,
                serverId,
                seq: i + 1,
                createdAt: 1_000 + i,
                updatedAt: 10_000 + i * 100,
                active: true,
                activeAt: 10_000 + i * 100,
                metadata: { path: `/repo/proj-${i}`, host: 'devbox', name: `Session ${i}` },
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 1,
            };
        }
        storage.setState((state) => ({
            ...state,
            sessionListRowsByServerId: {
                ...state.sessionListRowsByServerId,
                [serverId]: rows,
            },
        }));

        const buildSearchTextSpy = vi.spyOn(searchTextModule, 'buildCanonicalSessionListSearchText');
        const rankSpy = vi.spyOn(queryMatchModule, 'rankHappierQueryMatches');
        const catalog = buildLargeCatalog(20);
        const AuthedProviders = ({ children }: React.PropsWithChildren) => (
            <InjectedAuthProvider credentials={{ token: 'hdr.eyJzdWIiOiJhY2NvdW50LWEifQ.sig', secret: 'test-secret' }}>
                {children}
            </InjectedAuthProvider>
        );
        const renderAuthedScreen = (element: React.ReactElement) => renderScreenWithTestkit(element, { wrapper: AuthedProviders });

        try {
            // 1. Cmd+P (initialSource="files"): 0 session entities should be built!
            buildSearchTextSpy.mockClear();
            const filesScreen = await renderAuthedScreen(
                <UniversalSearchController
                    commands={catalog}
                    initialSource="files"
                    onRequestClose={vi.fn()}
                    presentation="modal"
                />,
            );
            expect(buildSearchTextSpy).toHaveBeenCalledTimes(0);
            await filesScreen.unmount();

            // 2. Empty Ctrl+K: at most 5 recent (+ pinned) sessions should be derived, NOT all 30!
            buildSearchTextSpy.mockClear();
            const emptyScreen = await renderAuthedScreen(
                <UniversalSearchController
                    commands={catalog}
                    onRequestClose={vi.fn()}
                    presentation="modal"
                />,
            );
            expect(buildSearchTextSpy.mock.calls.length).toBeLessThanOrEqual(5);

            // 3. Keystroke in Ctrl+K: hasLocalQueryMatch must NOT invoke rankHappierQueryMatches (SelectionList already ranks).
            const input = emptyScreen.find(node => typeof node.props?.onChangeText === 'function');
            await act(async () => {
                input.props.onChangeText('choose');
            });
            // Measure a steady-state keystroke once dynamic sections are settled: SelectionList ranks each static section at most once.
            rankSpy.mockClear();
            await act(async () => {
                input.props.onChangeText('choos');
            });
            const selectionList = emptyScreen.findByType(SelectionList);
            const staticSectionCount = (selectionList.props.rootStep.sections as ReadonlyArray<{ kind: string; options?: unknown[] }>)
                .filter((s) => s.kind === 'static' && (s.options?.length ?? 0) > 0).length;
            // SelectionList ranks static sections for controlled query updates; UniversalSearchController adds 0 duplicate rank passes.
            expect(rankSpy.mock.calls.length).toBeLessThanOrEqual(staticSectionCount * 2);

            await emptyScreen.unmount();
        } finally {
            buildSearchTextSpy.mockRestore();
            rankSpy.mockRestore();
            storage.setState((state) => ({
                ...state,
                sessionListRowsByServerId: {
                    ...state.sessionListRowsByServerId,
                    [serverId]: {},
                },
            }));
        }
    });
});
