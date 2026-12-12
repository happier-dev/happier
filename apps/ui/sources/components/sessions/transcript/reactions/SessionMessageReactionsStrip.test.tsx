import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { buildSessionReactionWakeMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import {
    clearSessionMessageReactions,
    readSessionMessageReactions,
    setSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';
import {
    readPresentationNotices,
    retirePresentationNotice,
} from '@/components/sessions/presentation/presentationNotices';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'web',
            select: (values: Record<string, unknown>) => values.web ?? values.default,
        },
    });
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

vi.mock('./MessageReactionPopovers', () => ({
    MessageQuickReactionPopover: (props: Readonly<{
        testID: string;
        open: boolean;
        quickReactions: readonly string[];
        onPick: (reaction: MessageReactionV1) => void;
        onClose: () => void;
    }>) => (props.open
        ? React.createElement(
            'View',
            { testID: props.testID },
            props.quickReactions.map((emoji) =>
                React.createElement('Pressable', {
                    key: emoji,
                    testID: `${props.testID}:${emoji}`,
                    onPress: () => {
                        props.onPick({ kind: 'unicode', emoji });
                        props.onClose();
                    },
                }),
            ),
        )
        : null),
    MessageReactionPickerPopover: (props: Readonly<{ testID: string; open: boolean }>) =>
        (props.open ? React.createElement('View', { testID: props.testID }) : null),
    // Anchored floating chrome is the boundary here; the reactor rows it would render come from the props asserted.
    MessageReactorListPopover: (props: Readonly<{
        testID: string;
        open: boolean;
        initialKey: string | null;
        pills: readonly Readonly<{ key: string; actorIds: readonly string[] }>[];
        resolveActor: (accountId: string) => Readonly<{ label: string }>;
    }>) => (props.open
        ? React.createElement('View', { testID: props.testID },
            props.pills.flatMap((pill) => pill.actorIds.map((actorId) => React.createElement('Text', {
                key: `${pill.key}:${actorId}`,
                testID: `${props.testID}:actor:${actorId}`,
                label: props.resolveActor(actorId).label,
                initialKey: props.initialKey,
            }))))
        : null),
}));

// Credentials, HTTP and the socket are the genuine boundaries; the Home authority,
// Session read, sealing and reaction store stay real.
const homes = createHomeGovernanceHarness();
const httpBoundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(httpBoundary);
installDisconnectedServerSocketBoundary();

const REACTIONS_PATH = '/v1/sessions/sess-1/messages/msg-1/reactions';

