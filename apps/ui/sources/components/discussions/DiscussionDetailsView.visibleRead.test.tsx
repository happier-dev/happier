import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscussionMessageContentV1 } from '@happier-dev/protocol/discussions/content';
import type {
    DiscussionOpenedMessageV1,
    DiscussionOpenedSummaryV1,
} from '@happier-dev/protocol/discussions/actions';
import type { SessionDiscussionDraftMutationAttempt, SessionDiscussionDraftMutationAttemptInput } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import type { DiscussionDraftSubmittedContentV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { buildDiscussionContentFromPendingText } from './discussionComposerDocument';
import { createDiscussionMessageRefV1 } from '@happier-dev/protocol/discussions/messageRefs';
import { DiscussionParticipantsListResponseV1Schema } from '@happier-dev/protocol/discussions/participants';
import { SessionHumanPresenceVisibleReplaceV1Schema } from '@happier-dev/protocol/sessions';
import { attachSessionHumanPresenceSocket } from '@/sync/domains/session/humanPresence/sessionHumanPresenceRuntime';

import { createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { deriveDiscussionFollowInputLocalIdV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { deriveSessionMessageReplyReturnLocalIdV1 } from '@happier-dev/protocol/sessions/messages/sessionMessageReplyV1';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { getStorage } from '@/sync/domains/state/storageStore';
import { useWaitingSessionAnswer } from './useWaitingSessionAnswer';
import type { DiscussionRepositoryClient } from '@/sync/ops/discussions/discussionRepository';
import { clearDiscussionRepositoryRegistryForTests } from '@/sync/ops/discussions/discussionRepositoryRegistry';
import {
    markSessionSurfaceHidden,
    markSessionSurfaceVisible,
    resetSessionSurfaceVisibilityForTests,
} from '@/sync/domains/session/sessionSurfaceVisibility';

/**
 * The visible-read admission of a mounted Discussion, through its real owners:
 * the shared exact-Home/Account repository, the one visible-read controller and the
 * shared Session surface visibility owner all stay real. Only true boundaries
 * are substituted — the Discussion HTTP client, device credentials, the
 * presence socket — plus presentation-only children unrelated to reading.
 */
import type { ComposerStructuredInputMention } from '@/components/sessions/agentInput/structuredInputMentions';
import { formatInlineReferenceTokenV1 } from '@happier-dev/protocol/runtime/input/inlineReferenceTokenV1';

const alexToken = formatInlineReferenceTokenV1({ label: 'Alex', ref: 'account:account-alex' });
const alexMention = { kind: 'happier.account', ref: 'account:account-alex', tokenText: alexToken, start: 0, end: alexToken.length } as const;

const network = vi.hoisted(() => ({ client: null as null | Record<string, unknown> }));
const sourceSessionReads = vi.hoisted(() => vi.fn());
const transcriptProps = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
const scrollToIndex = vi.hoisted(() => vi.fn());
const scrollToEnd = vi.hoisted(() => vi.fn());
type ComposerProps = Pick<Parameters<typeof import('./DiscussionComposer').DiscussionComposer>[0], 'onSend' | 'isSendDisabled'>;
const composerProps = vi.hoisted(() => ({ current: null as ComposerProps | null }));
const exactHomeBinding = { accountId: 'viewer', scope: { serverId: 'server-a', accountId: 'viewer' } };
const draftState = vi.hoisted(() => ({
    title: '', text: '', mentions: [] as readonly ComposerStructuredInputMention[], status: 'clean' as const, conflict: null,
    pendingMutationAttempt: null as SessionDiscussionDraftMutationAttempt | null,
    submitted: null as DiscussionDraftSubmittedContentV2 | null,
    setComposer: () => undefined, setTitle: () => undefined,
    recipients: [] as readonly import('@happier-dev/protocol/discussions/references').DiscussionParticipantRefV1[], setRecipients: () => undefined,
    replyTarget: null as import('@happier-dev/protocol/discussions/replyTargets').DiscussionReplyTargetV1 | null,
    setReplyTarget: vi.fn(),
    // The real draft binding with no recipients or passage: content goes out as written.
    prepareContent: (content: DiscussionMessageContentV1) => content,
    participants: [] as readonly never[], setParticipants: () => undefined,
    captureSubmittedCurrentness: (attempt?: SessionDiscussionDraftMutationAttemptInput) => {
        const address = attempt?.kind === 'post' ? { kind: 'discussion' as const, discussionId: attempt.discussionId } : { kind: 'newDiscussion' as const };
        return { scope: exactHomeBinding.scope, address, currentness: { address, mutationIds: {} } };
    },
    clearAfterObservedSuccess: async () => undefined, releaseSubmittedAttempt: () => undefined,
    purgePresentation: async () => undefined,
    purgeSourcePresentation: async () => undefined,
}));

// Who reacted is a sheet on a phone; the web dialog under it needs a DOM this renderer lacks.
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('expo-router', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('@/sync/api/discussions/discussionActions', () => ({
    createDiscussionClient: () => network.client,
}));
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
vi.mock('@/components/appShell/panes/hooks/useAppPaneScope', () => ({ useAppPaneScope: () => ({ openDetailsTab: vi.fn(), closeDetails: vi.fn() }) }));
vi.mock('@/hooks/server/useFeatureEnabled', () => ({ useFeatureEnabled: () => true }));
vi.mock('@/hooks/session/useSessionCollaborationAvailability', () => ({ useSessionCollaborationAvailabilityState: () => 'available' }));
vi.mock('@/hooks/session/useSessionAgentActivity', () => ({ useSessionAgentActivityRoster: () => ({ subagents: [], readExecutionRunEntry: () => null }) }));
vi.mock('@/hooks/session/useSessionExecutionRunLaunchability', async importOriginal => ({
    ...await importOriginal<typeof import('@/hooks/session/useSessionExecutionRunLaunchability')>(),
    useSessionExecutionRunLaunchability: () => ({
    canLaunchExecutionRuns: false, canShowExecutionRunLauncher: false, launchUnavailableReason: 'notEnabled', executionRunsBackends: {}, executionRunsSupported: false, sessionServerId: 'server-a',
}) }));
vi.mock('@/components/sessions/shell/sessionViewStableSession', () => ({ useSessionViewShellSession: (...args: unknown[]) => { sourceSessionReads(...args); return null; } }));
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        useWindowDimensions: () => ({ width: 390, height: 844, scale: 1, fontScale: 1 }),
    });
});
// The real provider module (the Run… start modal reads its context snapshot); only handler registration is stubbed.
vi.mock('@/keyboard/KeyboardShortcutProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/keyboard/KeyboardShortcutProvider')>()),
  useKeyboardShortcutHandlers: () => true,
}));
vi.mock('@/sync/sync', () => ({ sync: { patchSessionMetadataWithRetry: vi.fn(), hydrateSessionListRows: async () => {},
    getAccountEncryptionObservationBinding: () => null } }));
vi.mock('@/components/discussions/useDiscussionDraft', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/components/discussions/useDiscussionDraft')>()),
    useDiscussionGuestPassOnDraft: () => ({ selection: null, flush: async () => {}, clear: () => {} }),
    useDiscussionDraft: () => draftState,
    useDiscussionDraftComposerValue: () => draftState,
    useDiscussionDraftHasText: () => draftState.text.trim() !== '',
}));
vi.mock('@/components/discussions/DiscussionComposer', () => ({ DiscussionComposer: (props: ComposerProps) => { composerProps.current = props; return null; } }));
vi.mock('@/components/sessions/transcript/viewport/shell/TranscriptListShell', () => ({
    TranscriptListShell: (props: { ref?: React.Ref<unknown>; data: readonly unknown[]; footer?: React.ReactNode; renderItem: (input: { item: unknown }) => React.ReactNode }) => {
        transcriptProps.current = props;
        React.useImperativeHandle(props.ref, () => ({ scrollToIndex, scrollToEnd }), []);
        return <>{props.data.map((item, index) => <React.Fragment key={index}>{props.renderItem({ item })}</React.Fragment>)}{props.footer}</>;
    },
}));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DiscussionDetailsView } = await import('@/components/discussions/DiscussionDetailsView');
const { useDraftDiscussionAgents } = await import('./draftDiscussionAgents');
const { t } = await import('@/text');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');

const address = { serverId: 'server-a' };
const target = { kind: 'discussion' as const, address, discussionId: 'discussion-a' };

function summary(messageSeq: number, lastReadSeq = 0): DiscussionOpenedSummaryV1 {
    return {
        id: 'discussion-a', ownerAccountId: 'viewer', encryptionMode: 'plain', anchor: null,
        access: 'owner', keyReadiness: true, dataEncryptionKey: null, creationLocalId: null, title: 'Design',
        latestMessage: { id: `message-${messageSeq}`, localId: null, seq: messageSeq, authorAccountId: 'alice', accountActor: { v: 1, accountId: 'alice', profile: null }, producerV1: null, createdAt: messageSeq },
        messageSeq, lastReadSeq, unreadCount: messageSeq - lastReadSeq, unreadMentionCount: 0, recentAuthorAccountIds: ['alice'], archivedAt: null,
        capabilities: { postMessages: true, rename: false, archive: false, restore: false, askAgent: false, sendToSession: false, manageAccess: true, leave: false },
    };
}

