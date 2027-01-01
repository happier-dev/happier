import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema,
} from '@happier-dev/protocol/execution/runs/responseSchemas';

import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { joinSessionStart } from '../../src/testkit/joinSessionStart';
import { resolveTestDbProvider } from '../../src/testkit/process/serverLight';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor, waitForApi } from '../../src/testkit/timing';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'core' });
const nativeTurnWaitMs = 60_000;
const terminalFixtureOptions = {
  daemonAuthentication: 'existing-terminal',
  serverEnv: {
    HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
    HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
  },
} as const;

it('starts two direct helpers from the lead in one worktree and reopens their exact address', { timeout: 480_000 }, async () => {
  const testDir = run.testDir('work-loop-shared-files');
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  try {
    const account = await home.createAccount('aaw-presets-shared-files');
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: false, scenario: 'delegate-json',
    });
    const machine = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: native.executablePath } });
    const source = machine.workspaceDir;
    await initGitRepo({ repoDir: source });
    await writeFile(join(source, '.gitignore'), 'setup.local\n');
    await writeFile(join(source, '.worktreeinclude'), 'setup.local\n');
    await writeFile(join(source, 'setup.local'), 'Prepared for the helpers.\n');
    await writeFile(join(source, 'README.md'), 'Lead checkout.\n');
    execGit(source, ['add', '.']);
    execGit(source, ['commit', '-m', 'Prepare lead workspace']);
    const { sessionId } = await home.assertKnownGoodSessionControl(account, machine, { permissionMode: 'default' });
    const cli = await account.actionsFromEnrolledCli(machine);
    const context = { defaultSessionId: sessionId };
    const requestId = randomUUID();
    const message = `SESSION_MCP_ACTION_JSON:${JSON.stringify({ requestId, actionId: 'subagents.delegate.start', input: {
      backendTargetKeys: ['agent:claude', 'agent:claude'],
      instructions: 'Return a Delegate report.', permissionMode: 'read_only',
      retentionPolicy: 'resumable',
      workspaceChoice: { kind: 'shared_new_worktree', displayName: 'shared-helper-files' },
    } })}`;
    expect(await cli.execute('session.message.send', { sessionId, reply: 'none', message }, context))
      .toMatchObject({ ok: true, result: { status: 'accepted' } });
    let receipt: unknown;
    await waitFor(async () => {
      const row = (await readFakeClaudeLogEvents(native.logPath)).find(event =>
        event.type === 'session_mcp_action_result' && event.requestId === requestId);
      receipt = row?.result;
      return row !== undefined;
    }, { context: 'the lead receives both helper receipts', timeoutMs: nativeTurnWaitMs });
    const admitted = ActionExecuteResultSchema.parse(receipt);
    expect(admitted, JSON.stringify(receipt)).toMatchObject({ ok: true, result: { results: [
      { ok: true }, { ok: true },
    ] } });
    if (!admitted.ok) throw new Error(admitted.errorCode);
    const starts = z.object({ results: z.array(z.object({ result: ExecutionRunStartResponseSchema })).length(2) })
      .parse(admitted.result).results.map(({ result }) => result);
    const [first, second] = starts;
    const workspace = first?.workspace;
    if (!workspace || !first || !second) throw new Error('Missing helper checkout address');
    expect(second.workspace).toEqual(workspace);
    expect(second.runId).not.toBe(first.runId);
    expect(workspace).toMatchObject(machine.target);
    expect(workspace.rootPath).not.toBe(source);
    expect(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: source, encoding: 'utf8' }).match(/^worktree /gm)).toHaveLength(2);
    expect(await readFile(join(workspace.rootPath, 'setup.local'), 'utf8')).toBe('Prepared for the helpers.\n');
    expect((await account.readSessionMetadata(sessionId)).path).toBe(source);
    for (const { runId } of starts) {
      const waited = await cli.execute('execution.run.wait', {
        sessionId, runId, condition: 'terminal', timeoutSeconds: nativeTurnWaitMs / 1000,
      }, context);
      if (!waited.ok) throw new Error(`Delegate Wait refused (${waited.errorCode})`);
      expect(ExecutionRunWaitResultSchema.parse(waited.result)).toMatchObject({
        ok: true, status: 'succeeded', result: { run: { runId, status: 'succeeded' } },
      });
    }
    await account.withPersonActionClient(async execute => {
      for (const { runId } of starts) {
        const observed = await execute('execution.run.get', { sessionId, runId }, context);
        if (!observed.ok) throw new Error(observed.errorCode);
        expect(ExecutionRunGetResponseSchema.parse(observed.result).run).toMatchObject({ runId, workspace });
      }
    });
  } finally { await home.stop(); }
});

