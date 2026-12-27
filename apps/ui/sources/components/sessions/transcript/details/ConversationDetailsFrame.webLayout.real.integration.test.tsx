/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';

installWebLayoutBridge();
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
vi.mock('@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold', async () =>
    import('@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold.web'));
vi.mock('@/components/ui/forms/MultiTextInput', async () => import('@/components/ui/forms/MultiTextInput.web'));
installAgentInputCommonModuleMocks({ reactNative: async () => import('@/platform/shims/reactNativeWebShim') });
vi.doMock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const mock = createReanimatedModuleMock();
    const rn = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const hosts = { View: rn.View, ScrollView: rn.ScrollView, Text: rn.Text };
    return { ...mock, ...hosts, default: { ...mock.default, ...hosts } };
});
const { installSessionPaneRuntimeTestHarness } = await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness();
const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
const { SessionCockpitChromeRegistryProvider, useSessionCockpitBottomChromeHeightSetter } = await import('@/components/workspaceCockpit/session/SessionCockpitChromeRegistry');
const { ConversationDetailsFrame } = await import('./ConversationDetailsFrame');

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = null;
    container?.remove();
    container = null;
});

const BAR = 94;
const suggestions = async () => [];

function PhoneBar() {
    const setHeight = useSessionCockpitBottomChromeHeightSetter();
    React.useLayoutEffect(() => setHeight(BAR), [setHeight]);
    return null;
}

describe('a conversation beside the Session on a phone, as a browser lays it out', () => {
    it.each([[390, 844], [360, 640]])('keeps the send button above the bottom bar and the last line above the composer at %i by %i', async (width, height) => {
        Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
        Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
        window.dispatchEvent(new Event('resize'));
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        await act(async () => { root!.render(<runtime.Wrapper><SessionCockpitChromeRegistryProvider>
            <PhoneBar />
            <div style={{ width, height, display: 'flex' }}>
                <ConversationDetailsFrame composer={
                    <AgentInput sessionId="s1" value={'One line of the message\n'.repeat(3).trim()} placeholder="Message" onChangeText={() => {}}
                        onSend={() => {}} autocompleteKinds={[]} autocompleteSuggestions={suggestions} />
                }>
                    <div style={{ height: 120, flexShrink: 0 }} />
                    <div data-testid="conversation" style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}><div style={{ height: 1200 }} /></div>
                </ConversationDetailsFrame>
            </div>
        </SessionCockpitChromeRegistryProvider></runtime.Wrapper>); });
        const layout = await measureWebLayout(container, { viewport: { width, height }, settle: (replay) => act(replay) });
        const send = layout.rect('session-composer-send');
        expect(send.height).toBeGreaterThan(20);
        expect(send.bottom).toBeLessThanOrEqual(height - BAR + 0.5);
        // The conversation ends where the composer begins: nothing of it lies underneath.
        const conversation = layout.rect('conversation');
        expect(conversation.height).toBeGreaterThan(100);
        expect(conversation.bottom).toBeLessThanOrEqual(layout.rect('agent-content-input-footer').top + 0.5);
    });
});
