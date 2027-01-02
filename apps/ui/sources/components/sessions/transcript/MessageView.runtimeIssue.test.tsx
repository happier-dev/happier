import React from 'react';
import { act } from 'react-test-renderer';
import { Linking, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { buildUsageLimitIssueFingerprint, readUsageLimitIssueFailureIdentity } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';
import { VisibleUsageLimitFailureContext } from '../usageLimitRecovery/VisibleUsageLimitFailureContext';
import type { SessionUsageLimitRecoveryTranslate } from '../usageLimitRecovery/sessionUsageLimitRecoveryPresentation';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { createReducer, reducer } from '@happier-dev/session-core/reducer';
import { normalizeRawMessage } from '@happier-dev/session-core/raw';
import type { Message } from '@happier-dev/session-core/messages';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { installSignedOutAuthForTest } from '@/dev/testkit/fixtures/signedOutAuth';
import { createTestSessionTranscriptSource, renderWithSessionTranscriptSource as renderScreen } from '@/dev/testkit/sessionTranscriptSource';
import { renderScreen as renderBareScreen } from '@/dev/testkit/render/renderScreen';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';
import { TranscriptFindProvider } from './find/TranscriptFindContext';
import type { TranscriptFindCorpus } from './find/useTranscriptFind';
import { applyTranscriptJumpHighlightForJumpResult, clearTranscriptJumpHighlight, TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS } from './navigation/transcriptJumpHighlightStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installMessageViewCommonModuleMocks({
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const base = await createReactNativeWebMock({ Platform: { OS: 'ios' } });
        // The open Find bar announces its result count on iOS; the platform announcer is a native boundary.
        return { ...base, AccessibilityInfo: { ...base.AccessibilityInfo, announceForAccessibility: vi.fn() } };
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: vi.fn() } }).module;
    },
    text: async () => {
        const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
        return createTextModuleMock({ translate: (key: string) => key });
    },
});

vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@expo/vector-icons', async () => {
    const { createExpoVectorIconsMock } = await import('@/dev/testkit/mocks/icons');
    return createExpoVectorIconsMock();
});

installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
await import('./MessageView');
const { VisibleSessionStartFailureContext } = await import('../startFailure/sessionStartFailureNotice');
const { TranscriptRuntimeIssueRepeatCountsContext } = await import('./events/runtimeIssueRepeatProjection');

const FAILURE_TEXT = 'custom-acp turn failed: Internal error: Cannot connect to API: Unable to connect. Is the computer able to access the url?';

/** The persisted shapes the host failure projector commits (runtimeFailureTranscript.ts), read back through the real reducer. */
function projectPersistedRows(rows: readonly Readonly<{ id: string; data: Record<string, unknown>; meta?: Record<string, unknown> }>[]): Message[] {
    const state = createReducer();
    const normalized = rows.map((row, index) => normalizeRawMessage(row.id, row.id, 1_000 + index, {
        role: 'agent',
        content: { type: 'acp', agentId: 'custom-acp', data: row.data },
        ...(row.meta ? { meta: row.meta } : {}),
    }, { seq: index + 1 }));
    return reducer(state, normalized.filter((m): m is NonNullable<typeof m> => m !== null)).messages;
}

const runtimeMeta = { source: 'runtime', runtimeIssueCode: 'acp_turn_failed', runtimeIssueSource: 'agent_session_error' };
const cursorDashboard = 'https://cursor.com/dashboard';
const cursorFailureCode = 'cursor_payment_method_required';
const cursorFailureText = 'Add a payment method in the Cursor dashboard.';

function cursorFailureRow(action: unknown): Message {
    return projectPersistedRows([{ id: 'cursor-failure', data: { type: 'message', message: cursorFailureText },
        meta: { source: 'runtime', runtimeIssueCode: cursorFailureCode, runtimeIssueV1: {
            v: 1, scope: 'primary_session', status: 'failed', code: cursorFailureCode, source: 'agent_status_error',
            occurredAt: 1_000, sanitizedPreview: cursorFailureText,
            failureCause: { phase: 'turn', failureReason: 'unknown' },
            usageLimit: { v: 1, quotaScope: 'account', recoverability: 'manual', limitCategory: 'plan_invalid',
                resetAtMs: null, retryAfterMs: null, action },
        } } }])[0]!;
}

