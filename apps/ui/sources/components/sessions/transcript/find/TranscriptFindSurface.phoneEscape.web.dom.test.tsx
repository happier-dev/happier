/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { createRoot } from 'react-dom/client';
import type { Message } from '@happier-dev/session-core/messages';
import { describe, expect, it, vi } from 'vitest';

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { FindComposerSlotHost, FindComposerSlotProvider } from '@/components/ui/find/FindComposerSlot';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createTestSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { buildChatListItems } from '../../chatListItems';
import { createReadOnlySessionTranscriptSource, type ReadOnlySessionTranscriptSnapshot } from '../source/readOnlySessionTranscriptSource';
import { TranscriptFindSurface } from './TranscriptFindSurface';
import { createTranscriptFindModel, type TranscriptFindCorpus } from './useTranscriptFind';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

it('closes Find with Escape from the phone bar\'s own buttons before the Session takes the key', async () => {
    const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
    const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(844);
    const message: Message = { kind: 'user-text', id: 'm', localId: null, createdAt: 1, seq: 1, text: 'flour and flour' };
    const source = createTestSessionTranscriptSource({ sessionId: 's', serverId: 'home', messages: [message] });
    const items = buildChatListItems({ messageIdsOldestFirst: ['m'], messagesById: { m: message }, pendingMessages: [] });
    let corpus: TranscriptFindCorpus = { messages: [message], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } };
    const model = createTranscriptFindModel({ readCorpus: () => corpus, loadPage: null,
        jumpToTarget: async target => ({ status: 'scrolled', target }), reveal: async () => {} });
    model.open(); model.setQuery('flour');
    const leaveSession = vi.fn(() => true);
    function Session() {
        const viewportRef = React.useRef<React.ElementRef<typeof View>>(null);
        useEscapeLayer({ enabled: true, priority: ESCAPE_LAYER_PRIORITIES.focusSessionSurface, onEscape: leaveSession });
        return <FindComposerSlotProvider>
            <View ref={viewportRef}>
                <TranscriptFindSurface model={model} source={source} sessionId="s" serverId="home" viewportRef={viewportRef}
                    items={items} loadedMessages={[]} publishCorpus={next => { corpus = next; }} measureMessage={() => null} contentHeight={0}>
                    <View />
                </TranscriptFindSurface>
            </View>
            <FindComposerSlotHost composer={<View />} />
        </FindComposerSlotProvider>;
    }
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    try {
        await act(async () => { root.render(<KeyboardShortcutProvider handlers={{}}>
            <PluginSurfaceFocusEligibilityProvider active>
                <DestinationInstanceHost tabId="transcript" ref={{ kind: 'project', params: { workspaceRefId: 'p' } }}
                    pathname="/projects/p" focused visible navigation={{ push() {}, replace() {}, back() {} }}>
                    <Session />
                </DestinationInstanceHost>
            </PluginSurfaceFocusEligibilityProvider>
        </KeyboardShortcutProvider>); });
        const next = container.querySelector<HTMLElement>('[data-testid="find-composer-slot"] [aria-label="Next match"]')!;
        await act(async () => { container.querySelector<HTMLInputElement>('[data-testid="find-composer-slot"] input')!.focus(); });
        await act(async () => { next.focus(); });
        await act(async () => { next.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); });
        expect(leaveSession).not.toHaveBeenCalled();
        expect(model.getSnapshot().open).toBe(false);
    } finally {
        await act(async () => { root.unmount(); });
        container.remove(); model.dispose(); width.mockRestore(); height.mockRestore();
    }
});

