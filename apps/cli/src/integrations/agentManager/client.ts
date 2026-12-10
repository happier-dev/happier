import { execFile } from 'node:child_process';
import { basename, dirname } from 'node:path';
import { promisify } from 'node:util';
import {
  AGENT_MANAGER_TERMINAL_ID_PATTERN, readAgentManagerTerminalIdentity, type AgentManagerTerminalIdentity,
} from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import { buildTmuxClientCommand, resolveTmuxCommandTimeoutMs } from '@/integrations/tmux/env';
import { TerminalHostCreationError } from '@/integrations/terminal/host/errors';

const execFileAsync = promisify(execFile);

// The agent-manager v0.50.0 terminal CLI creates rows on its private agentmgr tmux server.
const AGENT_MANAGER_TMUX_SOCKET = 'agentmgr';
export const AGENT_MANAGER_INSTALLATION_REQUIRED = 'Agent Manager 0.50.0 or newer and tmux are required.';

export function isSupportedAgentManagerVersion(output: string): boolean {
  const match = /^agent-manager (\d+)\.(\d+)\.\d+$/.exec(output.trim());
  return match !== null && (Number(match[1]) > 0 || Number(match[2]) >= 50);
}

export async function resolveAgentManagerRuntimeBinary(environment: NodeJS.ProcessEnv): Promise<string | null> {
  const binary = environment.AGENT_MANAGER_BIN_PATH?.trim() || 'agent-manager';
  try {
    const { stdout } = await execFileAsync(binary, ['--version'], {
      env: environment, timeout: resolveTmuxCommandTimeoutMs(environment), windowsHide: true,
    });
    return isSupportedAgentManagerVersion(stdout) ? binary : null;
  } catch {
    return null;
  }
}

export type AgentManagerExec = (file: string, args: readonly string[], environment: NodeJS.ProcessEnv) => Promise<string>;

export function createAgentManagerClient(params: Readonly<{
  binary: string | (() => Promise<string | null>);
  environment: NodeJS.ProcessEnv;
  exec?: AgentManagerExec;
}>) {
  const exec: AgentManagerExec = params.exec ?? (async (file, args, environment) => (await execFileAsync(file, [...args], {
    env: environment, timeout: resolveTmuxCommandTimeoutMs(environment), windowsHide: true,
  })).stdout);
  const execute = async (args: readonly string[], environment = params.environment) => {
    const binary = typeof params.binary === 'string' ? params.binary : await params.binary();
    if (!binary) throw new Error(AGENT_MANAGER_INSTALLATION_REQUIRED);
    return await exec(binary, args, environment);
  };
  const requireTerminalId = (id: string) => {
    if (!AGENT_MANAGER_TERMINAL_ID_PATTERN.test(id)) throw new Error('Invalid Agent Manager terminal id');
    return id;
  };
  const closeTerminal = async (terminalId: string, socketPath?: string): Promise<void> => {
    const args = ['terminal', 'close', requireTerminalId(terminalId)];
    if (!socketPath) {
      await execute(args);
      return;
    }
    // A close on the wrong tmux server can discard the vendor row and leave the pane alive.
    const socketDirectory = dirname(socketPath);
    if (basename(socketPath) !== AGENT_MANAGER_TMUX_SOCKET || basename(socketDirectory) !== `tmux-${process.getuid?.()}`) {
      throw new Error('Agent Manager terminal socket does not match the local named server');
    }
    await execute(args, { ...params.environment, TMUX_TMPDIR: dirname(socketDirectory) });
  };

  return {
    async createTerminal(opts: Readonly<{ name: string; directory: string }>): Promise<AgentManagerTerminalIdentity> {
      const row: unknown = JSON.parse(await execute([
        'terminal', 'create', '--name', opts.name, '--directory', opts.directory, '--nest=false', '--json',
      ]));
      if (!row || typeof row !== 'object' || !('id' in row) || typeof row.id !== 'string') {
        throw new Error('Agent Manager returned an invalid terminal row');
      }
      const terminalId = requireTerminalId(row.id);
      const sessionName = `am_${terminalId}`;
      try {
        const [tmux, ...args] = buildTmuxClientCommand();
        const [socketPath, paneId] = (await exec(tmux, [
          ...args, '-L', AGENT_MANAGER_TMUX_SOCKET, 'display-message', '-p', '-t',
          `=${sessionName}:`, '#{socket_path}\t#{window_id}',
        ], params.environment)).trimEnd().split('\t');
        const identity = readAgentManagerTerminalIdentity({ terminalId, sessionName, paneId, socketPath });
        if (!identity) throw new Error('Agent Manager did not report the new terminal window');
        return identity;
      } catch (error) {
        try {
          await closeTerminal(terminalId);
        } catch (cleanupError) {
          throw new TerminalHostCreationError([error, cleanupError], 'Agent Manager could not resolve or close its new terminal', {
            creationDisposition: 'created_or_uncertain', cleanupIncomplete: true,
          });
        }
        // The close acknowledgement alone cannot prove absence without recorded socket geometry.
        throw new TerminalHostCreationError([error], 'Agent Manager could not resolve its new terminal', {
          creationDisposition: 'created_or_uncertain', cleanupIncomplete: true,
        });
      }
    },
    async runCommand(terminalId: string, command: string): Promise<void> {
      await execute(['terminal', 'send', requireTerminalId(terminalId), '--command', command, '--json']);
    },
    closeTerminal,
  };
}

export type AgentManagerClient = ReturnType<typeof createAgentManagerClient>;
