import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { connectUiPersonActionClient, mountUiInboxJourney } from '@happier-tests/ui-action-client';

import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, NotificationsNotifyMeResultV1Schema } from '@happier-dev/protocol/account/notifications/notifyMeV1';
import { ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { FollowListActionOutputV1Schema } from '@happier-dev/protocol/sessions/follow/actions';
import { SetOtherAccountFollowResponseV1Schema } from '@happier-dev/protocol/sessions/follow/api';
import { SESSION_FOLLOW_PERSONAL_PROGRESS_ROUTE_V1, SessionFollowPersonalProgressResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowRuleV1';
import { SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourcesApi';
import { SessionFollowRunOccurrenceRoutesResponseV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowTransportV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { startActivityWebhookCaptureServer } from '../../src/testkit/activityWebhookCapture';
import { saveActivityWebhook } from '../../src/testkit/activityWebhookSettings';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor, waitForApi } from '../../src/testkit/timing';

const runWaitMs = 60_000;
const nativeQuestion = z.object({
  questions: z.tuple([z.object({
    id: z.string(),
    options: z.array(z.object({ id: z.string(), label: z.string() })),
  })]),
});

it('answers a worker from Run Follow, reopens its other question and delivers its return to the lead', async () => {
  const testDir = createRunDirs({ runLabel: 'core' }).testDir('work-loop-questions-and-attention');
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let attention: Awaited<ReturnType<typeof startActivityWebhookCaptureServer>> | undefined;
  let failure: unknown;
  try {
    const home = await startProjectDaemonFixture({
      testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl },
    });
    fixture = home;
    const account = await home.createAccount('work-loop-questions');
    const root = repoRootDir();
    const releaseQuestions = join(testDir, 'release-questions');
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: true, scenario: 'work-loop-question',
      runtimeContinuityReleaseFile: releaseQuestions });
    const machine = await home.enrollDaemon(account, {
      env: { HAPPIER_CLAUDE_PATH: native.executablePath },
      cliLaunchSpec: { command: process.execPath, cwd: root,
        args: ['--import', join(root, 'packages/cli-common/registerSourceRuntime.mjs'), join(root, 'apps/cli/src/index.ts')] },
    });
    const { sessionId } = await home.assertKnownGoodSessionControl(account, machine);
    const call = (id: ActionId, input: unknown) => account.execute(id, input, { defaultSessionId: sessionId });
    const execute = async (id: ActionId, input: unknown) => {
      const result = await call(id, input);
      if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
      return result.result;
    };

    const control = 'Work Loop control: answer a normal turn.';
    SessionMessageSendResultV1Schema.parse(await execute('session.message.send', { sessionId, message: control }));
    await waitForFakeClaudeUserText(native.logPath, text => text.includes(control));
    const leadInvocationId = (await readFakeClaudeLogEvents(native.logPath)).find(event =>
      event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(control))?.invocationId;
    if (typeof leadInvocationId !== 'string') throw new Error('The control turn did not identify its lead Claude process');
    await waitFor(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId))?.latestTurnStatus === 'completed',
      { context: 'the control turn commits through the enrolled daemon' });
    await execute('session.permission_mode.set', { sessionId, permissionMode: 'default', applyTiming: 'immediate' });

    const webhook = await startActivityWebhookCaptureServer();
    attention = webhook;
    await saveActivityWebhook(account, webhook.url, true);

    const delegateAction = 'subagents.delegate.start';
    const delegateRequestId = randomUUID();
    const message = 'SESSION_MCP_ACTION_JSON:' + JSON.stringify({
      requestId: delegateRequestId,
      actionId: delegateAction,
      input: {
        backendTargetKeys: ['agent:claude'],
        instructions: 'Work Loop delegate: Ask two questions. Re-ask after the two replies.',
        permissionMode: 'default',
        notifyParentOnCompletion: true,
      },
    });
    SessionMessageSendResultV1Schema.parse(await execute('session.message.send', { sessionId, message }));
    const nativeEvents = () => readFakeClaudeLogEvents(native.logPath);
    const delegateResult = async () => (await nativeEvents()).find(event =>
      event.type === 'session_mcp_action_result' && event.requestId === delegateRequestId);
    await waitFor(async () => Boolean(await delegateResult()), {
      context: 'the lead gets its real Delegate Action result', timeoutMs: runWaitMs,
    });
    const admitted = ActionExecuteResultSchema.parse((await delegateResult())?.result);
    const prepared = prepareActionCompletionV1(getActionSpec(delegateAction).completion, admitted);
    if (prepared.kind !== 'awaiting') throw new Error(`Delegate returned ${JSON.stringify(admitted)}`);
    const delegatedRunId = prepared.state.awaitedRuns?.[0]?.runId;
    if (!delegatedRunId) throw new Error('The Delegate response did not contain its Run');

    const receiver = { kind: 'account' } as const;
    const source = { kind: 'execution_run', sessionId, runId: delegatedRunId } as const;
    const needsYou = [{ kind: 'first_needs_you' }];
    const armed = SetOtherAccountFollowResponseV1Schema.parse(await execute('follow.set', { receiver, source, once: needsYou }));
    expect(armed.follow.once).toEqual(needsYou);
    await writeFile(releaseQuestions, '');

    const run = async () => ExecutionRunGetResponseSchema.parse(await execute('execution.run.get', { sessionId, runId: delegatedRunId }));
    const nativeChoices = async () => (await nativeEvents()).filter(event => event.type === 'work_loop_delegate_choice');
    const readNotice = async () => {
      while (webhook.pendingPayloadCount() > 0) {
        const { payload } = await webhook.nextPayload();
        if (payload.topic === 'follow_update' && payload.follow.event.kind === 'needs_you'
          && 'source' in payload.navigation && payload.navigation.source.kind === 'execution_run'
          && 'sessionId' in payload.navigation.source && payload.navigation.source.runId === delegatedRunId
          && 'original' in payload.follow
          && 'permissionRequests' in payload.follow.original) {
          return { address: payload.navigation.source, witness: payload.follow.original.permissionRequests[0] };
        }
      }
      return null;
    };
    const observed: NonNullable<Awaited<ReturnType<typeof readNotice>>>[] = [];
    await waitFor(async () => {
      const notice = await readNotice();
      if (!notice) return false;
      observed.push(notice);
      return true;
    }, {
      context: 'the daemon delivers attention for the followed Run', timeoutMs: runWaitMs,
    });
    const [notice] = observed;
    if (!notice) throw new Error('The attention notice was not captured');
    const { address, witness } = notice;
    if (!witness) throw new Error('The notice did not identify a question occurrence');
    const first = await account.withPersonActionClient(async (personAction, _compose, openSession) => {
      const opened = await openSession(address.sessionId);
      try {
        await waitFor(async () => (await opened.questions()).length === 2, {
          context: 'the opened Session exposes both independent pending questions', timeoutMs: runWaitMs,
        });
        const questions = await opened.questions();
        const question = questions.find(row => row.id === witness.requestId && row.createdAt === witness.createdAt);
        const other = questions.find(row => row.id !== witness.requestId);
        if (!question || !other) throw new Error('The notice did not point to one of the opened questions');
        const { questions: [prompt] } = nativeQuestion.parse(question.arguments);
        const choice = prompt.options.find(option => option.label === 'Scenic');
        if (!choice) throw new Error('The opened question omitted its Scenic choice');
        const answerInput = {
          sessionId: address.sessionId, requestId: question.id, requestCreatedAt: witness.createdAt,
          ...(question.turnId ? { turnId: question.turnId } : {}),
          answers: [{ question: prompt.id, values: [choice.id] }],
        };
        expect(await personAction('session.user_action.answer', answerInput)).toMatchObject({ ok: true, result: { ok: true } });
        await waitFor(async () => (await nativeChoices()).length === 1, {
          context: 'the worker receives exactly the first choice while its other question waits', timeoutMs: runWaitMs,
        });
        expect(await nativeChoices()).toMatchObject([{ behavior: 'allow', answer: choice.label }]);
        await waitForApi(async () => (await run()).run.attention?.requestIds.length === 1, {
          context: 'the Run keeps attention on the remaining question', timeoutMs: runWaitMs,
        });
        expect((await run()).run.attention?.requestIds).toEqual([other.id]);
        return { address, otherId: other.id, otherCreatedAt: other.createdAt, answer: choice.label, answerInput };
      } finally {
        opened.close();
      }
    });

    await account.withPersonActionClient(async (personAction, _compose, openSession) => {
      const opened = await openSession(first.address.sessionId);
      try {
        await waitFor(async () => (await opened.questions()).some(question => question.id === first.otherId), {
          context: 'a fresh client sees the remaining question on reopening', timeoutMs: runWaitMs,
        });
        const pending = await opened.questions();
        expect(pending).toMatchObject([{ id: first.otherId, createdAt: first.otherCreatedAt }]);
        await waitFor(async () => await opened.settledQuestion({
          id: first.answerInput.requestId, createdAt: first.answerInput.requestCreatedAt,
        }) === first.answer, {
          context: 'the reopened transcript retains the first selected route', timeoutMs: runWaitMs,
        });
        const [sibling] = pending;
        if (!sibling) throw new Error('The remaining question disappeared');
        const { questions: [prompt] } = nativeQuestion.parse(sibling.arguments);
        const choice = prompt.options.find(option => option.label === 'Direct');
        if (!choice) throw new Error('The remaining question omitted its Direct choice');
        expect(await personAction('session.user_action.answer', {
          sessionId: first.address.sessionId, requestId: sibling.id,
          ...(typeof sibling.createdAt === 'number' ? { requestCreatedAt: sibling.createdAt } : {}),
          ...(sibling.turnId ? { turnId: sibling.turnId } : {}),
          answers: [{ question: prompt.id, values: [choice.id] }],
        })).toMatchObject({ ok: true, result: { ok: true } });
        await waitFor(async () => (await nativeChoices()).length === 2, {
          context: 'the reopened question delivers the second choice', timeoutMs: runWaitMs,
        });
        expect(await nativeChoices()).toMatchObject([
          { behavior: 'allow', answer: first.answer }, { behavior: 'allow', answer: choice.label },
        ]);
      } finally {
        opened.close();
      }
    });
    const readReplacement = async () => (await run()).run.attention?.requests
      ?.find(request => request.requestId === first.answerInput.requestId && request.createdAt > first.answerInput.requestCreatedAt);
    await waitForApi(async () => Boolean(await readReplacement()), {
      context: 'the worker re-asks with the same request ID and a new creation fact', timeoutMs: runWaitMs,
    });
    const replacement = await readReplacement();
    if (!replacement) throw new Error('The re-asked question lost its occurrence');
    await account.withPersonActionClient(async (personAction, _compose, openSession) => {
      expect(await personAction('session.user_action.answer', first.answerInput))
        .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
      expect(await readReplacement()).toEqual(replacement);
      const opened = await openSession(first.address.sessionId);
      try {
        const readQuestion = async () => (await opened.questions())
          .find(question => question.id === replacement.requestId && question.createdAt === replacement.createdAt);
        await waitFor(async () => Boolean(await readQuestion()), {
          context: 'the fresh client can answer the current occurrence after the stale reply', timeoutMs: runWaitMs,
        });
        const { questions: [prompt] } = nativeQuestion.parse((await readQuestion())?.arguments);
        const choice = prompt.options.find(option => option.label === 'Direct');
        if (!choice) throw new Error('The repeated question omitted its Direct choice');
        expect(await personAction('session.user_action.answer', {
          sessionId: first.address.sessionId, requestId: replacement.requestId, requestCreatedAt: replacement.createdAt,
          answers: [{ question: prompt.id, values: [choice.id] }],
        })).toMatchObject({ ok: true, result: { ok: true } });
        const repeatedChoices = async () => (await nativeEvents()).filter(event => event.type === 'work_loop_delegate_reasked_choice');
        await waitFor(async () => (await repeatedChoices()).length === 1, {
          context: 'only the current answer reaches the re-asked native question', timeoutMs: runWaitMs,
        });
        expect(await repeatedChoices()).toMatchObject([{ behavior: 'allow', answer: choice.label }]);
      } finally {
        opened.close();
      }
    });
    const terminal = await execute('execution.run.wait', {
      sessionId, runId: delegatedRunId, condition: 'terminal', timeoutSeconds: runWaitMs / 1000,
    });
    expect(terminal).toMatchObject({ status: 'succeeded' });
    await waitForFakeClaudeUserText(native.logPath, text => text.includes('WALK_WORKER_RETURN'), {
      invocationId: leadInvocationId, timeoutMs: runWaitMs,
    });

    const start = async (label: string) => ExecutionRunStartResponseSchema.parse(await execute('execution.run.start', {
      sessionId, intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'claude' },
      instructions: `Work Loop Run question: ${label}`, modelSelection: null, permissionMode: 'default',
      retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming',
    })).runId;
    const waitForQuestion = async (runId: string) => {
      const outcome = await call('execution.run.wait', { sessionId, runId, condition: 'needs_attention', timeoutSeconds: 30 });
      const observed = ExecutionRunGetResponseSchema.parse(await execute('execution.run.get', { sessionId, runId }));
      expect(outcome, `Run snapshot: ${JSON.stringify({ status: observed.run.status, permissionMode: observed.run.permissionMode, attention: observed.run.attention })}`).toMatchObject({
        ok: true, result: {
          status: 'running', disposition: 'needs_attention', result: { run: { attention: { kind: 'user_action_required' } } },
        },
      });
      expect(observed.run.attention?.requestIds).toHaveLength(1);
      return observed.run.attention!.requestIds[0]!;
    };
    const answerInput = (requestId: string) => ({
      sessionId, requestId, answers: [{ question: 'path', answer: 'choice-1' }],
    });
    const answer = (requestId: string) => account.executeAsPerson('session.user_action.answer', answerInput(requestId), {
      defaultSessionId: sessionId,
    });
    const nativeAnswers = async () => (await readFakeClaudeLogEvents(native.logPath))
      .filter(event => event.type === 'work_loop_question_answer' && event.accepted === true);

    const firstRunId = await start('first');
    const firstRequestId = await waitForQuestion(firstRunId);
    expect(await answer(firstRequestId)).toMatchObject({ ok: true, result: { ok: true } });
    await waitFor(async () => (await nativeAnswers()).length === 1, { context: 'first answer reaches Claude once' });

    const secondRunId = await start('replacement');
    const secondRequestId = await waitForQuestion(secondRunId);
    expect(secondRequestId).not.toBe(firstRequestId);
    expect(await answer(firstRequestId))
      .toMatchObject({ ok: false, errorCode: 'permission_request_not_found' });
    expect(await waitForQuestion(secondRunId)).toBe(secondRequestId);
    expect(await nativeAnswers()).toHaveLength(1);

    const follow = { receiver: { kind: 'account' }, source: { kind: 'execution_run', sessionId, runId: secondRunId } } as const;
    const once = [{ kind: 'run_settled' }];
    for (const _ of [1, 2]) {
      const armed = SetOtherAccountFollowResponseV1Schema.parse(await execute('follow.set', { ...follow, once }));
      expect(armed.follow.once).toEqual(once);
    }
    expect(await answer(secondRequestId)).toMatchObject({ ok: true, result: { ok: true } });
    await waitFor(async () => (await nativeAnswers()).length === 2, { context: 'second answer reaches Claude once' });
    await execute('execution.run.stop', { sessionId, runId: secondRunId });
    await execute('execution.run.wait', { sessionId, runId: secondRunId, condition: 'terminal', timeoutSeconds: 30 });
    const post = (path: string, body: unknown) => fetch(new URL(path, home.server.baseUrl), {
      method: 'POST', headers: { Authorization: `Bearer ${account.auth.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const observation = await post(SESSION_FOLLOW_SOURCES_HTTP_PATHS_V1.runOccurrenceRoutes, { v: 1, source: follow.source });
    expect(observation.status).toBe(200);
    const occurrence = SessionFollowRunOccurrenceRoutesResponseV1Schema.parse(await observation.json());
    if (!occurrence.ok) throw new Error(`Run Follow observation refused: ${occurrence.error}`);
    expect(occurrence.original.source).toEqual(follow.source);
    const firstDelivery = await post(SESSION_FOLLOW_PERSONAL_PROGRESS_ROUTE_V1, { original: occurrence.original });
    expect(firstDelivery.status).toBe(200);
    // The enrolled daemon may already have delivered the settled Run occurrence
    // before this explicit replay arrives; the subsequent POST must still dedupe.
    expect(SessionFollowPersonalProgressResponseV1Schema.parse(await firstDelivery.json()).accepted).toBe(true);
    const replayDelivery = await post(SESSION_FOLLOW_PERSONAL_PROGRESS_ROUTE_V1, { original: occurrence.original });
    expect(replayDelivery.status).toBe(200);
    expect(SessionFollowPersonalProgressResponseV1Schema.parse(await replayDelivery.json())).toEqual({
      accepted: true, alreadyRepresented: true,
    });
    const relations = FollowListActionOutputV1Schema.parse(await execute('follow.list', {
      receiver: follow.receiver, direction: 'following',
    }));
    expect(relations.follows).toContainEqual(expect.objectContaining({
      source: follow.source, once: null, onceDeliveries: [{ original: occurrence.original, event: occurrence.event }],
    }));

    const noticeTitle = 'Work Loop';
    const noticeMessage = 'An explicit send still uses the delivery Action.';
    const sent = await account.execute(NOTIFICATION_NOTIFY_ME_ACTION_ID, {
      title: noticeTitle, message: noticeMessage, channels: [BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID],
    }, { presentUserConfirmation: { actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID },
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } });
    if (!sent.ok) throw new Error(`The explicit notice failed with ${sent.errorCode}`);
    expect(NotificationsNotifyMeResultV1Schema.parse(sent.result)).toMatchObject({
      attemptedChannels: 1, deliveredChannels: 1,
      reached: [{ channelId: BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID }],
    });
    const noticeReceiver = await connectUiPersonActionClient({
      serverUrl: home.server.baseUrl,
      accountSecret: account.auth.accountSigningSeed,
    });
    let inbox: Awaited<ReturnType<typeof mountUiInboxJourney>> | undefined;
    try {
      inbox = await mountUiInboxJourney();
      const notices = () => inbox?.getCurrent()?.openAccountNotices
        .filter(entry => entry.header.title === noticeTitle) ?? [];
      await waitFor(() => notices().length > 0, { context: 'The Work Loop notice reopens in the private Inbox' });
      expect(notices().map(entry => entry.header.body)).toEqual([noticeMessage]);
    } finally { try { await inbox?.unmount(); } finally { await noticeReceiver.close(); } }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([fixture?.stop(), attention?.stop()]);
    try { await database.stop(); } catch (reason) { cleanup.push({ status: 'rejected', reason }); }
    const errors = cleanup.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
    if (errors.length) throw new AggregateError(failure ? [failure, ...errors] : errors, 'Questions journey cleanup failed');
  }
});
