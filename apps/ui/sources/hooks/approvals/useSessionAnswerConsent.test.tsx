import { z } from 'zod/mini';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import { SEND_CHANNEL_ANSWER_ACTION_REF } from '@happier-dev/channels-protocol/v1';
import { SessionApprovalConsentRowV1Schema } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';
import { SessionCurrentProjectionRecordV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { t } from '@/text';
import { createSecretSettingsTestHarness } from '@/components/settings/secrets/secretSettingsTestHarness';
import * as React from 'react';
import { createTestSessionTranscriptSource, makeToolCall, makeToolViewProps, renderHook, renderWithSessionTranscriptSource, standardCleanup } from '@/dev/testkit';
import { createPlainSessionByIdResponseFixture, createSessionAccessFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createServedHomeAccountToken, installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createSessionMetadataHttpBoundary } from '@/dev/testkit/harness/sessionMetadataHttpBoundary';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { useSessionAnswerConsent } = await import('./useSessionAnswerConsent');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { AskUserQuestionView } = await import('@/components/tools/renderers/workflow/AskUserQuestionView');
const { storage } = await import('@/sync/domains/state/storageStore');
afterEach(standardCleanup);

function SessionView(props: Readonly<{ agentState: Parameters<typeof createTestSessionTranscriptSource>[0]['agentState']; tool: Parameters<typeof makeToolCall>[0]; serverId: string }>) {
    return <AppPaneProvider><AskUserQuestionView {...makeToolViewProps(makeToolCall(props.tool), { sessionId, serverId: props.serverId, messageId: 'proposal' })} /></AppPaneProvider>;
}

const sessionId = 'outward-conversation';
const requestId = 'held-question';
const requestCreatedAt = 123;
const scope = { kind: 'plugin_target', targetKey: 'parcel-support-thread' } as const;
const sentence = 'Send accepted answers into the support conversation.';
const detailPath = `/v2/sessions/${sessionId}`;
const serverUrl = 'https://answer-consent.example.test';

async function openConsent(ownsSession: boolean) {
    onTestFinished(await installRealActionExecutorModuleLoader());
    const session = createSessionFixture({
        id: sessionId, active: true,
        access: createSessionAccessFixture(ownsSession ? 'owner' : 'edit', { approveRuntimePermissions: true }),
        agentState: { requests: { [requestId]: {
            tool: 'AskUserQuestion', createdAt: requestCreatedAt,
            arguments: {},
            questionV1: { mode: 'wait', type: 'decision', lasting: true, proposal: {
                actionRef: SEND_CHANNEL_ANSWER_ACTION_REF, sentence, scope,
                accountName: 'Parcel support', ownerName: 'Rae', people: 'Parcel delivery thread',
            } },
        } } },
    }, { memoryEnabled: false });
    const metadata = createSessionMetadataHttpBoundary(() => ({}));
    metadata.replaceSession(sessionId, SessionCurrentProjectionRecordV1Schema.parse(createPlainSessionByIdResponseFixture(session).session));
    const readBatch = createSessionReadBatchFetchBoundary(async (input, init) => metadata.handle(input, init) ?? undefined);
    const accountId = ownsSession ? 'session-owner' : 'conversation-recipient';
    const modesAtMetadataWrite: unknown[] = [];
    let rejectPolicyWrite = false;
    const home = await createSecretSettingsTestHarness({
        accountId, serverUrl, token: createServedHomeAccountToken(accountId, true),
        async handleRequest(path, init) {
            if (path === '/v1/artifacts' && init?.method === 'POST' && rejectPolicyWrite) {
                return Response.json({ error: 'forbidden' }, { status: 403 });
            }
            if (path === detailPath && init?.method === 'PATCH') modesAtMetadataWrite.push(readRows());
            if (path === '/v2/sessions/read-batch') return (await readBatch(new URL(path, serverUrl).href, init)) ?? null;
            return metadata.handle(new URL(path, serverUrl), init);
        },
    });
    onTestFinished(home.dispose);
    function readRows() {
        return home.artifacts.list().flatMap(artifact => {
            const body = home.artifacts.readPlainBody(artifact.id);
            return body ? z.array(SessionApprovalConsentRowV1Schema).parse(JSON.parse(body).rows) : [];
        });
    }
    const hook = await renderHook(() => useSessionAnswerConsent({ serverId: home.scope.serverId, sessionId }));
    await vi.waitFor(() => expect(hook.getCurrent().ready).toBe(true));
    return {
        home, session, metadata, readRows, modesAtMetadataWrite,
        rejectPolicyWrite: () => { rejectPolicyWrite = true; },
        press: hook.getCurrent().press,
        async readOwnerMetadata() {
            const response = await metadata.handle(new URL(detailPath, serverUrl))!.json();
            const record = SessionCurrentProjectionRecordV1Schema.parse(response.session);
            return record.ownerMetadata?.t === 'plain' ? record.ownerMetadata.v : null;
        },
    };
}

const allowed = { mode: 'allowed', requestId, requestCreatedAt } as const;

it('refuses the same-conversation recipient’s Allow before either write', async () => {
    const opened = await openConsent(false);
    expect(await opened.press(allowed))
        .toMatchObject({ ok: false, stage: 'consent', failure: { errorCode: 'forbidden', effectAttempted: false } });
    expect(opened.readRows()).toEqual([]);
    expect(opened.metadata.writes).toEqual([]);
});

it('writes exact consent before Instructions, reports partial writes, and revokes only its sentence', async () => {
    const opened = await openConsent(true);
    const row = { actionId: SEND_CHANNEL_ANSWER_ACTION_REF, audience: 'agent', mode: 'allowed', scope } as const;
    expect(await opened.press({ ...allowed, requestCreatedAt: requestCreatedAt + 1 }))
        .toMatchObject({ ok: false, stage: 'consent', failure: { errorCode: 'permission_request_not_found', effectAttempted: false } });
    expect(opened.readRows()).toEqual([]);
    expect(opened.metadata.writes).toEqual([]);

    opened.metadata.rejectNextPatch(sessionId);
    expect(await opened.press(allowed)).toMatchObject({ ok: false, stage: 'instructions', mode: 'allowed',
        failure: { errorCode: 'session_metadata_update_failed' } });
    expect(opened.readRows()).toEqual([row]);
    expect(opened.modesAtMetadataWrite).toEqual([[row]]);
    expect((await opened.readOwnerMetadata())?.work).not.toHaveProperty('answerConsentSentence');

    // The Daemon transport is disconnected. The consent and Instructions writes have both succeeded.
    expect(await opened.press(allowed)).toMatchObject({ ok: false, stage: 'answer', mode: 'allowed' });
    expect((await opened.readOwnerMetadata())?.work).toMatchObject({ answerConsentSentence: sentence });

    expect(await opened.press({ mode: 'ask_first' })).toEqual({ ok: true, mode: 'ask_first', sentence: null });
    const askFirst = { actionId: SEND_CHANNEL_ANSWER_ACTION_REF, audience: 'agent', mode: 'ask_first' };
    expect(opened.modesAtMetadataWrite).toEqual([[row], [row], [askFirst]]);
    expect(opened.readRows()).toEqual([askFirst]);
    const work = (await opened.readOwnerMetadata())?.work;
    expect(work).toMatchObject({ memoryEnabled: false });
    expect(work).not.toHaveProperty('answerConsentSentence');
});

it('does not attempt Instructions when the policy row fails to write', async () => {
    const opened = await openConsent(true);
    opened.rejectPolicyWrite();
    expect(await opened.press(allowed)).toMatchObject({ ok: false, stage: 'consent' });
    expect(opened.home.request.mock.calls.some(([input, init]) =>
        new URL(String(input)).pathname === '/v1/artifacts' && init?.method === 'POST')).toBe(true);
    expect(opened.readRows()).toEqual([]);
    expect(opened.metadata.writes).toEqual([]);
});

it.each([
    { button: 'answer-consent.allow', row: { mode: 'allowed', scope }, outcome: 'allowed', says: 'answer-consent.allowed' },
    { button: 'answer-consent.keep-asking', row: { mode: 'ask_first' }, outcome: 'keep_asking', says: 'answer-consent.kept' },
] as const)('answers a proposal without a question with $button, says what is saved, and shows $outcome after a reload', async ({ button, row, outcome, says }) => {
    const opened = await openConsent(true);
    const serverId = opened.home.scope.serverId;
    storage.setState({ sessions: { [sessionId]: { ...opened.session, serverId } } });
    const request = { ...opened.session.agentState!.requests![requestId]!, kind: 'user_action' as const, arguments: { questions: [] } };
    const render = async (agentState: React.ComponentProps<typeof SessionView>['agentState'], tool: Parameters<typeof makeToolCall>[0]) =>
        await renderWithSessionTranscriptSource(<SessionView agentState={agentState} tool={tool} serverId={serverId} />, createTestSessionTranscriptSource({
            sessionId, serverId, interaction: { canSendMessages: true, canApprovePermissions: true }, agentState,
            actions: { respondToPermission: async () => {}, answerUserAction: async () => undefined, abort: async () => {}, submitMessage: async () => {} },
        }));
    const call = { id: requestId, name: 'AskUserQuestion', createdAt: requestCreatedAt, startedAt: null, input: { questions: [] } };
    const screen = await render({ requests: { [requestId]: request } },
        { ...call, state: 'running', completedAt: null, permission: { id: requestId, status: 'pending' } });
    for (const words of [sentence, 'Parcel support', 'Rae', 'Parcel delivery thread']) expect(screen.getTextContent()).toContain(words);
    await vi.waitFor(() => expect(screen.findByTestId(button)?.props.disabled).toBeFalsy());
    await screen.pressByTestIdAsync(button);
    // The Daemon is disconnected here: the choice is saved, and only the question is still open.
    await vi.waitFor(() => expect(screen.findByTestId('answer-consent.failed')?.props.children).toBe(t('channelAnswer.questionOpen')));
    expect(opened.readRows()).toEqual([{ actionId: SEND_CHANNEL_ANSWER_ACTION_REF, audience: 'agent', ...row }]);
    expect((await opened.readOwnerMetadata())?.work?.answerConsentSentence).toBe(outcome === 'allowed' ? sentence : undefined);
    expect(screen.findByTestId(says)).toBeNull();

    const reloaded = await render({ requests: {}, completedRequests: { [requestId]: { ...request, status: 'approved', completedAt: 200, answerConsentOutcome: outcome } } },
        { ...call, state: 'completed', completedAt: 200, permission: { id: requestId, status: 'approved' } });
    expect(reloaded.findByTestId(says)).toBeTruthy();
});
