// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { clearPendingNavigationState, setPendingNavigationLanding } from '@/activity/source/pendingNavigationRuntime';
import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import type { QuestionTrayScene } from '@/components/dev/questionTray/QuestionTraySpecimen';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    const mock = createReanimatedModuleMock();
    const animated = { ...mock.default, View, ScrollView, Text };
    return { ...mock, ...animated, default: animated };
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});
// The icon SDK draws through native SVG; a browser only needs its box.
vi.mock('@hugeicons/react-native', async () => {
    const { View } = await vi.importActual<typeof import('react-native-web')>('react-native-web');
    return {
        HugeiconsIcon: (props: { size?: number }) =>
            React.createElement(View, { style: { width: props.size ?? 16, height: props.size ?? 16 } }),
    };
});

installWebLayoutBridge();
Object.defineProperty(Range.prototype, 'getClientRects', { configurable: true, value: () => [] });
Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() });
vi.mock('@/components/ui/forms/MultiTextInput', async () => await import('@/components/ui/forms/MultiTextInput.web'));

// The tray loads its card body and question form on demand. Their cold graph belongs to collection, not to one
// case's wait: a wait that gives up leaves its `act` pending, and no later case commits state.
await import('@/components/tools/shell/views/ToolInlineBody');
await import('@/components/tools/renderers/workflow/AskUserQuestionView');
await import('@/components/ui/overlays/AnchoredTooltip');
const { QuestionTraySpecimen } = await import('@/components/dev/questionTray/QuestionTraySpecimen');

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    vi.restoreAllMocks();
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

/** Two waiting questions in the real tray, the first one answered unless `answer` is false. */
async function renderQuestionTray(
    width: number, roomPx: number, answer = true, answerUserAction?: () => Promise<void>, scene: 'set' | 'recommended' | 'parts' = 'set', serverId?: string,
) {
    // react-native-web reads its window from the document element, which jsdom leaves at zero.
    Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: width });
    window.dispatchEvent(new Event('resize'));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<AppPaneProvider><QuestionTraySpecimen scene={scene} roomPx={roomPx} answerUserAction={answerUserAction} serverId={serverId} /></AppPaneProvider>); });
    // The card shows its question form a moment after it mounts; lay out the tray once its choices are there.
    const firstChoice = '[data-testid="ask-user-question.option:0:0"]';
    await vi.waitFor(async () => {
        await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
        expect(host!.querySelector(firstChoice)).not.toBeNull();
    }, { timeout: 30_000 });
    if (answer) await act(async () => { host!.querySelector<HTMLElement>(firstChoice)!.click(); });
    return host;
}

