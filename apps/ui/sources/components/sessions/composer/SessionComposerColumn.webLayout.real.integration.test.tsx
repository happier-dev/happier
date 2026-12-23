/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { installAgentInputCommonModuleMocks } from '@/components/sessions/agentInput/agentInputTestHelpers';

installWebLayoutBridge();
vi.mock('socket.io-client', async (importOriginal) => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));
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
const { ComposerKeyboardScaffold } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold.web');
const { SessionComposerCardStack, SessionComposerColumn, useSessionComposerColumn } = await import('./SessionComposerColumn');

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(async () => {
    await act(async () => { root?.unmount(); });
    root = null;
    container?.remove();
    container = null;
});

const WIDTH = 390;
/** What the phone leaves between the Session header and its floating tab bar. */
const ROOM = 560;
const suggestions = async () => [];

function Input(props: Readonly<{ text: string }>) {
    const column = useSessionComposerColumn();
    return <AgentInput sessionId="s1" value={props.text} placeholder="Message" onChangeText={() => {}} onSend={() => {}}
        autocompleteKinds={[]} autocompleteSuggestions={suggestions}
        maxPanelHeight={column?.caps.maxPanelHeight} inputMaxHeight={column?.caps.inputMaxHeight}
        onTextlessHeightChange={column?.reportTextlessHeight} onTextHeightChange={column?.reportTextHeight} />;
}

describe('the Session composer under tall cards on a phone, as a browser lays it out', () => {
    it('stays whole above the tab bar while the cards scroll', async () => {
        Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: WIDTH });
        Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
        window.dispatchEvent(new Event('resize'));
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        const expansion = { expanded: false, setExpanded: () => {} };
        await act(async () => { root!.render(<runtime.Wrapper><div style={{ width: WIDTH, height: ROOM, display: 'flex' }}>
            <ComposerKeyboardScaffold testID="room" mode="session" composerTestID="composer" composer={
                <SessionComposerColumn expansion={expansion}>
                    <SessionComposerCardStack testID="cards"><View style={{ height: 900 }} /></SessionComposerCardStack>
                    <Input text={'One line of the message\n'.repeat(4).trim()} />
                </SessionComposerColumn>
            }><View /></ComposerKeyboardScaffold>
        </div></runtime.Wrapper>); });
        const layout = await measureWebLayout(container, { viewport: { width: WIDTH, height: 844 }, settle: (replay) => act(replay) });
        const room = layout.rect('room');
        expect(layout.rect('agent-input-material-surface').bottom).toBeLessThanOrEqual(room.bottom + 0.5);
        expect(layout.rect('composer').top).toBeGreaterThanOrEqual(room.top - 0.5);
        expect(layout.rect('cards').height).toBeGreaterThan(100);
    });
});