function message(seq: number, opened: boolean): DiscussionOpenedMessageV1 {
    const committed = {
        id: `message-${seq}`, discussionId: 'discussion-a', localId: null, seq, authorAccountId: 'alice',
        accountActor: { v: 1 as const, accountId: 'alice', profile: null }, producerV1: null,
        content: { t: 'plain' as const, v: { v: 1, parts: [{ t: 'text', text: `message ${seq}` }] } },
        mentionedAccountIds: [], createdAt: seq,
    };
    return {
        ...committed,
        content: opened ? { v: 1, parts: [{ t: 'text', text: `message ${seq}` }] } : null,
        messageRef: createDiscussionMessageRefV1({ ...address, discussionId: 'discussion-a' }, committed),
    };
}

function installNetwork(rows: () => readonly DiscussionOpenedMessageV1[], lastReadSeq = 0, archivedAt: number | null = null,
    older: readonly DiscussionOpenedMessageV1[] = []) {
    const messageSeq = () => rows().at(-1)?.seq ?? 0;
    const readState = vi.fn<DiscussionRepositoryClient['readState']>(async (_discussionId, lastReadSeq) => ({
        kind: 'succeeded',
        value: { cursor: { lastReadSeq } },
    }) as never);
    const create = vi.fn<DiscussionRepositoryClient['create']>(async () => ({ kind: 'failed', errorCode: 'discussion_invalid_mention' }));
    const post = vi.fn<DiscussionRepositoryClient['post']>(async () => ({ kind: 'failed', errorCode: 'discussion_invalid_mention' }));
    const mutateReaction = vi.fn<DiscussionRepositoryClient['mutateReaction']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' }));
    const client: DiscussionRepositoryClient = {
        readBatch: async () => ({ kind: 'failed', errorCode: 'unexpected-test-read' }),
        exactMessages: async () => ({ kind: 'failed', errorCode: 'unexpected-test-read' }),
        attention: async () => ({ kind: 'failed', errorCode: 'unexpected-test-read' }),
        getSettings: async () => ({ kind: 'failed', errorCode: 'unexpected-test-read' }),
        setSettings: async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' }),
        mutateReaction,
        participants: vi.fn<DiscussionRepositoryClient['participants']>(async () => ({ kind: 'succeeded', value: DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion-a', ownerAccountId: 'viewer', access: 'owner', grants: [], participants: [] }) })),
        invite: vi.fn<DiscussionRepositoryClient['invite']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        setParticipantPolicy: vi.fn<DiscussionRepositoryClient['setParticipantPolicy']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        inviteExecutableParticipant: vi.fn<DiscussionRepositoryClient['inviteExecutableParticipant']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        removeParticipant: vi.fn<DiscussionRepositoryClient['removeParticipant']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        leave: vi.fn<DiscussionRepositoryClient['leave']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        transferOwner: vi.fn<DiscussionRepositoryClient['transferOwner']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        listGrants: vi.fn<DiscussionRepositoryClient['listGrants']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-read' })),
        setGrant: vi.fn<DiscussionRepositoryClient['setGrant']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        removeGrant: vi.fn<DiscussionRepositoryClient['removeGrant']>(async () => ({ kind: 'failed', errorCode: 'unexpected-test-write' })),
        list: vi.fn(async () => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussions: [summary(messageSeq(), lastReadSeq)], nextCursor: null, incomplete: false } })) as never,
        get: vi.fn(async () => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussion: { ...summary(messageSeq(), lastReadSeq), archivedAt } } })) as never,
        read: vi.fn(async (_discussionId: string, input?: { afterSeq?: number; messageId?: string }) => {
            const all = rows();
            const exact = older.filter(row => row.id === input?.messageId);
            const page = exact.length > 0 ? exact : input?.afterSeq === undefined ? all : all.filter((row) => row.seq > input.afterSeq!);
            return { kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussionId: 'discussion-a', messages: [...page], hasMoreOlder: false, messageSeq: messageSeq(), incomplete: page.some((row) => row.content === null) } };
        }) as never,
        create,
        post,
        rename: vi.fn() as never,
        archive: vi.fn() as never,
        restore: vi.fn() as never,
        readState,
    };
    network.client = client as unknown as Record<string, unknown>;
    return { readState, create, post, mutateReaction };
}

function viewableHumanMessages(): readonly { isViewable: true; item: unknown }[] {
    const data = (transcriptProps.current?.data ?? []) as readonly { kind: string }[];
    return data.filter((item) => item.kind === 'human_message').map((item) => ({ isViewable: true as const, item }));
}

async function reportAllRowsVisible(): Promise<void> {
    await act(async () => {
        (transcriptProps.current?.onViewableItemsChanged as (input: unknown) => void)({ viewableItems: viewableHumanMessages() });
    });
}

