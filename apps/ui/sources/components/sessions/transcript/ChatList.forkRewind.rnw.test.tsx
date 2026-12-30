/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { Message } from '@happier-dev/session-core/messages';
import type { Session } from '@/sync/domains/state/storageTypes';

// Real web hosts: the claim is what a person sees, so the drawn opacity is read from the page.
vi.mock('react-native', () => vi.importActual<typeof import('react-native-web')>('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const native = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const mock = createReanimatedModuleMock();
    return { ...mock, View: native.View, Text: native.Text, ScrollView: native.ScrollView,
        default: { ...mock.default, View: native.View, Text: native.Text, ScrollView: native.ScrollView } };
});
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createSessionFixture, createSessionMessagesFixture, standardCleanup } = await import('@/dev/testkit');
const { readRuntimeCapabilitiesForSession } = await import('@happier-dev/agents');
const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { ChatList } = await import('./ChatList');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { KeyboardShortcutProvider } = await import('@/keyboard/KeyboardShortcutProvider');
const { installBrowserClipboardBoundary } = await import('@/dev/testkit/harness/browserClipboardBoundary');
const { readTranscriptMessageCursorActions } = await import('./messageCursor/transcriptMessageCursorStore');

const initialState = storage.getState();
let root: Root | undefined;
let container: HTMLDivElement | undefined;

afterEach(async () => {
    await React.act(async () => root?.unmount());
    root = undefined;
    container?.remove();
    container = undefined;
    standardCleanup();
    storage.setState(initialState, true);
    await homes.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function user(id: string, seq: number, text: string): Message {
    return { kind: 'user-text', id, seq, localId: null, createdAt: seq, text };
}
function agent(id: string, seq: number, text: string): Message {
    return { kind: 'agent-text', id, seq, localId: null, createdAt: seq, text, isThinking: false };
}
function loadedTranscript(messages: readonly Message[]) {
    return createSessionMessagesFixture({ isLoaded: true,
        messageIdsOldestFirst: messages.map(message => message.id),
        messagesById: Object.fromEntries(messages.map(message => [message.id, message])),
    });
}

/** How strongly the message's own words are drawn inside its row; the list around it reveals itself separately. */
function drawnOpacity(row: Element | null, text: string): number | null {
    let element: Element | null | undefined = row && [...row.querySelectorAll('*')]
        .filter(candidate => candidate.textContent === text).at(-1);
    if (!element) return null;
    let opacity = 1;
    for (; element && element !== row; element = element.parentElement) opacity *= Number.parseFloat(getComputedStyle(element).opacity || '1');
    return opacity;
}

const FORKED_AT = 100;

function rewind(startSeqInclusive: number, endSeqInclusive: number, rolledBackAt: number) {
    return { startSeqInclusive, endSeqInclusive, rolledBackAt,
        target: { type: 'before_user_message' as const, userMessageSeq: startSeqInclusive } };
}

/** Opens a fork of `parent` as a person sees it: both Sessions number their own messages from 1. */
async function openFork(input: Readonly<{
    parentMessages: readonly Message[];
    parentRewinds?: readonly ReturnType<typeof rewind>[];
    childMessages: readonly Message[];
    child?: Partial<Session>;
    childMetadata?: Partial<NonNullable<Session['metadata']>>;
    transcriptGroupingMode?: 'linear' | 'turns';
}>) {
    // jsdom supplies no layout; only browser measurement boundaries are substituted.
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
        const height = this.style.overflowY === 'auto' || this.style.overflow === 'auto' ? 600 : 60;
        return { x: 0, y: 0, width: 800, height, top: 0, left: 0, right: 800, bottom: height, toJSON: () => ({}) };
    });
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);

    const base = createSessionFixture().metadata!;
    const parent = createSessionFixture({ id: 'parent', metadata: { ...base,
        sessionRollbackRangesV1: { v: 1, updatedAt: 1, ranges: [...input.parentRewinds ?? []] } } });
    const child = createSessionFixture({ ...input.child, id: 'child', createdAt: FORKED_AT, metadata: {
        ...base, ...input.childMetadata,
        forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: input.parentMessages.length, createdAtMs: FORKED_AT, strategy: 'replay' },
    } });
    storage.setState({
        isDataReady: true,
        sessions: { parent, child },
        sessionMessages: { parent: loadedTranscript(input.parentMessages), child: loadedTranscript(input.childMessages) },
        sessionMessagesHistoryStartLoaded: { parent: true, child: true },
        settings: { ...initialState.settings, transcriptGroupingMode: input.transcriptGroupingMode ?? 'linear' },
    });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await React.act(async () => root!.render(
        <InjectedAuthProvider credentials={null}>
            <KeyboardShortcutProvider handlers={{}}>
                <AppPaneProvider>
                    <AppSessionTranscriptSourceProvider sessionId="child" serverId={child.serverId ?? null}>
                        <ChatList session={child} sessionSurfaceKey="fork-rewind" />
                    </AppSessionTranscriptSourceProvider>
                </AppPaneProvider>
            </KeyboardShortcutProvider>
        </InjectedAuthProvider>,
    ));
    const element = (testID: string) => container!.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    await vi.waitFor(() => expect(element(`transcript-message-${input.childMessages.at(-1)!.id}`)).not.toBeNull());
    return { element, row: (id: string) => element(`transcript-message-${id}`) };
}

