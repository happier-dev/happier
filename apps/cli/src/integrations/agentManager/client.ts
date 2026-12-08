import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { TerminalHostCreationError } from '@/integrations/terminalHost/errors';
import { buildPosixShellCommand } from '@/utils/posixShellCommand';
import { buildTmuxClientCommand } from '@/integrations/tmux/env';

const execFileAsync = promisify(execFile);

/** agent-manager runs every row on this private tmux server (`internal/tmux/tmux.go`, `defaultSocket`). */
const AGENT_MANAGER_TMUX_SOCKET = 'agentmgr';
/** Row ids are the first 8 hex digits of a UUID; anything else never reaches a tmux target. */
const TERMINAL_ID_PATTERN = /^[0-9a-f]{8}$/;

export type AgentManagerExec = (file: string, args: readonly string[]) => Promise<string>;

export type AgentManagerTerminalPane = Readonly<{
  terminalId: string;
  sessionName: string;
  windowId: string;
  socketPath: string;
}>;

export type AgentManagerClient = Readonly<{
  createTerminal(opts: Readonly<{ name: string; directory: string }>): Promise<AgentManagerTerminalPane>;
  runCommand(terminalId: string, command: string): Promise<void>;
  closeTerminal(terminalId: string): Promise<void>;
}>;

// shortcut: only the release whose `terminal create/send/close` contract was verified (0.50.0); lower it once older ones are checked.
export function isSupportedAgentManagerVersion(value: string): boolean {
  const parsed = /^agent-manager (\d+)\.(\d+)\.(\d+)$/.exec(value.trim());
  if (!parsed) return false;
  const major = Number(parsed[1]);
  const minor = Number(parsed[2]);
  return major > 0 || minor >= 50;
}

export const AGENT_MANAGER_INSTALLATION_REQUIRED = 'agent-manager 0.50.0 or newer is required.';

export async function resolveAgentManagerRuntimeBinary(params: Readonly<{ actionTimeoutMs: number }>): Promise<string | null> {
  if (process.platform === 'win32') return null;
  const binary = process.env.AGENT_MANAGER_BIN_PATH?.trim() || 'agent-manager';
  try {
    const { stdout } = await execFileAsync(binary, ['--version'], { timeout: params.actionTimeoutMs, windowsHide: true });
    return isSupportedAgentManagerVersion(stdout) ? binary : null;
  } catch {
    return null;
  }
}

/** One shell line that replaces the terminal's shell with argv, so the row ends when the process does. */
export function buildShellExecLine(argv: readonly string[]): string {
  // POSIX quoting; fish reads `'\''` the same way. The leading space keeps the line out of shell history.
  return ` exec ${buildPosixShellCommand(argv)}`;
}

function parseTerminalId(stdout: string): string {
  const id: unknown = (JSON.parse(stdout) as { id?: unknown }).id;
  if (typeof id !== 'string' || !TERMINAL_ID_PATTERN.test(id)) {
    throw new Error('agent-manager returned an unexpected terminal id');
  }
  return id;
}

export function createAgentManagerClient(params: Readonly<{
  binary: string | (() => Promise<string>);
  actionTimeoutMs?: number;
  exec?: AgentManagerExec;
}>): AgentManagerClient {
  const exec: AgentManagerExec = params.exec ?? (async (file, args) => (await execFileAsync(file, [...args], {
    timeout: params.actionTimeoutMs,
    windowsHide: true,
  })).stdout);

  const resolveBinary = async () => typeof params.binary === 'string' ? params.binary : await params.binary();

  async function closeTerminal(terminalId: string): Promise<void> {
    await exec(await resolveBinary(), ['terminal', 'close', terminalId]);
  }

  return {
    async createTerminal(opts) {
      const terminalId = parseTerminalId(await exec(await resolveBinary(), [
        'terminal', 'create', '--name', opts.name, '--directory', opts.directory, '--nest=false', '--json',
      ]));
      const sessionName = `am_${terminalId}`;
      try {
        const [tmux, ...clientArgs] = buildTmuxClientCommand({ socketName: AGENT_MANAGER_TMUX_SOCKET });
        const [socketPath, windowId] = (await exec(tmux, [
          ...clientArgs, 'display-message', '-p', '-t', `=${sessionName}:`, '#{socket_path}\t#{window_id}',
        ])).trim().split('\t');
        if (!socketPath || !windowId || !/^@\d+$/.test(windowId)) {
          throw new Error(`agent-manager terminal ${terminalId} has no tmux window`);
        }
        return { terminalId, sessionName, windowId, socketPath };
      } catch (error) {
        // The row exists already; do not leave it behind for a launch that will not happen.
        try {
          await closeTerminal(terminalId);
        } catch (closeError) {
          throw new TerminalHostCreationError([error, closeError], {
            launchDisposition: 'not_started', cleanupIncomplete: true,
          }, 'agent-manager could not resolve the new terminal window or close its row');
        }
        throw error;
      }
    },
    async runCommand(terminalId, command) {
      await exec(await resolveBinary(), ['terminal', 'send', terminalId, '--command', command, '--json']);
    },
    closeTerminal,
  };
}