describe('DiscussionDetailsView visible read', () => {
    beforeEach(async () => {
        await homes.reset();
        await (await import('@/sync/ops/sessionDrafts/sessionDraftPersistenceStorage')).prepareSessionDraftPersistenceStorage();
        address.serverId = await homes.addHome({ name: 'Discussion', serverUrl: 'https://discussion.test', serverIdentityId: 'server-a', accountId: 'viewer', currentAccount: true });
        exactHomeBinding.scope.serverId = address.serverId;
        const state = getStorage().getState();
        getStorage().setState({ sessions: {}, settings: { ...state.settings, transcriptBulkCopyFormat: 'markdown_labeled', transcriptMessageSendToSessionTemplate: '{{MESSAGES}}' } });
        sourceSessionReads.mockClear();
        resetSessionSurfaceVisibilityForTests();
        clearDiscussionRepositoryRegistryForTests();
        transcriptProps.current = null;
        scrollToIndex.mockClear();
        scrollToEnd.mockReset();
        composerProps.current = null;
        draftState.title = '';
        draftState.text = '';
        draftState.mentions = [];
        draftState.replyTarget = null;
        draftState.recipients = [];
        draftState.setReplyTarget.mockClear();
        draftState.pendingMutationAttempt = null;
        draftState.submitted = null;
    });

    afterEach(async () => {
        standardCleanup();
        await homes.reset();
        resetSessionSurfaceVisibilityForTests();
        clearDiscussionRepositoryRegistryForTests();
    });

    it('shows a change request before the return and Done recorded together in item Activity', async () => {
        const correction: DiscussionOpenedMessageV1 = {
            ...message(1, true), createdAt: 20,
            content: { v: 1, parts: [{ t: 'text', text: 'Please use larger letters.' }], taskChangeRequest: true },
        };
        installNetwork(() => [correction]);
        const activity = {
            rows: [
                { id: 'returned', at: 30, content: <>Claude brought it back</> },
                { id: 'done', at: 30, content: <>You moved it to Done</> },
            ],
            fallback: <>Claude brought it back. You moved it to Done.</>,
        };
        const screen = await renderScreen(<DiscussionDetailsView target={target} active itemThread itemActivity={activity} />);
        const order = ['Please use larger letters.', 'Claude brought it back', 'You moved it to Done'];
        await vi.waitFor(() => {
            const rendered = JSON.stringify(screen.tree.toJSON());
            const positions = order.map(words => rendered.indexOf(words));
            expect(positions.every(position => position >= 0)).toBe(true);
            expect(positions).toEqual([...positions].sort((a, b) => a - b));
        });
    });

    it('advances the private cursor from a focused standalone Discussion route without any primary Session surface', async () => {
        const { readState } = installNetwork(() => [message(1, true)]);

        // No SessionView is mounted: the standalone route is itself the visible surface.
        await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(1));
        await reportAllRowsVisible();

        await vi.waitFor(() => expect(readState).toHaveBeenCalledWith('discussion-a', 1, undefined));
        expect(sourceSessionReads).not.toHaveBeenCalled();
    });

    it('shows an addressed participant hold beside its original question without hiding a later local ask', async () => {
        const participantSessionId = 'cmv3heldparticipant';
        const held = { ...message(1, true), participantDeliveryV1: [{
            participantSessionId, disposition: 'held' as const, code: 'session_input_target_unavailable' as const,
        }] };
        installNetwork(() => [held, message(2, true)]);
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(2));

        const notice = screen.findHostByTestId(`session-discussion-participant-held-${held.id}-${participantSessionId}`);
        expect(notice).not.toBeNull();
        expect(notice?.props.accessibilityLiveRegion).toBe('polite');
        expect(notice?.children.join('').trim().length).toBeGreaterThan(0);
        expect(JSON.stringify(notice?.children)).not.toContain(participantSessionId);
        expect(notice?.children.join('')).toMatch(/^The agent is on hold/);
        expect(screen.findHostByTestId('session-discussion-message-content-message-2')).not.toBeNull();
        expect(screen.findHostByTestId(`session-discussion-participant-held-message-2-${participantSessionId}`)).toBeNull();
        expect(sourceSessionReads).not.toHaveBeenCalled();
    });

    it.each([
        { name: 'a computer that keeps no sign-in of theirs', accessClass: 'restricted' as const, encryptionMode: 'e2ee' as const, unreadable: true },
        { name: 'a computer that keeps no sign-in of theirs, for Anna\'s own Session', accessClass: 'restricted' as const, encryptionMode: 'e2ee' as const, own: false, unreadable: false },
        { name: 'a computer with Full access', accessClass: 'full' as const, encryptionMode: 'e2ee' as const, unreadable: false },
        { name: 'a Discussion that isn\'t encrypted', accessClass: 'restricted' as const, encryptionMode: 'plain' as const, unreadable: false },
        { name: 'such a computer once its person sent the key along', accessClass: 'restricted' as const, encryptionMode: 'e2ee' as const, hasKey: true, unreadable: false },
    ])('says whether a Session invited later can read the Discussion on $name (can\'t: $unreadable)', async ({ accessClass, encryptionMode, own = true, hasKey, unreadable }) => {
        const participantSessionId = 'invitedlater';
        const asked = { ...message(1, true), authorAccountId: 'viewer', localId: 'asked', participantDeliveryV1: [{ participantSessionId, disposition: 'pending' as const }] };
        installNetwork(() => [asked]);
        network.client!.participants = async () => ({ kind: 'succeeded', value: DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion-a',
            ownerAccountId: 'viewer', access: 'owner', grants: [], participants: [{ participant: { kind: 'session', sessionId: participantSessionId },
                answerPolicy: 'when_mentioned', createdAt: 1, ...(hasKey ? { hasKey } : {}) }] }) });
        const opened = { ...summary(1), encryptionMode, participantSessionIds: [participantSessionId] };
        network.client!.get = async () => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussion: opened } });
        network.client!.list = async () => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussions: [opened], nextCursor: null, incomplete: false } });
        const session = createSessionFixture({ id: participantSessionId, serverId: address.serverId, metadata: { path: '/repo', host: 'anna', machineId: 'anna-computer' },
            access: createSessionAccessFixture(own ? 'owner' : 'edit'), ...(own ? {} : { owner: 'anna' }) });
        const machine = createMachineFixture({ id: 'anna-computer', isShared: true, accessClass,
            access: { role: 'use', custodian: { accountId: 'anna', displayName: '' }, resourceMode: 'e2ee', accessState: 'ready' } });
        getStorage().setState(state => ({ sessions: { [session.id]: session },
            machineListByServerId: { ...state.machineListByServerId, [address.serverId]: [machine] } }));
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        const notice = () => screen.findHostByTestId(`session-discussion-participant-pending-${asked.id}-${participantSessionId}`)?.children.join('') ?? '';
        const [, reason] = t('session.collaboration.discussion.participantWithoutKey', { participant: '|' }).split('|') as [string, string];
        await vi.waitFor(() => expect(notice()).not.toBe(''));
        if (unreadable) await vi.waitFor(() => expect(notice()).toContain(reason));
        else {
            await flushHookEffects();
            expect(notice()).not.toContain(reason);
        }
    });

    /** The Home after the person's own Session finished its answer on somebody else's computer while no App was open. */
    function answerWaits({ answerPolicy = 'drafts_for_approval', computer = 'restricted', reviewer = 'session', ownSession = true, holdFirstReply }: Readonly<{
        answerPolicy?: 'drafts_for_approval' | 'when_addressed';
        computer?: 'restricted' | 'full' | 'own';
        reviewer?: 'session' | 'model';
        ownSession?: boolean;
        holdFirstReply?: Readonly<{ response: Promise<void>; fail: boolean }>;
    }> = {}) {
        const sessionId = 'guest-reviewer', acceptedTurnId = 'finished-turn', answerText = 'The migration misses an index.';
        const asked: DiscussionOpenedMessageV1 = { ...message(1, true), localId: 'asked', content: { v: 1, parts: [
            { t: 'mention', participant: { kind: 'session', sessionId } }, { t: 'text', text: ' Please review this.' }] }, addressingV1: { throughSeq: 1, participantSessionIds: [sessionId] } };
        const discussion = { discussionId: 'discussion-a', messageId: asked.id, throughSeq: 1, participantSessionId: sessionId };
        const requestLocalId = deriveDiscussionFollowInputLocalIdV1(discussion);
        const home = { state: 'waiting' as 'waiting' | 'posted' | 'declined' };
        const rows: DiscussionOpenedMessageV1[] = [asked];
        const { post } = installNetwork(() => rows);
        const participant = reviewer === 'model' ? {
            participant: { kind: 'model', participantSlotId: 'reviewer-slot' }, sessionId, invitedByAccountId: 'viewer',
            launch: { executionTarget: { serverId: address.serverId, machineId: 'original-computer' }, directory: { kind: 'path', path: '/repo' },
                title: 'Release reviewer', agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } } },
        } : { participant: { kind: 'session', sessionId } };
        network.client!.participants = async () => ({ kind: 'succeeded', value: DiscussionParticipantsListResponseV1Schema.parse({ discussionId: 'discussion-a',
            ownerAccountId: 'viewer', access: 'owner', grants: [], participants: [{ ...participant, answerPolicy, createdAt: 1 }] }) });
        const opened = () => ({ ...summary(rows.at(-1)!.seq), participantSessionIds: [sessionId] });
        network.client!.get = async () => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussion: opened() } });
        network.client!.list = async () => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId, discussions: [opened()], nextCursor: null, incomplete: false } });
        post.mockImplementation(async input => {
            home.state = 'posted';
            const posted = { ...message(2, true), authorAccountId: 'viewer', localId: input.localId, content: input.content, replyTarget: input.replyTarget,
                producerV1: { v: 1 as const, kind: 'agent' as const, sessionId } };
            if (!rows.some(row => row.localId === input.localId)) rows.push(posted);
            return { kind: 'succeeded', value: { v: 1, serverId: address.serverId, message: posted, messageSeq: 2 } };
        });
        const session = createSessionFixture({ id: sessionId, serverId: address.serverId, encryptionMode: 'plain',
            metadata: { path: '/repo', host: 'computer', machineId: 'computer',
                summary: { text: 'Please review the migration', updatedAt: 1 } },
            access: createSessionAccessFixture(ownSession ? 'owner' : 'edit'), ...(ownSession ? {} : { owner: 'alice' }) });
        const machine = createMachineFixture({ id: 'computer', ...(computer === 'own' ? {} : { isShared: true, accessClass: computer,
            access: { role: 'use' as const, custodian: { accountId: 'alice', displayName: '' }, resourceMode: 'plain' as const, accessState: 'ready' as const } }) });
        getStorage().setState(state => ({ sessions: { [session.id]: session },
            machineListByServerId: { ...state.machineListByServerId, [address.serverId]: [machine] } }));
        const progress = () => ({ v: 1, mode: 'return', discussion, acceptedTurnId, ...(home.state === 'waiting'
            ? { disposition: 'return_pending', outcome: { kind: 'answer', result: { sessionId, messageId: 'answer-row' } } }
            : home.state === 'declined' ? { disposition: 'released', outcome: { kind: 'declined' } }
            : { disposition: 'returned', outcome: { kind: 'answer', publicationRef: { kind: 'discussion',
                discussion: { serverId: address.serverId, discussionId: 'discussion-a' }, messageId: 'message-2' } } }) });
        const input = `/v2/sessions/${sessionId}/messages/by-local-id/${encodeURIComponent(requestLocalId)}`;
        let first = true;
        homes.answer(address.serverId, 'POST /v2/sessions/messages/replies/read-batch', { select: () => {
            const held = first ? holdFirstReply : undefined;
            first = false;
            return { ...(held ? { respondAfter: held.response, ...(held.fail ? { status: 503 } : {}) } : {}),
                body: { results: [{ sessionId, localId: requestLocalId,
                    reply: { v: 1, status: 'available', progress: progress(),
                        ...(home.state === 'waiting' && answerPolicy === 'drafts_for_approval' ? { awaitsPersonReview: true } : {}) } }] } };
        } });
        homes.answer(address.serverId, `POST ${input}/reply`, { select: () => {
            home.state = 'declined';
            return { body: { v: 1, ok: true, progress: progress() } };
        } });
        homes.answer(address.serverId, `GET /v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
        homes.answer(address.serverId, `GET ${input}`, { body: { message: { id: 'question-row', seq: 1, localId: requestLocalId, messageRole: 'user', createdAt: 1, updatedAt: 1,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'message 1' } } }, acceptedTurnId,
            turn: { turnId: acceptedTurnId, status: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2,
                transcriptAnchors: { startSeqInclusive: 1, endSeqInclusive: 2, startUserMessageSeq: 1, finalAssistantMessageSeq: 2 } } } } });
        homes.answer(address.serverId, `GET /v1/sessions/${sessionId}/messages`, { body: { messages: [{ id: 'answer-row', seq: 2, localId: null, messageRole: 'agent', createdAt: 2, updatedAt: 2,
            content: { t: 'plain', v: { role: 'agent', content: { type: 'acp', agentId: 'opencode', data: { type: 'message', message: answerText } } } } }], hasMore: false } });
        return { post, home, asked, sessionId, requestLocalId, acceptedTurnId, answerText, readsReplies: () => homes.requestsFor('/v2/sessions/messages/replies/read-batch').length };
    }
    const waitingCard = 'session-discussion-waiting-approval';
    async function openDiscussion() {
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages().length).toBeGreaterThan(0));
        return screen;
    }

    it.each([true, false])('shows the waiting answer when the first Home connect precedes the reply (fails: %s)', async fail => {
        const { publishAppliedActiveServerSnapshot, getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable } =
            await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
        const previousRuntime = getAppliedActiveServerSnapshot();
        const previousAvailable = isAppliedActiveServerRuntimeAvailable();
        const previousState = getStorage().getState();
        const scope = { serverId: address.serverId, accountId: 'viewer' };
        getStorage().getState().activateProfileScope(scope);
        publishAppliedActiveServerSnapshot({ serverId: address.serverId, serverUrl: 'https://discussion.test', generation: previousRuntime.generation + 1 });
        const response = createDeferred<void>();
        const waiting = answerWaits({ holdFirstReply: { response: response.promise, fail } });
        const repository = { reply: async () => { throw new Error('Viewing the answer must not post it'); } };
        const hook = await renderHook(() => useWaitingSessionAnswer({ scope, active: true, discussionId: 'discussion-a',
            sessionIds: [waiting.sessionId], messages: [waiting.asked], repository }));
        try {
            await vi.waitFor(() => expect(waiting.readsReplies()).toBe(1));
            const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
            await act(async () => { publishHomeAccountChange(address.serverId, undefined, { source: 'connected', changesCatchUp: true, firstConnect: true }); });
            expect(waiting.readsReplies()).toBe(1);
            response.resolve();
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ text: waiting.answerText }));
            expect(waiting.readsReplies()).toBe(fail ? 2 : 1);
        } finally {
            response.resolve();
            await hook.unmount();
            publishAppliedActiveServerSnapshot(previousRuntime, previousAvailable);
            getStorage().setState(previousState, true);
        }
    });

    it.each(['session', 'model'] as const)('shows the waiting answer of a %s reviewer on a Restricted computer and posts it once across reloads', async reviewer => {
        const waiting = answerWaits({ reviewer });
        const first = await openDiscussion();
        await vi.waitFor(() => expect(first.findHostByTestId(waitingCard)).not.toBeNull());
        expect(first.getTextContent()).toContain(waiting.answerText);
        if (reviewer === 'model') {
            await vi.waitFor(() => {
                const card = first.findHostByTestId(waitingCard)!;
                expect(first.getTextContent(card)).toContain(t('session.collaboration.discussion.home.draftWaitingNamed', { name: 'Release reviewer' }));
            });
        }
        // Nothing was kept on the device that looked first: another one, or a reload, shows the same draft.
        await first.unmount();
        clearDiscussionRepositoryRegistryForTests();
        expect(waiting.post).not.toHaveBeenCalled();
        const second = await openDiscussion();
        await vi.waitFor(() => expect(second.findHostByTestId(waitingCard)).not.toBeNull());

        await second.pressByTestIdAsync(`${waitingCard}-approve`);

        const { sessionId, requestLocalId, acceptedTurnId } = waiting;
        expect(waiting.post).toHaveBeenCalledTimes(1);
        expect(waiting.post.mock.calls[0]![0]).toMatchObject({ discussionId: 'discussion-a', content: { v: 1, parts: [{ t: 'text', text: waiting.answerText }] },
            localId: deriveSessionMessageReplyReturnLocalIdV1({ sessionId, localId: requestLocalId, acceptedTurnId }),
            replyTarget: { kind: 'message', messageId: waiting.asked.id }, sessionAnswer: { sessionId, requestLocalId, acceptedTurnId } });
        await vi.waitFor(() => expect(second.findHostByTestId(waitingCard)).toBeNull());
        await second.unmount();
        clearDiscussionRepositoryRegistryForTests();
        const reloaded = await openDiscussion();
        await flushHookEffects();
        expect(reloaded.findHostByTestId(waitingCard)).toBeNull();
        expect(waiting.post).toHaveBeenCalledTimes(1);
    });

    it('declines the waiting answer of a model reviewer without posting, also after a reload', async () => {
        const waiting = answerWaits({ reviewer: 'model' });
        const screen = await openDiscussion();
        await vi.waitFor(() => expect(screen.findHostByTestId(waitingCard)).not.toBeNull());
        await screen.pressByTestIdAsync(`${waitingCard}-decline`);
        await vi.waitFor(() => expect(screen.findHostByTestId(waitingCard)).toBeNull());
        expect(waiting.home.state).toBe('declined');
        expect(homes.requests.find(request => request.method === 'POST' && request.path.endsWith('/reply'))?.input).toEqual({ kind: 'discussion_review',
            discussionId: 'discussion-a', messageId: waiting.asked.id, acceptedTurnId: waiting.acceptedTurnId, decision: 'reject' });
        await screen.unmount();
        clearDiscussionRepositoryRegistryForTests();
        const reads = waiting.readsReplies();
        const reloaded = await openDiscussion();
        await vi.waitFor(() => expect(waiting.readsReplies()).toBeGreaterThan(reads));
        await flushHookEffects();
        expect(reloaded.findHostByTestId(waitingCard)).toBeNull();
        expect(waiting.post).not.toHaveBeenCalled();
    });

    it('keeps the draft on screen when the Home refuses the post', async () => {
        const waiting = answerWaits();
        waiting.post.mockImplementation(async () => ({ kind: 'failed', errorCode: 'discussion_unavailable' }));
        const screen = await openDiscussion();
        await vi.waitFor(() => expect(screen.findHostByTestId(waitingCard)).not.toBeNull());
        await screen.pressByTestIdAsync(`${waitingCard}-approve`);
        await vi.waitFor(() => expect(screen.findByTestId(`${waitingCard}-failure`)).not.toBeNull());
        expect(screen.getTextContent()).toContain(waiting.answerText);
    });

    it.each([
        { name: 'their own computer', computer: 'own' as const },
        { name: 'a computer with Full access', computer: 'full' as const },
        { name: 'a Restricted computer that answers directly', answerPolicy: 'when_addressed' as const },
        { name: 'a Restricted computer with a model Session owned by another person', reviewer: 'model' as const, ownSession: false },
    ])('asks nothing more for a Session on $name', async ({ name: _name, ...setup }) => {
        const waiting = answerWaits(setup);
        const screen = await openDiscussion();
        await flushHookEffects();
        await flushHookEffects();
        expect(waiting.readsReplies()).toBe(0);
        expect(screen.findHostByTestId(waitingCard)).toBeNull();
    });

    it('shows an unaccepted ask and retries its committed identity', async () => {
        const participantSessionId = 'cmv3pendingparticipant';
        const pending = { ...message(1, true), authorAccountId: 'viewer', localId: 'pending-original',
            participantDeliveryV1: [{ participantSessionId, disposition: 'pending' as const }] };
        const otherPending = { ...message(2, true), authorAccountId: 'another-person', localId: 'another-original',
            participantDeliveryV1: [{ participantSessionId, disposition: 'pending' as const }] };
        const { post } = installNetwork(() => [pending, otherPending]);
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(2));
        // This reader can't be told the Session's name, so the sentence says who it is in plain words.
        await vi.waitFor(() => expect(screen.findHostByTestId(`session-discussion-participant-pending-${pending.id}-${participantSessionId}`)
            ?.children.join('')).toBe('Your request is waiting to reach the agent.'));
        expect.soft(screen.findByTestId(`session-discussion-delivery-retry-${otherPending.id}`)).toBeNull();
        const { readRegisteredDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
        const repository = readRegisteredDiscussionRepository(exactHomeBinding.scope, address);
        if (!repository) throw new Error('Missing mounted Discussion repository');
        expect.soft(await repository.retryDelivery(otherPending.discussionId, otherPending.id))
            .toEqual({ kind: 'failed', errorCode: 'discussion_read_denied' });
        expect.soft(post).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync(`session-discussion-delivery-retry-${pending.id}`);
        expect(post).toHaveBeenCalledWith(expect.objectContaining({ discussionId: pending.discussionId,
            localId: pending.localId, content: pending.content }), undefined, undefined, [participantSessionId]);
        expect(screen.findHostByTestId(`session-discussion-participant-pending-${pending.id}-${participantSessionId}`)).not.toBeNull();
        expect(screen.findByTestId(`session-discussion-delivery-retry-${pending.id}`)).not.toBeNull();
        post.mockResolvedValueOnce({ kind: 'succeeded', value: { v: 1, serverId: address.serverId,
            message: { ...pending, participantDeliveryV1: undefined }, messageSeq: pending.seq } });
        await screen.pressByTestIdAsync(`session-discussion-delivery-retry-${pending.id}`);
        await vi.waitFor(() => expect(screen.findHostByTestId(`session-discussion-participant-pending-${pending.id}-${participantSessionId}`)).toBeNull());
        expect(viewableHumanMessages()).toHaveLength(2);
    });

    it.each(['approval_rejected', 'approval_canceled'] as const)('presents a draft %s as a quiet decision beside its question', async (code) => {
        const participantSessionId = 'cmv3reviewedparticipant';
        const declined = { ...message(1, true), participantDeliveryV1: [{ participantSessionId, disposition: 'failed' as const,
            failure: { code, phase: 'action_admission' as const, retryable: false },
        }] };
        installNetwork(() => [declined, message(2, true)]);
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(2));

        const outcome = screen.findByTestId(`session-discussion-participant-declined-${declined.id}-${participantSessionId}`);
        expect(outcome).not.toBeNull();
        expect(screen.findAllByTestId(`session-discussion-participant-declined-${declined.id}-${participantSessionId}`)
            .some(node => node.props.tone === 'quiet')).toBe(true);
        expect(screen.findAllByProps({ accessibilityLiveRegion: 'polite' }).some(node =>
            node.findAllByProps({ testID: `session-discussion-participant-declined-${declined.id}-${participantSessionId}` }).length > 0)).toBe(true);
        expect(screen.findHostByTestId(`session-discussion-participant-failed-${declined.id}-${participantSessionId}`)).toBeNull();
        expect(screen.findByTestId(`session-discussion-delivery-retry-${declined.id}`)).toBeNull();
        expect(screen.findHostByTestId('session-discussion-message-content-message-2')).not.toBeNull();
    });

    it.each(['action_disabled', 'discussion_post_denied'] as const)('shows a genuine %s return failure beside its question without presenting it as a delivery hold', async (code) => {
        const participantSessionId = 'cmv3failedparticipant';
        const failed = { ...message(1, true), participantDeliveryV1: [{ participantSessionId, disposition: 'failed' as const,
            failure: { code, phase: 'action_admission' as const, retryable: false },
        }] };
        installNetwork(() => [failed, message(2, true)]);
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(2));

        const notice = screen.findHostByTestId(`session-discussion-participant-failed-${failed.id}-${participantSessionId}`);
        expect(notice).not.toBeNull();
        expect(notice?.props.accessibilityLiveRegion).toBe('polite');
        expect(notice?.children.join('').trim().length).toBeGreaterThan(0);
        expect(JSON.stringify(notice?.children)).not.toContain(participantSessionId);
        expect(JSON.stringify(notice?.children)).not.toContain(code);
        expect(screen.findHostByTestId(`session-discussion-participant-held-${failed.id}-${participantSessionId}`)).toBeNull();
        expect(screen.findHostByTestId('session-discussion-message-content-message-2')).not.toBeNull();
        expect(sourceSessionReads).not.toHaveBeenCalled();
    });

    it.each([
        ['discussions_unavailable', 'session.collaboration.discussion.unavailable'],
        ['outcome_unknown', 'session.collaboration.discussion.deliveryUnknown'],
    ] as const)('names why an approved answer did not arrive with %s', async (code, reasonKey) => {
        const participantSessionId = 'cmv3failedparticipant';
        const failed = { ...message(1, true), participantDeliveryV1: [{ participantSessionId, disposition: 'failed' as const,
            failure: { code, phase: 'action_admission' as const, retryable: false },
        }] };
        installNetwork(() => [failed]);
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(1));

        const text = JSON.stringify(screen.findHostByTestId(`session-discussion-participant-failed-${failed.id}-${participantSessionId}`)?.children);
        expect(text).toContain(t(reasonKey));
        // An unknown outcome may have been posted, so it is never called a failure.
        const failedCopy = t('session.collaboration.discussion.participantReturnFailed', { participant: null });
        if (code === 'outcome_unknown') expect(text).not.toContain(failedCopy);
        else expect(text).toContain(failedCopy);
    });

    it('declares and observes presence for its captured Discussion without a source Session', async () => {
        installNetwork(() => [message(1, true)]);
        const declarations: ReturnType<typeof SessionHumanPresenceVisibleReplaceV1Schema.parse>[] = [];
        let snapshot: ((payload: unknown) => void) | undefined;
        const detach = attachSessionHumanPresenceSocket({ serverId: address.serverId, accountId: exactHomeBinding.accountId, transport: {
            isConnected: () => true,
            subscribeStatus: () => () => undefined,
            subscribeSnapshot: (listener) => { snapshot = listener; return () => { snapshot = undefined; }; },
            send: () => undefined,
            sendWithAck: async (_event, payload) => {
                const request = SessionHumanPresenceVisibleReplaceV1Schema.parse(payload);
                declarations.push(request);
                return { v: 1, ok: true, admittedSessionIds: request.sessionIds, admittedLocations: request.locations ?? [] };
            },
        } });
        try {
            const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
            await vi.waitFor(() => expect(declarations.at(-1)?.locations).toEqual([{ discussionId: 'discussion-a' }]));
            await act(async () => { markSessionSurfaceVisible('source-session', address.serverId); });
            await vi.waitFor(() => expect(declarations.at(-1)?.sessionIds).toEqual(['source-session']));
            await act(async () => { snapshot?.({ v: 1, sessionId: 'source-session', observedAt: 1, viewers: [{ account: { kind: 'account', accountId: 'source-reader', name: 'Source reader', firstName: null, lastName: null, username: null, avatarUrl: null }, typing: true }] }); });
            expect(screen.findByTestId('session-discussion-presence')).toBeNull();
            expect(screen.getTextContent()).not.toContain('Source reader');
            await act(async () => { snapshot?.({ v: 1, discussionId: 'discussion-a', observedAt: 1, viewers: [{ account: { kind: 'account', accountId: 'ana', name: 'Ana', firstName: null, lastName: null, username: null, avatarUrl: null }, typing: false }] }); });
            expect(screen.getTextContent()).toContain('Ana');
            expect(screen.findByTestId('session-discussion-presence-faces')).not.toBeNull();
            expect(sourceSessionReads).not.toHaveBeenCalled();

            await screen.update(<DiscussionDetailsView target={target} active={false} standaloneSurface />);
            await vi.waitFor(() => expect(declarations.at(-1)?.locations ?? []).toEqual([]));
        } finally {
            await act(async () => { detach(); });
        }
    });

    it.each([
        { name: 'a recent message', focus: 29, shown: [28, 29, 30], reveals: [1], older: 30 },
        { name: 'a message above the loaded page', focus: 5, shown: [5], reveals: [], older: 5 },
    ])('opens the conversation around $name', async ({ focus, shown, reveals, older }) => {
        const rows = Array.from({ length: 30 }, (_, index) => message(index + 1, true));
        installNetwork(() => rows);
        const page = (messages: readonly DiscussionOpenedMessageV1[], hasMoreOlder: boolean) => ({ kind: 'succeeded', value: {
            v: 1, serverId: address.serverId, discussionId: 'discussion-a', messages: [...messages], hasMoreOlder, messageSeq: 30, incomplete: false,
        } });
        network.client!.read = async (_discussionId: string, input: { afterSeq?: number; beforeSeq?: number; messageId?: string } = {}) =>
            input.messageId ? page(rows.filter(row => row.id === input.messageId), false)
                : input.beforeSeq !== undefined ? page(rows.filter(row => row.seq < input.beforeSeq!), false)
                    : input.afterSeq !== undefined ? page(rows.filter(row => row.seq > input.afterSeq!), false)
                        : page(rows.slice(-3), true);
        const shownSeqs = () => viewableHumanMessages().map(({ item }) => (item as { message: { seq: number } }).message.seq);
        await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: `message-${focus}` }} active standaloneSurface />);
        await vi.waitFor(() => expect(shownSeqs()).toEqual(shown));
        expect(scrollToIndex.mock.calls.map(([input]) => input.index)).toEqual(reveals);
        await act(async () => { (transcriptProps.current!.onStartReached as () => void)(); });
        await vi.waitFor(() => expect(shownSeqs()).toEqual(rows.slice(0, older).map(row => row.seq)));
        expect(scrollToIndex).toHaveBeenCalledTimes(reveals.length);
    });

    const displayedHistorySeqs = () => viewableHumanMessages().map(({ item }) => (item as { message: { seq: number } }).message.seq);
    const reportHistoryGeometry = async (contentHeight: number) => {
        await act(async () => {
            (transcriptProps.current?.onLayout as ((event: unknown) => void) | undefined)
                ?.({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 300 } } });
            (transcriptProps.current?.onContentSizeChange as ((width: number, height: number) => void) | undefined)
                ?.(400, contentHeight);
        });
    };
    const reachHistoryEdge = async (edge: 'onStartReached' | 'onEndReached') => {
        await act(async () => { (transcriptProps.current?.[edge] as (() => void) | undefined)?.(); });
    };

    it('fills an exactly fitting linked comment window before scrolling for newer pages', async () => {
        const rows = Array.from({ length: 16 }, (_, index) => message(index + 1, true));
        const firstNewerPage = createDeferred<void>();
        installNetwork(() => rows, rows.length);
        const read = vi.fn(async (_discussionId: string, input: { afterSeq?: number; beforeSeq?: number; throughSeq?: number; messageId?: string } = {}) => {
            if (input.afterSeq === 3) await firstNewerPage.promise;
            const readable = rows.filter(row => row.seq <= (input.throughSeq ?? rows.length));
            const messages = input.messageId ? readable.filter(row => row.id === input.messageId)
                : input.afterSeq !== undefined ? readable.filter(row => row.seq > input.afterSeq!).slice(0, 3)
                : readable.filter(row => row.seq < (input.beforeSeq ?? Infinity)).slice(-3);
            return { kind: 'succeeded' as const, value: {
                v: 1, serverId: address.serverId, discussionId: 'discussion-a', messages,
                hasMoreOlder: !input.messageId && (messages[0]?.seq ?? 1) > 1, messageSeq: readable.length, incomplete: false,
            } };
        });
        network.client!.read = read;
        await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: 'message-3' }} active standaloneSurface />);
        await vi.waitFor(() => expect(displayedHistorySeqs()).toEqual([3]));
        expect(read).toHaveBeenCalledTimes(2);
        expect(transcriptProps.current?.frame).toMatchObject({ rendererOptions: { shortContentAt: 'start' } });

        await reportHistoryGeometry(300);
        expect(read.mock.calls.map(([, query]) => query?.afterSeq).filter(seq => seq !== undefined)).toEqual([3]);
        await reportHistoryGeometry(294);
        await reachHistoryEdge('onEndReached');
        await reachHistoryEdge('onStartReached');
        expect(read).toHaveBeenCalledTimes(3);
        await act(async () => { firstNewerPage.resolve(); });
        expect(displayedHistorySeqs()).toEqual([3, 4, 5, 6]);
        expect(read).toHaveBeenCalledTimes(3);

        await act(async () => { (transcriptProps.current?.onCommitLayoutEffect as (() => void) | undefined)?.(); });
        expect(displayedHistorySeqs()).toEqual([3, 4, 5, 6, 7, 8, 9]);
        await reportHistoryGeometry(600);
        expect(read).toHaveBeenCalledTimes(4);
        for (const end of [12, 16]) {
            await reachHistoryEdge('onEndReached');
            expect(displayedHistorySeqs()).toEqual(rows.slice(2, end).map(row => row.seq));
        }
        expect(transcriptProps.current?.onEndReached).toBeUndefined();
        await reachHistoryEdge('onStartReached');
        expect(displayedHistorySeqs()).toEqual(rows.map(row => row.seq));
        expect(scrollToIndex).not.toHaveBeenCalled();
        expect(scrollToEnd).not.toHaveBeenCalled();
    });

    it.each(['Try again', 'the next scroll'])('waits for %s after an older fill fails', async (recovery) => {
        const rows = [1, 2, 3, 4, 5].map(seq => message(seq, true));
        installNetwork(() => rows, rows.length);
        let olderAttempts = 0;
        const read = vi.fn(async (_discussionId: string, input: { beforeSeq?: number } = {}) => {
            if (input.beforeSeq !== undefined && ++olderAttempts === 1) {
                return { kind: 'failed' as const, errorCode: 'discussion_read_failed' };
            }
            return { kind: 'succeeded' as const, value: {
                v: 1, serverId: address.serverId, discussionId: 'discussion-a',
                messages: input.beforeSeq === undefined ? rows.slice(3) : rows.slice(0, 3),
                hasMoreOlder: input.beforeSeq === undefined, messageSeq: rows.length, incomplete: false,
            } };
        });
        network.client!.read = read;
        const screen = await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: 'message-4' }} active standaloneSurface />);
        await vi.waitFor(() => expect(displayedHistorySeqs()).toEqual([4, 5]));
        expect(scrollToIndex).toHaveBeenCalledTimes(1);

        await reportHistoryGeometry(250);
        expect(olderAttempts).toBe(1);
        expect(displayedHistorySeqs()).toEqual([4, 5]);
        await reportHistoryGeometry(270);
        expect(olderAttempts).toBe(1);

        if (recovery === 'Try again') {
            await screen.pressByTestIdAsync('session-discussion-freshness-action');
        } else {
            await reachHistoryEdge('onStartReached');
        }
        expect(displayedHistorySeqs()).toEqual([1, 2, 3, 4, 5]);
        expect(olderAttempts).toBe(2);
        expect(scrollToIndex).toHaveBeenCalledTimes(1);
        expect(scrollToEnd).not.toHaveBeenCalled();
    });

    it('jumps to the newest comments across a linked gap and opens the old comment again on a fresh visit', async () => {
        const recent = [14, 15, 16].map(seq => message(seq, true));
        installNetwork(() => recent, 16, null, [message(3, true)]);
        const read = network.client!.read;
        const linked = <DiscussionDetailsView target={{ ...target, messageId: 'message-3' }} active standaloneSurface />;
        const shownSeqs = () => viewableHumanMessages().map(({ item }) => (item as { message: DiscussionOpenedMessageV1 }).message.seq);
        const screen = await renderScreen(linked);
        await vi.waitFor(() => expect(shownSeqs()).toEqual([3]));

        const jump = transcriptProps.current?.jumpToBottom as { onPress: () => void } | null | undefined;
        expect(jump?.onPress).toBeTypeOf('function');
        scrollToEnd.mockImplementation(() => expect(shownSeqs()).toEqual([14, 15, 16]));
        await act(async () => { jump!.onPress(); });
        expect(shownSeqs()).toEqual([14, 15, 16]);
        expect(transcriptProps.current?.onEndReached).toBeUndefined();
        expect(scrollToEnd).toHaveBeenCalled();
        expect(read).toHaveBeenCalledTimes(2);

        await screen.unmount();
        await renderScreen(linked);
        await vi.waitFor(() => expect(shownSeqs()).toEqual([3]));
    });

    it.each(['sent', 'failed'] as const)('shows a new post at the newest end across a linked gap as it sends and when it is %s', async (outcome) => {
        const recent = [14, 15, 16].map(seq => message(seq, true));
        const { post } = installNetwork(() => recent, 16, null, [message(3, true)]);
        const response = createDeferred<void>();
        post.mockImplementationOnce(async ({ localId, content }) => {
            await response.promise;
            if (outcome === 'failed') return { kind: 'failed', errorCode: 'discussion_invalid_mention' };
            const committed = { ...message(17, true), localId, content, authorAccountId: 'viewer' };
            recent.push(committed);
            return { kind: 'succeeded', value: { v: 1, serverId: address.serverId, message: committed, messageSeq: 17 } };
        });
        const screen = await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: 'message-3' }} active standaloneSurface />);
        const shownMessages = () => viewableHumanMessages().map(({ item }) => (item as { message: DiscussionOpenedMessageV1 }).message);
        await vi.waitFor(() => expect(shownMessages().map(row => row.seq)).toEqual([3]));
        const content = buildDiscussionContentFromPendingText({ previousText: '', pendingText: 'A new comment', mentions: [] });
        try {
            await act(async () => { composerProps.current!.onSend(content); });
            await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
            const localId = post.mock.calls[0]![0].localId;
            expect(shownMessages().map(row => row.id)).toEqual(['message-14', 'message-15', 'message-16', localId]);
            expect(shownMessages().at(-1)?.content).toEqual(content);
            expect(screen.findHostByTestId(`session-discussion-message-status-${localId}`)).not.toBeNull();
            expect(scrollToEnd).toHaveBeenCalled();

            await act(async () => { response.resolve(); });
            if (outcome === 'failed') {
                await vi.waitFor(() => expect(screen.findByTestId('session-discussion-mutation-dismiss')).not.toBeNull());
                expect(shownMessages().at(-1)).toMatchObject({ id: localId, content });
            } else {
                await vi.waitFor(() => expect(shownMessages().at(-1)).toMatchObject({ id: 'message-17', content }));
                expect(screen.findHostByTestId(`session-discussion-message-status-${localId}`)).toBeNull();
            }
        } finally {
            await act(async () => { response.resolve(); });
        }
    });

    it('names a readable Session in the waiting preview of a submitted post', async () => {
        const { post } = installNetwork(() => [message(1, true)]);
        post.mockResolvedValueOnce({ kind: 'failed', errorCode: 'discussion_access_forbidden', missingAccountIds: ['alex'] });
        const sessionId = 'waiting-review-session';
        const session = createSessionFixture({ id: sessionId, serverId: address.serverId });
        getStorage().setState({ sessions: { [sessionId]: { ...session, metadata: { ...session.metadata!, name: 'Release review' } } } });
        const content: DiscussionMessageContentV1 = { v: 1, parts: [
            { t: 'text', text: 'Could you check this, ' },
            { t: 'mention', participant: { kind: 'session', sessionId } },
        ] };
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(composerProps.current).not.toBeNull());
        await act(async () => { composerProps.current!.onSend(content); });
        await vi.waitFor(() => expect(post.mock.calls[0]?.[0].content).toEqual(content));
        await vi.waitFor(() => {
            const preview = screen.findAllByType(MarkdownView).find(node => node.props.markdown?.includes('Could you check this'));
            expect(preview?.props.inlineReferences.resolve(`session:${sessionId}`)).toMatchObject({ label: 'Release review' });
        });
    });

    it('opens route focus for navigation without turning a new post into a reply', async () => {
        const network = installNetwork(() => [message(1, true)]);
        await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: 'message-1' }} active standaloneSurface />);
        await vi.waitFor(() => expect(composerProps.current).not.toBeNull());
        const content = buildDiscussionContentFromPendingText({ previousText: '', pendingText: 'Independent post', mentions: [] });
        await act(async () => { composerProps.current!.onSend(content); });
        await vi.waitFor(() => expect(network.post).toHaveBeenCalled());
        expect(network.post.mock.calls[0]![0].replyTarget).toBeUndefined();
        expect(network.post.mock.calls[0]![0].content).toEqual(content);
    });

    it('posts the explicit draft Reply target even when route focus points elsewhere and the parent is outside the loaded page', async () => {
        const network = installNetwork(() => [message(5, true)], 0, null, [message(2, true)]);
        draftState.replyTarget = { kind: 'message', messageId: 'message-2' };
        await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: 'message-5' }} active standaloneSurface />);
        // Where the reply goes is read from its parent before it can be sent.
        await vi.waitFor(() => expect(composerProps.current?.isSendDisabled).toBe(false));
        const content = buildDiscussionContentFromPendingText({ previousText: '', pendingText: 'Deliberate reply', mentions: [] });
        await act(async () => { composerProps.current!.onSend(content); });
        await vi.waitFor(() => expect(network.post).toHaveBeenCalled());
        expect(network.post.mock.calls[0]![0].replyTarget).toEqual({ kind: 'message', messageId: 'message-2' });
    });

    it('shows a message\'s reactions as pills and withdraws the viewer\'s own through the thread repository', async () => {
        const token = (seed: string) => `${seed.repeat(42).slice(0, 42)}A`;
        const network = installNetwork(() => [{ ...message(1, true), reactions: [
            { actorId: 'viewer', equalityToken: token('a'), reaction: { kind: 'unicode', emoji: '🚀' } },
            { actorId: 'alice', equalityToken: token('b'), reaction: { kind: 'unicode', emoji: '🚀' } },
        ] }]);
        network.mutateReaction.mockResolvedValue({ kind: 'succeeded', value: [
            { actorId: 'alice', equalityToken: token('b'), reaction: { kind: 'unicode', emoji: '🚀' } },
        ] });
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-reactions-message-1:pill:unicode:🚀')).not.toBeNull());
        expect(screen.findByTestId('session-discussion-reactions-message-1:pill:unicode:🚀')?.props['aria-pressed']).toBe(true);
        await act(async () => { await screen.findByTestId('session-discussion-reactions-message-1:pill:unicode:🚀')?.props.onPress(); });
        expect(network.mutateReaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'discussion-a' }), 'message-1',
            { operation: 'remove', equalityToken: token('a') }, undefined);
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-reactions-message-1:pill:unicode:🚀')?.props['aria-pressed']).toBe(false));
    });

    it('identifies a guest reactor in the phone menu and offers Remove only in an active Discussion', async () => {
        const reaction = { kind: 'unicode', emoji: '🚀' } as const;
        const own = { actorId: 'viewer', equalityToken: 'A'.repeat(43), reaction };
        const other = { actorId: 'alice', equalityToken: 'B'.repeat(42) + 'A', reaction };
        const guest = { actorId: 'public-guest', equalityToken: 'C'.repeat(42) + 'A', reaction, guest: true as const };
        const rows = () => [{ ...message(1, true), reactions: [own, other, guest] }];
        const archived = installNetwork(rows, 1, 123);
        const openDetails = async (screen: Awaited<ReturnType<typeof renderScreen>>) => {
            const menuId = 'session-discussion-message-menu-message-1';
            await vi.waitFor(() => expect(screen.findByTestId(menuId)).not.toBeNull());
            const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === menuId)!;
            expect(menu.props.items.map((item: { id: string }) => item.id)).toContain('reactions');
            await act(async () => { menu.props.onSelect('reactions'); });
            expect(screen.findByTestId('session-discussion-reactors-message-1:actor:viewer')).not.toBeNull();
            expect(screen.findByTestId('session-discussion-reactors-message-1:actor:alice')).not.toBeNull();
            expect(screen.findByTestId('session-discussion-reactors-message-1:actor:public-guest')).not.toBeNull();
            expect(screen.getTextContent()).toContain('Guest');
        };
        const archivedScreen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await openDetails(archivedScreen);
        const removeId = 'session-discussion-reactors-message-1:remove:unicode:🚀';
        expect(archivedScreen.findByTestId(removeId)).toBeNull();
        expect(archived.mutateReaction).not.toHaveBeenCalled();

        await archivedScreen.unmount();
        clearDiscussionRepositoryRegistryForTests();
        const active = installNetwork(rows, 1);
        active.mutateReaction.mockResolvedValue({ kind: 'succeeded', value: [other] });
        const activeScreen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await openDetails(activeScreen);
        const remove = activeScreen.findByTestId(removeId);
        expect(remove).not.toBeNull();
        await act(async () => { remove!.props.onPress(); });
        expect(active.mutateReaction).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'discussion-a' }),
            'message-1', { operation: 'remove', equalityToken: own.equalityToken }, undefined);
    });

    it.each(['member', 'guest'] as const)('opens reactors from an archived %s comment pill without offering a write', async (author) => {
        const row = message(1, true);
        const requests = installNetwork(() => [{ ...row,
            ...(author === 'guest' ? { authorAccountId: null, accountActor: null,
                producerV1: { v: 1 as const, kind: 'public_share_guest' as const, shareId: 'share-1' } } : {}),
            reactions: [{ actorId: 'viewer', equalityToken: 'A'.repeat(43), reaction: { kind: 'unicode', emoji: '🚀' } }],
        }], 1);
        vi.mocked((network.client as unknown as DiscussionRepositoryClient).get).mockResolvedValue({
            kind: 'succeeded', value: { v: 1, serverId: address.serverId,
                discussion: { ...summary(1, 1), archivedAt: 123 } },
        });
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        const pillId = 'session-discussion-reactions-message-1:pill:unicode:🚀';
        await vi.waitFor(() => expect(screen.findByTestId(pillId)).not.toBeNull());
        await act(async () => { await screen.findByTestId(pillId)?.props.onPress?.(); });
        expect(screen.findByTestId('session-discussion-reactors-message-1:actor:viewer')).not.toBeNull();
        expect(screen.findByTestId('session-discussion-reactors-message-1:remove:unicode:🚀')).toBeNull();
        expect(requests.mutateReaction).not.toHaveBeenCalled();
        expect(requests.post).not.toHaveBeenCalled();
        expect(requests.readState).not.toHaveBeenCalled();
    });

    it('replies to a message only through its explicit Reply action, and the Replying-to line clears it', async () => {
        installNetwork(() => [message(1, true)]);
        const screen = await renderScreen(<DiscussionDetailsView target={{ ...target, messageId: 'message-1' }} active standaloneSurface />);
        // A phone row keeps Reply in its message menu, which a long press opens.
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-message-menu-message-1')).not.toBeNull());
        // Route focus is navigation only: nothing reads as a reply until the person chooses Reply.
        expect(((composerProps.current as { contextItems?: readonly unknown[] } | null)?.contextItems ?? []).length).toBe(0);
        const menu = screen.findAllByType(DropdownMenu).find(node => node.props.testID === 'session-discussion-message-menu-message-1')!;
        expect(menu.props.items.map((item: { id: string }) => item.id)).toContain('reply');
        await act(async () => { menu.props.onSelect('reply'); });
        expect(draftState.setReplyTarget).toHaveBeenLastCalledWith({ kind: 'message', messageId: 'message-1' });
        draftState.replyTarget = { kind: 'message', messageId: 'message-1' };
        await screen.update(<DiscussionDetailsView target={target} active standaloneSurface />);
        // The reply target is a composer badge beside Session-style context items, not a block above the card.
        expect(screen.findByTestId('discussion-draft-reply')).toBeNull();
        const readReplyBadge = () => ((composerProps.current as { contextItems?: ReadonlyArray<{ testID?: string; label: string; accessibilityLabel?: string; onPress?: () => void; onRemove?: () => void }> } | null)
            ?.contextItems ?? []).find(item => item.testID === 'discussion-composer-reply');
        await vi.waitFor(() => expect(readReplyBadge()).toBeDefined());
        expect(readReplyBadge()!.accessibilityLabel).toContain('message 1');
        await act(async () => { readReplyBadge()!.onRemove?.(); });
        expect(draftState.setReplyTarget).toHaveBeenLastCalledWith(null);
    });

    it('says which Send to recipients were dropped because they left the Discussion', async () => {
        installNetwork(() => [message(1, true)]);
        draftState.recipients = [{ kind: 'session', sessionId: 'departed-session' }];
        const screen = await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-recipients-removed')).not.toBeNull());
    });

    it.each(['create', 'post'] as const)('uses the exact pending submitted content for %s person attention', async (kind) => {
        const network = installNetwork(() => [message(1, true)]);
        draftState.title = 'Review';
        draftState.text = alexToken;
        draftState.mentions = [alexMention];
        const pending = buildDiscussionContentFromPendingText({ previousText: draftState.text, pendingText: '@Alex2', mentions: draftState.mentions });
        await renderScreen(<DiscussionDetailsView target={kind === 'create' ? { kind: 'new', address } : target} active standaloneSurface />);
        await vi.waitFor(() => expect(composerProps.current).not.toBeNull());
        await act(async () => { composerProps.current!.onSend(pending); });

        await vi.waitFor(() => expect(network[kind]).toHaveBeenCalled());
        const input = network[kind].mock.calls[0]![0];
        expect(input.content).toEqual({ v: 1, parts: [{ t: 'text', text: '@Alex2' }] });
        expect(input.mentionedAccountIds).toEqual([]);
    });

    it('derives an omitted create title from the exact pending submitted content', async () => {
        const { create } = installNetwork(() => [message(1, true)]);
        draftState.text = alexToken;
        draftState.mentions = [alexMention];
        const pending = buildDiscussionContentFromPendingText({ previousText: draftState.text, pendingText: '@Alex2', mentions: draftState.mentions });
        await renderScreen(<DiscussionDetailsView target={{ kind: 'new', address }} active standaloneSurface />);
        await act(async () => { composerProps.current!.onSend(pending); });

        await vi.waitFor(() => expect(create).toHaveBeenCalled());
        expect(create.mock.calls[0]![0].title).toBe('@Alex2');
    });

    it('invites the agents chosen before the create once the Discussion exists, and says when one could not be added', async () => {
        const { create } = installNetwork(() => [message(1, true)]);
        const client = network.client as unknown as DiscussionRepositoryClient;
        const invite = vi.mocked(client.inviteExecutableParticipant);
        create.mockImplementation(async input => ({ kind: 'succeeded', value: { v: 1, serverId: address.serverId,
            discussion: { ...summary(1), creationLocalId: input.creationLocalId }, firstMessage: { ...message(1, true), localId: input.messageLocalId } } }) as never);
        const preset = (presetId: string) => ({ kind: 'agent' as const, choice: { kind: 'preset' as const, presetId, presetName: presetId },
            placement: { executionTarget: { serverId: address.serverId, machineId: 'machine-a' }, directory: { kind: 'managed' as const } } });
        const chosen = await renderHook(() => useDraftDiscussionAgents(exactHomeBinding.scope, undefined));
        await act(async () => { chosen.getCurrent().toggle(preset('first')); chosen.getCurrent().toggle(preset('second')); });
        draftState.title = 'Review';
        const screen = await renderScreen(<DiscussionDetailsView target={{ kind: 'new', address }} active standaloneSurface />);
        await vi.waitFor(() => expect(composerProps.current).not.toBeNull());
        expect(invite).not.toHaveBeenCalled();
        await act(async () => { composerProps.current!.onSend({ v: 1, parts: [{ t: 'text', text: 'Hello' }] }); });

        await vi.waitFor(() => expect(screen.findByTestId('discussion-participants-retry')).not.toBeNull());
        expect(create.mock.calls[0]![0]).not.toHaveProperty('participants');
        expect(invite).toHaveBeenCalledOnce();
        const first = invite.mock.calls[0]![0];
        expect(first).toMatchObject({ discussionId: 'discussion-a', selection: preset('first') });

        invite.mockResolvedValue({ kind: 'succeeded', value: {} } as never);
        await screen.pressByTestIdAsync('discussion-participants-retry');
        await vi.waitFor(() => expect(invite).toHaveBeenCalledTimes(3));
        // Trying again is the same invitation; the next one follows once it is in.
        expect(invite.mock.calls[1]![0]).toEqual(first);
        expect(invite.mock.calls[2]![0]).toMatchObject({ selection: preset('second') });
        await vi.waitFor(() => expect(screen.findByTestId('session-discussion-draft-agents-invite')).toBeNull());
    });

    it.each(['create', 'post'] as const)('admits meaningful flushed %s content while the synchronized draft still reads empty', async (kind) => {
        const network = installNetwork(() => [message(1, true)]);
        draftState.title = 'Review';
        await renderScreen(<DiscussionDetailsView target={kind === 'create' ? { kind: 'new', address } : target} active standaloneSurface />);
        await vi.waitFor(() => expect(composerProps.current).not.toBeNull());
        const content = buildDiscussionContentFromPendingText({ previousText: '', pendingText: 'Ready for review', mentions: [] });
        await act(async () => { composerProps.current!.onSend(content); });

        await vi.waitFor(() => expect(network[kind]).toHaveBeenCalled());
        expect(network[kind].mock.calls[0]![0].content).toEqual(content);
    });

    it.each(['create', 'post'] as const)('rejoins a restored %s with attention from rebuilt strict content and its original operands', async (kind) => {
        const network = installNetwork(() => [message(1, true)]);
        draftState.title = 'Review';
        draftState.text = '@Alex2';
        draftState.mentions = [alexMention];
        const draftAddress = kind === 'create' ? { kind: 'newDiscussion' as const } : { kind: 'discussion' as const, discussionId: target.discussionId };
        const currentness = { address: draftAddress, mutationIds: {} };
        draftState.pendingMutationAttempt = kind === 'create'
            ? { kind, creationLocalId: 'original-create', messageLocalId: 'original-first-post', anchor: { kind: 'session', sessionId: 'original-source' }, participants: [{ kind: 'account', accountId: 'original-invitee' }], currentness }
            : { kind, discussionId: target.discussionId, localId: 'original-post', replyTarget: { kind: 'message', messageId: 'message-1' }, currentness };
        draftState.submitted = { attemptLocalId: kind === 'create' ? 'original-create' : 'original-post',
            content: buildDiscussionContentFromPendingText({ previousText: draftState.text, pendingText: draftState.text, mentions: draftState.mentions }),
            ...(kind === 'create' ? { title: 'Review' } : {}) };
        draftState.text = 'A later synchronized edit';
        const screen = await renderScreen(<DiscussionDetailsView target={kind === 'create' ? { kind: 'new', address, anchor: { kind: 'session', sessionId: 'different-source' } } : target} active standaloneSurface />);
        // A create's recovery stands in the composer seat; a post's stands on its own message.
        const retryTestID = kind === 'create' ? 'session-discussion-create-retry' : 'session-discussion-mutation-retry';
        await vi.waitFor(() => expect(screen.findByTestId(retryTestID)).not.toBeNull());
        await screen.pressByTestIdAsync(retryTestID);

        await vi.waitFor(() => expect(network[kind]).toHaveBeenCalled());
        const input = network[kind].mock.calls[0]![0];
        expect(input.content).toEqual({ v: 1, parts: [{ t: 'text', text: '@Alex2' }] });
        expect(input.mentionedAccountIds).toEqual([]);
        expect(input).toMatchObject(kind === 'create'
            ? { creationLocalId: 'original-create', messageLocalId: 'original-first-post', anchor: { kind: 'session', sessionId: 'original-source' }, participants: [{ kind: 'account', accountId: 'original-invitee' }] }
            : { localId: 'original-post', replyTarget: { kind: 'message', messageId: 'message-1' } });
    });

    it('stops advancing once the standalone route is blurred, and a hidden pane host stays inactive', async () => {
        const rows = { current: [message(1, true)] };
        const { readState } = installNetwork(() => rows.current);
        const screen = await renderScreen(<DiscussionDetailsView target={target} active={false} standaloneSurface />);
        await flushHookEffects();
        expect(viewableHumanMessages()).toHaveLength(0);
        expect(readState).not.toHaveBeenCalled();

        // A Session-surface host (desktop Details pane) is not visible while its
        // Session surface is not registered, even if its tab is the active one.
        await screen.update(<DiscussionDetailsView target={target} active hostSessionAddress={{ serverId: address.serverId, sessionId: 'session-a' }} />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(1));
        await reportAllRowsVisible();
        expect(readState).not.toHaveBeenCalled();

        markSessionSurfaceVisible('session-a', address.serverId);
        await screen.update(<DiscussionDetailsView target={target} active hostSessionAddress={{ serverId: address.serverId, sessionId: 'session-a' }} />);
        await reportAllRowsVisible();
        await vi.waitFor(() => expect(readState).toHaveBeenCalledWith('discussion-a', 1, undefined));
        markSessionSurfaceHidden('session-a', address.serverId);
    });

    it('never acknowledges a locked placeholder, and acknowledges the same still-visible row once it opens', async () => {
        const rows = { current: [message(1, false)] };
        const { readState } = installNetwork(() => rows.current);
        await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(1));
        await reportAllRowsVisible();
        expect(readState).not.toHaveBeenCalled();

        // The Discussion key arrives; the repository reopens the retained row while it
        // is still on screen. No new viewability callback is required.
        rows.current = [message(1, true)];
        const { getDiscussionRepository } = await import('@/sync/ops/discussions/discussionRepositoryRegistry');
        const repository = getDiscussionRepository({ scope: exactHomeBinding.scope, address, client: network.client as unknown as DiscussionRepositoryClient });
        await act(async () => { await repository.refreshMessages('discussion-a'); });

        await vi.waitFor(() => expect(readState).toHaveBeenCalledWith('discussion-a', 1, undefined));
    });

    it('does not let a later readable row carry the cursor past an earlier locked row', async () => {
        const { readState } = installNetwork(() => [message(1, false), message(2, true)]);
        await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(2));
        await reportAllRowsVisible();

        expect(readState).not.toHaveBeenCalled();
    });

    it('lets an unreadable row the cursor already covers stay behind, so newer readable rows still advance it', async () => {
        // Row 1 was read before its key became unavailable; it is not unread and
        // must not freeze the cursor below every later Discussion message.
        const { readState } = installNetwork(() => [message(1, false), message(2, true)], 1);
        await renderScreen(<DiscussionDetailsView target={target} active standaloneSurface />);
        await vi.waitFor(() => expect(viewableHumanMessages()).toHaveLength(2));
        await reportAllRowsVisible();

        await vi.waitFor(() => expect(readState).toHaveBeenCalledWith('discussion-a', 2, undefined));
    });
});
