// @happier-test-preparation host-native

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { createRunDirs } from '../../src/testkit/runDir';

/** `script` gives the command a real terminal, so the Agent's own screen opens first. */
describe.runIf(process.platform === 'linux')('text typed after the Agent\'s name in a terminal', () => {
  let fixture: ProjectDaemonFixture;
  let testDir: string;

  beforeAll(async () => {
    testDir = createRunDirs({ runLabel: 'core' }).testDir(`typed-start-${randomUUID()}`);
    fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction' });
  });
  afterAll(async () => { await fixture?.stop(); });

  it('reaches the Agent', async () => {
    const person = await fixture.createAccount('person');
    const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text' });
    const runnerSignIns = Object.fromEntries(Object.keys(process.env).filter(key => /^(?:ANTHROPIC|CLAUDE)/u.test(key)).map(key => [key, undefined]));
    const agentEnv = { ...runnerSignIns, HAPPIER_CLAUDE_PATH: agent.executablePath };
    const machine = await fixture.enrollDaemon(person, { env: agentEnv });
    const text = `typed ${randomUUID()}`;
    const cli = await resolveCliTestLaunchSpec({ testDir, env: machine.cliEnv }, { preferSourceEntrypoint: true });
    const quoted = [cli.command, ...cli.args, 'claude', text].map(part => `'${part.replaceAll('\'', '\'\\\'\'')}'`).join(' ');
    const terminal = spawn('script', ['-qec', quoted, join(testDir, 'terminal.log')],
      { cwd: machine.workspaceDir, env: { ...machine.cliEnv, TERM: 'xterm-256color' }, stdio: ['pipe', 'ignore', 'ignore'] });
    const ended = once(terminal, 'exit');
    try {
      await waitForFakeClaudeUserText(agent.logPath, received => received.includes(text));
    } finally {
      terminal.kill('SIGTERM');
      await ended;
    }
  });
});
