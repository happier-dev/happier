import { formatTmuxSessionIdentifier, isTmuxAvailable } from '@/integrations/tmux';
import type { Metadata } from '@/api/types';
import { fail } from '@happier-dev/cli-common/output';

import { createTerminalAttachPlan } from './terminalAttachPlan';
import { spawnTmux, type SpawnTmuxFn } from './tmuxAttach';

/**
 * agent-manager has no attach command, so the row's tmux session on its private server is
 * attached directly. A client already on that server switches to the row instead of nesting.
 */
export async function runAgentManagerAttach(params: Readonly<{
  terminal: NonNullable<Metadata['terminal']>;
}>, deps?: Readonly<{
  isTmuxAvailableFn?: typeof isTmuxAvailable;
  spawnTmuxFn?: SpawnTmuxFn;
  currentTmuxSocketPath?: string | null;
  env?: NodeJS.ProcessEnv;
}>): Promise<number> {
  const plan = createTerminalAttachPlan({ terminal: params.terminal, insideTmux: false });
  if (plan.type !== 'agent_manager') {
    console.error(fail(plan.type === 'not-attachable' ? plan.reason : 'Session does not use an agent-manager terminal.'));
    return 1;
  }
  if (!(await (deps?.isTmuxAvailableFn ?? isTmuxAvailable)())) {
    console.error(fail('tmux is not available on this machine.'));
    return 1;
  }

  const callerEnv = deps?.env ?? process.env;
  const currentTmuxSocketPath = deps && Object.prototype.hasOwnProperty.call(deps, 'currentTmuxSocketPath')
    ? deps.currentTmuxSocketPath
    : callerEnv.TMUX?.split(',')[0]?.trim() || null;
  const onAgentManagerServer = currentTmuxSocketPath === plan.socketPath;
  // switch-client finds its client through TMUX; a nested attach refuses to start with it set.
  const env: NodeJS.ProcessEnv = { ...callerEnv };
  if (!onAgentManagerServer) {
    delete env.TMUX;
    delete env.TMUX_PANE;
  }
  const spawnTmuxFn = deps?.spawnTmuxFn ?? spawnTmux;
  const server = ['-S', plan.socketPath];
  const session = formatTmuxSessionIdentifier({ session: plan.sessionName }, { exactSession: true });

  if (plan.paneId) {
    const target = formatTmuxSessionIdentifier({ session: plan.sessionName, window: plan.paneId }, { exactSession: true });
    const selectExit = await spawnTmuxFn({ args: [...server, 'select-window', '-t', target], env, stdio: 'ignore' });
    if (selectExit !== 0) {
      console.error(fail(`The agent-manager terminal is no longer available (${target}).`));
      return selectExit;
    }
  }

  return onAgentManagerServer
    ? await spawnTmuxFn({ args: [...server, 'switch-client', '-t', session], env, stdio: 'ignore' })
    : await spawnTmuxFn({ args: [...server, 'attach-session', '-t', session], env, stdio: 'inherit' });
}