describe('MessageView runtime failure rows', () => {
    it('updates the live usage-limit row when its reported reset passes', async () => {
        vi.useFakeTimers();
        try {
            const { sessionListRuntimeClock } = await import('@/hooks/session/sessionListRuntimeClock');
            vi.setSystemTime(Math.max(Date.now(), sessionListRuntimeClock.getNowMs()));
            const { MessageView } = await import('./MessageView');
            const now = Date.now();
            const failure = projectPersistedRows([{ id: 'expiring-limit', data: { type: 'message', message: 'Provider failed' },
                meta: { source: 'runtime', runtimeIssueV1: {
                    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit',
                    occurredAt: now, usageLimit: { v: 1, quotaScope: 'account', recoverability: 'wait', resetAtMs: now + 2_000, retryAfterMs: null },
                } } }])[0]!;
            const source = createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'home-a', messages: [failure] });
            const screen = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" serverId="home-a" />, source);
            expect(screen.getTextContent()).toContain('Usage.board.plans.capacityResets');
            await act(async () => { vi.advanceTimersByTime(2_000); });
            expect(screen.getTextContent()).toContain('session.usageLimitRecovery.banner.title');
            expect(screen.getTextContent()).not.toContain('Usage.board.plans.capacityResets');
        } finally {
            vi.useRealTimers();
        }
    });
    it.each([
        ['usage_limit', null, null, null],
        ['claude.provider.rate_limit', null, null, null],
        ['opencode_provider_session_error', 'model_not_found', null, null],
        ['codex_request_failed', 'permission_denied', null, null],
        ['agent_session_error', 'permission_denied', null, null],
        ['codex_app_server_turn_failed', 'plan_invalid', null, null],
        ['team_credential', 'access_removed', null, null],
        ['acp_turn_failed', 'API_KEY_INVALID', null, null],
        ['provider_endpoint_rate_limited', null, 'session.providerEndpointFailure.rateLimited', null],
        ['provider_endpoint_unreachable', null, 'session.providerEndpointFailure.unreachable', null],
        ['provider_endpoint_unavailable', null, 'session.providerEndpointFailure.unavailable', null],
        ['provider_endpoint_auth_required', null, 'session.providerEndpointFailure.authRequired', null],
        ['provider_endpoint_unauthorized', null, 'settingsProviders.errors.unauthorizedTitle', null],
        ['nested provider_endpoint_unauthorized', null, 'settingsProviders.errors.unauthorizedTitle', 'provider_endpoint_unauthorized'],
    ] as const)('recovers the committed input for %s only on an explicit action', async (scenario, providerErrorCode, endpointCopy, endpointCause) => {
        const code = endpointCause ? 'agent_session_error' : scenario;
        const endpointCode = endpointCause ?? code;
        const { MessageView } = await import('./MessageView');
        const { notifySessionComposerPresentationTargetChanged, registerSessionComposerPresentationTarget } = await import('../presentation/sessionComposerPresentationTargets');
        const { SESSION_MODEL_PICKER_CHIP_KEY } = await import('../presentation/useSessionModelPickerEntry');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const credentialRefused = providerErrorCode === 'API_KEY_INVALID';
        const connectedThrottle = code === 'claude.provider.rate_limit';
        // The retained OpenCode Workflow step printed the daemon's CLI preview in the old transcript row.
        const preview = endpointCopy ? `Provider request failed (${endpointCode}). Reload current Provider state and try again.` : undefined;
        const nativeQuota = code === 'usage_limit';
        const occurredAt = nativeQuota ? Date.now() : 1_000;
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code, source: credentialRefused ? 'auth_error' : 'agent_session_error',
            ...(preview ? { sanitizedPreview: preview } : {}),
            // A native Qwen subscription quota ends the committed turn with an account reset time.
            ...(nativeQuota ? { source: 'usage_limit', agentId: 'qwen', agentTurnId: 'accepted',
                usageLimit: { v: 1, quotaScope: 'account', recoverability: 'wait', limitCategory: 'usage_limit',
                    resetAtMs: occurredAt + 600_000, retryAfterMs: null },
            } as const : {}),
            ...(connectedThrottle ? { source: 'agent_status_error',
                usageLimit: { v: 1, quotaScope: 'unknown', recoverability: 'wait', limitCategory: 'rate_limit',
                    resetAtMs: null, retryAfterMs: 35_000, connectedService: { serviceId: 'happier.agent.claude/claude-subscription',
                        profileId: 'work', groupId: null } },
                temporaryThrottle: { v: 1, retryAfterMs: 35_000, recoverability: 'retry' },
            } as const : {}),
            occurredAt, ...(providerErrorCode === 'plan_invalid' ? { usageLimit: { v: 1, resetAtMs: null, retryAfterMs: null, quotaScope: 'model', recoverability: 'manual', limitCategory: 'plan_invalid' } } as const : {}),
            ...(providerErrorCode === 'access_removed' ? { source: 'team_credential', teamCredential: { v: 1, resourceId: 'removed', reasonCode: 'access_removed' } } as const : {}),
            failureCause: credentialRefused
                ? { phase: 'authentication', failureReason: 'authentication_required', providerErrorCode, httpStatus: 400 }
                : endpointCause
                  ? { phase: 'turn', failureReason: 'unclassified_provider_error', code: endpointCause }
                  : { phase: 'turn', failureReason: nativeQuota ? 'usage_limit' : 'unknown', ...(providerErrorCode === null ? {} : { providerErrorCode }) } } satisfies SessionRuntimeIssueV1;
        const failure = projectPersistedRows([{ id: 'failure', data: { type: 'message', message: preview ? `OpenCode turn failed: ${preview}` : 'Provider failed' },
            meta: { source: 'runtime', runtimeIssueV1: issue } }])[0]!;
        const input: Message = { kind: 'user-text', id: 'committed', seq: 1, localId: 'original', createdAt: 1,
            text: 'Keep my exact committed input' };
        const queued: Message = { ...input, id: 'queued', seq: 2, localId: 'later', text: 'A different queued input' };
        const accepted = { turnId: 'accepted', status: 'failed', startedAt: 1, updatedAt: occurredAt,
            lastRuntimeIssue: issue, transcriptAnchors: { startUserMessageSeq: 1, userMessageSeqs: [1] } } satisfies SessionTurnV1;
        const source = { ...createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'home-a', messages: [input, queued, failure],
            interaction: { canSendMessages: true, canApprovePermissions: true } }),
            useSessionTurns: () => [accepted],
        };
        let draft = '';
        let presented = true;
        const submitted: string[] = [];
        const openActionChip = vi.fn(() => true);
        const unregister = registerSessionComposerPresentationTarget({ serverId: 'home-a', sessionId: 's1' }, {
            readSnapshot: () => ({ revision: 0, ref: { kind: 'session', sessionId: 's1' }, text: draft, references: [], attachments: [], layout: 'wrap', capabilities: { text: true, references: true, attachments: true, submit: true }, state: { focused: false, editable: true, submittable: true, submitting: false, running: false } }),
            readRevision: () => 0, replace: text => { draft = text; return 1; },
            isPresented: () => presented,
            // The mounted input is the UI boundary; its real submission owner is unchanged.
            submitDraft: async options => { submitted.push(options?.inputTextOverride ?? draft); if (!options?.preserveDraft) draft = ''; return { ok: true, result: {} }; },
            openActionChip, hasActionChip: key => key === SESSION_MODEL_PICKER_CHIP_KEY,
        });
        try {
            const row = <MessageView message={failure} metadata={null} sessionId="s1" serverId="home-a" />;
            const screen = await renderScreen(row, source);
            if (nativeQuota || connectedThrottle) {
                // Both an owner and a guest who can steer reach the same recovery controls.
                const failureIdentity = (candidate: SessionRuntimeIssueV1) =>
                    readUsageLimitIssueFailureIdentity(buildUsageLimitIssueFingerprint(candidate));
                const withCard = (identity: string) => <VisibleUsageLimitFailureContext.Provider value={identity}>
                    {row}
                </VisibleUsageLimitFailureContext.Provider>;
                if (connectedThrottle) {
                    const { buildSessionUsageLimitRecoveryPresentation } = await import('../usageLimitRecovery/sessionUsageLimitRecoveryPresentation');
                    const translateKey: SessionUsageLimitRecoveryTranslate = (key, ..._params) => key;
                    const present = (armedAtMs: number | null) => buildSessionUsageLimitRecoveryPresentation({
                        featureEnabled: true, lastRuntimeIssue: issue, latestTurnStatus: 'failed',
                        recoveryState: armedAtMs === null ? null : { status: 'waiting', issueFingerprint: 'temporary-throttle:retry',
                            armedAtMs, nextCheckAtMs: 36_000, resetAtMs: null, attemptCount: 0 },
                        settings: { v: 1, mode: 'ask' }, translate: translateKey,
                    });
                    expect(present(1_001)?.banner.mode).toBe('cancel');
                    expect(present(999)).toBeNull();
                    expect(present(null)).toBeNull();
                }
                const notice = 'transcript-event-runtime-issue';
                expect(screen.findByTestId(notice)).not.toBeNull();
                const sameFailure = await renderScreen(withCard(failureIdentity(issue)), source);
                // The card offers the ways on; the chat keeps its one line, which the details belong to.
                expect(sameFailure.findByTestId(notice)).not.toBeNull();
                expect(sameFailure.findByTestId('transcript-event-runtime-issue-details-toggle')).not.toBeNull();
                expect(sameFailure.findByTestId('transcript-turn-failure-retry')).toBeNull();
                expect(sameFailure.findByTestId('transcript-turn-failure-edit')).toBeNull();
                const otherFailure = await renderScreen(withCard(failureIdentity({ ...issue, occurredAt: occurredAt + 1_000 })), source);
                expect(otherFailure.findByTestId(notice)).not.toBeNull();
                expect(otherFailure.findByTestId('transcript-turn-failure-retry')).not.toBeNull();
                expect(otherFailure.findByTestId('transcript-turn-failure-edit')).not.toBeNull();
            }
            expect(draft).toBe('');
            if (endpointCopy) {
                const collapsed = screen.getTextContent();
                expect(collapsed.toLowerCase()).toContain(endpointCopy.toLowerCase());
                expect(collapsed).not.toContain(endpointCode);
                expect(collapsed).not.toContain('Reload current Provider state');
                await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
                const details = screen.findHostByTestId('transcript-event-runtime-issue-details-toggle.body');
                expect(details?.findAll(node => node.props.children === endpointCode).length).toBeGreaterThan(0);
            }
            const modelNotFound = providerErrorCode !== null && ['model_not_found', 'plan_invalid', 'access_removed'].includes(providerErrorCode);
            const changeModel = screen.findAllByType(RoundButton).find(button => button.props.testID === 'transcript-turn-failure-change-model');
            expect(changeModel?.props.display).toBe(modelNotFound ? 'default' : undefined);
            expect(screen.findAllByType(RoundButton).find(button => button.props.testID === 'transcript-turn-failure-retry')?.props.display).toBe(modelNotFound ? 'secondary' : 'default');
            if (modelNotFound) {
                await screen.pressByTestIdAsync('transcript-turn-failure-change-model');
                expect(openActionChip).toHaveBeenCalledWith(SESSION_MODEL_PICKER_CHIP_KEY, undefined);
            }
            draft = 'Also mention the CLI flag rename.';
            await act(async () => {
                presented = false;
                notifySessionComposerPresentationTargetChanged('s1');
            });
            expect(screen.findByTestId('transcript-turn-failure-retry')).toBeNull();
            expect(screen.findByTestId('transcript-turn-failure-edit')).toBeNull();
            await act(async () => {
                presented = true;
                notifySessionComposerPresentationTargetChanged('s1');
            });
            await screen.pressByTestIdAsync('transcript-turn-failure-retry');
            expect(draft).toBe('Also mention the CLI flag rename.');
            submitted.length = 0;
            await screen.pressByTestIdAsync('transcript-turn-failure-edit');
            expect(draft).toBe('Also mention the CLI flag rename.\n' + input.text);
            await screen.pressByTestIdAsync('transcript-turn-failure-retry');
            expect(submitted).toEqual([input.text]);
            expect(draft).toBe('Also mention the CLI flag rename.\n' + input.text);
            expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
            const historical = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" serverId="home-a" />, { ...source, useSessionTurns: () => [...source.useSessionTurns(), { ...accepted, turnId: 'newer', startedAt: 1_500, updatedAt: 2_000, lastRuntimeIssue: { ...issue, occurredAt: 2_000 } }] });
            expect(historical.findByTestId('transcript-turn-failure-retry')).toBeNull();
            // Once a later turn ran, such as the work going on by itself at a limit's reset, sending the old input again would do it twice.
            const wentOn = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" serverId="home-a" />, { ...source, useSessionTurns: () => [...source.useSessionTurns(), { turnId: 'went-on', status: 'completed' as const, startedAt: 1_500, updatedAt: 2_000 }] });
            expect(wentOn.findByTestId('transcript-turn-failure-retry')).toBeNull();
            expect(wentOn.findByTestId('transcript-turn-failure-edit')).not.toBeNull();
            expect(historical.findByTestId('transcript-turn-failure-change-model')).toBeNull();
            expect(historical.findByTestId('transcript-turn-failure-edit')).not.toBeNull();
        } finally { await act(() => unregister()); }
    });
    afterEach(async () => {
        await act(() => clearTranscriptJumpHighlight());
        vi.useRealTimers();
        standardCleanup();
    });

    it.each([
        ['an ordinary Session', undefined, undefined, 'session.modelTransitionFailure.cause.apply_failed'],
        ['a Workflow step Session', { kind: 'run_step', runId: 'run-1' }, undefined, 'session.modelTransitionFailure.withoutRestart.notStarted'],
        ["a Run's transcript", undefined, 'unavailable', 'session.modelTransitionFailure.withoutRestart.notStarted'],
    ] as const)('says a refused model the same way in the row, Find and copy for %s', async (_name, origin, sessionRestart, words) => {
        const { MessageView } = await import('./MessageView');
        const { storage } = await import('@/sync/domains/state/storage');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');
        const { useSessionTranscriptSource } = await import('./source/SessionTranscriptSourceContext');
        const { TranscriptFindSurface } = await import('./find/TranscriptFindSurface');
        const { createTranscriptFindModel } = await import('./find/useTranscriptFind');
        const { buildChatListItems } = await import('../chatListItems');
        const { TranscriptMessageSelectionProvider, useTranscriptSelectionActions } = await import('./messageSelection/TranscriptMessageSelectionContext');
        const { TranscriptSelectionToolbarController } = await import('./messageSelection/TranscriptSelectionToolbarController');
        const { TranscriptSelectionToolbar } = await import('./messageSelection/TranscriptSelectionToolbar');
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        const { presentExecutionRunFailure } = await import('../presentation/sessionRuntimeIssuePresentation');
        // The failed reviewer's own transcript row (v1-a-leaf-failure.jsonl), stored as the app source reads it.
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'session_model_transition_apply_failed',
            source: 'agent_session_error', occurredAt: 1_000, agentId: 'opencode', sanitizedPreview: 'Provider session failed',
            failureCause: { phase: 'turn_start', failureReason: 'unknown' } } as const;
        const row = normalizeRawMessage('refused-model', 'refused-model', 1_000, { role: 'agent',
            content: { type: 'acp', agentId: 'opencode', data: { type: 'message', message: 'OpenCode turn failed: Provider session failed' } },
            meta: { source: 'runtime', runtimeIssueV1: issue } }, { seq: 1 })!;
        const before = storage.getState().sessions;
        await act(() => {
            storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: 'home-a', ...(origin ? { origin } : {}) })]);
            storage.getState().applyMessages('s1', [row]);
            storage.getState().applyMessagesLoaded('s1');
        });
        const stored = storage.getState().sessionMessages.s1!;
        const message = stored.messagesById[stored.messageIdsOldestFirst[0]!]!;
        // Find reads only the corpus its surface publishes, with each row's display context, as ChatListInternal wires it.
        // Before the first publish it sees no messages, so a surface that stopped publishing finds nothing.
        let published: TranscriptFindCorpus | null = null;
        const find = createTranscriptFindModel({ readCorpus: () => published ?? { messages: [], history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } },
            loadPage: null, jumpToTarget: async target => ({ status: 'scrolled', target }), reveal: async () => {} });
        const items = buildChatListItems({ messageIdsOldestFirst: [message.id], messagesById: { [message.id]: message }, pendingMessages: [] });
        function Readers() {
            const source = useSessionTranscriptSource();
            const selection = useTranscriptSelectionActions();
            React.useEffect(() => { selection.enter(message.id); }, [selection]);
            return <TranscriptFindSurface model={find} source={source} sessionId="s1" serverId="home-a" viewportRef={React.createRef()}
                items={items} loadedMessages={[]} publishCorpus={corpus => { published = corpus; }} measureMessage={() => null} contentHeight={0}>
                <MessageView message={message} metadata={null} sessionId="s1" serverId="home-a" />
                <TranscriptSelectionToolbarController bulkCopyFormat="markdown_labeled" roleLabels={{ user: 'You', assistant: 'Assistant' }} sendToSessionEnabled={false} />
            </TranscriptFindSurface>;
        }
        try {
            const screen = await renderBareScreen(<AppSessionTranscriptSourceProvider sessionId="s1" serverId="home-a" sessionRestart={sessionRestart}>
                <TranscriptMessageSelectionProvider sessionId="s1" eligibleMessageIdsInOrder={[message.id]}><Readers /></TranscriptMessageSelectionProvider>
            </AppSessionTranscriptSourceProvider>);
            const rowText = String(screen.findAllByType(SurfaceStateCard)[0]!.props.title);
            const copied = screen.findAllByType(TranscriptSelectionToolbar)[0]!.props.selectableMessagesInOrder.map((entry: { text: string }) => entry.text);
            expect(copied).toEqual([rowText]);
            await act(() => { find.open(); });
            expect(published).not.toBeNull();
            await act(() => { find.setQuery(rowText); });
            expect(find.status).toMatchObject({ kind: 'results', total: 1 });
            // The joined line capitalises its second sentence, so the mocked keys are compared without case.
            expect(rowText.toLowerCase()).toContain(words.toLowerCase());
            if (origin || sessionRestart) {
                expect(rowText).not.toMatch(/modelTransitionFailure\.(title|cause\.)/);
                // A Run's header says what its rows say.
                expect(rowText).toContain(presentExecutionRunFailure({ code: 'session_input_failed', runtimeIssueV1: issue })!.message);
            }
            await screen.unmount();
        } finally { find.dispose(); await act(() => storage.setState({ sessions: before })); }
    });

    it.each([false, true])('offers a capability recovery link only when the source can navigate (%s)', async navigationEnabled => {
        const { MessageView } = await import('./MessageView');
        const message: Message = { kind: 'agent-event', id: 'capability', localId: null, createdAt: 1,
            event: { type: 'message', message: 'Linear could not start', capabilityNoticeV1: { v: 1, items: [
                { kind: 'mcp_server', name: 'Linear', itemId: 'linear', code: 'missing_value_ref', detail: 'env:LINEAR_API_KEY' },
            ] } } };
        const source = createTestSessionTranscriptSource({ messages: [message], navigate: navigationEnabled ? vi.fn() : null,
            interaction: { canSendMessages: true, canApprovePermissions: true } });
        const screen = await renderScreen(<MessageView message={message} metadata={null} sessionId="s1" />, source);
        expect(Boolean(screen.findHostByTestId('transcript-event-capability-notice-open'))).toBe(navigationEnabled);
    });

    it.each(['owner', 'shared-editor'] as const)('reads a typed Team failure as a runtime notice for a %s without owner metadata', async viewer => {
        const { MessageView } = await import('./MessageView');
        const preview = 'Shared Team credential refused the request';
        const messages = projectPersistedRows([{ id: 'team-failure', data: { type: 'message', message: preview },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'team_credential', source: 'team_credential', occurredAt: 1_000, sanitizedPreview: preview,
                teamCredential: { v: 1, resourceId: 'selected-resource', reasonCode: 'resource_forbidden' } } } }]);
        const source = createTestSessionTranscriptSource({ sessionId: 's1', messages, metadata: null,
            authorship: { viewerScope: { serverId: 'home', accountId: viewer === 'owner' ? 'B' : 'A' },
                hasOtherNamedCollaborator: true },
            interaction: { canSendMessages: true, canApprovePermissions: viewer === 'owner' } });
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" />, source);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
        const { MarkdownView } = await import('@/components/markdown/MarkdownView');
        expect(screen.findAllByType(MarkdownView)).toHaveLength(0);
        expect(screen.getTextContent()).toContain('teams.credentials.sessionDeniedTitle');
        expect(screen.getTextContent()).toContain('Session.startFailure.teamCredentialBinding.access_removed');
        expect(screen.getTextContent()).not.toContain('codex turn failed:');
    });

    it('offers a failure\'s verification link as a labelled action under the notice', async () => {
        const { MessageView } = await import('./MessageView');
        const url = 'https://accounts.google.com/signin/continue?plt=x';
        const preview = 'Account verification required';
        const messages = projectPersistedRows([{ id: 'verify-failure', data: { type: 'message', message: preview },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'acp_turn_failed', source: 'agent_status_error', occurredAt: 1_000, sanitizedPreview: preview,
                usageLimit: { v: 1, quotaScope: 'account', recoverability: 'wait', resetAtMs: null, retryAfterMs: null,
                    action: { kind: 'open_url', labelKey: 'verify_account', url } } } } }]);
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" />);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
        expect(screen.findByTestId('transcriptEvent.openUrlAction')?.props.accessibilityLabel).toBe('message.eventActionVerifyAccount');
    });

    it('headlines the typed Cursor billing cause and keeps its raw preview behind Details', async () => {
        const { MessageView } = await import('./MessageView');
        const failure = cursorFailureRow({ kind: 'open_url', url: cursorDashboard });
        const screen = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" />);
        expect(screen.getTextContent()).toContain('session.runtimeFailure.cursorPaymentMethodRequired');
        expect(screen.getTextContent()).not.toContain('errors.agentStoppedWithError');
        expect(screen.getTextContent()).not.toContain(cursorFailureText);
        await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
        expect(screen.getTextContent()).toContain(cursorFailureText);
    });

    it('opens the exact typed Cursor repair using its billing label and keeps Details dismissible', async () => {
        const { MessageView } = await import('./MessageView');
        const restoreAuth = installSignedOutAuthForTest();
        const opened = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
        try {
            const failure = cursorFailureRow({ kind: 'open_url', labelKey: 'cursor_billing', url: cursorDashboard });
            const screen = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" />);
            expect(screen.findHostByTestId('transcriptEvent.openUrlAction')?.props).toMatchObject({
                accessibilityRole: 'link',
                accessibilityLabel: 'message.eventActionOpenCursorBilling',
            });
            expect(opened).not.toHaveBeenCalled();
            await screen.pressByTestIdAsync('transcriptEvent.openUrlAction');
            await vi.waitFor(() => expect(opened).toHaveBeenCalledExactlyOnceWith(cursorDashboard));
            const details = 'transcript-event-runtime-issue-details-toggle';
            await screen.pressByTestIdAsync(details);
            expect(screen.findHostByTestId(`${details}.body`)).not.toBeNull();
            await screen.pressByTestIdAsync(details);
            expect(screen.findHostByTestId(`${details}.body`)).toBeNull();
            expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
        } finally {
            opened.mockRestore();
            restoreAuth();
        }
    });

    it('keeps the generic link usable when a typed repair carries an unfamiliar label', async () => {
        const { MessageView } = await import('./MessageView');
        const failure = cursorFailureRow({ kind: 'open_url', labelKey: 'future_repair_label', url: cursorDashboard });
        const screen = await renderScreen(<MessageView message={failure} metadata={null} sessionId="s1" />);
        expect(screen.findHostByTestId('transcriptEvent.openUrlAction')?.props).toMatchObject({
            accessibilityRole: 'link',
            accessibilityLabel: 'message.eventActionOpenLink',
        });
    });

    it.each([
        { kind: 'open_url', url: 'javascript:alert(1)' },
        { kind: 'open_url', url: 'invalid' },
        { url: cursorDashboard },
    ])('keeps the failure readable without a control for %j', async (action) => {
        const { MessageView } = await import('./MessageView');
        const screen = await renderScreen(<MessageView message={cursorFailureRow(action)} metadata={null} sessionId="s1" />);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
        expect(screen.findByTestId('transcriptEvent.openUrlAction')).toBeNull();
    });

    it('renders a persisted turn failure as an error event row, not as assistant prose', async () => {
        const { MessageView } = await import('./MessageView');
        const messages = projectPersistedRows([
            { id: 'reply', data: { type: 'message', message: 'Hello! How can I help?' } },
            { id: 'failure', data: { type: 'message', message: FAILURE_TEXT }, meta: runtimeMeta },
        ]);
        const failure = messages.find((message) => message.kind === 'agent-text' && message.text === FAILURE_TEXT);
        expect(failure).toBeTruthy();

        const screen = await renderScreen(<MessageView message={failure!} metadata={null} sessionId="s1" />);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
        const { MarkdownView } = await import('@/components/markdown/MarkdownView');
        expect(screen.findAllByType(MarkdownView)).toHaveLength(0);
        expect(screen.getTextContent()).toContain(FAILURE_TEXT);
        const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
        expect(screen.findAllByType(SurfaceStateCard).find(card => card.props.testID === 'transcript-event-runtime-issue')?.props.kind).toBe('error');
    });

    it('keeps a typed failure\'s raw cause behind Details and says how many identical failures the row stands for', async () => {
        // QA-SESSION-1109 D6: 11 identical "codex turn failed: Provider session failed" rows, no cause, no Details.
        const { MessageView } = await import('./MessageView');
        const { TranscriptRuntimeIssueRepeatCountsContext } = await import('./events/runtimeIssueRepeatProjection');
        const preview = 'Provider session failed';
        const messages = projectPersistedRows([{ id: 'session-failure', data: { type: 'message', message: `codex turn failed: ${preview}` },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'agent_session_error', source: 'agent_session_error', occurredAt: 1_000, sanitizedPreview: preview,
                failureCause: { phase: 'turn', failureReason: 'unknown', requestId: 'req-42',
                    carrierFailure: { closingSide: 'initiator', closingStage: 'local_http_head' } } } } }]);
        const failure = messages[0]!;
        const screen = await renderScreen(<TranscriptRuntimeIssueRepeatCountsContext.Provider value={{ [failure.id]: 11 }}>
            <MessageView message={failure} metadata={null} sessionId="s1" />
        </TranscriptRuntimeIssueRepeatCountsContext.Provider>);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
        expect(screen.getTextContent()).toContain('session.transcriptFailureRepeated');
        expect(screen.findHostByTestId('transcript-event-runtime-issue-details-code')).toBeNull();
        await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
        const details = screen.findHostByTestId('transcript-event-runtime-issue-details-toggle.body');
        expect(details).not.toBeNull();
        expect(screen.getTextContent()).toContain('common.error');
        expect(screen.getTextContent()).toContain('approvals.failureTechnicalLabels.phase');
        expect(screen.getTextContent()).toContain('agent_session_error');
        expect(screen.getTextContent()).toContain('approvals.failureTechnicalLabels.requestId');
        expect(screen.getTextContent()).toContain('initiator');
        expect(screen.getTextContent()).toContain('local_http_head');
    });

    it.each([undefined, 'Provider session failed'])('keeps the rejected model output in Details with preview %s', async (sanitizedPreview) => {
        const { MessageView } = await import('./MessageView');
        const reason = 'The Provider has no model fixture/missing in its model list.';
        const messages = projectPersistedRows([{ id: 'refused-model', data: { type: 'message', message: reason },
            meta: { source: 'runtime', runtimeIssueHasNativeReason: true,
                runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                    code: 'opencode_provider_session_error', source: 'agent_session_error', occurredAt: 1_000,
                    sanitizedPreview, failureCause: { phase: 'turn', failureReason: 'model_selection_invalid', httpStatus: 400 } } } }]);
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" />);
        expect(screen.getTextContent()).toContain('session.startFailure.modelUnavailable');
        expect(screen.getTextContent()).not.toContain(reason);
        await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
        expect(screen.getTextContent()).toContain(reason);
    });

    it('keeps the Agent\'s own reason for not starting behind Details', async () => {
        const { MessageView } = await import('./MessageView');
        const reason = 'Cannot enable privileged approval modes in an untrusted folder.';
        const messages = projectPersistedRows([{ id: 'start-failure', data: { type: 'message', message: `Gemini turn failed: ${reason}` },
            meta: { source: 'runtime', runtimeIssueV1: { v: 1, scope: 'primary_session', status: 'failed',
                code: 'acp_configuration_update_failed', source: 'agent_session_error', occurredAt: 1_000,
                sanitizedPreview: 'Provider session failed',
                failureCause: { phase: 'client_start', failureReason: 'unclassified_provider_error', providerErrorCode: -32603 } } } }]);
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" />);
        expect(screen.getTextContent()).toContain('errors.agentStoppedWithError');
        expect(screen.getTextContent()).not.toContain(reason);
        await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
        expect(screen.getTextContent()).toContain(reason);
    });

    it('opens the refused connection for the Session owner and keeps it off historical notices and participant views', async () => {
        const { MessageView } = await import('./MessageView');
        const { createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { storage } = await import('@/sync/domains/state/storage');
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'provider_endpoint_unauthorized',
            source: 'auth_error', occurredAt: 2_000, failureCause: {
                phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
            } } as const;
        const messages = projectPersistedRows([{ id: 'key-failure', data: { type: 'message', message: 'Provider failed' },
            meta: { source: 'runtime', runtimeIssueV1: issue } }]);
        const failed = { turnId: 'refused', status: 'failed', startedAt: 1_000, updatedAt: 2_000,
            lastRuntimeIssue: issue } satisfies SessionTurnV1;
        const completed = { turnId: 'recovered', status: 'completed', startedAt: 3_000, updatedAt: 4_000 } satisfies SessionTurnV1;
        const owner = createSessionFixture({ id: 'key-session', serverId: 'home-a', access: createSessionAccessFixture() });
        const session = { ...owner, metadata: { ...owner.metadata!, providerBindingV1: {
            v: 1 as const, connectionId: 'pc_work', contributionKey: null, connectionRevision: 1,
            protocol: 'openai-chat' as const, materialization: 'spawnEnv' as const,
            compatibilityFingerprint: 'compatibility', bindingSecurityFingerprint: 'binding',
            displaySnapshot: { providerName: 'Gateway', connectionName: 'Work', connectionRole: 'default' as const,
                connectionDisplayNameMode: 'automatic' as const },
        } } };
        storage.getState().applySessions([session]);
        const navigate = vi.fn();
        const source = { ...createTestSessionTranscriptSource({ sessionId: session.id, serverId: session.serverId, messages, navigate }),
            kind: 'app' as const, useSessionTurns: () => [failed] };
        const row = <MessageView message={messages[0]!} metadata={null} sessionId={session.id} serverId={session.serverId} />;
        const screen = await renderScreen(row, source);
        expect(screen.getTextContent()).toContain('settingsProviders.errors.unauthorizedTitle');
        await screen.pressByTestIdAsync('provider-key-recovery');
        expect(navigate).toHaveBeenCalledWith('/(app)/settings/providers/pc_work?serverId=home-a');
        const reopened = await renderScreen(row, { ...source, useSessionTurns: () => [failed, completed] });
        expect(reopened.getTextContent()).toContain('settingsProviders.errors.unauthorizedTitle');
        expect(reopened.findByTestId('provider-key-recovery')).toBeNull();
        await reopened.unmount();
        await screen.update(<VisibleSessionStartFailureContext.Provider value={issue}>
            {row}
        </VisibleSessionStartFailureContext.Provider>);
        expect(screen.findByTestId('transcript-event-runtime-issue')).toBeNull();
        await act(() => storage.getState().applySessions([{ ...session, updatedAt: session.updatedAt + 1,
            access: createSessionAccessFixture('edit') }]));
        await screen.update(row);
        expect(screen.getTextContent()).toContain('settingsProviders.errors.unauthorizedTitle');
        expect(screen.findByTestId('provider-key-recovery')).toBeNull();
    });

    it('opens replacement for the exact failed Turn behind a redacted Provider refusal row', async () => {
        const { projectSessionRuntimeIssueForRecipientV1 } = await import('@happier-dev/protocol/sessions/control/runtimeIssueMetadataV1');
        const { MessageView } = await import('./MessageView');
        const { createSessionAccessFixture, createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { QualifiedConnectedAccountProfileV4Schema } = await import('@happier-dev/protocol/connect/qualified-connected-account-projections');
        const { storage } = await import('@/sync/domains/state/storage');
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'provider_endpoint_unauthorized',
            source: 'auth_error', occurredAt: 2_000, failureCause: {
                phase: 'authentication', failureReason: 'authentication_required', httpStatus: 401,
            }, usageLimit: {
                v: 1, quotaScope: 'account', recoverability: 'manual', limitCategory: 'auth_invalid',
                resetAtMs: null, retryAfterMs: null,
                connectedService: { serviceId: 'happier.provider.openrouter/openrouter-api-key', groupId: 'two-keys', profileId: 'second' },
            } } as const satisfies SessionRuntimeIssueV1;
        const transcriptIssue = projectSessionRuntimeIssueForRecipientV1(issue, false);
        expect(transcriptIssue?.usageLimit?.connectedService?.profileId).toBeNull();
        const messages = projectPersistedRows([{ id: 'key-failure', data: { type: 'message', message: 'Provider failed' },
            meta: { source: 'runtime', runtimeIssueV1: transcriptIssue } }]);
        const failed = { turnId: 'refused', status: 'failed', startedAt: 1_000, updatedAt: 2_000,
            lastRuntimeIssue: issue } satisfies SessionTurnV1;
        const accountId = 'provider-key-session-owner';
        const account = await restoreServerAccountForTest({ serverUrl: 'https://provider-key-recovery.test', accountId });
        try {
            const service = { pluginId: 'happier.provider.openrouter', localId: 'openrouter-api-key' };
            const connectedAccountsV4 = ['first', 'second'].map((profileId, index) => QualifiedConnectedAccountProfileV4Schema.parse({
                ref: { service, accountId: profileId }, status: 'connected', authenticationModeId: 'api-key',
                revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', configurationReady: true,
                configurationRevision: null, displayName: index === 0 ? 'Original key' : 'Fallback key',
            }));
            storage.getState().activateProfileScope({ serverId: account.serverId, accountId });
            storage.getState().applyProfile({ ...storage.getState().profile, id: accountId, connectedAccountsV4 });
            const session = createSessionFixture({ id: 'account-key-session', serverId: account.serverId, access: createSessionAccessFixture() });
            storage.getState().applySessions([session]);
            const navigate = vi.fn();
            const source = { ...createTestSessionTranscriptSource({ sessionId: session.id, serverId: session.serverId, messages, navigate }),
                kind: 'app' as const, useSessionTurns: () => [failed] };
            const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId={session.id}
                serverId={session.serverId} />, source);
            expect(screen.getTextContent()).toContain('Fallback key');
            expect(screen.getTextContent()).toContain('session.providerEndpointFailure.unauthorized');
            await screen.pressByTestIdAsync('provider-key-recovery');
            await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith(
                '/(app)/settings/connected-services/account?pluginId=happier.provider.openrouter&localId=openrouter-api-key&accountId=second&configure=1',
            ));
        } finally {
            await account.dispose();
        }
    });

    it('shows a public startup failure even when a private Session with the same failure is cached', async () => {
        const { MessageView } = await import('./MessageView');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { storage } = await import('@/sync/domains/state/storage');
        const issue = { v: 1, scope: 'primary_session', status: 'failed', code: 'agent_startup_model_reconciliation_failed',
            source: 'agent_session_error', occurredAt: 2_000, sanitizedPreview: 'model rejected' } as const;
        const messages = projectPersistedRows([{ id: 'start-failure', data: { type: 'message', message: 'model rejected' },
            meta: { source: 'runtime', runtimeIssueV1: issue } }]);
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: 'home-a', active: false, lastRuntimeIssue: issue })]);
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" serverId="home-a" />,
            createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'home-a', messages }));
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();

        const row = <MessageView message={messages[0]!} metadata={null} sessionId="s1" serverId="home-a" />;
        await screen.update(<VisibleSessionStartFailureContext.Provider value={issue}>
            {row}
        </VisibleSessionStartFailureContext.Provider>);
        expect(screen.findByTestId('transcript-event-runtime-issue')).toBeNull();
        await screen.update(<VisibleSessionStartFailureContext.Provider value={null}>
            {row}
        </VisibleSessionStartFailureContext.Provider>);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
    });

    it('explains a missing native conversation in history and keeps the launch output in Technical details', async () => {
        const { MessageView } = await import('./MessageView');
        const diagnostic = 'OpenCode server request failed: 404 Not Found.';
        const output = `OpenCode couldn't start: ${diagnostic}`;
        const [message] = projectPersistedRows([{ id: 'missing-conversation', data: { type: 'message', message: output },
            meta: { source: 'runtime', runtimeIssueHasNativeReason: true, runtimeIssueV1: {
                v: 1, scope: 'primary_session', status: 'failed', code: 'codex_continuation_unreachable',
                source: 'agent_session_error', occurredAt: 1_000, sanitizedPreview: diagnostic,
                failureCause: { phase: 'client_start', failureReason: 'unknown' },
            } } }]);
        const screen = await renderScreen(<MessageView message={message!} metadata={null} sessionId="s1" />);
        expect(screen.getTextContent()).toContain('session.resumeConversationUnavailable');
        expect(screen.getTextContent()).not.toContain(diagnostic);
        await screen.pressByTestIdAsync('transcript-event-runtime-issue-details-toggle');
        expect(screen.getTextContent()).toContain(diagnostic);
    });

    it('renders an input rejection the same way', async () => {
        const { MessageView } = await import('./MessageView');
        const rejection = 'custom-acp input rejected: Internal error: Cannot connect to API';
        const messages = projectPersistedRows([
            { id: 'rejection', data: { type: 'message', message: rejection }, meta: { ...runtimeMeta, runtimeIssueCode: 'acp_input_rejected' } },
        ]);
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" />);
        expect(screen.findByTestId('transcript-event-runtime-issue')).not.toBeNull();
    });

    it('keeps ordinary assistant prose, even when it mentions a failure, as a reply', async () => {
        const { MessageView } = await import('./MessageView');
        const messages = projectPersistedRows([
            { id: 'prose', data: { type: 'message', message: FAILURE_TEXT } },
        ]);
        const screen = await renderScreen(<MessageView message={messages[0]!} metadata={null} sessionId="s1" />);
        expect(screen.findByTestId('transcript-event-runtime-issue')).toBeNull();
    });

    it('highlights counted failure and rejection matches, moves the current mark, and clears marks when Find closes', async () => {
        const { MessageView } = await import('./MessageView');
        const { createTranscriptFindModel } = await import('./find/useTranscriptFind');
        const messages = projectPersistedRows([
            { id: 'failure', data: { type: 'message', message: FAILURE_TEXT }, meta: runtimeMeta },
            { id: 'rejection', data: { type: 'message', message: 'custom-acp input rejected: Cannot connect to API' },
                meta: { ...runtimeMeta, runtimeIssueCode: 'acp_input_rejected' } },
        ]);
        expect(messages.map(message => message.kind)).toEqual(['agent-text', 'agent-text']);
        const model = createTranscriptFindModel({
            readCorpus: () => ({ messages, history: { isLoaded: true, hasOlder: false, isLoadingOlder: false } }),
            loadPage: null, jumpToTarget: async target => ({ status: 'scrolled', target }), reveal: async () => {},
        });
        const screen = await renderScreen(<TranscriptFindProvider store={model.rowStore}>
            {messages.map(message => <View key={message.id} testID={`issue:${message.realID}`}>
                <MessageView message={message} metadata={null} sessionId="s1" />
            </View>)}
        </TranscriptFindProvider>, createTestSessionTranscriptSource({ messages }));
        const markedText = (id: string, testID: string) => screen.findHostByTestId(`issue:${id}`)!
            .findAll(node => typeof node.type === 'string' && node.props.testID === testID)
            .map(node => node.children.join('')).join('');
        try {
            await act(async () => { model.setQuery('Cannot connect to API'); await model.settled(); });
            expect(model.status).toMatchObject({ current: 1, total: 2 });
            expect(markedText('failure', 'find-match-current')).toBe('Cannot connect to API');
            expect(markedText('rejection', 'find-match-all')).toBe('Cannot connect to API');
            await act(async () => { model.step(1); await model.settled(); });
            expect(markedText('failure', 'find-match-current')).toBe('');
            expect(markedText('failure', 'find-match-all')).toBe('Cannot connect to API');
            expect(markedText('rejection', 'find-match-current')).toBe('Cannot connect to API');
            await act(() => model.close());
            expect(screen.findAllHostsByTestId('find-match-current')).toHaveLength(0);
            expect(screen.findAllHostsByTestId('find-match-all')).toHaveLength(0);
        } finally {
            await screen.unmount();
            model.dispose();
        }
    });

    it('shows landing attention only for the addressed failure or rejection, including seq fallback, and expires it', async () => {
        const { MessageView } = await import('./MessageView');
        const messages = projectPersistedRows([
            { id: 'failure', data: { type: 'message', message: FAILURE_TEXT }, meta: runtimeMeta },
            { id: 'rejection', data: { type: 'message', message: 'custom-acp input rejected: Cannot connect to API' },
                meta: { ...runtimeMeta, runtimeIssueCode: 'acp_input_rejected' } },
        ]);
        const screen = await renderScreen(<>
            {messages.map(message => <View key={message.id} testID={`issue:${message.realID}`}>
                <MessageView message={message} metadata={null} sessionId="s1" serverId="prop-home" />
            </View>)}
        </>, createTestSessionTranscriptSource({ sessionId: 's1', serverId: 'home-a', messages }));
        const rings = (id: string) => screen.findHostByTestId(`issue:${id}`)!
            .findAll(node => typeof node.type === 'string' && node.props.testID === 'transcript-jump-highlight');
        vi.useFakeTimers();
        await act(() => applyTranscriptJumpHighlightForJumpResult({ serverId: 'home-b', sessionId: 's1' }, {
            status: 'scrolled', target: { kind: 'route-message-id', routeMessageId: 'server:failure' },
        }));
        expect(screen.findAllHostsByTestId('transcript-jump-highlight')).toHaveLength(0);
        await act(() => applyTranscriptJumpHighlightForJumpResult({ serverId: 'home-a', sessionId: 's1' }, {
            status: 'scrolled', target: { kind: 'route-message-id', routeMessageId: 'server:failure' },
        }));
        expect(rings('failure')).toHaveLength(1);
        expect(rings('rejection')).toHaveLength(0);
        await act(() => applyTranscriptJumpHighlightForJumpResult({ serverId: 'home-a', sessionId: 's1' }, {
            status: 'window-rendered', target: { kind: 'seq', seq: 2 }, windowId: 'issues',
        }));
        expect(rings('failure')).toHaveLength(0);
        expect(rings('rejection')).toHaveLength(1);
        // The cue's duration starts once the landed row paints it (one frame).
        await act(() => { vi.advanceTimersToNextFrame(); vi.advanceTimersByTime(TRANSCRIPT_JUMP_HIGHLIGHT_DURATION_MS); });
        expect(screen.findAllHostsByTestId('transcript-jump-highlight')).toHaveLength(0);
    });
});
