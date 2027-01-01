import * as React from 'react';
import { View } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { deriveMessageReactionEqualityTokenV1 } from '@happier-dev/protocol/expressions/reactionEqualityV1';
import type { MessageReactionV1 } from '@happier-dev/protocol/expressions/reactionsV1';
import { buildSessionReactionWakeMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionReactionWakeV1';

import { TokenStorage } from '@/auth/storage/tokenStorage';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createPlainSessionByIdResponseFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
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
    MessageReactionPickerPopover: (props: Readonly<{
        testID: string;
        open: boolean;
        onPick: (reaction: MessageReactionV1) => void;
        onClose: () => void;
    }>) => (props.open ? React.createElement('Pressable', {
        testID: `${props.testID}:👎`,
        onPress: () => {
            props.onPick({ kind: 'unicode', emoji: '👎' });
            props.onClose();
        },
    }) : null),
    // Anchored floating chrome is the boundary here; the reactor rows it would render come from the props asserted.
    MessageReactorListPopover: (props: Readonly<{
        testID: string;
        open: boolean;
        initialKey: string | null;
        pills: readonly Readonly<{ key: string; actorIds: readonly string[]; viewerToken: string | null }>[];
        resolveActor: (accountId: string) => Readonly<{ label: string }>;
        onReplace?: (token: string) => void;
    }>) => (props.open
        ? React.createElement('View', { testID: props.testID },
            props.pills.flatMap((pill) => [
                ...pill.actorIds.map((actorId) => React.createElement('Text', {
                    key: `${pill.key}:${actorId}`,
                    testID: `${props.testID}:actor:${actorId}`,
                    label: props.resolveActor(actorId).label,
                    initialKey: props.initialKey,
                })),
                ...(pill.viewerToken && props.onReplace ? [React.createElement('Pressable', {
                    key: `replace:${pill.key}`,
                    testID: `${props.testID}:replace:${pill.key}`,
                    onPress: () => props.onReplace?.(pill.viewerToken!),
                })] : []),
            ]))
        : null),
}));

// Credentials, HTTP and the socket are the genuine boundaries; the Home authority,
// Session read, sealing and reaction store stay real.
const homes = createHomeGovernanceHarness();
const httpBoundary = { ...homes, request: createSessionReadBatchFetchBoundary(homes.request) };
installHomeGovernanceBoundaries(httpBoundary);
installDisconnectedServerSocketBoundary();

const REACTIONS_PATH = '/v1/sessions/sess-1/messages/msg-1/reactions';