it('reuses a Crew row worktree for later starts and reopened helper turns', { timeout: 480_000 }, async () => {
  const testDir = run.testDir('work-loop-crew-shared-files');
  const dbProvider = resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }) === 'postgres' ? 'postgres' : 'sqlite';
  const home = await startTeamSetupFFixture({
    testDir, dbProvider, ...terminalFixtureOptions,
  });
  try {
    const [account, otherPerson] = await Promise.all(['crew-files', 'other-files'].map(name =>
      home.createAccount(name, { encryptionMode: 'plain' })));
    await home.claimHomeOwner(account);
    const native = await createIsolatedFakeClaudeControlShim({
      testDir, captureEnvironmentKeys: [], logFullStdin: true, scenario: 'delegate-json',
    });
    const options = { env: { HAPPIER_CLAUDE_PATH: native.executablePath } };
    const machine = await home.enrollDaemon(account, { ...options, preserveRuntimeOnRestart: true });
    const prepareRepo = async (repoDir: string) => {
      await initGitRepo({ repoDir });
      await writeFile(join(repoDir, 'README.md'), 'Crew worktree source.\n');
      execGit(repoDir, ['add', 'README.md']);
      execGit(repoDir, ['commit', '-m', 'Prepare Crew checkout']);
    };
    await prepareRepo(machine.workspaceDir);
    const cli = await account.actionsFromEnrolledCli(machine);
    const crewRow = (rowId: string) => ({
      rowId, as: 'subagent', label: rowId, job: `Do the ${rowId} work`,
      instructions: `Follow the ${rowId} checklist.`,
    });
    const builder = crewRow('builder');
    const reviewer = crewRow('reviewer');
    const verifier = crewRow('verifier');
    const created = await cli.executeReviewed('crews.create' as ActionId, { crew: {
      name: 'Shared files Crew',
      lead: { rowId: 'lead', as: 'session', roleId: 'orchestrator', label: 'Lead', job: 'Coordinate the shared files' },
      members: [builder, reviewer, verifier],
    } }, {}, cli.execute);
    if (!created.ok) throw new Error(created.errorCode);
    const { crewId } = z.object({ crewId: z.string() }).parse(created.result);
    const spawnSession = async (execute: typeof cli.execute, computer: typeof machine, selection: { crewId?: string } = {}) => {
      const birth = await execute('session.spawn_new', {
        ...selection, executionTarget: computer.target, directory: { kind: 'path', path: computer.workspaceDir },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      permissionMode: 'yolo', terminal: { mode: 'plain' },
      });
      const joined = await joinSessionStart({ executeAsPerson: execute }, computer.target.serverId, birth);
      if (!joined.ok) throw new Error(joined.errorCode);
      return z.object({ sessionId: z.string() }).parse(joined.result).sessionId;
    };
    const sessionId = await spawnSession(cli.execute, machine, { crewId });

    const invoke = async (author: typeof account, targetSessionId: string, input: unknown) => {
      const readSession = () => fetchSessionV2(home.server.baseUrl, author.auth.token, targetSessionId);
      const previous = await readSession();
      const result = await home.executeSessionMcpAction(author, { sessionId: targetSessionId, logPath: native.logPath },
        'subagents.delegate.start', input);
      await waitForApi(async () => {
        const current = await readSession();
        return current.latestTurnId !== previous.latestTurnId && current.latestTurnStatus === 'completed';
      }, { context: 'the lead completes its Delegate Action turn', timeoutMs: nativeTurnWaitMs });
      return result;
    };
    const delegate = (author: typeof account, targetSessionId: string, input: object) =>
      invoke(author, targetSessionId, { retentionPolicy: 'resumable', notifyParentOnCompletion: false, ...input });
    const newTree = (displayName: string) => ({ kind: 'shared_new_worktree', displayName });
    const reuse = (producerRunId: string) => ({ kind: 'reuse_shared_worktree', producerRunId });
    const readStarts = (result: Awaited<ReturnType<typeof delegate>>) => {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
      if (!result.ok) throw new Error(result.errorCode);
      expect(result.result, JSON.stringify(result.result)).toMatchObject({
        results: expect.arrayContaining([expect.objectContaining({ ok: true })]),
      });
      return z.object({ results: z.array(z.object({ ok: z.literal(true), result: ExecutionRunStartResponseSchema })) })
        .parse(result.result).results.map(item => item.result);
    };
    const readTurn = async (message: string) => {
      let invocationId: unknown;
      await waitFor(async () => {
        const events = await readFakeClaudeLogEvents(native.logPath);
        const turn = events.find(event => event.type === 'sdk_stdin' && typeof event.userText === 'string'
          && event.userText.includes(message) && !event.userText.includes('SESSION_MCP_ACTION_JSON:'));
        invocationId = turn?.invocationId;
        return typeof invocationId === 'string';
      }, { context: 'the native helper receives its turn', timeoutMs: nativeTurnWaitMs });
      const events = await readFakeClaudeLogEvents(native.logPath);
      return {
        input: events.find(event => event.type === 'sdk_stdin' && event.invocationId === invocationId
          && typeof event.userText === 'string' && event.userText.includes(message)),
        process: events.find(event => event.type === 'invocation' && event.invocationId === invocationId),
      };
    };
    const waitForRun = async (runId: string) => {
      const result = await cli.execute('execution.run.wait', {
        sessionId, runId, condition: 'terminal', timeoutSeconds: nativeTurnWaitMs / 1000,
      });
      if (!result.ok) throw new Error(result.errorCode);
      expect(ExecutionRunWaitResultSchema.parse(result.result)).toMatchObject({ ok: true, status: 'succeeded' });
    };
    const startRow = async (row: ReturnType<typeof crewRow>, workspaceChoice: object) => {
      const instructions = `Inspect files for ${row.rowId} ${randomUUID()}.`;
      const starts = readStarts(await delegate(account, sessionId, { crewRowId: row.rowId, instructions, workspaceChoice }));
      expect(starts).toHaveLength(1);
      const started = starts[0]!;
      const turn = await readTurn(instructions);
      expect(turn.input).toMatchObject({ userText: expect.stringContaining(row.instructions) });
      if (!started.workspace) throw new Error('Crew row did not start in a worktree');
      expect(turn.process).toMatchObject({ cwd: started.workspace.rootPath });
      const observed = await cli.execute('execution.run.get', { sessionId, runId: started.runId });
      if (!observed.ok) throw new Error(observed.errorCode);
      expect(ExecutionRunGetResponseSchema.parse(observed.result).run).toMatchObject({
        launchOrigin: { kind: 'session', sessionId, crewRowId: row.rowId }, workspace: started.workspace,
      });
      await waitForRun(started.runId);
      return { started, turn };
    };

    const { started: producer } = await startRow(builder, newTree('shared-crew-files'));
    const workspace = producer.workspace;
    if (!workspace) throw new Error('The first Crew row did not produce a worktree');
    expect(workspace).toMatchObject(machine.target);
    expect(workspace.rootPath).not.toBe(machine.workspaceDir);
    const { started: second, turn: secondTurn } = await startRow(reviewer, reuse(producer.runId));
    const { started: third } = await startRow(verifier, reuse(producer.runId));
    expect(new Set([producer.runId, second.runId, third.runId]).size).toBe(3);
    expect(second.workspace).toEqual(workspace);
    expect(third.workspace).toEqual(workspace);

    const address = { sessionId, runId: second.runId };
    await waitFor(async () => {
      const current = await cli.execute('execution.run.get', address);
      if (!current.ok) throw new Error(current.errorCode);
      const { run } = ExecutionRunGetResponseSchema.parse(current.result);
      if (run.lifecycle?.state === 'recovering') return false;
      expect({
        runClass: run.runClass, retentionPolicy: run.retentionPolicy,
        status: run.status, lifecycle: run.lifecycle?.state, resumeKind: run.resumeHandle?.kind,
      }).toMatchObject({
        runClass: 'bounded', retentionPolicy: 'resumable',
        status: 'succeeded', lifecycle: 'recoverable_with_input', resumeKind: 'provider_session.v1',
      });
      return true;
    }, { context: 'the reviewer releases its provider and can take another message', timeoutMs: nativeTurnWaitMs, failFast: true });
    const followup = `Continue the review ${randomUUID()}.`;
    const localInputId = randomUUID();
    const sent = await cli.execute('session.message.send', {
      sessionId, recipient: { kind: 'execution_run', runId: second.runId },
      message: followup, localId: localInputId, reply: 'wait', timeoutSeconds: nativeTurnWaitMs / 1000,
      requestedAction: { v: 2, kind: 'recover_execution_run' },
    });
    if (!sent.ok) throw new Error(`The reviewer could not take the next message: ${JSON.stringify(sent)}`);
    expect(SessionMessageSendResultV1Schema.parse(sent.result)).toMatchObject({
      status: 'replied', localId: localInputId, outcome: { kind: 'answer' },
    });
    const reopened = await readTurn(followup);
    expect(reopened.process).toMatchObject({ cwd: workspace.rootPath });
    expect(reopened.process?.invocationId).not.toBe(secondTurn.process?.invocationId);
    const observed = await cli.execute('execution.run.get', { sessionId, runId: second.runId, waitForInputId: localInputId });
    if (!observed.ok) throw new Error(observed.errorCode);
    expect(ExecutionRunGetResponseSchema.parse(observed.result).run).toMatchObject({
      launchOrigin: { crewRowId: reviewer.rowId }, workspace,
      inputTurns: { last: { state: 'completed', inputIds: [localInputId] } },
    });

    const daemonPid = machine.daemon.state.pid;
    await machine.restart('graceful');
    expect(machine.daemon.state.pid).not.toBe(daemonPid);
    const retained = await cli.execute('execution.run.get', { sessionId, runId: producer.runId });
    expect(retained, JSON.stringify(retained)).toMatchObject({ ok: true, result: { run: { workspace } } });
    const restarted = (await startRow(reviewer, reuse(producer.runId))).started;
    expect(restarted.runId).not.toBe(second.runId);
    expect(restarted.workspace).toEqual(workspace);

    const targets = ['agent:claude', 'agent:claude'];
    const direct = (author: typeof account, id: string, workspaceChoice?: object) =>
      delegate(author, id, { backendTargetKeys: targets.slice(0, 1),
        instructions: 'Inspect the files.', ...(workspaceChoice ? { workspaceChoice } : {}) });
    const multi = readStarts(await delegate(account, sessionId, {
      backendTargetKeys: targets, instructions: 'Inspect the same files together.', workspaceChoice: reuse(producer.runId),
    }));
    expect(multi.map(run => run.workspace)).toEqual([workspace, workspace]);
    expect(multi[0]?.runId).not.toBe(multi[1]?.runId);
    for (const { runId } of multi) await waitForRun(runId);
    expect(execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: machine.workspaceDir, encoding: 'utf8',
    }).match(/^worktree /gm)).toHaveLength(2);

    const [ordinary] = readStarts(await direct(account, sessionId));
    expect(ordinary?.workspace).toBeUndefined();
    await waitForRun(ordinary!.runId);
    const otherSession = await spawnSession(cli.execute, machine);
    const [otherSessionProducer] = readStarts(await direct(account, otherSession, newTree('other-session')));
    expect(otherSessionProducer?.workspace).toBeDefined();
    const otherMachine = await home.enrollDaemon(otherPerson, options);
    await prepareRepo(otherMachine.workspaceDir);
    const otherPersonsSession = await spawnSession((await otherPerson.actionsFromEnrolledCli(otherMachine)).execute, otherMachine);
    const [otherPersonProducer] = readStarts(await direct(otherPerson, otherPersonsSession, newTree('other-person')));
    expect(otherPersonProducer?.workspace).toBeDefined();
    for (const refused of [ordinary!, otherSessionProducer!, otherPersonProducer!]) {
      const result = await delegate(account, sessionId, {
        crewRowId: reviewer.rowId, instructions: 'This helper must not start.', workspaceChoice: reuse(refused.runId),
      });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { results: [
        { ok: false, errorCode: 'target_unavailable', details: { executionRunStart: { runCreation: 'noRunCreated' } } },
      ] } });
    }
  } finally { await home.stop(); }
});
