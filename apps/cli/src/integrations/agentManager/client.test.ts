import { describe, expect, it } from 'vitest';

import { buildShellExecLine, createAgentManagerClient, isSupportedAgentManagerVersion } from './client';

function recordingExec(replies: readonly string[]) {
  const calls: (readonly string[])[] = [];
  let next = 0;
  const exec = async (file: string, args: readonly string[]) => {
    calls.push([file, ...args]);
    const reply = replies[next++];
    if (reply === undefined) throw new Error(`unexpected call: ${file} ${args.join(' ')}`);
    if (reply.startsWith('!')) throw new Error(reply.slice(1));
    return reply;
  };
  return { calls, exec };
}

describe('agent-manager client', () => {
  it('opens an un-nested terminal row and resolves its tmux window on the private server', async () => {
    const { calls, exec } = recordingExec([
      JSON.stringify({ id: '1a2b3c4d', name: 'happier: fix tests', running: true }),
      '/private/tmp/tmux-501/agentmgr\t@7\n',
    ]);
    const client = createAgentManagerClient({ binary: 'agent-manager', exec });

    const pane = await client.createTerminal({ name: 'happier: fix tests', directory: '/work' });

    expect(pane).toEqual({
      terminalId: '1a2b3c4d',
      sessionName: 'am_1a2b3c4d',
      windowId: '@7',
      socketPath: '/private/tmp/tmux-501/agentmgr',
    });
    expect(calls).toEqual([
      ['agent-manager', 'terminal', 'create', '--name', 'happier: fix tests', '--directory', '/work', '--nest=false', '--json'],
      ['tmux', '-u', '-L', 'agentmgr', 'display-message', '-p', '-t', '=am_1a2b3c4d:', '#{socket_path}\t#{window_id}'],
    ]);
  });

  it('closes the new row when its tmux window cannot be resolved', async () => {
    const { calls, exec } = recordingExec([JSON.stringify({ id: '1a2b3c4d' }), '!no server', '']);
    const client = createAgentManagerClient({ binary: 'agent-manager', exec });

    await expect(client.createTerminal({ name: 'x', directory: '/work' })).rejects.toThrow('no server');
    expect(calls.at(-1)).toEqual(['agent-manager', 'terminal', 'close', '1a2b3c4d']);
  });

  it('rejects a terminal id it would not trust in a tmux target', async () => {
    const { exec } = recordingExec([JSON.stringify({ id: 'x;rm' })]);
    const client = createAgentManagerClient({ binary: 'agent-manager', exec });

    await expect(client.createTerminal({ name: 'x', directory: '/work' })).rejects.toThrow('terminal id');
  });

  it('types commands and closes rows through the terminal commands', async () => {
    const { calls, exec } = recordingExec(['{}', '']);
    const client = createAgentManagerClient({ binary: 'am', exec });

    await client.runCommand('1a2b3c4d', ' exec x');
    await client.closeTerminal('1a2b3c4d');

    expect(calls).toEqual([
      ['am', 'terminal', 'send', '1a2b3c4d', '--command', ' exec x', '--json'],
      ['am', 'terminal', 'close', '1a2b3c4d'],
    ]);
  });
});

describe('buildShellExecLine', () => {
  it('quotes every word for POSIX shells and fish, and keeps the line out of shell history', () => {
    expect(buildShellExecLine(['/usr/bin/node', "/tmp/it's here/runner.cjs", 'a b'])).toBe(
      " exec '/usr/bin/node' '/tmp/it'\\''s here/runner.cjs' 'a b'",
    );
  });
});

describe('agent-manager minimum version', () => {
  it('accepts the release whose terminal commands were verified, and later ones', () => {
    expect(isSupportedAgentManagerVersion('agent-manager 0.50.0')).toBe(true);
    expect(isSupportedAgentManagerVersion('agent-manager 0.51.2\n')).toBe(true);
    expect(isSupportedAgentManagerVersion('agent-manager 1.0.0')).toBe(true);
    expect(isSupportedAgentManagerVersion('agent-manager 0.49.9')).toBe(false);
    expect(isSupportedAgentManagerVersion('agent-manager dev')).toBe(false);
  });
});
