import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod';

import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
  ExecutionRunGetResponseSchema, ExecutionRunStartResponseSchema, ExecutionRunWaitResultSchema,
} from '@happier-dev/protocol/execution/runs/responseSchemas';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const run = createRunDirs({ runLabel: 'core' });
const nativeTurnWaitMs = 60_000;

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
