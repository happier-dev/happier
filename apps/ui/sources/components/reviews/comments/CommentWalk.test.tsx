import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createHostApiStub, createSurfaceContext } from '../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport';

const hardwareBack = vi.hoisted(() => {
    const handlers = new Set<() => boolean>();
    return { press: () => [...handlers].reverse().some(handler => handler()),
        addEventListener: (_event: string, handler: () => boolean) => { handlers.add(handler); return { remove: () => { handlers.delete(handler); } }; } };
});
vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' }, { BackHandler: hardwareBack });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

import { CommentWalk, type CommentWalkProps } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { ModalProvider } from '@/modal';
import { ReviewOneByOne } from '@/components/reviews/oneByOne/ReviewOneByOne';
import { AgentInput } from '@/components/sessions/agentInput';
import { dispatchEscapeToLayerStack, ESCAPE_LAYER_PRIORITIES, EscapeLayerProvider, useEscapeLayer } from '@/keyboard/escape';
import { t } from '@/text';
import '@/components/reviews/comments/CommentWalk';

afterEach(standardCleanup);

const COMMENTS: CommentWalkProps['comments'] = [
    { id: 'spaces', author: 'review-bot', authorIsBot: true, body: 'Spaces are not removed.', path: 'src/postcode.js', line: 9 },
    { id: 'zero', author: 'sam', body: 'Is a lost zero wanted here?', path: 'src/label.js', line: 32 },
];

/** A plugin's page draws the plugin component; the App's own host, walk and window stay real. */
async function openWalk(given: Partial<CommentWalkProps> = {}) {
    const context = createSurfaceContext();
    const onReply = vi.fn<CommentWalkProps['onReply']>(async () => ({ status: 'done' }));
    const onFix = vi.fn<NonNullable<CommentWalkProps['onFix']>>(async () => ({ status: 'done' }));
    const screen = await renderScreen(<InjectedAuthProvider credentials={null}><ModalProvider>
        <PluginUiProvider hostApi={createHostApiStub(context)} context={context}><CorePluginUiPresentationScope>
            <CommentWalk comments={COMMENTS} sourceName="GitHub" subject="#48" recipient={{ label: 'Claude' }} onReply={onReply} onFix={onFix} {...given} />
        </CorePluginUiPresentationScope></PluginUiProvider>
    </ModalProvider></InjectedAuthProvider>);
    await vi.waitFor(() => expect(screen.findByTestId('comment-walk:open')).not.toBeNull());
    await screen.pressByTestIdAsync('comment-walk:open');
    const write = async (text: string) => {
        await screen.pressByTestIdAsync('review-one:reply');
        await act(async () => screen.findByType(AgentInput).props.onChangeText(text));
        await act(async () => screen.findByType(AgentInput).props.onSend());
    };
    return { screen, onReply, onFix, write };
}