describe('one waiting question in the composer tray', () => {
    async function renderComposer(
        answerUserAction: () => Promise<void>,
        scene: QuestionTrayScene = 'freeText',
        composerSendOptions?: React.ComponentProps<typeof QuestionTraySpecimen>['composerSendOptions'],
        sessionId?: string,
    ) {
        const onSend = vi.fn();
        host = document.createElement('div');
        document.body.appendChild(host);
        root = createRoot(host);
        const showScene = async (nextScene: QuestionTrayScene, anotherSession = false) => act(async () => root!.render(
            <AppPaneProvider>
                <div data-session="question" hidden={anotherSession}>
                    <QuestionTraySpecimen scene={nextScene} roomPx={null} answerUserAction={answerUserAction} onSend={onSend} composerSendOptions={composerSendOptions} sessionId={sessionId} />
                </div>
                {anotherSession && <div data-session="other">
                    <QuestionTraySpecimen scene="closed" roomPx={null} sessionId="another-session" />
                </div>}
            </AppPaneProvider>,
        ));
        await showScene(scene);
        const traySendId = scene === 'set' ? 'question-group-send' : 'ask-user-question.submit';
        await vi.waitFor(() => expect(host!.querySelector(`[data-testid="${traySendId}"]`)).not.toBeNull());
        const input = host.querySelector<HTMLElement>('[data-testid="session-composer-input"][contenteditable="true"]')!;
        expect(input).not.toBeNull();
        const getSend = () => host!.querySelector<HTMLElement>('[data-session="question"] [data-testid="session-composer-send"]')!;
        return { input, onSend, showScene, getSend };
    }

    async function typeComposer(input: HTMLElement, text: string) {
        await act(async () => {
            input.focus();
            const paragraph = input.querySelector('p')!;
            paragraph.textContent = text;
            window.getSelection()?.collapse(paragraph, 1);
            input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        });
        expect(input.textContent).toBe(text);
    }

    it('sends composer words to the exact waiting question and clears the draft', async () => {
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend, getSend } = await renderComposer(answerUserAction);
        expect(input.getAttribute('data-placeholder')).toBe(t('tools.askUserQuestion.replyInOwnWords'));
        await typeComposer(input, 'Test device');
        await act(async () => { getSend().click(); });
        expect(answerUserAction).toHaveBeenCalledExactlyOnceWith({
            id: 'dev-question-device', turnId: 'dev-turn-2', requestCreatedAt: 1,
            answers: { 'What should I call this device in the report?': ['Test device'] },
        });
        expect(onSend).not.toHaveBeenCalled();
        expect(input.textContent).toBe('');
        expect(host!.querySelector('[data-testid="ask-user-question.freeform:0"]')).toBeNull();
        expect(host!.textContent?.split('Test device')).toHaveLength(2);
    });

    it('takes "Other" to the message field and sends its words with the tray\'s Submit', async () => {
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend } = await renderComposer(answerUserAction, 'ownWords');
        const option = (id: string) => host!.querySelector<HTMLElement>(`[data-testid="ask-user-question.option:0:${id}"]`)!;
        await act(async () => { option('0').click(); });
        await act(async () => { option('other').click(); });
        expect(option('0').getAttribute('aria-checked')).toBe('false');
        expect(option('other').getAttribute('aria-checked')).toBe('true');
        expect(host!.querySelector('[data-testid="ask-user-question.freeform:0"]')).toBeNull();
        await vi.waitFor(() => expect(input.contains(document.activeElement)).toBe(true));
        await typeComposer(input, 'Neither, ask me tomorrow');
        await act(async () => { host!.querySelector<HTMLElement>('[data-testid="ask-user-question.submit"]')!.click(); });
        expect(answerUserAction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            answers: { 'Check 7 needs a fresh install. Use the internal-track build, or sideload the APK?': ['Neither, ask me tomorrow'] },
        }));
        expect(onSend).not.toHaveBeenCalled();
        expect(input.textContent).toBe('');
    });

    it('keeps the same draft available to retry when the question answer fails', async () => {
        const answerUserAction = vi.fn(async () => {}).mockRejectedValueOnce(new HappyError('Rejected', false));
        const { input, onSend, getSend } = await renderComposer(answerUserAction);
        await typeComposer(input, 'Test device');
        await act(async () => { getSend().click(); });
        expect(answerUserAction).toHaveBeenCalledOnce();
        expect(input.textContent).toBe('Test device');
        await act(async () => { getSend().click(); });
        expect(answerUserAction).toHaveBeenCalledTimes(2);
        expect(onSend).not.toHaveBeenCalled();
        expect(input.textContent).toBe('');
    });

    it('clears the Home failure as soon as the field sends again or its words change', async () => {
        const offline = new HappyError('The Home is unavailable', true, { code: 'server_unreachable', kind: 'network' });
        const retry = createDeferred<void>();
        const answerUserAction = vi.fn(async () => {})
            .mockRejectedValueOnce(offline).mockReturnValueOnce(retry.promise);
        const { input, onSend, getSend } = await renderComposer(answerUserAction);
        const failure = "Your answer didn't go out. Send it again.";
        await typeComposer(input, 'Test device');
        await act(async () => { getSend().click(); });
        expect(host!.textContent).toContain(failure);

        await act(async () => { getSend().click(); });
        expect(answerUserAction).toHaveBeenCalledTimes(2);
        expect(host!.textContent).not.toContain(failure);
        await act(async () => { retry.reject(offline); });
        expect(host!.textContent).toContain(failure);

        await typeComposer(input, 'Updated device');
        expect(host!.textContent).not.toContain(failure);
        await act(async () => { getSend().click(); });
        expect(answerUserAction).toHaveBeenLastCalledWith(expect.objectContaining({
            answers: { 'What should I call this device in the report?': ['Updated device'] },
        }));
        expect(onSend).not.toHaveBeenCalled();
    });

    it('keeps the unconfirmed outcome when the answer may have arrived', async () => {
        const answerUserAction = vi.fn(async () => {}).mockRejectedValueOnce(
            new HappyError('Acknowledgement lost', false, { code: 'STRUCTURED_QUESTION_SUBMISSION_UNCONFIRMED' }),
        );
        const { input, getSend } = await renderComposer(answerUserAction, 'freeText', undefined, 'unconfirmed-field-answer');
        await typeComposer(input, 'Test device');
        await act(async () => { getSend().click(); });
        expect(host!.textContent).toContain(t('sessionWork.questions.unconfirmed'));
        expect(host!.textContent).not.toContain("Your answer didn't go out.");
    });

    it.each([
        { shortcut: 'Ctrl+Enter', platform: 'Linux', key: { ctrlKey: true } },
        { shortcut: 'Ctrl+Shift+Enter', platform: 'Linux', key: { ctrlKey: true, shiftKey: true } },
        { shortcut: 'Cmd+Enter', platform: 'MacIntel', key: { metaKey: true } },
        { shortcut: 'alternate after send', platform: 'Linux', key: { ctrlKey: true, shiftKey: true }, afterSend: 'open' as const },
    ])('uses $shortcut to send the answer', async ({ platform, key, afterSend }) => {
        vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue(platform);
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend } = await renderComposer(answerUserAction, 'freeText', {
            sendMenuModes: ['agent_queue', 'server_pending', 'interrupt'],
            newSessionAfterSendMode: afterSend,
        });
        await typeComposer(input, 'Test device');
        await act(async () => {
            input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', ...key }));
        });
        expect(onSend).not.toHaveBeenCalled();
        expect(answerUserAction).toHaveBeenCalledOnce();
    });

    it('names the arrow Send answer and omits the delivery menu for a field reply', async () => {
        // Give RN Web a viewport to place the portaled tooltip in.
        vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1024);
        vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(768);
        window.dispatchEvent(new Event('resize'));
        const { input, getSend } = await renderComposer(vi.fn(async () => {}), 'freeText', {
            sendMenuModes: ['agent_queue', 'server_pending', 'interrupt'],
        });
        await typeComposer(input, 'Test device');
        const send = getSend();
        expect(send.getAttribute('aria-label')).toBe('Send answer');
        // jsdom provides no geometry for the portaled tooltip's anchor.
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 100, 32, 32));
        await act(async () => {
            send.dispatchEvent(new MouseEvent(window.PointerEvent ? 'pointerenter' : 'mouseenter', { bubbles: true }));
        });
        await vi.waitFor(() => expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('Send answer'));
        await act(async () => { send.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
        expect(document.querySelector('[data-testid^="agent-input-send-option-"]')).toBeNull();

        await typeComposer(input, '/compact');
        expect(getSend().getAttribute('aria-label')).toBe(t('common.send'));
    });

    it('leaves slash commands on the normal composer path', async () => {
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend, getSend } = await renderComposer(answerUserAction);
        await typeComposer(input, '/compact');
        await act(async () => { getSend().click(); });
        expect(onSend).toHaveBeenCalledOnce();
        expect(answerUserAction).not.toHaveBeenCalled();
    });

    it.each(['recommended', 'set'] as const)('sends an ordinary message with the %s question tray', async (scene) => {
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend, getSend } = await renderComposer(answerUserAction, scene);
        await typeComposer(input, 'Test device');
        await act(async () => { getSend().click(); });
        expect(onSend).toHaveBeenCalledOnce();
        expect(answerUserAction).not.toHaveBeenCalled();
    });

    it('answers the last question of a set from the message field once the others are answered', async () => {
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend, showScene, getSend } = await renderComposer(answerUserAction, 'set');
        // The first question's answer took it out of the waiting list.
        await showScene('freeText');
        await typeComposer(input, 'Test device');
        expect(getSend().getAttribute('aria-label')).toBe('Send answer');
        await act(async () => { getSend().click(); });
        expect(onSend).not.toHaveBeenCalled();
        expect(answerUserAction).toHaveBeenCalledOnce();
    });

    it('keeps the card available for a question marked secret and sends composer text normally', async () => {
        const answerUserAction = vi.fn(async () => {});
        const { input, onSend, getSend } = await renderComposer(answerUserAction, 'secret');
        expect(host!.querySelector('[data-testid="ask-user-question.freeform:0"]')).not.toBeNull();
        expect(input.getAttribute('data-placeholder')).toBe('Message the agent…');
        await typeComposer(input, 'Ordinary message');
        await act(async () => { getSend().click(); });
        expect(answerUserAction).not.toHaveBeenCalled();
        expect(onSend).toHaveBeenCalledExactlyOnceWith('Ordinary message');
    });

    it.each(['taken', 'replacement', 'closed'] as const)('reports a stale reply once when the tray changes to %s', async (scene) => {
        const answerUserAction = vi.fn(async () => {});
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const { input, onSend, showScene, getSend } = await renderComposer(answerUserAction);
        await typeComposer(input, 'Test device');
        await showScene(scene);
        await act(async () => { getSend().click(); });
        expect(answerUserAction).not.toHaveBeenCalled();
        expect(onSend).not.toHaveBeenCalled();
        expect(input.textContent).toBe('Test device');
        expect(alert).toHaveBeenCalledExactlyOnceWith(t('common.error'), t('sessionWork.questions.replaced'));
        await act(async () => { getSend().click(); });
        expect(answerUserAction).not.toHaveBeenCalled();
        expect(onSend).toHaveBeenCalledExactlyOnceWith('Test device');
        expect(alert).toHaveBeenCalledOnce();
    });

    it('keeps a stale reply with its Session and sends it normally after one notice', async () => {
        const answerUserAction = vi.fn(async () => {});
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const { input, onSend, showScene } = await renderComposer(answerUserAction);
        const sendCurrentDraft = async () => {
            const send = host!.querySelector<HTMLElement>('[data-session="question"] [data-testid="session-composer-send"]')!;
            expect(send.getAttribute('aria-disabled')).not.toBe('true');
            await act(async () => { send.click(); });
        };
        expect(input.getAttribute('data-placeholder')).toBe(t('tools.askUserQuestion.replyInOwnWords'));
        await typeComposer(input, 'Test device');
        await showScene('replacement', true);
        expect(host!.querySelector('[data-session="other"] [data-testid="session-composer-input"]')?.textContent).toBe('');
        await showScene('replacement');
        expect(input.textContent).toBe('Test device');
        await sendCurrentDraft();
        expect(onSend).not.toHaveBeenCalled();
        expect(answerUserAction).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledExactlyOnceWith(t('common.error'), t('sessionWork.questions.replaced'));
        await showScene('replacement', true);
        await showScene('replacement');
        expect(input.textContent).toBe('Test device');
        await sendCurrentDraft();
        expect(answerUserAction).not.toHaveBeenCalled();
        expect(onSend).toHaveBeenCalledExactlyOnceWith('Test device');
        expect(alert).toHaveBeenCalledOnce();
    });

    it('keeps the only Submit below the scroller and uses it to send the answer', async () => {
        const sendAnswer = vi.fn(async () => {});
        const container = await renderQuestionTray(390, 160, false, sendAnswer, 'recommended');
        const submit = container.querySelector<HTMLElement>('[data-testid="ask-user-question.submit"]')!;
        const foot = container.querySelector<HTMLElement>('[data-testid="agentInput.permissionRequests.questionSend"]');
        expect(container.querySelectorAll('[data-testid="ask-user-question.submit"]')).toHaveLength(1);
        expect(foot?.contains(submit)).toBe(true);
        const dismiss = container.querySelector<HTMLElement>('[data-testid="ask-user-question.dismiss"]')!;
        expect(container.querySelectorAll('[data-testid="ask-user-question.dismiss"]')).toHaveLength(1);
        expect(foot?.contains(dismiss)).toBe(true);
        expect(dismiss.getAttribute('aria-disabled')).not.toBe('true');
        expect(container.querySelector('[data-testid="question-group-progress"]')).toBeNull();
        expect(foot?.querySelector('[data-testid="ask-user-question.hint"]')).toBeNull();
        expect(submit.getAttribute('aria-disabled')).toBe('true');

        await act(async () => { container.querySelector<HTMLElement>('[data-testid="ask-user-question.option:0:0"]')!.click(); });
        const layout = await measureWebLayout(container, { viewport: { width: 390, height: 844 }, settle: (replay) => act(replay) });
        expect(layout.rect('ask-user-question.submit').top).toBeGreaterThanOrEqual(layout.rect('agentInput.permissionRequests.scroll').bottom);
        expect(layout.rect('ask-user-question.submit').receivesPointer).toBe(true);
        expect(layout.rect('ask-user-question.dismiss').top).toBeGreaterThanOrEqual(layout.rect('agentInput.permissionRequests.scroll').bottom);
        expect(layout.rect('ask-user-question.dismiss').receivesPointer).toBe(true);
        await act(async () => { submit.click(); });
        expect(sendAnswer).toHaveBeenCalledOnce();
    });

    it.each([{ width: 1440, height: 900 }, { width: 390, height: 844 }])(
        'says beside its Send how many parts are answered while the parts are scrolled, at $width wide', async ({ width, height }) => {
            const container = await renderQuestionTray(width, 220, false, undefined, 'parts');
            const readLayout = () => measureWebLayout(container, { viewport: { width, height }, settle: (replay) => act(replay) });
            const before = await readLayout();
            const questions = before.rect('agentInput.permissionRequests.scroll');
            const hint = before.rect('ask-user-question.hint');
            expect(container.querySelectorAll('[data-testid="ask-user-question.hint"]')).toHaveLength(1);
            expect(questions.clipped).toBe(true);
            expect(hint.text).toBe('0 of 2 answered');
            expect(hint.top).toBeGreaterThanOrEqual(questions.bottom);
            expect(before.rect('ask-user-question.submit').top).toBeGreaterThanOrEqual(hint.bottom);

            await act(async () => { container.querySelector<HTMLElement>('[data-testid="ask-user-question.option:0:0"]')!.click(); });
            const after = await readLayout();
            expect(after.rect('ask-user-question.hint').text).toBe('1 of 2 answered');
            // Answering a part moves neither the parts nor the buttons.
            expect(after.rect('ask-user-question.submit').top).toBe(before.rect('ask-user-question.submit').top);
        });
});

