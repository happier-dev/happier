/** @vitest-environment jsdom */
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import type { Message } from '@happier-dev/session-core/messages';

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
const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { AppSessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/appSessionTranscriptSource');
const { ChatList } = await import('./ChatList');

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
        .findLast(candidate => candidate.textContent === text);
    if (!element) return null;
    let opacity = 1;
    for (; element && element !== row; element = element.parentElement) opacity *= Number.parseFloat(getComputedStyle(element).opacity || '1');
    return opacity;
}

describe('a forked Session that was itself rewound', () => {
    it.each(['linear', 'turns'] as const)('shows its parent’s messages normally although they carry the rewound numbers (%s)', async (transcriptGroupingMode) => {
        // jsdom supplies no layout; only browser measurement boundaries are substituted.
        vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            const height = this.style.overflowY === 'auto' || this.style.overflow === 'auto' ? 600 : 60;
            return { x: 0, y: 0, width: 800, height, top: 0, left: 0, right: 800, bottom: height, toJSON: () => ({}) };
        });
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800);

        const base = createSessionFixture().metadata!;
        const parent = createSessionFixture({ id: 'parent' });
        // Each Session numbers its own messages from 1, so the child's rewound 1-2 also exist in the parent.
        const child = createSessionFixture({ id: 'child', metadata: {
            ...base,
            forkV1: { v: 1, parentSessionId: 'parent', parentCutoffSeqInclusive: 2, createdAtMs: 1, strategy: 'replay' },
            sessionRollbackRangesV1: { v: 1, updatedAt: 8, ranges: [{
                startSeqInclusive: 1, endSeqInclusive: 2, rolledBackAt: 8,
                target: { type: 'before_user_message', userMessageSeq: 1 },
            }] },
        } });
        storage.setState({
            isDataReady: true,
            sessions: { parent, child },
            sessionMessages: {
                parent: loadedTranscript([user('parent-ask', 1, 'Parent ask'), agent('parent-answer', 2, 'Parent answer')]),
                child: loadedTranscript([
                    user('child-rewound-ask', 1, 'Rewound ask'), agent('child-rewound-answer', 2, 'Rewound answer'),
                    user('child-ask', 3, 'Child ask'), agent('child-answer', 4, 'Child answer'),
                ]),
            },
            sessionMessagesHistoryStartLoaded: { parent: true, child: true },
            settings: { ...initialState.settings, transcriptGroupingMode },
        });

        container = document.createElement('div');
        document.body.appendChild(container);
        root = createRoot(container);
        await React.act(async () => root!.render(<AppPaneProvider>
            <AppSessionTranscriptSourceProvider sessionId="child" serverId={child.serverId ?? null}>
                <ChatList session={child} sessionSurfaceKey="fork-rewind" />
            </AppSessionTranscriptSourceProvider>
        </AppPaneProvider>));

        const row = (id: string) => container!.querySelector(`[data-testid="transcript-message-${id}"]`);
        await vi.waitFor(() => expect(row('child-answer')).not.toBeNull());
        expect(row('child-rewound-ask')).toBeNull();
        expect(row('child-rewound-answer')).toBeNull();
        expect({
            'Parent ask': drawnOpacity(row('parent-ask'), 'Parent ask'),
            'Parent answer': drawnOpacity(row('parent-answer'), 'Parent answer'),
            'Child ask': drawnOpacity(row('child-ask'), 'Child ask'),
            'Child answer': drawnOpacity(row('child-answer'), 'Child answer'),
        }).toEqual({ 'Parent ask': 1, 'Parent answer': 1, 'Child ask': 1, 'Child answer': 1 });
    });
});
