import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { describe, expect, it } from 'vitest';

import { resolveTerminalHostLaunchFailure } from '@/integrations/terminalHost/errors';
import { prepareOwnedTerminalSpawn } from '@/terminal/runtime/terminalLaunchSpec';

import { createAgentManagerTerminalHostAdapter } from './adapter';
import { createAgentManagerClient, type AgentManagerClient } from './client';

const pane = {
  terminalId: '1a2b3c4d',
  sessionName: 'am_1a2b3c4d',
  windowId: '@7',
  socketPath: '/private/tmp/tmux-501/agentmgr',
};

/** agent-manager is an external program; this fake records what Happier asked it to do. */
function fakeClient(overrides: Partial<AgentManagerClient> = {}) {
  const commands: string[] = [];
  const closed: string[] = [];
  const created: Readonly<{ name: string; directory: string }>[] = [];
  const client: AgentManagerClient = {
    async createTerminal(opts) {
      created.push(opts);
      return pane;
    },
    async runCommand(_terminalId, command) {
      commands.push(command);
    },
    async closeTerminal(terminalId) {
      closed.push(terminalId);
    },
    ...overrides,
  };
  return { client, commands, closed, created };
}

const launch = {
  sessionName: 'happier-session',
  label: 'fix the tests',
  workingDirectory: tmpdir(),
  spawnArgv: ['/opt/happier/bin/happier', 'claude', '--resume', 'abc'],
  spawnEnv: { HAPPIER_TOKEN_FILE: '/run/token', PATH: '/usr/bin' },
  isolatedEnv: true,
};

function specPathFrom(command: string): string {
  const words = [...command.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? '');
  const specPath = words.at(-1);
  if (!specPath?.endsWith('launch.json')) throw new Error(`no launch spec in ${command}`);
  return specPath;
}

describe('agent-manager terminal host', () => {
  it('opens a named agent-manager terminal and execs the managed command there with its environment', async () => {
    const { client, commands, created } = fakeClient();
    const adapter = createAgentManagerTerminalHostAdapter({ client });

    const handle = await adapter.createOrAttachHost(launch);

    expect(created).toEqual([{ name: 'fix the tests', directory: tmpdir() }]);
    expect(handle).toMatchObject({
      kind: 'agent_manager',
      sessionName: 'am_1a2b3c4d',
      paneId: '@7',
      socketPath: '/private/tmp/tmux-501/agentmgr',
      terminalId: '1a2b3c4d',
    });
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatch(/^ exec '/);
    const spec = JSON.parse(await readFile(specPathFrom(commands[0] ?? ''), 'utf8'));
    expect(spec).toMatchObject({
      command: '/opt/happier/bin/happier',
      args: ['claude', '--resume', 'abc'],
      cwd: tmpdir(),
      env: launch.spawnEnv,
    });
  });

  it.skipIf(process.platform === 'win32')('submits the prepared native handoff once and preserves its environment', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-am-prepared-'));
    const output = join(directory, 'env.json');
    const prepared = await prepareOwnedTerminalSpawn({
      command: process.execPath,
      args: ['-e', `require('node:fs').writeFileSync(${JSON.stringify(output)}, JSON.stringify({ value: process.env.HAPPIER_TEST_VALUE, term: process.env.TERM }));`],
      cwd: directory,
      env: { HAPPIER_TEST_VALUE: 'from-handoff' },
      launchSpecEnvironment: { passthroughKeys: ['TERM'] },
      reportNativeSpawn: true,
      diagnostics: { sessionId: 'native', logsDir: directory, sessionExitDir: directory },
    });
    const { client, commands } = fakeClient();
    try {
      await createAgentManagerTerminalHostAdapter({ client }).createOrAttachHost({
        ...launch, workingDirectory: directory, spawnArgv: prepared.spawnArgv,
        spawnEnv: prepared.spawnEnv, preparedLaunch: prepared,
      });
      const line = commands[0] ?? '';
      // Execute the submitted command at the mocked external terminal boundary.
      await promisify(execFile)('/bin/sh', ['-c', line], { env: { TERM: 'happier-terminal-test' } });
      expect(specPathFrom(line)).toBe(prepared.launchSpecPath);
      expect(JSON.parse(await readFile(output, 'utf8'))).toEqual({ value: 'from-handoff', term: 'happier-terminal-test' });
      await expect(prepared.awaitNativeSpawnResult?.(Date.now())).resolves.toBe('spawned');
    } finally {
      await prepared.cleanupUnreadArtifacts();
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('closes the terminal and reports an unconfirmed launch when the command cannot be typed', async () => {
    const { client, closed } = fakeClient({
      async runCommand() {
        throw new Error('terminal 1a2b3c4d is not running');
      },
    });
    const adapter = createAgentManagerTerminalHostAdapter({ client });

    const failure = await adapter.createOrAttachHost(launch).catch((error: unknown) => error);

    expect(closed).toEqual(['1a2b3c4d']);
    expect(resolveTerminalHostLaunchFailure(failure)).toMatchObject({ launchDisposition: 'stopped', cleanupIncomplete: false });
  });

  it('reports a launch that never started when agent-manager cannot open the terminal', async () => {
    const { client, commands } = fakeClient({
      async createTerminal() {
        throw new Error('agent-manager: command not found');
      },
    });
    const adapter = createAgentManagerTerminalHostAdapter({ client });

    const failure = await adapter.createOrAttachHost(launch).catch((error: unknown) => error);

    expect(commands).toEqual([]);
    expect(resolveTerminalHostLaunchFailure(failure)).toMatchObject({ launchDisposition: 'not_started', cleanupIncomplete: false });
  });

  it('preserves incomplete cleanup when tmux discovery and row close both fail', async () => {
    const replies = ['{"id":"1a2b3c4d"}', new Error('tmux lookup failed'), new Error('row close failed')];
    const client = createAgentManagerClient({
      binary: 'agent-manager',
      async exec() {
        const reply = replies.shift();
        if (typeof reply === 'string') return reply;
        throw reply ?? new Error('unexpected command');
      },
    });
    const adapter = createAgentManagerTerminalHostAdapter({ client });
    const failure = await adapter.createOrAttachHost(launch).catch((error: unknown) => error);

    expect(resolveTerminalHostLaunchFailure(failure)).toMatchObject({
      launchDisposition: 'not_started', cleanupIncomplete: true,
    });
  });

  it('removes the agent-manager row on dispose', async () => {
    const { client, closed } = fakeClient();
    const adapter = createAgentManagerTerminalHostAdapter({ client });
    const handle = await adapter.createOrAttachHost(launch);

    await adapter.dispose(handle);

    expect(closed).toEqual(['1a2b3c4d']);
  });
});