describe('SessionMessageReactionsStrip (E-R-02)', () => {
    beforeAll(async () => {
        await import('./SessionMessageReactionsStrip');
    }, 180_000);

    beforeEach(async () => {
        await homes.reset();
        installHomeGovernanceBoundaries(httpBoundary);
    });

    afterEach(() => {
        clearSessionMessageReactions();
        retirePresentationNotice();
        standardCleanup();
    });

    it('renders nothing when empty, then adds and removes a reaction on a non-focused Home as that Home Account', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-focused.test', accountId: 'bob', currentAccount: true });
        const serverId = await homes.addHome({ name: 'Source', serverUrl: 'https://strip-source.test', accountId: 'alice',
            currentAccount: true, active: false });
        const session = createSessionFixture({ id: 'sess-1', encryptionMode: 'plain' });
        homes.answer(serverId, '/v2/sessions/sess-1', { body: createPlainSessionByIdResponseFixture(session) });
        const anchorRef = React.createRef<View | null>();
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-1', actorId: 'alice' },
            reaction,
            null,
        );
        homes.answer(serverId, REACTIONS_PATH, { select: (input) => ({ body: (input as { operation: string }).operation === 'add'
            ? { facts: [{ targetKind: 'session_message', targetId: 'msg-1', actorId: 'alice', equalityToken: token,
                encryptedPayload: { t: 'plain', v: reaction } }], wakeStatus: 'queued' }
            : { facts: [], wakeStatus: 'removed' } }) });

        // 1. Empty state renders nothing (zero pill-row height).
        const closedScreen = await renderScreen(
            <SessionMessageReactionsStrip
                sessionId="sess-1"
                serverId={serverId}
                messageId="msg-1"
                quote="Ship it?"
                quickReactOpen={false}
                reactionAnchorRef={anchorRef}
            />,
        );
        expect(closedScreen.tree.toJSON()).toBeNull();
        standardCleanup();

        // 2. Picking a quick reaction writes it to the Session's own Home, as that Home's Account, with the wake payload.
        const onCloseQuickReact = vi.fn();
        const openScreen = await renderScreen(
            <SessionMessageReactionsStrip
                sessionId="sess-1"
                serverId={serverId}
                messageId="msg-1"
                quote="Ship it?"
                quickReactOpen
                onCloseQuickReact={onCloseQuickReact}
                reactionAnchorRef={anchorRef}
            />,
        );
        expect(openScreen.findByTestId('session-message-reactions:msg-1')).toBeNull();
        const quickThumb = openScreen.findByTestId('session-message-quick-react:msg-1:👍');
        expect(quickThumb).not.toBeNull();

        await act(async () => {
            quickThumb!.props.onPress();
            await vi.waitFor(() => expect(readSessionMessageReactions('sess-1', 'msg-1'),
                JSON.stringify(readPresentationNotices())).toHaveLength(1));
        });

        expect(onCloseQuickReact).toHaveBeenCalledTimes(1);
        const writes = () => homes.requests.filter(request => request.path === REACTIONS_PATH);
        expect(writes().map(write => [write.serverId, write.method, write.token]))
            .toEqual([[serverId, 'PUT', createAccountTokenForTests('alice', { currentAccount: true })]]);
        expect(writes()[0]!.input).toEqual({
            operation: 'add',
            equalityToken: token,
            encryptedPayload: { t: 'plain', v: reaction },
            wake: {
                t: 'plain',
                v: buildSessionReactionWakeMessageV1({
                    emoji: '👍', quote: 'Ship it?', target: { messageId: 'msg-1', equalityToken: token },
                }),
            },
        });
        const pill = openScreen.findByTestId('session-message-reactions:msg-1:pill:unicode:👍');
        expect(pill).not.toBeNull();

        // 3. That Home's Account owns the pill, so pressing it removes the last reaction and the pill row.
        await act(async () => {
            pill!.props.onPress();
            await vi.waitFor(() => expect(readSessionMessageReactions('sess-1', 'msg-1'),
                JSON.stringify(readPresentationNotices())).toEqual([]));
        });
        expect(writes()).toHaveLength(2);
        expect(writes()[1]!.input).toEqual({ operation: 'remove', equalityToken: token });
        expect(readSessionMessageReactions('sess-1', 'msg-1')).toEqual([]);
        expect(openScreen.findByTestId('session-message-reactions:msg-1')).toBeNull();
    });

    it('surfaces a typed delivery_unknown warning notice when removal settles with wakeStatus delivery_unknown', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-unknown.test', accountId: 'alice', currentAccount: true });
        const session = createSessionFixture({ id: 'sess-1', encryptionMode: 'plain' });
        homes.answer(serverId, '/v2/sessions/sess-1', { body: createPlainSessionByIdResponseFixture(session) });
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-1', actorId: 'alice' },
            reaction,
            null,
        );
        setSessionMessageReactions('sess-1', 'msg-1', [{
            targetKind: 'session_message',
            targetId: 'msg-1',
            actorId: 'alice',
            equalityToken: token,
            reaction,
        }]);
        homes.answer(serverId, REACTIONS_PATH, { body: { facts: [], wakeStatus: 'delivery_unknown' } });

        const screen = await renderScreen(
            <SessionMessageReactionsStrip sessionId="sess-1" serverId={serverId} messageId="msg-1" />,
        );
        const pill = screen.findByTestId('session-message-reactions:msg-1:pill:unicode:👍');
        expect(pill).not.toBeNull();

        await act(async () => {
            pill!.props.onPress();
            await vi.waitFor(() => expect(readSessionMessageReactions('sess-1', 'msg-1'),
                JSON.stringify(readPresentationNotices())).toEqual([]));
        });

        expect(readSessionMessageReactions('sess-1', 'msg-1')).toEqual([]);
        expect(readPresentationNotices()).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    severity: 'warning',
                    code: 'delivery_unknown',
                    message: 'committedMessageActions.reactionWakeDeliveryUnknown',
                }),
            ]),
        );
    });

    it('opens who reacted from a long press on a pill, naming the viewer as You (matching Discussion)', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-reactors.test', accountId: 'alice', currentAccount: true });
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🚀' };
        setSessionMessageReactions('sess-1', 'msg-1', ['alice', 'bob'].map((actorId) => ({
            targetKind: 'session_message' as const,
            targetId: 'msg-1',
            actorId,
            equalityToken: deriveMessageReactionEqualityTokenV1(
                { targetKind: 'session_message', targetId: 'msg-1', actorId }, reaction, null),
            reaction,
        })));

        const screen = await renderScreen(
            <SessionMessageReactionsStrip sessionId="sess-1" serverId={serverId} messageId="msg-1" />,
        );
        expect(screen.findByTestId('session-message-reactors:msg-1')).toBeNull();
        const pill = screen.findByTestId('session-message-reactions:msg-1:pill:unicode:🚀');
        await act(async () => {
            pill!.props.onLongPress();
        });
        const you = screen.findByTestId('session-message-reactors:msg-1:actor:alice');
        expect(you?.props.label).toBe('session.collaboration.pane.you');
        expect(screen.findByTestId('session-message-reactors:msg-1:actor:bob')?.props.label)
            .toBe('session.collaboration.discussion.collaborator');
        expect(you?.props.initialKey).toBe('unicode:🚀');
    });
});
