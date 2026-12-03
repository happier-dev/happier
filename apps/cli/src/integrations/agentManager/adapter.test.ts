import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';

import { describe, expect, it } from 'vitest';

import { resolveTerminalHostLaunchFailure } from '@/integrations/terminalHost/errors';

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
