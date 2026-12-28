import { spawn } from 'node:child_process';

import type { Metadata } from '@/api/types';
import { runsSession } from '@/integrations/herdrCore/adapter';
import { createHerdrCoreClient } from '@/integrations/herdrCore/client';

import { createTerminalAttachPlan } from './terminalAttachPlan';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export async function runHerdrCoreAttach(params: Readonly<{
  terminal: NonNullable<Metadata['terminal']>;
}>): Promise<number> {
  const plan = createTerminalAttachPlan({ terminal: params.terminal, insideTmux: false });
  if (plan.type !== 'herdr_core') throw new Error('Session does not have a herdr-core terminal attachment');

  // Core may reuse the address after a restart or replace the runner with a shell.
  const client = createHerdrCoreClient({ socketPath: plan.socketPath });
  if (!runsSession(await client.get(plan.terminalId), plan.sessionName)) {
    throw new Error(`herdr-core terminal ${plan.terminalId} no longer runs this session`);
  }

  const env = process.env;
  if (env.HC_TERMINAL_SOCKET?.trim() === plan.socketPath) {
    if (env.HC_TERMINAL_ID?.trim() === plan.terminalId) throw new Error('This terminal already is the session terminal');
    throw new Error(`This session runs in herdr-core terminal ${plan.terminalId}. You are already inside herdr-core: `
      + `switch to that terminal in Herdr, or run \`${readCliToolName()} attach\` from a shell outside herdr-core.`);
  }

  // hc owns the viewer's resize, detach and reconnect behavior.
  return await new Promise<number>((resolve, reject) => {
    const child = spawn('hc', ['attach', plan.terminalId], {
      env: { ...env, HC_SOCKET: plan.socketPath },
      stdio: 'inherit',
      windowsHide: true,
    });
    child.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT'
      ? new Error('The `hc` command is required to attach to a herdr-core terminal and was not found on PATH')
      : error));
    child.once('exit', (code) => resolve(code ?? 1));
  });
}
