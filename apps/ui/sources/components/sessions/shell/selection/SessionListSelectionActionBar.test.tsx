import * as React from 'react';
import { Platform, useWindowDimensions } from 'react-native';
import { act } from 'react-test-renderer';
import { SafeAreaInsetsContext } from 'react-native-safe-area-context';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PhoneFloatingChromeFixture } from '@/dev/testkit/fixtures/phoneFloatingChromeFixture';
import { renderScreen } from '@/dev/testkit';
import { Modal } from '@/modal';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { AgentInput } from '@/components/sessions/agentInput';
import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { SESSION_RECIPIENT_CHIP_KEY } from '@/components/sessions/agentInput/definitions/createRecipientActionChip';
import { sessionAddressKey } from '@/sync/domains/session/sessionAddress';
import { clearTempData } from '@/utils/sessions/tempDataStore';

import {
    SessionListSelectionProvider,
    useSessionListSelectionActions,
    useSessionListSelectionState,
} from './SessionListSelectionContext';
import { SessionListSelectionActionBarHost, type SessionListSelectionActionBarHostProps } from './SessionListSelectionActionBar';
import { SESSION_BULK_ACTION_IDS, type SessionBulkActionTarget, type SessionBulkPinOperation, type SessionBulkTagAssignmentOperation } from '@/components/sessions/actions/sessionBulkActionTypes';

/** The external per-Home batch boundary, answering every target as applied. */
function succeeded(targets: readonly SessionBulkActionTarget[]) {
    return targets.map(({ sessionId }) => ({ sessionId, ok: true as const }));
}
import { CoreSelectionBarOverflowMenu } from '@/components/ui/selection/selectionBarPresentation';

vi.mock('react-native', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native')>();
    return {
        ...actual,
        useWindowDimensions: vi.fn(() => ({ width: 390, height: 840, scale: 1, fontScale: 1 })),
        Platform: {
            ...actual.Platform,
            OS: 'web',
        },
    };
});

vi.mock('react-native-safe-area-context', async (importOriginal) => {
    const actual = await importOriginal<typeof import('react-native-safe-area-context')>();
    const ReactModule = await import('react');
    return {
        ...actual,
        SafeAreaInsetsContext: actual.SafeAreaInsetsContext ?? ReactModule.createContext(null),
    };
});

const routerBoundary = vi.hoisted(() => ({ push: null as null | ((href: unknown) => void) }));
vi.mock('expo-router', async () => {
    const mock = (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ pathname: '/' });
    routerBoundary.push = mock.spies.push;
    return mock.module;
});

function ActionBarHarness() {
    return (
        <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a', 'session-b']}>
            <SelectionControls />
            <SelectedTargetsActionBar />
        </SessionListSelectionProvider>
    );
}

/** SessionsList's contract: `targetsByKey` carries the selected rows' targets only. */
function SelectedTargetsActionBar() {
    const selection = useSessionListSelectionState();
    const allTargets = React.useMemo(() => new Map<string, SessionBulkActionTarget>([
        ['session-a', {
            key: 'session-a',
            sessionId: 'session-a',
            serverId: 'server-a',
            active: true,
            archived: false,
            pinned: false,
            readState: 'unread',
        }],
        ['session-b', {
            key: 'session-b',
            sessionId: 'session-b',
            serverId: 'server-a',
            active: false,
            archived: false,
            pinned: false,
            readState: 'unread',
        }],
    ]), []);
    const targetsByKey = React.useMemo(() => new Map([...allTargets].filter(([key]) => selection.selectedKeys.has(key))),
        [allTargets, selection.selectedKeys]);
    return (
            <SessionListSelectionActionBarHost
                targetsByKey={targetsByKey}
                bulkActionContext={{
                    setSessionPins: async ({ targets }) => succeeded(targets),
                    setManualReadState: async (target) => target.sessionId === 'session-b'
                        ? { success: false, message: 'failed' }
                        : { success: true },
                    stopSession: async () => ({ success: true }),
                    archiveSession: async () => ({ success: true }),
                    stopSessionAndMaybeArchive: async () => undefined,
                }}
            />
    );
}

function SelectionControls() {
    const actions = useSessionListSelectionActions();
    return (
        <>
            <ProbeButton testID="select-session-a" onPress={() => actions.replaceWith('session-a')} />
            <ProbeButton testID="select-all-sessions" onPress={() => actions.selectAllVisible()} />
            <ProbeButton testID="enter-selection-mode" onPress={() => actions.enter()} />
        </>
    );
}

