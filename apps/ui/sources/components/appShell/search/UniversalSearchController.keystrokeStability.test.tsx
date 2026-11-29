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
});
