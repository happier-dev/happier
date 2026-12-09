import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { markChangedStorageKeys } from '@/sync/domains/state/storageSubscriptions';
import * as messageDisplayText from '@/components/sessions/transcript/messageDisplayText';
import * as sessionUtils from '@/utils/sessions/sessionUtils';

import { buildPromptPickerRows } from '@/components/sessions/agentInput/commandMenu/promptPickerRows';
import { OptionPickerOverlay, type OptionPickerOption } from './OptionPickerOverlay';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key: string) => key });
});

const capturedSelectionListProps: Array<Record<string, unknown>> = [];
vi.mock('@/components/ui/selectionList', async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>();
    const SelectionList = (props: Record<string, unknown>) => {
        capturedSelectionListProps.push(props);
        return React.createElement('SelectionListMock', { testID: props.testID });
    };
    return { ...original, SelectionList };
});

vi.mock('@/components/sessions/agentInput/commandMenu/usePromptPickerLibrary', () => ({
    usePromptPickerLibrary: () => ({
        serverId: 'home-1',
        documents: [],
        invocations: [],
        folders: [],
        coverage: 'complete' as const,
        isLoading: false,
        error: false,
        read: async () => '',
        setFavorite: async () => undefined,
        adopt: () => undefined,
        retry: () => undefined,
    }),
}));

const historyEntriesFixture = [
    { serverId: 'home-1', sessionId: 'history-s1', messageId: 'm1', text: 'Ship release checklist', createdAt: 100 },
];
vi.mock('@/hooks/session/useUserMessageHistoryEntries', () => ({
    useUserMessageHistoryEntries: () => ({
        entries: historyEntriesFixture,
        isLoading: false,
        error: false,
    }),
}));

vi.mock('@/components/sessions/agentInput/commandMenu/AgentInputCommandMenu', () => ({
    AgentInputCommandMenu: () => React.createElement('AgentInputCommandMenuMock'),
}));

const { AgentInputPromptPicker } = await import('@/components/sessions/agentInput/commandMenu/AgentInputPromptPicker');

afterEach(async () => {
    capturedSelectionListProps.length = 0;
    await standardCleanup();
    storage.setState(storage.getInitialState(), true);
    vi.restoreAllMocks();
});