function ProbeButton(props: React.PropsWithChildren<{ testID: string; onPress: () => void }>) {
    return React.createElement('ProbeButton', props, props.children);
}


/** Whether the bar offers this verb, inline or under ⋯. */
function offersAction(screen: Awaited<ReturnType<typeof renderScreen>>, actionId: string): boolean {
    const testID = `session-list-selection-action-${actionId.replace(/^ui\./, '').replace(/[^a-zA-Z0-9_-]+/g, '-')}`;
    if (screen.findAllByProps({ testID }).length > 0) return true;
    const overflow = screen.findAllByType(CoreSelectionBarOverflowMenu);
    return overflow.some((menu) => menu.props.items.some((item: { id: string }) => item.id === actionId));
}

async function pressByTestId(screen: Awaited<ReturnType<typeof renderScreen>>, testID: string): Promise<void> {
    const button = screen.findByProps({ testID });
    await act(async () => {
        button.props.onPress();
    });
}

describe('SessionListSelectionActionBarHost', () => {
    it('leads with Compose, which opens the bulk composer aimed at the selected Sessions', async () => {
        const { takeBulkSessionComposerSeed } = await import('@/components/sessions/authoring/bulk/bulkSessionComposerHandoff');
        const screen = await renderScreen(<ActionBarHarness />);
        await pressByTestId(screen, 'select-all-sessions');
        const compose = screen.findByProps({ testID: 'session-list-selection-action-compose' });
        expect(compose.props.accessibilityLabel ?? compose.props.label ?? 'Compose').toBeTruthy();
        await act(async () => { compose.props.onPress(); });
        const href = vi.mocked(routerBoundary.push!).mock.calls.at(-1)?.[0] as { pathname: string; params: { dataId: string } };
        expect(href.pathname).toBe('/session/compose');
        expect(takeBulkSessionComposerSeed(href.params.dataId)?.targets).toEqual([
            { serverId: 'server-a', sessionId: 'session-a' },
            { serverId: 'server-a', sessionId: 'session-b' },
        ]);
    });

    it('opens the new list selection when the same Compose tab body is retained', async () => {
        const { WorkspaceRouteBody } = await import('@/app/(app)/session/compose');
        const list = await renderScreen(<ActionBarHarness />);
        const compose = async (selectionTestId: string) => {
            await pressByTestId(list, selectionTestId);
            await pressByTestId(list, 'session-list-selection-action-compose');
            const href = vi.mocked(routerBoundary.push!).mock.calls.at(-1)?.[0] as
                { pathname: string; params: { dataId: string } };
            return href.params.dataId;
        };
        const body = (dataId: string) => (
            <DestinationInstanceContext.Provider value={{
                tabId: 'compose-tab', pathname: '/session/compose', focused: true, visible: true,
                isFocused: () => true, ref: { kind: 'sessions.compose', params: { dataId } },
                navigation: { push: () => {}, replace: () => {}, back: () => {} },
            }}>
                <WorkspaceRouteBody />
            </DestinationInstanceContext.Provider>
        );
        const first = await compose('select-all-sessions');
        const screen = await renderScreen(body(first));
        try {
            // No Home answers here, so To names each chosen Session as one it cannot reach.
            const chosenIds = () => {
                const chips: readonly AgentInputExtraActionChip[] = screen.findByType(AgentInput).props.extraActionChips;
                const to = chips.find(chip => chip.key === SESSION_RECIPIENT_CHIP_KEY)?.collapsedOptionsPopover;
                return (to?.rootStep?.sections ?? []).flatMap(section => section.kind === 'static'
                    ? section.options.map(option => option.id.replace(/^skipped:/, '')) : []);
            };
            const a = sessionAddressKey({ serverId: 'server-a', sessionId: 'session-a' });
            const b = sessionAddressKey({ serverId: 'server-a', sessionId: 'session-b' });
            expect(chosenIds()).toEqual([a, b]);
            const second = await compose('select-session-a');
            expect(second).not.toBe(first);
            await screen.update(body(second));
            expect(chosenIds()).toEqual([a]);
        } finally {
            await screen.unmount();
            await list.unmount();
            clearTempData();
        }
    });

    afterEach(() => {
        vi.mocked(useWindowDimensions).mockReturnValue({ width: 390, height: 840, scale: 1, fontScale: 1 });
        Platform.OS = 'web';
    });

    it('renders the stable e2e action bar and selected-count selector contract', async () => {
        const screen = await renderScreen(<ActionBarHarness />);
        expect(screen.findByTestId('session-list-selection-action-bar')).toBeNull();

        const button = screen.findByProps({ testID: 'select-session-a' });
        await act(async () => {
            button.props.onPress();
        });

        const actionBar = screen.findByTestId('session-list-selection-action-bar');
        expect(actionBar).toBeTruthy();
        const count = screen.findByProps({ testID: 'session-list-selection-count' });
        expect(count.props['data-selected-count']).toBe(1);
    });

    it('keeps the shell visible with a zero count while explicit selection mode is active', async () => {
        const screen = await renderScreen(<ActionBarHarness />);

        await pressByTestId(screen, 'enter-selection-mode');

        const actionBar = screen.findByTestId('session-list-selection-action-bar');
        expect(actionBar).toBeTruthy();
        const count = screen.findByProps({ testID: 'session-list-selection-count' });
        expect(count.props['data-selected-count']).toBe(0);
    });

    it('executes a bulk local action and renders a result selector before dismissing', async () => {
        const setSessionPins = vi.fn<SessionBulkPinOperation>(async ({ targets }) => succeeded(targets));
        const targetsByKey = new Map<string, SessionBulkActionTarget>([
            ['session-a', {
                key: 'session-a',
                sessionId: 'session-a',
                serverId: 'server-a',
                pinned: false,
            }],
        ]);
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a']}>
                <SelectionControls />
                <SessionListSelectionActionBarHost
                    targetsByKey={targetsByKey}
                    bulkActionContext={{
                        setSessionPins,
                    }}
                />
            </SessionListSelectionProvider>,
        );

        await pressByTestId(screen, 'select-session-a');
        await pressByTestId(screen, 'session-list-selection-action-session-pin');

        expect(setSessionPins).toHaveBeenCalledWith({
            serverId: 'server-a',
            targets: [expect.objectContaining({ key: 'session-a', sessionId: 'session-a' })],
            pinned: true,
        });
        const result = screen.findByProps({ testID: 'session-list-selection-result' });
        expect(result.props['data-action-id']).toBe(SESSION_BULK_ACTION_IDS.pin);
        expect(result.props['data-succeeded-count']).toBe(1);
        expect(result.props['data-failed-count']).toBe(0);
        expect(result.props['data-skipped-count']).toBe(0);

        await pressByTestId(screen, 'session-list-selection-cancel');
        expect(screen.findByTestId('session-list-selection-action-bar')).toBeNull();
    });

    it('keeps the selection after a successful action so the next action can run on the same sessions', async () => {
        function StatefulHarness() {
            const [pinned, setPinned] = React.useState(false);
            const targetsByKey = React.useMemo(() => new Map<string, SessionBulkActionTarget>([
                ['session-a', { key: 'session-a', sessionId: 'session-a', serverId: 'server-a', pinned, standing: true }],
            ]), [pinned]);
            return (
                <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a']}>
                    <SelectionControls />
                    <SessionListSelectionActionBarHost
                        targetsByKey={targetsByKey}
                        bulkActionContext={{
                            setSessionPins: async ({ targets, pinned: next }) => { setPinned(next); return succeeded(targets); },
                            setSessionAttentionStandings: async ({ targets }) => succeeded(targets),
                        }}
                    />
                </SessionListSelectionProvider>
            );
        }
        const screen = await renderScreen(<StatefulHarness />);
        await pressByTestId(screen, 'select-session-a');
        await pressByTestId(screen, 'session-list-selection-action-session-pin');

        expect(screen.findByProps({ testID: 'session-list-selection-count' }).props['data-selected-count']).toBe(1);
        expect(screen.findByTestId('session-list-selection-result')).toBeTruthy();
        // The outcome is the bar's quiet status; the count and the re-derived verbs stay for a second action.
        expect(screen.findByTestId('session-list-selection-status')).toBeTruthy();
        expect(offersAction(screen, SESSION_BULK_ACTION_IDS.unpin)).toBe(true);
        expect(offersAction(screen, SESSION_BULK_ACTION_IDS.pin)).toBe(false);
        expect(offersAction(screen, SESSION_BULK_ACTION_IDS.clearAttentionStanding)).toBe(true);
    });

    it('keeps the whole selection after a partial result and narrows to the failures on request', async () => {
        const screen = await renderScreen(<ActionBarHarness />);

        await pressByTestId(screen, 'select-all-sessions');
        const overflow = screen.findByType(CoreSelectionBarOverflowMenu);
        expect(overflow.props.items.map((item: { id: string }) => item.id)).toContain(SESSION_BULK_ACTION_IDS.markRead);
        await act(async () => { overflow.props.onSelect(SESSION_BULK_ACTION_IDS.markRead); });

        const result = screen.findByProps({ testID: 'session-list-selection-result' });
        expect(result.props['data-action-id']).toBe(SESSION_BULK_ACTION_IDS.markRead);
        expect(result.props['data-succeeded-count']).toBe(1);
        expect(result.props['data-failed-count']).toBe(1);
        expect(result.props['data-skipped-count']).toBe(0);

        expect(screen.findByProps({ testID: 'session-list-selection-count' }).props['data-selected-count']).toBe(2);

        // "Select failed" is a verb on the bar, not status text; it narrows to the failures and then steps aside.
        await pressByTestId(screen, 'session-list-selection-select-failed');
        expect(screen.findByProps({ testID: 'session-list-selection-count' }).props['data-selected-count']).toBe(1);
        expect(offersAction(screen, 'session-list.select-failed')).toBe(false);
    });

    it('dispatches only a confirmed empty replacement, leaving cancel and an empty Add alone', async () => {
        const prompt = vi.spyOn(Modal, 'prompt')
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce('  ')
            .mockResolvedValueOnce('  ');
        const setSessionTagAssignments = vi.fn<SessionBulkTagAssignmentOperation>(async ({ targets }) => succeeded(targets));
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a']}>
                <SelectionControls />
                <SessionListSelectionActionBarHost
                    tagsEnabled
                    targetsByKey={new Map([
                        ['session-a', { key: 'session-a', sessionId: 'session-a', serverId: 'server-a' }],
                    ])}
                    bulkActionContext={{ setSessionTagAssignments }}
                />
            </SessionListSelectionProvider>,
        );
        try {
            await pressByTestId(screen, 'select-session-a');
            const choose = async (id: typeof SESSION_BULK_ACTION_IDS.tagsSet | typeof SESSION_BULK_ACTION_IDS.tagsAdd) => {
                const testID = `session-list-selection-action-${id.slice(3).replaceAll('.', '-')}`;
                if (screen.findAllByProps({ testID }).length) {
                    await pressByTestId(screen, testID);
                } else {
                    const overflow = screen.findByType(CoreSelectionBarOverflowMenu);
                    expect(overflow.props.items).toContainEqual(expect.objectContaining({ id }));
                    await act(async () => { overflow.props.onSelect(id); });
                }
            };
            await choose(SESSION_BULK_ACTION_IDS.tagsSet);
            await choose(SESSION_BULK_ACTION_IDS.tagsAdd);
            expect(setSessionTagAssignments).not.toHaveBeenCalled();
            await choose(SESSION_BULK_ACTION_IDS.tagsSet);
            expect(prompt).toHaveBeenCalledTimes(3);
            expect(setSessionTagAssignments).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
                change: { mode: 'set', tags: [] },
            }));
        } finally {
            prompt.mockRestore();
            await screen.unmount();
        }
    });

    it('reports failed folder-picker preparation and preserves selected sessions', async () => {
        const targetsByKey = new Map<string, SessionBulkActionTarget>([
            ['session-a', { key: 'session-a', sessionId: 'session-a', serverId: 'server-a', canMoveToFolder: true }],
        ]);
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a']}>
                <SelectionControls />
                <SessionListSelectionActionBarHost
                    targetsByKey={targetsByKey}
                    onRequestMoveToFolder={async () => { throw new Error('Folder picker unavailable'); }}
                />
            </SessionListSelectionProvider>,
        );
        await pressByTestId(screen, 'select-session-a');
        await act(async () => {
            await screen.findByProps({ testID: 'session-list-selection-action-session-move-to-folder' }).props.onPress();
        });
        const result = screen.findByProps({ testID: 'session-list-selection-result' });
        expect(result.props['data-failed-count']).toBe(1);
        expect(result.props['data-succeeded-count']).toBe(0);
        expect(screen.findByProps({ testID: 'session-list-selection-count' }).props['data-selected-count']).toBe(1);
    });

    it('retains the picker-captured filing context and partial outcomes', async () => {
        type Choice = Awaited<ReturnType<NonNullable<SessionListSelectionActionBarHostProps['onRequestMoveToFolder']>>>;
        let resolvePicker!: (choice: Choice) => void;
        const picker = new Promise<Choice>(resolve => { resolvePicker = resolve; });
        const writes: string[] = [];
        const targetsByKey = new Map<string, SessionBulkActionTarget>(['session-a', 'session-b'].map(sessionId => [sessionId,
            { key: sessionId, sessionId, serverId: 'server-a', canMoveToFolder: true }] as const));
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a', 'session-b']}>
                <SelectionControls />
                <SessionListSelectionActionBarHost targetsByKey={targetsByKey}
                    bulkActionContext={{ foldersFeatureDecision: { state: 'enabled' },
                        setSessionFolderAssignment: async () => { throw new Error('Must not select a later operation context'); } }}
                    onRequestMoveToFolder={() => picker} />
            </SessionListSelectionProvider>,
        );
        await pressByTestId(screen, 'select-all-sessions');
        let operation: Promise<void> | undefined;
        await act(async () => {
            operation = screen.findByProps({ testID: 'session-list-selection-action-session-move-to-folder' }).props.onPress();
        });
        expect(writes).toEqual([]);
        await act(async () => {
            resolvePicker({ folderId: 'launch', destinationServerId: 'server-a', executionContext: {
                // This is the captured external mutation boundary, not a second bulk implementation.
                setSessionFolderAssignment: async ({ targets }) => {
                    writes.push(...targets.map(target => target.sessionId));
                    return targets.map(({ sessionId }) => sessionId === 'session-b'
                        ? { sessionId, ok: false as const, code: 'permission_denied' }
                        : { sessionId, ok: true as const });
                },
            } });
            await operation;
        });
        expect(writes).toEqual(['session-a', 'session-b']);
        const result = screen.findByProps({ testID: 'session-list-selection-result' });
        expect(result.props['data-succeeded-count']).toBe(1);
        expect(result.props['data-failed-count']).toBe(1);
        expect(screen.findByProps({ testID: 'session-list-selection-count' }).props['data-selected-count']).toBe(2); // the selection survives a partial outcome
    });

    // Select all lives with the count (lab D3): the count chip opens it, and it leaves once every visible row is selected.
    it('selects all visible sessions from the count chip', async () => {
        const screen = await renderScreen(<ActionBarHarness />);

        await pressByTestId(screen, 'select-session-a');
        const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
        // The count chip's menu (the bar's anchored menu owner) carries Select all; choosing it is that menu's onSelect.
        const countMenu = screen.findAllByType(DropdownMenu).find((menu) => menu.props.items
            .some((item: { testID?: string }) => item.testID === 'session-list-selection-select-all-visible'))!;
        expect(countMenu).toBeTruthy();
        await act(async () => { countMenu.props.onSelect('select-all'); });

        const count = screen.findByProps({ testID: 'session-list-selection-count' });
        expect(count.props['data-selected-count']).toBe(2);
        expect(screen.findByTestId('session-list-selection-select-all-visible')).toBeNull();
    });

    it('executes Stop directly against the selection captured when pressed', async () => {
        const stoppedSessionIds: string[] = [];
        const targetsByKey = new Map<string, SessionBulkActionTarget>([
            ['session-a', {
                key: 'session-a',
                sessionId: 'session-a',
                serverId: 'server-a',
                active: true,
                canStop: true,
            }],
            ['session-b', {
                key: 'session-b',
                sessionId: 'session-b',
                serverId: 'server-a',
                active: true,
                canStop: true,
            }],
        ]);
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a', 'session-b']}>
                <SelectionControls />
                <SessionListSelectionActionBarHost
                    targetsByKey={targetsByKey}
                    bulkActionContext={{
                        stopSession: async (target) => {
                            stoppedSessionIds.push(target.sessionId);
                            return { success: true };
                        },
                    }}
                />
            </SessionListSelectionProvider>,
        );

        await pressByTestId(screen, 'select-session-a');
        await pressByTestId(screen, 'session-list-selection-action-session-stop');
        expect(screen.findByTestId('session-list-selection-confirm-session-stop')).toBeNull();
        await pressByTestId(screen, 'select-all-sessions');

        expect(stoppedSessionIds).toEqual(['session-a']);
    });

    it('shows progress directly for long-running Stop actions', async () => {
        let resolveStop: (() => void) | null = null;
        const stopPromise = new Promise<void>((resolve) => {
            resolveStop = resolve;
        });
        const targetsByKey = new Map<string, SessionBulkActionTarget>([
            ['session-a', {
                key: 'session-a',
                sessionId: 'session-a',
                serverId: 'server-a',
                active: true,
                canStop: true,
            }],
        ]);
        const screen = await renderScreen(
            <SessionListSelectionProvider scopeKey="scope-a" visibleOrderedKeys={['session-a']}>
                <SelectionControls />
                <SessionListSelectionActionBarHost
                    targetsByKey={targetsByKey}
                    bulkActionContext={{
                        stopSession: async () => {
                            await stopPromise;
                            return { success: true, stopped: true };
                        },
                    }}
                />
            </SessionListSelectionProvider>,
        );

        await pressByTestId(screen, 'select-session-a');
        await pressByTestId(screen, 'session-list-selection-action-session-stop');

        expect(screen.findByTestId('session-list-selection-confirm-session-stop')).toBeNull();

        const progress = screen.findByProps({ testID: 'session-list-selection-progress' });
        expect(progress.props['data-action-id']).toBe(SESSION_BULK_ACTION_IDS.stop);
        // The bar draws the run's fraction as a decorative track; the label speaks it.
        expect(screen.findByTestId('session-list-selection-action-bar:progress')).toBeTruthy();

        await act(async () => {
            resolveStop?.();
            await stopPromise;
            await Promise.resolve();
        });

        const result = screen.findByProps({ testID: 'session-list-selection-result' });
        expect(result.props['data-succeeded-count']).toBe(1);
        expect(screen.findByTestId('session-list-selection-action-bar:progress')).toBeNull();
        expect(screen.findByProps({ testID: 'session-list-selection-count' }).props['data-selected-count']).toBe(1);
    });

    it('floats above the measured bottom chrome so its actions are not hidden behind the tab bar', async () => {
        Platform.OS = 'ios';
        vi.mocked(useWindowDimensions).mockReturnValue({ width: 390, height: 840, scale: 1, fontScale: 1 });
        const screen = await renderScreen(
            <SafeAreaInsetsContext.Provider value={{ top: 0, right: 0, bottom: 34, left: 0 }}>
                <PhoneFloatingChromeFixture bar={80} voice={0}>
                    <ActionBarHarness />
                </PhoneFloatingChromeFixture>
            </SafeAreaInsetsContext.Provider>,
        );

        await pressByTestId(screen, 'select-session-a');

        const host = screen.findByProps({ testID: 'session-list-selection-action-bar-host' });
        const flattenedStyle = Array.isArray(host.props.style)
            ? Object.assign({}, ...host.props.style.filter(Boolean))
            : host.props.style;
        expect(flattenedStyle.bottom).toBeGreaterThanOrEqual(80); // clears the measured 80px tab bar (no overlap)
    });

    it('executes actions for selected targets hidden by a collapsed group', async () => {
        const setSessionPins = vi.fn<SessionBulkPinOperation>(async ({ targets }) => succeeded(targets));
        const targetsByKey = new Map<string, SessionBulkActionTarget>([
            ['session-a', {
                key: 'session-a',
                sessionId: 'session-a',
                serverId: 'server-a',
                active: false,
                archived: false,
                pinned: false,
            }],
            ['session-b', {
                key: 'session-b',
                sessionId: 'session-b',
                serverId: 'server-a',
                active: false,
                archived: false,
                pinned: false,
            }],
        ]);
        function HiddenSelectionHarness() {
            const actions = useSessionListSelectionActions();
            React.useEffect(() => {
                actions.setSelectedKeys(['session-b']);
            }, [actions]);
            return (
                <SessionListSelectionActionBarHost
                    targetsByKey={targetsByKey}
                    bulkActionContext={{
                        setSessionPins,
                    }}
                />
            );
        }

        const screen = await renderScreen(
            <SessionListSelectionProvider
                scopeKey="scope-a"
                visibleOrderedKeys={['session-a']}
                eligibleKeys={['session-a', 'session-b']}
            >
                <HiddenSelectionHarness />
            </SessionListSelectionProvider>,
        );

        await pressByTestId(screen, 'session-list-selection-action-session-pin');

        expect(setSessionPins).toHaveBeenCalledWith({
            serverId: 'server-a',
            targets: [expect.objectContaining({ key: 'session-b', sessionId: 'session-b' })],
            pinned: true,
        });
    });
});
