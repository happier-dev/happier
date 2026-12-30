import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';
import type { AgentTextMessage, UserTextMessage } from '@happier-dev/session-core/messages';
import type { PersistedSessionMessagePinV1 } from '@happier-dev/session-core/pins';
import { installMessageViewCommonModuleMocks, revealTranscriptMessageActions } from './messageViewTestHelpers';

// Platform boundaries only: storage, the action registry and the row stay real.
installMessageViewCommonModuleMocks({ storage: (importOriginal) => importOriginal() });
const { initializeRealAppRuntimeForTests } = await import('@/dev/testkit/harness/realAppRuntimeHarness');
await initializeRealAppRuntimeForTests();
const { renderHookWithSessionTranscriptSource, renderWithSessionTranscriptSource, standardCleanup } = await import('@/dev/testkit');
const { createSecretSettingsTestHarness } = await import('@/components/settings/secrets/secretSettingsTestHarness');
const { getPersistenceStorage, getPersistenceStorageWebKey } = await import('@/sync/domains/state/persistenceStorage');
const { clearPersistedSessionMessagePinsStorage, savePersistedSessionMessagePins, sessionMessagePinsStorageKey } =
    await import('@/sync/domains/state/sessionMessagePinsPersistence');
const { useSessionTranscriptNavigationEntriesFromMessages } = await import('./navigation/useSessionTranscriptNavigationEntries');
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

    it('updates the navigation and pin action after a sibling tab pins a message', async () => {
        const { window: browser } = new JSDOM('', { url: 'https://app.example.test/' });
        vi.stubGlobal('window', browser);
        vi.stubGlobal('document', browser.document);
        let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | undefined;
        try {
            home = await createSecretSettingsTestHarness();
            const message: UserTextMessage = {
                kind: 'user-text', id: 'u1', localId: 'local-u1', createdAt: 1, text: 'Keep this step', seq: 7,
                transcriptBlockIndex: 0,
            };
            const navigationInput = {
                activeServerAccountScope: home.scope, forkedTranscriptEnabled: false,
                messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message },
                sessionId: 's1', remoteBackfillEnabled: false,
            };
            const device = getPersistenceStorage();
            const key = sessionMessagePinsStorageKey(home.scope);
            let toggle: Promise<void> | undefined;
            function TranscriptRow() {
                const pins = useSessionTranscriptNavigationEntriesFromMessages(navigationInput);
                return <MessageView sessionId="s1" metadata={null} message={message} messagePins={pins.sessionMessagePins}
                    onToggleMessagePin={(target) => { toggle = Promise.resolve(pins.togglePersistedSessionMessagePin(target)); }} />;
            }

            // Capture the bytes produced by the real writer. The sibling's write reaches this
            // realm through the browser adapter, without calling this realm's pin subscribers.
            savePersistedSessionMessagePins('s1', [{
                version: 1, sessionId: 's1', seq: 7, transcriptBlockIndex: 0,
                routeMessageId: 'local:local-u1', role: 'user', pinnedAtMs: 1_000, label: null,
            }], home.scope);
            const pinnedBytes = device.getString(key);
            if (pinnedBytes === undefined) throw new Error('Expected the pin writer to persist a record');
            clearPersistedSessionMessagePinsStorage(home.scope);

            const navigation = await renderHookWithSessionTranscriptSource(
                () => useSessionTranscriptNavigationEntriesFromMessages(navigationInput),
            );
            const screen = await renderWithSessionTranscriptSource(
                <InjectedAuthProvider credentials={home.credentials}><TranscriptRow /></InjectedAuthProvider>,
            );
            await revealTranscriptMessageActions(screen, message.id);
            const menuPin = () => screen.findAll(node => node.props.testID === 'plugin-message-actions-overflow-menu'
                && Array.isArray(node.props.items))[0]?.props.items.find((item: { id: string }) => item.id === 'pin');

            expect(navigation.getCurrent().transcriptNavigationEntries[0]?.pinned).toBe(false);
            expect(menuPin()?.title).toBe('session.transcriptNavigation.pinMessageA11y');

            await act(async () => {
                device.set(key, pinnedBytes);
                browser.dispatchEvent(new browser.StorageEvent('storage', {
                    key: getPersistenceStorageWebKey(key), storageArea: browser.localStorage,
                    oldValue: null, newValue: pinnedBytes,
                }));
            });

            expect(navigation.getCurrent().transcriptNavigationEntries[0]?.pinned).toBe(true);
            expect(menuPin()).toBeUndefined();
            expect(screen.findHostByTestId('transcript-message-pin:u1')?.props.accessibilityLabel)
                .toBe('session.transcriptNavigation.unpinMessageA11y');

            await screen.pressByTestIdAsync('transcript-message-pin:u1');
            await act(async () => {
                if (!toggle) throw new Error('Expected the row to start the pin Action');
                await toggle;
            });
            expect(device.getString(key)).toBeUndefined();
            expect(navigation.getCurrent().transcriptNavigationEntries[0]?.pinned).toBe(false);
        } finally {
            try {
                standardCleanup();
                if (home) {
                    clearPersistedSessionMessagePinsStorage(home.scope);
                    await home.dispose();
                }
            } finally {
                vi.unstubAllGlobals();
                browser.close();
            }
        }
    });
});
