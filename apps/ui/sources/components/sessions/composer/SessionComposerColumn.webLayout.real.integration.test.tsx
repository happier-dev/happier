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
/** Work that ended with an error, as tall as its card is on a phone: its text needs the Session's records. */
vi.mock('@/components/tools/shell/approvals/ApprovalPromptCard', async () => {
    const { View: Box } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return { ApprovalPromptCard: () => <Box style={{ height: 122 }} /> };
});
const { installSessionPaneRuntimeTestHarness } = await import('@/components/sessions/panes/sessionPaneRuntimeTestHarness');
const runtime = installSessionPaneRuntimeTestHarness();
const { AgentInput } = await import('@/components/sessions/agentInput/AgentInput');
const { ComposerKeyboardScaffold } = await import('@/components/sessions/keyboardAvoidance/ComposerKeyboardScaffold.web');
const { SessionComposerAgentInput } = await import('./SessionComposerAgentInput');
const { SessionTranscriptSourceProvider } = await import('@/components/sessions/transcript/source/SessionTranscriptSourceContext');
const { createReadOnlySessionTranscriptSource } = await import('@/components/sessions/transcript/source/readOnlySessionTranscriptSource');
await import('@/components/tools/shell/approvals/ApprovalPromptCard');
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
/** The same with the tab strip only, as a guest's phone shows a stopped or quiet Session. */
const PHONE_ROOM = 690;
const suggestions = async () => [];

function Input(props: Readonly<{ text: string }>) {
    const column = useSessionComposerColumn();
    return <AgentInput sessionId="s1" value={props.text} placeholder="Message" onChangeText={() => {}} onSend={() => {}}
        autocompleteKinds={[]} autocompleteSuggestions={suggestions}
        maxPanelHeight={column?.caps.maxPanelHeight} inputMaxHeight={column?.caps.inputMaxHeight}
        onTextlessHeightChange={column?.reportTextlessHeight} onTextHeightChange={column?.reportTextHeight} />;
}

type ComposerProps = React.ComponentProps<typeof SessionComposerAgentInput>;
const FAILED_WORK = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ artifact: { id }, approval: { status: 'failed' } })) as unknown as
    NonNullable<ComposerProps['approvalRequests']>;
/** A picked slide picture, and paragraphs picked in a letter with their words. */
const pieces = (paragraphs: number): NonNullable<ComposerProps['attachmentRowItems']> => [
    { kind: 'badge', key: 'picture', label: 'Slide 1, the picture' },
    ...Array.from({ length: paragraphs }, (_value, index) => ({
        kind: 'surface' as const, key: `paragraph-${index}`, label: 'The first paragraph', sizing: 'content' as const,
        renderedContent: <View style={{ height: 94 }} />,
    })),
];
const noMentions = { mentions: [], subscribe: () => () => {}, getSnapshot: () => '', onMentionsChange: () => {} } satisfies ComposerProps['structuredInputPersistence'];
const session = createReadOnlySessionTranscriptSource({ sessionId: 's1', messages: [], reducerState: null, metadata: null, agentState: null });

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

    it.each([
        ['a short message', 2, 'Make both warmer'],
        ['a long message without spaces', 2, 'x'.repeat(600)],
        ['many pieces', 8, 'Make all of them warmer'],
    ])('keeps Send above the tab bar under work that could not finish, with pieces and %s', async (_case, paragraphs, text) => {
        Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: WIDTH });
        Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 844 });
        window.dispatchEvent(new Event('resize'));
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        const expansion = { expanded: false, setExpanded: () => {} };
        await act(async () => { root!.render(<runtime.Wrapper><SessionTranscriptSourceProvider source={session}><div style={{ width: WIDTH, height: PHONE_ROOM, display: 'flex' }}>
            <ComposerKeyboardScaffold testID="room" mode="session" composerTestID="composer" composer={
                <SessionComposerColumn expansion={expansion}>
                    <SessionComposerAgentInput sessionId="s1" value={text} placeholder="Message" onChangeText={() => {}} onSend={() => {}}
                        autocompleteKinds={[]} autocompleteSuggestions={suggestions} structuredInputPersistence={noMentions}
                        approvalRequests={FAILED_WORK} attachmentRowItems={pieces(paragraphs)} canApprovePermissions />
                </SessionComposerColumn>
            }><View /></ComposerKeyboardScaffold>
        </div></SessionTranscriptSourceProvider></runtime.Wrapper>); });
        const layout = await measureWebLayout(container, {
            viewport: { width: WIDTH, height: 844 }, settle: (replay) => act(replay),
            ...(process.env.HAPPIER_TEST_COMPOSER_SHOT ? { screenshotPath: `${process.env.HAPPIER_TEST_COMPOSER_SHOT}-${paragraphs}-${text.length}.png` } : {}),
        });
        const room = layout.rect('room');
        const send = layout.rect('session-composer-send');
        expect(send.bottom).toBeLessThanOrEqual(room.bottom + 0.5);
        expect(send.receivesPointer).toBe(true);
        expect(layout.rect('composer').top).toBeGreaterThanOrEqual(room.top - 0.5);
        // The written words keep a whole line, and the cards stay a list that can be read and scrolled.
        expect(layout.rect('session-composer-input').height).toBeGreaterThanOrEqual(22);
        expect(layout.rect('agentInput.permissionRequests.scroll').height).toBeGreaterThanOrEqual(122);
    });
});