describe('phone transcript Find paging', () => {
    it.each([
        { entry: 'newer note', hasOlder: false, hasNewer: true, direction: 'newer' },
        { entry: 'Next match', hasOlder: true, hasNewer: true, direction: 'newer' },
        { entry: 'Search key', hasOlder: true, hasNewer: false, direction: 'older' },
        { entry: 'busy older note', hasOlder: true, hasNewer: false, direction: 'older' },
    ] as const)('continues history from the $entry', async ({ entry, hasOlder, hasNewer, direction }) => {
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(390);
        const height = vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(844);
        const message = (id: string, seq: number, text: string): Message =>
            ({ kind: 'user-text', id, localId: null, createdAt: seq, seq, text });
        const busy = entry === 'busy older note';
        const visibleMessage = message('window', 3, entry === 'Next match' ? 'needle' : 'visible history');
        const hit = message('page-hit', direction === 'newer' ? 4 : 1, 'needle');
        let data = {
            messages: [visibleMessage] as readonly Message[],
            historyState: { isLoaded: true, hasOlder, hasNewer, isLoadingOlder: busy },
            metadata: null, reducerState: null, agentState: null,
        } satisfies ReadOnlySessionTranscriptSnapshot;
        const source = createReadOnlySessionTranscriptSource({ ...data, sessionId: 's' });
        let corpus: TranscriptFindCorpus = { messages: data.messages, history: data.historyState };
        const reveal = vi.fn(async () => {});
        const loadPage = vi.fn<NonNullable<Parameters<typeof createTranscriptFindModel>[0]['loadPage']>>();
        loadPage.mockResolvedValueOnce(busy
            ? { loaded: 0, hasMore: true, status: 'in_flight' }
            : { loaded: 0, hasMore: true, status: 'retryable_error' });
        loadPage.mockImplementation(async (requested) => {
            if (requested !== direction) return { loaded: 0, hasMore: false, status: 'no_more' };
            data = {
                ...data,
                messages: direction === 'newer' ? [...data.messages, hit] : [hit, ...data.messages],
                historyState: { ...data.historyState, [hasNewer ? 'hasNewer' : 'hasOlder']: false },
            };
            corpus = { messages: data.messages, history: data.historyState };
            source.update(data);
            return { loaded: 1, hasMore: false, status: 'loaded' };
        });
        const model = createTranscriptFindModel({ readCorpus: () => corpus, loadPage,
            jumpToTarget: async target => ({ status: 'scrolled', target }), reveal });
        model.setQuery('needle');
        function Session() {
            const viewportRef = React.useRef<React.ElementRef<typeof View>>(null);
            const ids = source.useMessageIdsOldestFirst();
            const byId = source.useMessagesById();
            const items = React.useMemo(() => buildChatListItems({
                messageIdsOldestFirst: ids, messagesById: byId, pendingMessages: [],
            }), [ids, byId]);
            const publishCorpus = React.useCallback((next: TranscriptFindCorpus) => { corpus = next; }, []);
            return <FindComposerSlotProvider>
                <View ref={viewportRef}>
                    <TranscriptFindSurface model={model} source={source} sessionId="s" serverId={null} viewportRef={viewportRef}
                        items={items} loadedMessages={[]} publishCorpus={publishCorpus} measureMessage={() => null} contentHeight={0}>
                        <View />
                    </TranscriptFindSurface>
                </View>
                <FindComposerSlotHost composer={<View />} />
            </FindComposerSlotProvider>;
        }
        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        const press = async (selector: string) => {
            const action = container.querySelector<HTMLElement>(`[data-testid="find-composer-slot"] ${selector}`);
            expect(action).not.toBeNull();
            await act(async () => { action!.click(); await model.settled(); });
        };
        try {
            await act(async () => { root.render(<KeyboardShortcutProvider handlers={{}}>
                <PluginSurfaceFocusEligibilityProvider active>
                    <DestinationInstanceHost tabId="transcript" ref={{ kind: 'project', params: { workspaceRefId: 'p' } }}
                        pathname="/projects/p" focused visible navigation={{ push() {}, replace() {}, back() {} }}>
                        <Session />
                    </DestinationInstanceHost>
                </PluginSurfaceFocusEligibilityProvider>
            </KeyboardShortcutProvider>); });
            if (entry === 'Search key') {
                const input = container.querySelector<HTMLInputElement>('[data-testid="find-composer-slot"] input')!;
                await act(async () => { input.focus(); });
                await act(async () => {
                    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
                    await model.settled();
                });
            } else {
                await press(entry === 'Next match' ? '[aria-label="Next match"]'
                    : hasNewer ? '[data-testid="transcript-find-search-newer"]' : '[data-testid="transcript-find-search-older"]');
            }
            expect(loadPage.mock.calls).toEqual([[direction]]);
            if (busy) {
                // A page owned by the source arrives after Find has settled. Only the source publishes it.
                data = { ...data, messages: [message('arriving-hit', 2, 'needle'), ...data.messages],
                    historyState: { ...data.historyState, isLoadingOlder: false } };
                await act(async () => { source.update(data); });
                expect(model.status).toMatchObject({ kind: 'results', total: 1 });
                await press('[data-testid="transcript-find-search-older"]');
            } else {
                expect(model.status).toMatchObject({ kind: 'results', coverage: 'partialErrors' });
                await press('[data-testid="transcript-find-retry"]');
            }
            expect(loadPage.mock.calls).toEqual([[direction], [direction]]);
            expect(model.status).toMatchObject({ kind: 'results', total: busy || entry === 'Next match' ? 2 : 1,
                coverage: entry === 'Next match' ? 'loaded' : 'complete' });
            expect(reveal).toHaveBeenLastCalledWith(expect.objectContaining({ messageId: hit.id }), expect.anything());
        } finally {
            await act(async () => { root.unmount(); });
            container.remove(); model.dispose(); width.mockRestore(); height.mockRestore();
        }
    });
});
