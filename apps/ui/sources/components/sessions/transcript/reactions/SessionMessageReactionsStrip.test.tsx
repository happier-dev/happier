import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { buildSessionReactionWakeMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
    clearSessionMessageReactions,
    readSessionMessageReactions,
} from '@/sync/api/session/sessionMessageReactions';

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

const serverFetchMock = vi.hoisted(() => vi.fn());
vi.mock('@/sync/http/client', () => ({
    serverFetch: (...args: unknown[]) => serverFetchMock(...args),
}));
vi.mock('@/sync/domains/state/storageStore', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/domains/state/storageStore')>();
    return {
        ...actual,
        getStorage: () => ({
            getState: () => ({
                profileScope: { accountId: 'acct-1' },
                sessions: { 'sess-1': { encryptionMode: 'plain' } },
            }),
        }),
    };
});
vi.mock('@/sync/sync', () => ({
    sync: { encryption: { getSessionEncryption: () => null } },
}));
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
}));

describe('SessionMessageReactionsStrip (E-R-02)', () => {
    beforeAll(async () => {
        await import('./SessionMessageReactionsStrip');
    }, 180_000);

    afterEach(() => {
        serverFetchMock.mockReset();
        clearSessionMessageReactions();
        standardCleanup();
    });

    it('renders nothing when empty and popovers are closed, then adds a first reaction with wake payload and removes the last chip', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const anchorRef = React.createRef<View | null>();
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-1', actorId: 'acct-1' },
            reaction,
            null,
        );

        serverFetchMock
            .mockResolvedValueOnce(new Response(JSON.stringify({
                facts: [{
                    targetKind: 'session_message',
                    targetId: 'msg-1',
                    actorId: 'acct-1',
                    equalityToken: token,
                    encryptedPayload: { t: 'plain', v: reaction },
                }],
                wakeStatus: 'queued',
            }), { status: 200 }))
            .mockResolvedValueOnce(new Response(JSON.stringify({
                facts: [],
                wakeStatus: 'removed',
            }), { status: 200 }));

        // 1. Empty state renders nothing (zero pill-row height).
        const closedScreen = await renderScreen(
            <SessionMessageReactionsStrip
                sessionId="sess-1"
                messageId="msg-1"
                quote="Ship it?"
                quickReactOpen={false}
                reactionAnchorRef={anchorRef}
            />,
        );
        expect(closedScreen.tree.toJSON()).toBeNull();
        standardCleanup();

        // 2. Opening quick-react on an empty message shows the quick-react bar without a pill row,
        //    and picking a reaction sends the wake payload and mounts the first reaction pill.
        const onCloseQuickReact = vi.fn();
        const openScreen = await renderScreen(
            <SessionMessageReactionsStrip
                sessionId="sess-1"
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
            await quickThumb!.props.onPress();
        });

        expect(onCloseQuickReact).toHaveBeenCalledTimes(1);
        expect(serverFetchMock).toHaveBeenCalledTimes(1);
        const [addPath, addInit] = serverFetchMock.mock.calls[0]!;
        expect(addPath).toBe('/v1/sessions/sess-1/messages/msg-1/reactions');
        expect(JSON.parse(String((addInit as RequestInit).body))).toEqual({
            operation: 'add',
            equalityToken: token,
            encryptedPayload: { t: 'plain', v: reaction },
            wake: {
                t: 'plain',
                v: buildSessionReactionWakeMessageV1({ emoji: '👍', quote: 'Ship it?' }),
            },
        });
        expect(readSessionMessageReactions('sess-1', 'msg-1')).toHaveLength(1);
        const pill = openScreen.findByTestId('session-message-reactions:msg-1:pill:unicode:👍');
        expect(pill).not.toBeNull();

        // 3. Pressing the viewer's pill removes the last reaction and removes the pill row.
        await act(async () => {
            await pill!.props.onPress();
        });
        expect(serverFetchMock).toHaveBeenCalledTimes(2);
        const [, removeInit] = serverFetchMock.mock.calls[1]!;
        expect(JSON.parse(String((removeInit as RequestInit).body))).toEqual({
            operation: 'remove',
            equalityToken: token,
        });
        expect(readSessionMessageReactions('sess-1', 'msg-1')).toEqual([]);
        expect(openScreen.findByTestId('session-message-reactions:msg-1')).toBeNull();
    });
});
