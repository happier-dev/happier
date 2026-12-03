import { spawn } from 'node:child_process';


import { isTmuxAvailable, normalizeExitCode } from '@/integrations/tmux';

import { createTerminalAttachPlan } from './terminalAttachPlan';
import { createTmuxSingleWindowAttachPlan } from './tmuxSingleWindowAttachPlan';
import type { TerminalAttachmentInfo } from './terminalAttachmentInfo';
import { fail } from '@happier-dev/cli-common/output';

export function spawnTmux(params: {
  args: string[];
  env: NodeJS.ProcessEnv;
  stdio: 'inherit' | 'ignore';
}): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn('tmux', params.args, {
      stdio: params.stdio,
      env: params.env,
      shell: false,
    });

    child.once('error', () => resolve(1));
    child.once('exit', (code) => resolve(normalizeExitCode(code)));
  });
}

export type SpawnTmuxFn = typeof spawnTmux;

export async function runTmuxAttach(params: {
  sessionId: string;
  terminal: NonNullable<TerminalAttachmentInfo['terminal']>;
  refreshRemoteControl?: boolean;
}, deps?: Readonly<{
  isTmuxAvailableFn?: typeof isTmuxAvailable;
  spawnTmuxFn?: SpawnTmuxFn;
  insideTmux?: boolean;
  currentTmuxSocketPath?: string | null;
  processId?: number;
  nowMs?: number;
  env?: NodeJS.ProcessEnv;
}>): Promise<number> {
  const isTmuxAvailableFn = deps?.isTmuxAvailableFn ?? isTmuxAvailable;
  if (!(await isTmuxAvailableFn())) {
    console.error(fail('tmux is not available on this machine.'));
    return 1;
  }

  const callerEnv = deps?.env ?? process.env;
  const insideTmux = deps?.insideTmux ?? Boolean(callerEnv.TMUX);
  const currentTmuxSocketPath = deps && Object.prototype.hasOwnProperty.call(deps, 'currentTmuxSocketPath')
    ? deps.currentTmuxSocketPath
    : typeof callerEnv.TMUX === 'string'
      ? callerEnv.TMUX.split(',')[0]?.trim() || null
      : null;
  const plan = createTerminalAttachPlan({
    terminal: params.terminal,
    insideTmux,
    currentTmuxSocketPath,
  });

  if (plan.type === 'not-attachable') {
    console.error(fail(plan.reason));
    return 1;
  }
  if (plan.type !== 'tmux') {
    console.error(fail('Session does not use tmux attach.'));
    return 1;
  }

  const env: NodeJS.ProcessEnv = { ...callerEnv, ...plan.tmuxCommandEnv };
  if (plan.shouldUnsetTmuxEnv) {
    delete env.TMUX;
    delete env.TMUX_PANE;
  }
  const spawnTmuxFn = deps?.spawnTmuxFn ?? spawnTmux;

  const runTmux = (args: string[], stdio: 'inherit' | 'ignore') =>
    spawnTmuxFn({ args: [...(plan.serverArgs ?? []), ...args], env, stdio });

  if (plan.selectWindowArgs) {
    const selectExit = await runTmux(plan.selectWindowArgs, 'ignore');
    if (selectExit !== 0) {
      console.error(fail(`Failed to select tmux window (${plan.target}).`));
      return selectExit;
    }
  }

  if (params.refreshRemoteControl === true) {
    await runTmux(['send-keys', '-t', plan.target, 'C-l'], 'ignore');
  }

  if (!plan.shouldAttach) return 0;
  if (plan.directAttachStdio) return await runTmux(plan.attachSessionArgs, plan.directAttachStdio);

  const singleWindowAttachPlan = createTmuxSingleWindowAttachPlan({
    sessionId: params.sessionId,
    target: plan.target,
    processId: deps?.processId,
    nowMs: deps?.nowMs,
  });

  const createExit = await spawnTmuxFn({ args: singleWindowAttachPlan.createSessionArgs, env, stdio: 'ignore' });
  if (createExit !== 0) return createExit;

  const linkExit = await spawnTmuxFn({ args: singleWindowAttachPlan.linkWindowArgs, env, stdio: 'ignore' });
  if (linkExit !== 0) {
    await spawnTmuxFn({ args: singleWindowAttachPlan.cleanupSessionArgs, env, stdio: 'ignore' });
    return linkExit;
  }

  const killPlaceholderExit = await spawnTmuxFn({ args: singleWindowAttachPlan.killPlaceholderWindowArgs, env, stdio: 'ignore' });
  if (killPlaceholderExit !== 0) {
    await spawnTmuxFn({ args: singleWindowAttachPlan.cleanupSessionArgs, env, stdio: 'ignore' });
    return killPlaceholderExit;
  }

  const attachExit = await spawnTmuxFn({ args: singleWindowAttachPlan.attachSessionArgs, env, stdio: 'inherit' });
  await spawnTmuxFn({ args: singleWindowAttachPlan.cleanupSessionArgs, env, stdio: 'ignore' });
  return attachExit;
}