describe('a forked Session', () => {
    it.each(['linear', 'turns'] as const)('shows keyboard focus and copies inherited messages without offering Fork (%s)', async (transcriptGroupingMode) => {
        vi.spyOn(navigator, 'platform', 'get').mockReturnValue('MacIntel');
        const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
        installBrowserClipboardBoundary(writeText);
        const serverId = await homes.addHome({ name: 'Fork Home', serverUrl: 'https://fork-home.example', accountId: null });
        const { row } = await openFork({
            transcriptGroupingMode,
            child: { serverId },
            parentMessages: [user('parent-ask', 1, 'Parent ask'), agent('parent-answer', 2, 'Parent answer')],
            childMessages: [user('child-ask', 1, 'Child ask'), agent('child-answer', 2, 'Child answer')],
        });
        const press = async (key: string, code: string, metaKey = false) => {
            await React.act(async () => {
                document.body.dispatchEvent(new KeyboardEvent('keydown', { key, code, metaKey, bubbles: true, cancelable: true }));
            });
        };
        const focusRing = (id: string) => row(id)?.querySelector('[data-testid="transcript-message-cursor"]');

        await press('ArrowUp', 'ArrowUp', true);
        expect(focusRing('child-answer')).toBeTruthy();
        await press('ArrowUp', 'ArrowUp');
        expect(focusRing('child-ask')).toBeTruthy();
        await press('ArrowUp', 'ArrowUp');
        expect(focusRing('parent-answer')).toBeTruthy();
        expect(readTranscriptMessageCursorActions().map(action => action.id)).not.toContain('fork');
        await press('c', 'KeyC');
        expect(writeText).toHaveBeenLastCalledWith('Parent answer');

        await press('ArrowUp', 'ArrowUp');
        expect(focusRing('parent-ask')).toBeTruthy();
        expect(readTranscriptMessageCursorActions().map(action => action.id)).not.toContain('fork');
        await press('c', 'KeyC');
        expect(writeText).toHaveBeenLastCalledWith('Parent ask');
    });

    it.each(['linear', 'turns'] as const)('shows its parent’s messages normally although they carry its own rewound numbers (%s)', async (transcriptGroupingMode) => {
        const { row } = await openFork({
            transcriptGroupingMode,
            parentMessages: [user('parent-ask', 1, 'Parent ask'), agent('parent-answer', 2, 'Parent answer')],
            childMessages: [
                user('child-rewound-ask', 1, 'Rewound ask'), agent('child-rewound-answer', 2, 'Rewound answer'),
                user('child-ask', 3, 'Child ask'), agent('child-answer', 4, 'Child answer'),
            ],
            childMetadata: { sessionRollbackRangesV1: { v: 1, updatedAt: 200, ranges: [rewind(1, 2, 200)] } },
        });

        expect(row('child-rewound-ask')).toBeNull();
        expect(row('child-rewound-answer')).toBeNull();
        expect({
            'Parent ask': drawnOpacity(row('parent-ask'), 'Parent ask'),
            'Parent answer': drawnOpacity(row('parent-answer'), 'Parent answer'),
            'Child ask': drawnOpacity(row('child-ask'), 'Child ask'),
            'Child answer': drawnOpacity(row('child-answer'), 'Child answer'),
        }).toEqual({ 'Parent ask': 1, 'Parent answer': 1, 'Child ask': 1, 'Child answer': 1 });
    });

    it('shows of its parent what its Agent received: not what was rewound before the fork, but what was rewound after it', async () => {
        const { row } = await openFork({
            parentMessages: [
                user('kept-ask', 1, 'Kept ask'), agent('kept-answer', 2, 'Kept answer'),
                user('before-ask', 3, 'Before ask'), agent('before-answer', 4, 'Before answer'),
                user('after-ask', 5, 'After ask'), agent('after-answer', 6, 'After answer'),
            ],
            parentRewinds: [rewind(3, 4, FORKED_AT - 1), rewind(5, 6, FORKED_AT + 1)],
            childMessages: [user('child-ask', 1, 'Child ask'), agent('child-answer', 2, 'Child answer')],
        });

        expect(['kept-ask', 'kept-answer', 'before-ask', 'before-answer', 'after-ask', 'after-answer', 'child-ask', 'child-answer']
            .filter(id => row(id) !== null))
            .toEqual(['kept-ask', 'kept-answer', 'after-ask', 'after-answer', 'child-ask', 'child-answer']);
    });

    it('offers Rewind on its own messages only, never on its parent’s message with the same number', async () => {
        const selection = { path: '/workspace', host: 'localhost', flavor: 'codex', codexBackendMode: 'appServer' } as const;
        const { element } = await openFork({
            parentMessages: [user('parent-ask', 1, 'Parent ask'), agent('parent-answer', 2, 'Parent answer')],
            childMessages: [user('child-ask', 1, 'Child ask'), agent('child-answer', 2, 'Child answer')],
            child: { active: true, rollbackEligibleTurnStarts: [1] },
            childMetadata: { ...selection,
                agentRuntimeCapabilitiesV1: readRuntimeCapabilitiesForSession({ agentId: 'codex', metadata: selection })! },
        });
        for (const id of ['parent-ask', 'child-ask']) {
            await React.act(async () => element(`transcript-message-actions-opener:${id}`)!.focus());
            // The opened row is proven by its Copy, so a missing Rewind is a decision and not a closed row.
            await vi.waitFor(() => expect(element(`transcript-message-copy:${id}`)).not.toBeNull());
        }

        expect(element('transcript-message-rollback:child-ask')).not.toBeNull();
        expect(element('transcript-message-rollback:parent-ask')).toBeNull();
    });
});