describe('two waiting questions in the composer tray, as a browser lays them out', () => {
    it.each([
        { width: 1440, height: 900, roomPx: 520 },
        { width: 390, height: 844, roomPx: 520 },
        { width: 390, height: 844, roomPx: 300 },
    ])('keeps their one Send in view below the scrolled questions at $width wide with $roomPx px of room', async ({ width, height, roomPx }) => {
        const container = await renderQuestionTray(width, roomPx);
        const layout = await measureWebLayout(container, { viewport: { width, height }, settle: (replay) => act(replay) });
        const questions = layout.rect('agentInput.permissionRequests.scroll');
        const send = layout.rect('question-group-send');

        // The questions are taller than their room, so a Send among them would be scrolled out of view.
        expect(questions.clipped).toBe(true);
        expect(send.receivesPointer).toBe(true);
        expect(send.top).toBeGreaterThanOrEqual(questions.bottom);
        // The foot comes out of the tray's room, not on top of it.
        expect(layout.rect('agentInput.permissionRequests.questionSend').bottom - questions.top).toBeLessThanOrEqual(roomPx);
    });

    it('stands the foot from the start, with nothing to send yet and no per-question send line', async () => {
        const container = await renderQuestionTray(390, 300, false);
        const layout = await measureWebLayout(container, { viewport: { width: 390, height: 844 }, settle: (replay) => act(replay) });
        const questions = layout.rect('agentInput.permissionRequests.scroll');
        expect(layout.rect('question-group-progress').text).toBe('0 of 2 answered');
        expect(container.querySelectorAll('[data-testid="agentInput.permissionRequests.scroll"] [data-testid="ask-user-question.dismiss"]')).toHaveLength(2);
        expect(layout.rect('question-group-send').top).toBeGreaterThanOrEqual(questions.bottom);
        expect(container.querySelector('[data-testid="question-group-send"]')!.getAttribute('aria-disabled')).toBe('true');
        // A grouped question goes out with the set's one Send, so its own send line would describe a button it lacks.
        expect(container.querySelector('[data-testid="ask-user-question.hint"]')).toBeNull();
    });

    it('shows the start of the question a notice was about, below another waiting one', async () => {
        onTestFinished(() => clearPendingNavigationState());
        storage.getState().applySessions([createSessionFixture({ id: 'dev-question-tray', serverId: 'home', encryptionMode: 'plain',
            metadata: { path: '/repo', host: 'computer', summary: { text: 'Release week', updatedAt: 1 } } })]);
        setPendingNavigationLanding({ serverId: 'home', sessionId: 'dev-question-tray' }, 'dev-question-device', 'pending', 'prompt', undefined,
            { serverId: 'home', sessionId: 'dev-question-tray', requestId: 'dev-question-device', turnId: 'dev-turn-2', requestCreatedAt: 1 }, 'exact');
        const container = await renderQuestionTray(390, 300, false, undefined, 'set', 'home');
        const viewport = { width: 390, height: 844 };
        await measureWebLayout(container, { viewport, settle: (replay) => act(replay) });
        const layout = await measureWebLayout(container, { viewport, settle: (replay) => act(replay) });
        const questions = layout.rect('agentInput.permissionRequests.scroll');
        const cards = [...container.querySelectorAll<HTMLElement>('[data-testid="user-action-prompt-card"]')];
        expect(cards).toHaveLength(2);
        const scroller = container.querySelector<HTMLElement>('[data-testid="agentInput.permissionRequests.scroll"]')!;
        expect(scroller.scrollTop).toBeGreaterThan(0);
        const top = cards[1]!.getBoundingClientRect().top;
        expect(top).toBeGreaterThanOrEqual(questions.top - 1);
        expect(top).toBeLessThan(questions.bottom - 40);
    });

    it('shows the start of the question that still waits once the other one is answered', async () => {
        const container = await renderQuestionTray(390, 300, false);
        const viewport = { width: 390, height: 844 };
        const scroller = container.querySelector<HTMLElement>('[data-testid="agentInput.permissionRequests.scroll"]')!;
        // The second question's one choice, then Send: only it is ready.
        const choices = container.querySelectorAll<HTMLElement>('[data-testid="ask-user-question.option:0:0"]');
        await act(async () => { choices[choices.length - 1]!.click(); });
        await measureWebLayout(container, { viewport, settle: (replay) => act(replay) });
        scroller.scrollTop = 200;
        await act(async () => { container.querySelector<HTMLElement>('[data-testid="question-group-send"]')!.click(); });
        await measureWebLayout(container, { viewport, settle: (replay) => act(replay) });
        expect(container.querySelector('[data-testid="question-group-summary"]')).not.toBeNull();
        expect(scroller.scrollTop).toBe(0);
    });

    it('brings a failed send\'s outcome into view while its question stays waiting', async () => {
        // A sent answer leaves the tray and takes the set with it; an answer that fails keeps its question waiting,
        // so the outcome lands at the end of the set, out of view of the Send that sent it.
        const homeDown = async () => { throw new HappyError('The Home is unavailable', true, { code: 'http_error' }); };
        const container = await renderQuestionTray(390, 300, true, homeDown);
        const viewport = { width: 390, height: 844 };
        const before = await measureWebLayout(container, { viewport, settle: (replay) => act(replay) });
        const scroller = container.querySelector<HTMLElement>('[data-testid="agentInput.permissionRequests.scroll"]')!;
        expect(scroller.scrollTop).toBe(0);
        await act(async () => { container.querySelector<HTMLElement>('[data-testid="question-group-send"]')!.click(); });
        const layout = await measureWebLayout(container, { viewport, settle: (replay) => act(replay) });
        const questions = layout.rect('agentInput.permissionRequests.scroll');
        const outcome = layout.rect('question-group-results');
        expect(scroller.scrollTop).toBeGreaterThan(0);
        expect(outcome.top).toBeGreaterThanOrEqual(questions.top);
        expect(outcome.bottom).toBeLessThanOrEqual(questions.bottom);
        expect(container.querySelector('[data-testid="question-group-summary"]')).toBeNull();
        expect(layout.rect('question-group-send').bottom).toBeCloseTo(before.rect('question-group-send').bottom, 0);
        // The failed question is still there to answer again.
        expect(container.querySelector('[data-testid="question-group-send"]')).not.toBeNull();
    });
});
