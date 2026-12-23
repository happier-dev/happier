import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import type { PersistedSessionMessagePinV1 } from '@happier-dev/session-core/pins';
import { installMessageViewCommonModuleMocks, revealTranscriptMessageActions } from './messageViewTestHelpers';

// Platform boundaries only: storage, the action registry and the row stay real.
installMessageViewCommonModuleMocks({ storage: (importOriginal) => importOriginal() });
const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { renderWithSessionTranscriptSource, standardCleanup } = await import('@/dev/testkit');
const { storage } = await import('@/sync/domains/state/storage');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { MessageView } = await import('./MessageView');

const onToggleMessagePin = vi.fn<(pin: PersistedSessionMessagePinV1) => void>();

async function renderMessage(message: UserTextMessage | AgentTextMessage, messagePins: readonly PersistedSessionMessagePinV1[]) {
    const screen = await renderWithSessionTranscriptSource(<InjectedAuthProvider credentials={null}>
        <MessageView sessionId="s1" metadata={null} message={message} messagePins={messagePins} onToggleMessagePin={onToggleMessagePin} />
    </InjectedAuthProvider>);
    await revealTranscriptMessageActions(screen, message.id);
    return screen;
}

afterEach(async () => {
    await standardCleanup();
    onToggleMessagePin.mockReset();
    storage.setState(storage.getInitialState(), true);
});

describe('MessageView message pin', () => {
    it('pins a message from its menu under the message\'s own identity', async () => {
        const screen = await renderMessage({ kind: 'user-text', id: 'u1', localId: 'local-u1', createdAt: 1, text: 'hello', seq: 7,
            transcriptBlockIndex: 0 }, []);
        // Only a pinned message shows its pin in the row; Pin waits under the row's menu.
        expect(screen.findByTestId('transcript-message-pin:u1')).toBeNull();
        const menu = screen.findAll(node => node.props.testID === 'plugin-message-actions-overflow-menu' && Array.isArray(node.props.items))[0];
        expect(menu?.props.items.map((item: { id: string }) => item.id)).toContain('pin');
        await act(async () => { menu!.props.onSelect('pin'); });
        expect(onToggleMessagePin).toHaveBeenCalledTimes(1);
        expect(onToggleMessagePin).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's1', seq: 7, transcriptBlockIndex: 0,
            routeMessageId: 'local:local-u1', role: 'user' }));
    });

    it('offers Unpin in the row of a pinned answer', async () => {
        const screen = await renderMessage({ kind: 'agent-text', id: 'a1', localId: 'local-a1', createdAt: 1, text: 'reply', seq: 8,
            transcriptBlockIndex: 1, isThinking: false }, [{ version: 1, sessionId: 's1', seq: 8, transcriptBlockIndex: 1,
            routeMessageId: 'local:local-a1', role: 'assistant', pinnedAtMs: 1_000, label: null }]);
        await screen.pressByTestIdAsync('transcript-message-pin:a1');
        expect(onToggleMessagePin).toHaveBeenCalledWith(expect.objectContaining({ seq: 8, routeMessageId: 'local:local-a1', role: 'assistant' }));
    });
});
