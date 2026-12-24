/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { View } from 'react-native';
import { createRoot } from 'react-dom/client';
import type { Message } from '@happier-dev/session-core/messages';
import { expect, it, vi } from 'vitest';

import { DestinationInstanceHost } from '@/components/appShell/workspace/DestinationInstanceHost';
import { FindComposerSlotHost, FindComposerSlotProvider } from '@/components/ui/find/FindComposerSlot';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { createTestSessionTranscriptSource } from '@/dev/testkit/sessionTranscriptSource';
import { ESCAPE_LAYER_PRIORITIES, useEscapeLayer } from '@/keyboard/escape';
import { KeyboardShortcutProvider } from '@/keyboard/KeyboardShortcutProvider';
import { buildChatListItems } from '../../chatListItems';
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
