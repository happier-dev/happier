import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFailed } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { prepareActionCompletionV1 } from '@happier-dev/protocol/actions/actionCompletion';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ExecutionRunGetResponseSchema, ExecutionRunListResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { readSessionRoleIdV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { ReviewGetResponseV1Schema } from '@happier-dev/protocol/reviews/reviewListV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { readArtifactReturnedV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { DelegateOutputV1Schema } from '@happier-dev/protocol/messages/structured/delegateOutputV1';
import { SessionFollowActionOutputSchemasV1 } from '@happier-dev/protocol/sessions/follow/actions';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { startActivityWebhookCaptureServer } from '../../src/testkit/activityWebhookCapture';
import { saveActivityWebhook } from '../../src/testkit/activityWebhookSettings';
import { readFakeCodexAppServerRequestLog, writeFakeCodexAppServerScript } from '../../src/testkit/codexAppServerRemoteHarness';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { waitFor } from '../../src/testkit/timing';

const run = createRunDirs({ runLabel: 'core' });
const nativeTurnWaitMs = 60_000;
const journeyTimeoutMs = 480_000;

it('organises two helpers from ordinary Send and reopens their combined answer', { timeout: journeyTimeoutMs }, async () => {
  let checkpoint = 'start the disposable SQLite Home';
  onTestFailed(() => { console.info(`Ordinary Send checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-ordinary-send');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
  });
  try {
    const account = await home.createAccount('ordinary-send-lead');
    const releaseQuestions = join(testDir, 'release-offer-workers');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'organise-offer',
      runtimeContinuityReleaseFile: releaseQuestions,
    });
    const machine = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const { sessionId, metadata } = await home.assertKnownGoodSessionControl(account, machine, {
      surface: 'person', permissionMode: 'default',
    });
    expect(readSessionRoleIdV1(metadata)).toBeNull();
    const offerEvidence = 'Evidence returned from the attached Organise sale-page helper';
    await writeFile(join(machine.workspaceDir, 'offer-evidence.md'), offerEvidence);
    const context = { defaultSessionId: sessionId };
    const readLog = () => readFakeClaudeLogEvents(native.logPath);
    const transcript = (execute: Parameters<Parameters<typeof account.withPersonActionClient>[0]>[0]) =>
      async () => {
        const response = await execute('session.transcript.get', { sessionId, scope: 'main' }, context);
        if (!response.ok) throw new Error(`Reopening the conversation failed: ${response.errorCode}`);
        return SessionTranscriptGetSemanticSuccessSchema.parse(response.result).items;
      };
    for (const season of ['spring', 'autumn']) {
      const answer = await account.withPersonActionClient(async (execute, compose) => {
        const messages = transcript(execute);
        const act = async (id: ActionId, input: unknown) => {
          const response = await execute(id, input, context);
          if (!response.ok) throw new Error(`${id} failed: ${response.errorCode}`);
          return response.result;
        };
        const listRuns = async () => ExecutionRunListResponseSchema.parse(await act('execution.run.list', { sessionId })).runs;
        const send = async (message: string) => {
          expect(await compose(sessionId, message)).toMatchObject({ type: 'success' });
        };
        const waitForAnswer = async (text: string) => {
          await waitFor(async () => (await messages()).some(item => item.role === 'assistant' && item.text === text),
            { context: text, timeoutMs: nativeTurnWaitMs });
        };

        if (season === 'spring') {
          checkpoint = 'send a short request and verify it starts no work';
          const control = 'What is two plus two?';
          await send(control);
          await waitForAnswer('Four.');
          expect(await listRuns()).toEqual([]);
          const controlTurn = (await readLog()).find(event =>
            event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(control));
          expect(controlTurn?.invocationId).toEqual(expect.any(String));
          expect((await readLog()).filter(event =>
            event.invocationId === controlTurn?.invocationId && event.type === 'session_mcp_action_result')).toEqual([]);
        }

        checkpoint = `send the ${season} offer request`;
        const previousRunIds = new Set((await listRuns()).map(run => run.runId));
        const currentRuns = async () => (await listRuns()).filter(run => !previousRunIds.has(run.runId));
        const request = `Prepare the ${season} offer. Check the sale page and recommend pictures for the campaign.`;
        await send(request);
        const progress = `The ${season} sale page report is in. The pictures are still in progress.`;
        const combined = `Combined ${season} answer: sale page verified; pictures ready for existing customers.`;
        await waitForAnswer(progress);
        expect((await messages()).filter(item => item.role === 'assistant' && item.text === combined)).toEqual([]);
        const leadTurn = (await readLog()).find(event =>
          event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(request));
        expect(leadTurn?.invocationId).toEqual(expect.any(String));
        const leadEvents = async () => (await readLog()).filter(event => event.invocationId === leadTurn?.invocationId);
        const startResult = async (label: string) => {
          const action = async () => (await leadEvents()).find(event =>
            event.type === 'session_mcp_action_result' && event.requestId === label);
          await waitFor(async () => Boolean(await action()), { context: `${label} Action result`, timeoutMs: nativeTurnWaitMs });
          return ActionExecuteResultSchema.parse((await action())?.result);
        };

        if (season === 'autumn') {
          checkpoint = 'observe the refused start and retry only the pictures';
          await waitForAnswer('The autumn pictures could not start (target_unavailable). The sale page check continued.');
          expect(await currentRuns()).toMatchObject([{ status: 'succeeded' }]);
          expect(await startResult('autumn-pictures')).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
          await send('Retry only the autumn pictures.');
        }

        checkpoint = `verify both ${season} helpers were admitted to the Session`;
        const pictures = await startResult(season === 'autumn' ? 'autumn-pictures-retry' : 'spring-pictures');
        if (!pictures.ok) throw new Error(`The ${season} pictures helper was refused: ${JSON.stringify(pictures)}`);
        const { runId } = ExecutionRunStartResponseSchema.parse(pictures.result);
        const attached = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', { sessionId, runId }));
        expect(attached.run.status).toBe('running');
        expect(await currentRuns()).toHaveLength(2);
        await writeFile(`${releaseQuestions}.${season}`, '');

        checkpoint = `observe both ${season} reports and the combined answer`;
        await waitForAnswer(combined);
        expect(await currentRuns()).toMatchObject([{ status: 'succeeded' }, { status: 'succeeded' }]);
        const incoming = (await leadEvents()).filter(event => event.type === 'sdk_stdin');
        for (const report of [`${season.toUpperCase()}_SALE_PAGE_REPORT`, `${season.toUpperCase()}_PICTURES_REPORT`]) {
          expect(incoming.filter(event => typeof event.userText === 'string' && event.userText.includes(report))).toHaveLength(1);
        }
        const finalMessages = (await messages()).filter(item => item.role === 'assistant' && item.text === combined);
        const [answer] = finalMessages;
        if (!answer || finalMessages.length !== 1) throw new Error(`Expected one combined ${season} answer`);
        expect((await leadEvents()).filter(event => event.type === 'session_mcp_action_result'
          && typeof event.requestId === 'string' && event.requestId.startsWith(`${season}-`))
          .map(event => event.requestId)).toEqual([
          `${season}-sale-page`, `${season}-pictures`, ...(season === 'autumn' ? ['autumn-pictures-retry'] : []),
        ]);
        const result = await startResult(`${season}-sale-page`);
        if (!result.ok) throw new Error(`The sale-page helper was refused: ${result.errorCode}`);
        const salePageRun = (await currentRuns()).find(candidate => candidate.runId !== runId);
        if (!salePageRun) throw new Error('Missing attached sale-page Run');
        const salePage = ExecutionRunGetResponseSchema.parse(await act('execution.run.get', {
          sessionId, runId: salePageRun.runId, includeStructured: true,
        }));
        const file = DelegateOutputV1Schema.parse(salePage.structuredMeta?.payload).workerReport?.deliverables?.[0];
        expect(file).toMatchObject({ kind: 'artifact', artifactId: expect.any(String),
          bodyVersion: expect.any(Number), sourcePath: 'offer-evidence.md' });
        if (file?.kind !== 'artifact' || file.bodyVersion === undefined) throw new Error('Missing returned Organise file');
        return { answer, address: { artifactId: file.artifactId, revision: { bodyVersion: file.bodyVersion } } };
      });
      const assertReopened = async () => account.withPersonActionClient(async execute => {
        const items = await transcript(execute)();
        expect(items.filter(item => item.role === 'assistant' && item.text === answer.answer.text)).toEqual([answer.answer]);
        expect(await execute('artifact.get', answer.address)).toMatchObject({ ok: true, result: { artifact: { body: offerEvidence } } });
      });
      checkpoint = `reopen the ${season} answer from a fresh signed-in client`;
      await assertReopened();
      if (season === 'spring') {
        checkpoint = 'restart the daemon and reopen the first answer before testing refusal';
        await machine.restart();
        await assertReopened();
      }
    }

  } finally {
    await home.stop();
  }
});

async function assertIdleLeadWake(agentId: 'claude' | 'codex', accountMode: 'plain' | 'encrypted' = 'encrypted') {
  let checkpoint = 'start the disposable Postgres Home';
  onTestFailed(() => { console.info(`Work Loop fixture checkpoint: ${checkpoint}`); });
  const testDir = run.testDir(`work-loop-delegate-and-report-${agentId}-${accountMode}`);
  const database = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  let fixture: Awaited<ReturnType<typeof startProjectDaemonFixture>> | undefined;
  let alerts: Awaited<ReturnType<typeof startActivityWebhookCaptureServer>> | undefined;
  let failure: unknown;
  try {
    const home = await startProjectDaemonFixture({
      testDir, dbProvider: 'postgres', personActionSurface: 'coreAction',
      serverEnv: { DATABASE_URL: database.homeDatabaseUrl, SERVER_ROLE: 'api',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        ...(accountMode === 'plain' ? { HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain' } : {}),
      },
    });
    fixture = home;
    const account = await home.createAccount('work-loop-lead', accountMode === 'plain' ? { encryptionMode: 'plain' } : {});
    const webhook = agentId === 'claude' ? await startActivityWebhookCaptureServer() : undefined;
    alerts = webhook;
    if (webhook) await saveActivityWebhook(account, webhook.url, false);
    const native = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'native'),
      captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-evidence-json' });
    const vendorLog = native.logPath;
    const codexLog = join(testDir, 'codex.jsonl');
    const codex = agentId === 'codex'
      ? await writeFakeCodexAppServerScript({ dir: testDir, requestLogPath: codexLog })
      : undefined;
    const readCodexTurns = async (text: string) => (await readFakeCodexAppServerRequestLog(codexLog))
      .filter(event => event.method === 'turn/start' && JSON.stringify(event.params?.input ?? []).includes(text));
    checkpoint = 'enroll the daemon and create the lead Session';
    const machine = await home.enrollDaemon(account, {
      env: { HAPPIER_CLAUDE_PATH: native.executablePath, ...(codex ? {
        HAPPIER_CODEX_PATH: codex, HAPPIER_CODEX_APP_SERVER_BIN: codex, HAPPIER_CODEX_BACKEND_MODE: 'appServer',
      } : {}) },
    });
    const cli = codex ? await account.actionsFromEnrolledCli(machine) : undefined;
    const createCodexLead = async () => {
      if (!cli) throw new Error('Missing enrolled CLI for the Codex lead');
      const spawn = await cli.execute('session.spawn_new', {
        executionTarget: machine.target, directory: { kind: 'path', path: machine.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        terminal: { mode: 'plain' }, connectedServices: { v: 2, bindingsByServiceId: {} },
      });
      if (!spawn.ok) throw new Error(`Codex Session spawn refused (${spawn.errorCode})`);
      const result = SessionSpawnNewActionResultV1Schema.parse(spawn.result);
      if (result.type !== 'success') throw new Error(`Codex Session spawn returned ${result.type}`);
      return result;
    };
    const { sessionId } = codex ? await createCodexLead() : await home.assertKnownGoodSessionControl(account, machine);
    const executeControl = async (id: ActionId, input: unknown) => {
      const response = await (cli?.execute ?? account.execute)(id, input, { defaultSessionId: sessionId });
      if (!response.ok) throw new Error(`${id} failed: ${response.errorCode}`);
      return response.result;
    };

    // Establish the Action → Postgres → daemon path before testing delegation.
    checkpoint = 'send and commit the ordinary control turn';
    const control = 'Work Loop control: respond to one ordinary turn.';
    const admission = SessionMessageSendResultV1Schema.parse(
      await executeControl('session.message.send', { sessionId, message: control, reply: 'none' }),
    );
    expect(admission).toMatchObject({ status: 'accepted' });
    let claudeInvocation: string | undefined;
    let codexThread: unknown;
    if (codex) {
      await waitFor(async () => (await readCodexTurns(control)).length === 1,
        { context: 'the Codex App Server starts the control turn', timeoutMs: nativeTurnWaitMs });
      codexThread = (await readCodexTurns(control))[0]?.params?.threadId;
      expect(typeof codexThread).toBe('string');
    } else {
      await waitForFakeClaudeUserText(vendorLog, text => text.includes(control), { timeoutMs: nativeTurnWaitMs });
      const event = (await readFakeClaudeLogEvents(vendorLog)).find(event =>
        event.type === 'sdk_stdin' && typeof event.userText === 'string' && event.userText.includes(control));
      if (typeof event?.invocationId !== 'string') throw new Error('The control turn did not identify its provider process');
      claudeInvocation = event.invocationId;
    }
    await waitFor(async () => (await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId))?.latestTurnStatus === 'completed',
      { context: 'ordinary Session turn is committed', timeoutMs: nativeTurnWaitMs });
    const controlTurnId = (await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId)).latestTurnId;
    checkpoint = 'observe the control Finished alert';
    if (webhook) expect((await webhook.nextPayload()).payload).toMatchObject({ topic: 'ready', navigation: { sessionId } });
    await executeControl('session.permission_mode.set', { sessionId, permissionMode: 'default', applyTiming: 'immediate' });

    const returnsFile = agentId === 'claude';
    const original = '# Returned Run edition';
    const workspacePath = join(machine.workspaceDir, 'return.md');
    if (returnsFile) await writeFile(workspacePath, original);
    let returnedFile: { artifactId: string; bodyVersion: number; runId: string } | undefined;

    checkpoint = 'connect the signed-in person Action client';
    await account.withPersonActionClient(async executePersonAction => {
      checkpoint = 'admit Delegate through the signed-in Action client';
      const instructions = 'Work Loop delegate: describe the file change and its check outcome.'
        + (returnsFile ? ' Return return.md.' : '');
      const actionId = 'subagents.delegate.start';
      const result = await executePersonAction(actionId, {
        sessionId, backendTargetKeys: ['agent:claude'], instructions, permissionMode: 'default', notifyParentOnCompletion: true,
        ...(agentId === 'codex' ? { childSelection: 'agentDefault' } : {}),
      }, { defaultSessionId: sessionId });
      const prepared = prepareActionCompletionV1(getActionSpec(actionId).completion, result);
      if (prepared.kind !== 'awaiting') {
        const code = 'errorCode' in prepared ? ` (${prepared.errorCode})` : '';
        throw new Error(`Delegate did not retain its Run: ${prepared.kind}${code}`);
      }
      expect(prepared.state.awaitedRuns).toHaveLength(1);
      const runId = prepared.state.awaitedRuns?.[0]?.runId;
      if (!runId) throw new Error('Missing admitted Run identity');
      checkpoint = 'observe the worker question before giving the answer';
      const readRun = async () => ExecutionRunGetResponseSchema.parse(
        await executeControl('execution.run.get', { sessionId, runId, includeStructured: true }),
      );
      await waitFor(async () => (await readRun()).run.attention?.kind === 'user_action_required',
        { context: 'the active delegate exposes its pending question', timeoutMs: nativeTurnWaitMs });
      const pending = (await readRun()).run;
      expect(pending.status).toBe('running');
      expect(pending.attention?.requestIds).toHaveLength(1);
      if (webhook) expect(webhook.pendingPayloadCount()).toBe(0);
      checkpoint = 'answer the question on the lead Session';
      const answer = {
        sessionId, requestId: pending.attention!.requestIds[0]!,
        answers: [{ question: 'path', answer: 'choice-1' }],
      };
      const answered = await executePersonAction('session.user_action.answer', answer, { defaultSessionId: sessionId });
      expect(answered).toMatchObject({ ok: true, result: { ok: true } });
      await waitFor(async () => (await readFakeClaudeLogEvents(vendorLog))
        .filter(event => event.type === 'work_loop_question_answer' && event.accepted === true).length === 1,
      { context: 'the answer reaches the worker once', timeoutMs: nativeTurnWaitMs });
      checkpoint = 'read the settled Delegate evidence';
      await waitFor(async () => {
        const response = await executePersonAction('execution.run.get', { sessionId, runId, includeStructured: true },
          { defaultSessionId: sessionId });
        if (!response.ok) throw new Error(`execution.run.get failed: ${response.errorCode}`);
        const observation = ExecutionRunGetResponseSchema.parse(response.result);
        if (observation.run.status === 'running') return false;
        expect(observation.run.status).toBe('succeeded');
        expect(observation.structuredMeta?.kind).toBe('delegate_output.v1');
        const report = DelegateOutputV1Schema.parse(observation.structuredMeta?.payload);
        expect(report.workerReport?.deliverables?.[0]).toMatchObject({
          kind: 'check_outcome', name: 'worker verification', outcome: 'passed',
        });
        if (returnsFile) {
          expect(report.workerReport?.deliverables).toHaveLength(2);
          const address = report.workerReport?.deliverables?.[1];
          expect(address, JSON.stringify(address)).toMatchObject({
            kind: 'artifact', artifactId: expect.any(String), bodyVersion: expect.any(Number), sourcePath: 'return.md',
          });
          if (address?.kind === 'artifact' && address.bodyVersion !== undefined) {
            returnedFile = { artifactId: address.artifactId, bodyVersion: address.bodyVersion, runId };
          }
        } else {
          expect(report.workerReport?.deliverables).toHaveLength(1);
        }
        return true;
      }, { context: 'the admitted delegate publishes its result', timeoutMs: nativeTurnWaitMs });
    });
    checkpoint = 'observe the lead wake and its committed turn';
    const summaryMarker = 'FAKE_DELEGATE_SUMMARY_';
    const readCodexLeadTurns = async (text: string) => (await readCodexTurns(text)).filter(event => event.params?.threadId === codexThread);
    if (codex) {
      await waitFor(async () => (await readCodexLeadTurns(summaryMarker)).length > 0,
        { context: 'the idle Codex thread starts a turn with the Delegate report', timeoutMs: nativeTurnWaitMs });
    } else {
      await waitForFakeClaudeUserText(vendorLog, text => text.includes(summaryMarker),
        { invocationId: claudeInvocation, timeoutMs: nativeTurnWaitMs });
    }
    await waitFor(async () => {
      const lead = await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId);
      return lead.latestTurnId !== controlTurnId && lead.latestTurnStatus === 'completed';
    }, { context: 'lead completes the worker report turn', timeoutMs: nativeTurnWaitMs });
    const wakes = codex ? await readCodexLeadTurns(summaryMarker) : (await readFakeClaudeLogEvents(vendorLog))
      .filter(event => event.type === 'sdk_stdin' && event.invocationId === claudeInvocation
        && typeof event.userText === 'string' && event.userText.includes(summaryMarker));
    expect(wakes).toHaveLength(1);
    if (returnedFile) expect(JSON.stringify(wakes[0])).toContain(returnedFile.artifactId);
    checkpoint = 'observe Finished delivery after the lead handles the result';
    if (webhook) expect((await webhook.nextPayload()).payload).toMatchObject({ topic: 'ready', navigation: { sessionId } });
    if (returnsFile) {
      checkpoint = 'open the returned edition with the source changed and its computer off';
      if (!returnedFile) throw new Error('The Delegate report did not retain its file');
      const { artifactId, bodyVersion, runId } = returnedFile;
      await writeFile(workspacePath, '# Later working copy');
      await machine.daemon.stop();
      await account.withPersonActionClient(async execute => {
        const response = await execute('artifact.get', { artifactId, revision: { bodyVersion } });
        expect(response, JSON.stringify(response)).toMatchObject({ ok: true });
        const reopened = ArtifactActionOutputSchemasV1['artifact.get'].parse(response.ok ? response.result : undefined);
        expect(reopened.artifact?.revision.bodyVersion).toBe(bodyVersion);
        expect(reopened.artifact?.body).toBe(original);

        const listed = await execute('artifact.list', {});
        expect(listed, JSON.stringify(listed)).toMatchObject({ ok: true });
        const inventory = ArtifactActionOutputSchemasV1['artifact.list'].parse(listed.ok ? listed.result : undefined);
        expect(inventory.nextCursor).toBeUndefined();
        const outputs = inventory.items.filter(item => {
          const by = readArtifactReturnedV1(item.header)?.by;
          return by?.kind === 'execution_run' && by.id === runId;
        });
        expect(outputs.map(item => item.artifactId)).toEqual([artifactId]);
      });
    }
    if (codex) {
      if (!cli) throw new Error('Missing enrolled CLI for the Codex lead');
      checkpoint = 'follow a second Session from the idle Codex lead';
      const { sessionId: sourceSessionId } = await home.assertKnownGoodSessionControl(account, machine);
      const follow = await cli.executeReviewed('follow.set', {
        receiver: { kind: 'session', sessionId },
        source: { kind: 'session', sessionId: sourceSessionId },
        policy: { preset: 'custom', events: { person_wrote: { delivery: 'interrupt' } } },
      }, { defaultSessionId: sessionId });
      if (!follow.ok) throw new Error(`Follow setup failed (${follow.errorCode}): ${follow.error ?? ''}`);
      SessionFollowActionOutputSchemasV1['follow.set'].parse(follow.result);
      checkpoint = 'send the Follow event and observe the Codex wake';
      const readFollowTurns = async () => (await readCodexLeadTurns('<session_follow>'))
        .filter(event => JSON.stringify(event.params?.input ?? []).includes(`source ${sourceSessionId}`));
      const priorFollowTurns = (await readFollowTurns()).length;
      const beforeFollow = await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId);
      expect(beforeFollow.latestTurnStatus).toBe('completed');
      const followText = 'Wake evidence from a person writing to the followed Session.';
      const sourceAdmission = SessionMessageSendResultV1Schema.parse(await executeControl('session.message.send', {
        sessionId: sourceSessionId, message: followText, reply: 'none',
      }));
      expect(sourceAdmission.status).toBe('accepted');
      await waitFor(async () => {
        const lead = await fetchSessionV2(home.server.baseUrl, account.auth.token, sessionId);
        return lead.latestTurnId !== beforeFollow.latestTurnId && lead.latestTurnStatus === 'completed';
      }, { context: 'the idle Codex lead commits the Follow turn', timeoutMs: nativeTurnWaitMs });
      expect(await readFollowTurns()).toHaveLength(priorFollowTurns + 1);
    }
  } catch (error) {
    failure = error;
    throw error;
  } finally {
    const errors: unknown[] = [];
    if (fixture) {
      try { await fixture.stop(); } catch (error) { errors.push(error); }
    }
    try { await alerts?.stop(); } catch (error) { errors.push(error); }
    try { await database.stop(); } catch (error) { errors.push(error); }
    if (errors.length > 0) {
      throw new AggregateError(failure ? [failure, ...errors] : errors, 'Work Loop journey cleanup failed');
    }
  }
}

it.each(['plain', 'encrypted'] as const)('wakes an idle claude lead once and reopens its %s Delegate file', { timeout: journeyTimeoutMs },
  mode => assertIdleLeadWake('claude', mode));

it('wakes an idle codex lead once with its settled Delegate Run report', { timeout: journeyTimeoutMs },
  () => assertIdleLeadWake('codex'));

it('returns the exact parent reply after its Delegate Run settles', { timeout: journeyTimeoutMs }, async () => {
  let checkpoint = 'start the disposable SQLite Home';
  onTestFailed(() => { console.info(`Delegate reply fixture checkpoint: ${checkpoint}`); });
  const testDir = run.testDir('work-loop-delegate-parent-reply');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
  });
  try {
    checkpoint = 'enroll the daemon and start the parent Session';
    const account = await home.createAccount('delegate-parent-reply');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: false, scenario: 'delegate-json',
    });
    const machine = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const cli = await account.actionsFromEnrolledCli(machine);
    const { sessionId } = await home.assertKnownGoodSessionControl(account, machine, { permissionMode: 'default' });
    const context = { defaultSessionId: sessionId };

    checkpoint = 'admit Delegate from the Agent Session';
    const actionId = 'subagents.delegate.start';
    const requestId = randomUUID();
    const message = `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, actionId, input: {
      backendTargetKeys: ['agent:claude'], instructions: 'Return a Delegate report.', permissionMode: 'read_only',
    } })}`;
    const sentToAgent = await cli.execute('session.message.send', { sessionId, reply: 'none', message }, context);
    expect(sentToAgent).toMatchObject({ ok: true, result: { status: 'accepted' } });
    let mcpResult: unknown;
    await waitFor(async () => {
      const event = (await readFakeClaudeLogEvents(native.logPath)).find(row =>
        row.type === 'session_mcp_action_result' && row.requestId === requestId);
      mcpResult = event?.result;
      return event !== undefined;
    }, { context: 'the parent Agent receives the Delegate response', timeoutMs: nativeTurnWaitMs });
    const admitted = ActionExecuteResultSchema.parse(mcpResult);
    if (!admitted.ok) throw new Error(`Delegate refused (${admitted.errorCode})`);
    const prepared = prepareActionCompletionV1(getActionSpec(actionId).completion, admitted);
    if (prepared.kind !== 'awaiting') {
      const code = 'errorCode' in prepared ? ` (${prepared.errorCode})` : '';
      throw new Error(`Delegate completion returned ${prepared.kind}${code}`);
    }
    const runId = prepared.state.awaitedRuns?.[0]?.runId;
    if (!runId) throw new Error('Delegate did not retain its Run');
    checkpoint = 'wait for the actual Delegate Run to settle';
    const waited = await cli.execute('execution.run.wait', {
      sessionId, runId, condition: 'terminal', timeoutSeconds: nativeTurnWaitMs / 1000,
    }, context);
    if (!waited.ok) throw new Error(`Delegate Wait refused (${waited.errorCode})`);
    expect(ExecutionRunWaitResultSchema.parse(waited.result)).toMatchObject({
      ok: true, status: 'succeeded', result: { run: { runId, status: 'succeeded' } },
    });

    checkpoint = 'join the parent Send with the committed result';
    const localId = randomUUID();
    const reply = await cli.execute('session.message.send', {
      sessionId, localId, reply: 'wait', message: 'Acknowledge the completed Delegate report.',
      timeoutSeconds: nativeTurnWaitMs / 1000,
    }, context);
    const stored = await cli.execute('session.input.result.get', { sessionId, localId }, context);
    expect(stored).toMatchObject({ ok: true, result: { ok: true, sessionId, localId,
      result: { kind: 'final_text', text: expect.any(String), messageRef: { session: { sessionId } } },
    } });
    expect(reply, 'Send must deliver the committed parent answer').toMatchObject({
      ok: true, result: { status: 'replied', localId, outcome: { kind: 'answer' } },
    });
    if (!reply.ok) throw new Error('Missing parent reply');
    const sent = SessionMessageSendResultV1Schema.parse(reply.result);
    if (sent.status !== 'replied' || sent.outcome.kind !== 'answer' || !('text' in sent.outcome) || !('messageRef' in sent.outcome)) {
      throw new Error('Missing inline parent answer');
    }
    expect(stored).toMatchObject({ result: { result: {
      text: sent.outcome.text,
      messageRef: { kind: 'session', session: { sessionId }, messageId: sent.outcome.messageRef.messageId },
    } } });
  } finally {
    await home.stop();
  }
});