describe('the comments of a pull request, one by one', () => {
    it('writes nothing for Leave it, and hands over what is to be fixed in one message with the words added to it', async () => {
        const { screen, onReply, onFix } = await openWalk();
        await screen.pressByTestIdAsync('review-one:accept');
        await screen.pressByTestIdAsync('review-one:reject');
        await act(async () => screen.findByTestId('review-one:add')!.props.onChangeText('Keep the tests.'));
        await screen.pressByTestIdAsync('review-one:send');
        expect(onReply).not.toHaveBeenCalled();
        expect(onFix).toHaveBeenCalledExactlyOnceWith(['spaces'],
            `${t('reviewOneByOne.comments.ask', { count: 1, subject: '#48' })}\n\nKeep the tests.`);
        expect(screen.findAllHostsByTestId('review-one')).toHaveLength(0);
    });

    it('writes one reply where the comment is and goes on, with nothing to take back', async () => {
        const { screen, onReply, onFix, write } = await openWalk();
        await write('Yes, on purpose.');
        expect(onReply).toHaveBeenCalledExactlyOnceWith('spaces', 'Yes, on purpose.');
        expect(screen.findByTestId('review-one:card:zero')).not.toBeNull();
        expect(screen.findAllHostsByTestId('review-one:undo')).toHaveLength(0);
        await screen.pressByTestIdAsync('review-one:reject');
        await screen.pressByTestIdAsync('review-one:done');
        expect(onReply).toHaveBeenCalledOnce();
        expect(onFix).not.toHaveBeenCalled();
    });

    it('does not offer a reply again that may have arrived', async () => {
        const { screen, onReply, write } = await openWalk({ onReply: vi.fn(async () => ({ status: 'uncertain' as const, message: 'Check it there.' })) });
        await write('Yes.');
        expect(screen.findByTestId('review-one:card:spaces')).not.toBeNull();
        expect(screen.getTextContent()).toContain('Check it there.');
        expect(screen.findByType(AgentInput).props.isSendDisabled).toBe(true);
        expect(onReply).not.toHaveBeenCalled();
    });

    it('closes only the reply field on Back, and the walk on the next one', async () => {
        const { screen, onReply } = await openWalk();
        await screen.pressByTestIdAsync('review-one:reply');
        await act(async () => { expect(hardwareBack.press()).toBe(true); });
        expect(screen.findAllHostsByTestId('comment-walk:reply')).toHaveLength(0);
        expect(screen.findByTestId('review-one:card:spaces')).not.toBeNull();
        await act(async () => { hardwareBack.press(); });
        expect(screen.findAllHostsByTestId('review-one')).toHaveLength(0);
        expect(onReply).not.toHaveBeenCalled();
    });

    it('closes the field on Escape before the window around the walk', async () => {
        const closeWindow = vi.fn();
        const Field = () => null;
        const nothing = () => undefined;
        function Window(props: React.PropsWithChildren) {
            return <EscapeLayerProvider layer={useEscapeLayer({ priority: ESCAPE_LAYER_PRIORITIES.modal, allowEditableTarget: true, onEscape: closeWindow })}>{props.children}</EscapeLayerProvider>;
        }
        const screen = await renderScreen(<Window><ReviewOneByOne title="Comments"
            rows={[{ rowId: 'one', finding: { id: 'one', title: 'One', severity: 'high', category: 'correctness', summary: 'One' }, reviewers: [], fixed: false, decidable: true, undoDecisionRevision: 1, decision: 'undecided', decisionEditable: true }]}
            comments={{ source: 'GitHub', subject: '#48', replied: new Set(), fixable: true, author: () => 'sam', replyable: () => true }}
            renderFinding={(_id, _asking, arrange) => arrange({ code: null, picture: null, why: null, verified: null, fix: null, notice: null, more: null })}
            renderAsk={() => <Field />} renderSmall={() => null} findingFacts={() => []} askable={() => false} talking={() => false} onShow={nothing}
            onDecide={nothing} onDecideMany={async () => ({ failed: [] })} onUndo={async () => true} onOpenFinding={nothing} onDone={nothing}
            acceptedRowIds={[]} sendBlocked={false} sending={false} prepare={async () => null} send={async () => false} /></Window>);
        await screen.pressByTestIdAsync('review-one:reply');
        const escape = () => act(async () => { dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'TEXTAREA' } }); });
        await escape();
        expect(screen.root.findAllByType(Field)).toHaveLength(0);
        expect(closeWindow).not.toHaveBeenCalled();
        await escape();
        expect(closeWindow).toHaveBeenCalledOnce();
    });

    it('goes on at the first comment without an answer when it is opened again', async () => {
        const { screen } = await openWalk();
        await screen.pressByTestIdAsync('review-one:accept');
        await screen.pressByTestIdAsync('review-one:back');
        await screen.pressByTestIdAsync('comment-walk:open');
        expect(screen.findByTestId('review-one:card:zero')).not.toBeNull();
    });
});
