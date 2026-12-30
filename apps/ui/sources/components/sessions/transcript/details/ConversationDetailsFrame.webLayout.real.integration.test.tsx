/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright';
import { installWebLayoutBridge, measureWebLayout, resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createToolCallMessageFixture } from '@/dev/testkit/fixtures/transcriptFixtures';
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
const { ToolFullView } = await import('@/components/tools/shell/views/ToolFullView');
const { AppSessionTranscriptSourceProvider } = await import('../source/appSessionTranscriptSource');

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

    it('fits a helper transcript and its queued follow-up into the 390 px conversation', async () => {
        const width = 390;
        const height = 844;
        Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
        Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: height });
        window.dispatchEvent(new Event('resize'));
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
        const interaction = { canSendMessages: true, canApprovePermissions: true };
        const recipient = { kind: 'execution_run', runId: 'side-run' } as const;
        const { id, tool } = createToolCallMessageFixture({ tool: { name: 'SubAgentRun' } });
        const followUp = 'QA R18 Wartende Nachricht für den bereits arbeitenden Helper.';
        // Give the transcript a classic scrollbar gutter even in headless Chromium.
        const scrollbar = '[data-testid="helper-transcript-scroller"]::-webkit-scrollbar { width: 10px; height: 10px; }';
        await act(async () => { root!.render(<runtime.Wrapper><SessionCockpitChromeRegistryProvider>
            <PhoneBar />
            <div style={{ width, height, display: 'flex', flexDirection: 'column', boxSizing: 'border-box', padding: '190px 16px 0' }}>
                <style>{scrollbar}</style>
                <ConversationDetailsFrame composer={
                    <AgentInput sessionId="s1" value="" placeholder="Message" onChangeText={() => {}}
                        onSend={() => {}} autocompleteKinds={[]} autocompleteSuggestions={suggestions} />
                }>
                    <AppSessionTranscriptSourceProvider sessionId="s1" interaction={interaction}>
                        <ToolFullView sessionId="s1" owningMessageId={id} tool={tool}
                            header={<div style={{ height: 124 }}>
                                <div style={{ whiteSpace: 'nowrap' }}>QA_R18_HELPER_TIMED_1229 — Bitte warte wie vorgesehen und prüfe die Änderungen im Repository</div>
                            </div>}
                            messages={[
                                { kind: 'user-text', id: 'question', localId: null, createdAt: 1,
                                    text: 'QA_R18_HELPER_TIMED_1229 Bitte warte wie vorgesehen und verändere keine Dateien. QA-A Round 18 interaktive Unterhaltung.' },
                                { kind: 'agent-text', id: 'answer', localId: null, createdAt: 2, text: 'QA R18 stand-in is handling this turn now.' },
                            ]}
                            pendingRecipient={recipient}
                            pendingRunTurnInFlight
                            pendingMessages={[{ id: 'follow-up', localId: 'follow-up', recipient,
                                text: followUp, createdAt: 3, updatedAt: 3, rawRecord: {}, source: 'server_pending' }]}
                        />
                    </AppSessionTranscriptSourceProvider>
                </ConversationDetailsFrame>
            </div>
        </SessionCockpitChromeRegistryProvider></runtime.Wrapper>); });

        const region = container.querySelector('[data-testid="agent-content-layer"]')!;
        const scroller = [...region.querySelectorAll('div')].find(element => {
            const style = window.getComputedStyle(element);
            return style.overflowY === 'auto' || style.overflow === 'auto';
        });
        if (!scroller) throw new Error('The helper transcript did not mount a scroll container');
        scroller.dataset.testid = 'helper-transcript-scroller';
        // The frame paints the surface the conversation lies on (a page, a sheet); nothing between them covers it.
        const covers: string[] = [];
        for (let box = scroller.parentElement!; box !== region; box = box.parentElement!) {
            const ground = window.getComputedStyle(box).backgroundColor;
            if (ground && ground !== 'transparent' && ground !== 'rgba(0, 0, 0, 0)') covers.push(ground);
        }
        expect(covers).toEqual([]);
        Object.defineProperty(scroller, 'scrollBy', { value: ({ top = 0, left = 0 }: ScrollToOptions) => {
            scroller.scrollTop += top;
            scroller.scrollLeft += left;
        } });
        const browser = await chromium.launch({
            executablePath: resolveChromiumExecutable(),
            ignoreDefaultArgs: ['--hide-scrollbars'],
        });
        const layout = await measureWebLayout(container, { browser, viewport: { width, height }, settle: replay => act(replay) })
            .finally(() => browser.close());
        const transcript = layout.rect('helper-transcript-scroller');
        expect(transcript.clientWidth).toBeGreaterThan(300);
        expect(transcript.scrollHeight).toBeGreaterThan(transcript.clientHeight!);
        expect(layout.rect('tool-fullview-transcript-message-question').width).toBeGreaterThan(100);
        expect(transcript.text).toContain(followUp);
        expect(transcript.scrollWidth).toBeGreaterThan(transcript.clientWidth!);
        // A wide row may extend past the edge, but the transcript must not acquire a horizontal scrollbar.
        expect(transcript.clientHeight).toBe(Math.round(transcript.height));
    });
});