describe('W26-U Pickers Cost Contracts', () => {
    it('scopes PromptPicker session-name subscription so N unrelated streaming sessions cause 0 getSessionName selector runs', async () => {
        const historySession = createSessionFixture({ id: 'history-s1', serverId: 'home-1', metadata: { name: 'History Session', path: '/a', host: 'h' } as any });
        const unrelatedSession = createSessionFixture({ id: 'streaming-other', serverId: 'home-1', metadata: { name: 'Streaming', path: '/b', host: 'h' } as any });
        storage.setState({
            sessions: {
                [historySession.id]: historySession,
                [unrelatedSession.id]: unrelatedSession,
            },
        });

        const getNameSpy = vi.spyOn(sessionUtils, 'getSessionName');
        const screen = await renderScreen(
            <AgentInputPromptPicker
                anchor={{ kind: 'composer', anchorRef: { current: null } } as any}
                serverId="home-1"
                sessionId="history-s1"
                onRequestClose={() => undefined}
                onApply={async () => true}
                canSend
            />,
        );
        try {
            const baselineCalls = getNameSpy.mock.calls.length;

            // 20 streaming updates on an UNRELATED session must produce 0 selector runs for history-s1!
            for (let i = 1; i <= 20; i += 1) {
                await act(async () => {
                    const prev = storage.getState().sessions;
                    const next = markChangedStorageKeys(
                        { ...prev, [unrelatedSession.id]: { ...prev[unrelatedSession.id]!, seq: i, updatedAt: i * 100 } },
                        prev,
                        [unrelatedSession.id],
                    );
                    storage.setState({ sessions: next });
                });
            }

            expect(getNameSpy.mock.calls.length - baselineCalls).toBe(0);

            // Updating the actual referenced history session DOES update.
            await act(async () => {
                const prev = storage.getState().sessions;
                const next = markChangedStorageKeys(
                    { ...prev, [historySession.id]: { ...prev[historySession.id]!, metadata: { ...historySession.metadata!, name: 'Renamed History' } } },
                    prev,
                    [historySession.id],
                );
                storage.setState({ sessions: next });
            });
            expect(getNameSpy.mock.calls.length).toBeGreaterThan(baselineCalls);
        } finally {
            await screen.unmount();
        }
    });

    it('caches readableMessageText across search keystrokes in buildPromptPickerRows', () => {
        const readableSpy = vi.spyOn(messageDisplayText, 'readableMessageText');
        const history = Array.from({ length: 60 }, (_, index) => ({
            serverId: 'home-1',
            sessionId: `s-${index}`,
            messageId: `m-${index}`,
            seq: index + 1,
            createdAtMs: index * 1000,
            text: `Deploy microservice-${index} to staging`,
        }));

        const baseInput = {
            documents: [],
            invocations: [],
            builtIns: [],
            history,
            sessionId: 's-0',
            serverId: 'home-1',
        };

        // Simulate typing 5 characters: "d", "de", "dep", "depl", "deplo"
        buildPromptPickerRows({ ...baseInput, query: 'd' });
        buildPromptPickerRows({ ...baseInput, query: 'de' });
        buildPromptPickerRows({ ...baseInput, query: 'dep' });
        buildPromptPickerRows({ ...baseInput, query: 'depl' });
        const result = buildPromptPickerRows({ ...baseInput, query: 'deplo' });

        expect(result).toHaveLength(60);
        // 60 entries parsed ONCE across 5 keystrokes instead of 300 times!
        expect(readableSpy).toHaveBeenCalledTimes(60);
    });

    it('keeps SelectionList onSelect, onRequestClose, and rootStep sections stable across fresh favoriteOptions wrappers', async () => {
        const options: readonly OptionPickerOption<string>[] = Array.from({ length: 25 }, (_, i) => ({
            value: `model-${i}`,
            label: `Model ${i}`,
            description: `Description ${i}`,
        }));
        const favoriteValues = new Set(['model-0', 'model-1']);
        const shortcutSlotByKey = new Map([['model-0', 1]]);
        const onSelect = vi.fn();

        const screen = await renderScreen(
            <OptionPickerOverlay
                title="Model"
                options={options}
                selectedValue="model-0"
                emptyText="Empty"
                canEnterCustomValue={false}
                onSelect={onSelect}
                favoriteOptions={{
                    values: favoriteValues,
                    shortcutSlotByKey,
                    onToggle: () => undefined,
                }}
            />,
        );
        try {
            expect(capturedSelectionListProps.length).toBeGreaterThanOrEqual(1);
            const firstProps = capturedSelectionListProps[capturedSelectionListProps.length - 1]!;

            // Re-render with a fresh favoriteOptions wrapper carrying the same values & shortcutSlotByKey.
            await screen.update(
                <OptionPickerOverlay
                    title="Model"
                    options={options}
                    selectedValue="model-0"
                    emptyText="Empty"
                    canEnterCustomValue={false}
                    onSelect={onSelect}
                    favoriteOptions={{
                        values: favoriteValues,
                        shortcutSlotByKey,
                        onToggle: () => undefined,
                    }}
                />,
            );
            const secondProps = capturedSelectionListProps[capturedSelectionListProps.length - 1]!;

            expect(secondProps.onSelect).toBe(firstProps.onSelect);
            expect(secondProps.onRequestClose).toBe(firstProps.onRequestClose);
            expect(secondProps.rootStep).toBe(firstProps.rootStep);
        } finally {
            await screen.unmount();
        }
    });
});