async function viewerLifetime(serverId: string) {
    const viewer = await resolveServerCredentialAccountScope(serverId);
    if (viewer.kind !== 'bound') throw new Error('Expected the Home credential fixture to bind');
    return captureServerCredentialAccountScopeLifetime(viewer);
}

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
        const { scope } = await viewerLifetime(serverId);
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
                viewerScope={scope}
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
                viewerScope={scope}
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
            await vi.waitFor(() => expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1'),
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
            await vi.waitFor(() => expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1'),
                JSON.stringify(readPresentationNotices())).toEqual([]));
        });
        expect(writes()).toHaveLength(2);
        expect(writes()[1]!.input).toEqual({ operation: 'remove', equalityToken: token });
        expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1')).toEqual([]);
        expect(openScreen.findByTestId('session-message-reactions:msg-1')).toBeNull();
    });

    it.each([
        {
            name: 'rejected permission mode',
            code: 'permission_mode_not_granted',
            message: 'session.pendingMessages.admissionRejected.permissionModeNotGranted',
        },
        {
            name: 'withdrawn Machine access',
            code: 'session_input_machine_binding_unavailable',
            failureCause: {
                phase: 'session.input.committed_machine_binding',
                errorClass: 'HttpStatusError',
                errorCode: 'access_removed',
                httpStatus: 403,
            },
            message: 'session.accessWithdrawnBody',
        },
    ])('restores settled reactions and shows the wake refusal for $name', async ({ code, failureCause, message }) => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Source', serverUrl: 'https://strip-wake-refusal.test',
            accountId: 'alice', currentAccount: true });
        const { scope } = await viewerLifetime(serverId);
        homes.answer(serverId, '/v2/sessions/sess-1', { body: createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: 'sess-1', encryptionMode: 'plain' }),
        ) });
        homes.answer(serverId, REACTIONS_PATH, {
            status: 403,
            body: { error: 'forbidden', admissionRejectionCode: code, ...(failureCause ? { failureCause } : {}) },
        });

        const screen = await renderScreen(<SessionMessageReactionsStrip
            sessionId="sess-1"
            viewerScope={scope}
            messageId="msg-1"
            quickReactOpen
            onCloseQuickReact={() => {}}
            reactionAnchorRef={React.createRef<View | null>()}
        />);

        await act(async () => {
            screen.findByTestId('session-message-quick-react:msg-1:👍')!.props.onPress();
            await vi.waitFor(() => expect(readPresentationNotices()).toHaveLength(1));
        });

        expect(homes.requests.filter(request => request.path === REACTIONS_PATH)).toHaveLength(1);
        expect(readSessionMessageReactions(scope, 'sess-1', 'msg-1')).toEqual([]);
        expect(readPresentationNotices()).toEqual([expect.objectContaining({
            code,
            message,
        })]);
    });

    it('selects reaction pills from the transcript Home and viewer', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const { reactToSessionMessageOnHome } = await import('@/sync/api/session/sessionMessageReactions');
        const sourceUrl = 'https://strip-select-source.test';
        const source = await homes.addHome({ name: 'Source', serverUrl: sourceUrl, accountId: 'alice', currentAccount: true });
        const other = await homes.addHome({ name: 'Other', serverUrl: 'https://strip-select-other.test', accountId: 'bob', currentAccount: true, active: false });
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const token = deriveMessageReactionEqualityTokenV1({ targetKind: 'session_message', targetId: 'msg-1', actorId: 'alice' }, reaction, null);
        homes.answer(source, REACTIONS_PATH, { body: { facts: [{
            targetKind: 'session_message', targetId: 'msg-1', actorId: 'alice', equalityToken: token,
            encryptedPayload: { t: 'plain', v: reaction },
        }] } });
        expect(await reactToSessionMessageOnHome({ home: { serverId: source, accountId: 'alice' }, sessionId: 'sess-1',
            messageId: 'msg-1', change: { operation: 'add', reaction }, encryptionMode: 'plain' })).toMatchObject({ kind: 'succeeded' });

        const row = (serverId: string, accountId: string) => <SessionMessageReactionsStrip
            sessionId="sess-1" messageId="msg-1" viewerScope={{ serverId, accountId }} />;
        const screen = await renderScreen(row(source, 'alice'));
        const pill = () => screen.findByTestId('session-message-reactions:msg-1:pill:unicode:👍');
        expect(pill()).not.toBeNull();
        await screen.update(row(other, 'bob'));
        expect(pill()).toBeNull();
        await screen.update(row(source, 'alice'));
        expect(pill()).not.toBeNull();
        await act(async () => { await TokenStorage.removeCredentialsForServerUrl(sourceUrl, { serverId: source }); });
        expect(pill()).toBeNull();
    });

    it('sends an additive reaction and an explicit replacement with different wake context', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-replace.test', accountId: 'alice', currentAccount: true });
        const lifetime = await viewerLifetime(serverId);
        homes.answer(serverId, '/v2/sessions/sess-1', { body: createPlainSessionByIdResponseFixture(
            createSessionFixture({ id: 'sess-1', encryptionMode: 'plain' }),
        ) });
        const settledFact = (emoji: string) => {
            const target = { targetKind: 'session_message' as const, targetId: 'msg-1', actorId: 'alice' };
            const reaction = { kind: 'unicode' as const, emoji };
            return { actorId: target.actorId, equalityToken: deriveMessageReactionEqualityTokenV1(target, reaction, null), reaction };
        };
        const initial = settledFact('👍');
        const added = settledFact('🎉');
        const replacement = settledFact('👎');
        setSessionMessageReactions(lifetime, 'sess-1', 'msg-1', [initial]);
        const facts = (values: ReturnType<typeof settledFact>[]) => values.map(({ reaction, ...fact }) =>
            ({ targetKind: 'session_message', targetId: 'msg-1', ...fact, encryptedPayload: { t: 'plain', v: reaction } }));
        homes.answer(serverId, REACTIONS_PATH, { select: input => ({
            body: { facts: facts((input as { replacesEqualityToken?: string }).replacesEqualityToken
                ? [added, replacement] : [initial, added]), wakeStatus: 'queued' },
        }) });
        const anchorRef = React.createRef<View | null>();
        const row = (quickReactOpen: boolean) => <SessionMessageReactionsStrip sessionId="sess-1" messageId="msg-1"
            viewerScope={lifetime.scope} quickReactOpen={quickReactOpen} onCloseQuickReact={() => {}} reactionAnchorRef={anchorRef} />;
        const screen = await renderScreen(row(true));
        const press = async (testID: string, onPress = 'onPress') => {
            const control = await vi.waitFor(() => {
                const found = screen.findByTestId(testID);
                expect(found, testID).not.toBeNull();
                return found!;
            });
            await act(async () => { control.props[onPress](); });
        };
        await press('session-message-quick-react:msg-1:🎉');
        await vi.waitFor(() => expect(readSessionMessageReactions(lifetime.scope, 'sess-1', 'msg-1')).toEqual([initial, added]));
        await screen.update(row(false));
        await press('session-message-reactions:msg-1:pill:unicode:👍', 'onLongPress');
        await press('session-message-reactors:msg-1:replace:unicode:👍');
        await press('session-message-replace-picker:msg-1:👎');
        await vi.waitFor(() => expect(readSessionMessageReactions(lifetime.scope, 'sess-1', 'msg-1')).toEqual([added, replacement]));
        expect(homes.requestsFor(REACTIONS_PATH).map(({ input }) => input)).toEqual([
            { operation: 'add', equalityToken: added.equalityToken, encryptedPayload: { t: 'plain', v: added.reaction },
                wake: { t: 'plain', v: buildSessionReactionWakeMessageV1({
                    emoji: '🎉', target: { messageId: 'msg-1', equalityToken: added.equalityToken },
                }) } },
            { operation: 'add', equalityToken: replacement.equalityToken, replacesEqualityToken: initial.equalityToken,
                encryptedPayload: { t: 'plain', v: replacement.reaction },
                wake: { t: 'plain', v: buildSessionReactionWakeMessageV1({
                    emoji: '👎', changedFrom: '👍', target: { messageId: 'msg-1', equalityToken: replacement.equalityToken },
                }) } },
        ]);
    });

    it.each([
        { wakeStatus: 'delivery_unknown', severity: 'warning', message: 'committedMessageActions.reactionWakeDeliveryUnknown' },
        { wakeStatus: 'removed', severity: 'info', message: 'committedMessageActions.reactionWakeRemoved' },
    ] as const)('reports the settled reaction removal status $wakeStatus', async ({ wakeStatus, severity, message }) => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-unknown.test', accountId: 'alice', currentAccount: true });
        const lifetime = await viewerLifetime(serverId);
        const session = createSessionFixture({ id: 'sess-1', encryptionMode: 'plain' });
        homes.answer(serverId, '/v2/sessions/sess-1', { body: createPlainSessionByIdResponseFixture(session) });
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '👍' };
        const token = deriveMessageReactionEqualityTokenV1(
            { targetKind: 'session_message', targetId: 'msg-1', actorId: 'alice' },
            reaction,
            null,
        );
        setSessionMessageReactions(lifetime, 'sess-1', 'msg-1', [{
            actorId: 'alice',
            equalityToken: token,
            reaction,
        }]);
        homes.answer(serverId, REACTIONS_PATH, { body: { facts: [], wakeStatus } });

        const screen = await renderScreen(
            <SessionMessageReactionsStrip sessionId="sess-1" viewerScope={lifetime.scope} messageId="msg-1" />,
        );
        const pill = screen.findByTestId('session-message-reactions:msg-1:pill:unicode:👍');
        expect(pill).not.toBeNull();

        await act(async () => {
            pill!.props.onPress();
            await vi.waitFor(() => expect(readSessionMessageReactions(lifetime.scope, 'sess-1', 'msg-1'),
                JSON.stringify(readPresentationNotices())).toEqual([]));
        });

        expect(readSessionMessageReactions(lifetime.scope, 'sess-1', 'msg-1')).toEqual([]);
        expect(readPresentationNotices()).toEqual(
            expect.arrayContaining([
                expect.objectContaining({
                    severity,
                    message,
                }),
            ]),
        );
    });

    it('keeps the reactor list closed when another reaction arrives after the last removal', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-reopen.test', accountId: 'alice', currentAccount: true });
        const lifetime = await viewerLifetime(serverId);
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🚀' };
        const fact = (actorId: string) => ({
            actorId,
            equalityToken: deriveMessageReactionEqualityTokenV1(
                { targetKind: 'session_message', targetId: 'msg-1', actorId }, reaction, null),
            reaction,
        });
        setSessionMessageReactions(lifetime, 'sess-1', 'msg-1', [fact('alice')]);
        const screen = await renderScreen(
            <SessionMessageReactionsStrip sessionId="sess-1" viewerScope={lifetime.scope} messageId="msg-1" />,
        );
        const open = () => act(async () => {
            screen.findByTestId('session-message-reactions:msg-1:pill:unicode:🚀')!.props.onLongPress();
        });
        await open();
        expect(screen.findByTestId('session-message-reactors:msg-1')).not.toBeNull();
        await act(async () => setSessionMessageReactions(lifetime, 'sess-1', 'msg-1', []));
        expect(screen.findByTestId('session-message-reactors:msg-1')).toBeNull();
        await act(async () => setSessionMessageReactions(lifetime, 'sess-1', 'msg-1', [fact('bob')]));
        expect(screen.findByTestId('session-message-reactors:msg-1')).toBeNull();
        await open();
        expect(screen.findByTestId('session-message-reactors:msg-1:actor:bob')).not.toBeNull();
    });

    it('opens who reacted from a long press on a pill, naming the viewer as You (matching Discussion)', async () => {
        const { SessionMessageReactionsStrip } = await import('./SessionMessageReactionsStrip');
        const serverId = await homes.addHome({ name: 'Focused', serverUrl: 'https://strip-reactors.test', accountId: 'alice', currentAccount: true });
        const lifetime = await viewerLifetime(serverId);
        const reaction: MessageReactionV1 = { kind: 'unicode', emoji: '🚀' };
        setSessionMessageReactions(lifetime, 'sess-1', 'msg-1', ['alice', 'bob'].map((actorId) => ({
            actorId,
            equalityToken: deriveMessageReactionEqualityTokenV1(
                { targetKind: 'session_message', targetId: 'msg-1', actorId }, reaction, null),
            reaction,
        })));

        const screen = await renderScreen(
            <SessionMessageReactionsStrip sessionId="sess-1" viewerScope={lifetime.scope} messageId="msg-1" />,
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
