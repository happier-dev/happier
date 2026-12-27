import { spawn } from 'node:child_process';

import type { Metadata } from '@/api/types';
import { configuration } from '@/configuration';
import { createHerdrCoreClient } from '@/integrations/herdrCore/client';
import { parseAdoptedSessionName, runsSession } from '@/integrations/herdrCore/sessionIdentity';

import { createTerminalAttachPlan } from './terminalAttachPlan';

export type HerdrCoreAttachForeground = (params: Readonly<{
  args: readonly string[];
  env: NodeJS.ProcessEnv;
}>) => Promise<number>;

/** `hc` owns the interactive viewer (resize, detach key, reconnect); Happier only names the terminal. */
function runHcForeground(params: Parameters<HerdrCoreAttachForeground>[0]): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const child = spawn('hc', [...params.args], { env: params.env, stdio: 'inherit', windowsHide: true });
    child.once('error', (error: NodeJS.ErrnoException) => reject(error.code === 'ENOENT'
      ? new Error('The `hc` command is required to attach to a herdr-core terminal and was not found on PATH')
      : error));
    child.once('exit', (code) => resolve(code ?? 1));
  });
}

export async function runHerdrCoreAttach(params: Readonly<{
  terminal: NonNullable<Metadata['terminal']>;
  env?: NodeJS.ProcessEnv;
  runForeground?: HerdrCoreAttachForeground;
}>): Promise<number> {
  const plan = createTerminalAttachPlan({ terminal: params.terminal, insideTmux: false });
  if (plan.type !== 'herdr_core') throw new Error('Session does not have a herdr-core terminal attachment');
  // The recorded address can name a different program after a Core restart or holder loss.
  const client = createHerdrCoreClient({
    socketPath: plan.socketPath, actionTimeoutMs: configuration.claudeUnifiedTerminalHostActionTimeoutMs,
  });
  if (!runsSession(await client.get(plan.terminalId), plan.sessionName)) {
    throw new Error(`herdr-core terminal ${plan.terminalId} no longer runs this session`);
  }
  if (parseAdoptedSessionName(plan.sessionName)) {
    throw new Error(`This session runs in borrowed herdr-core terminal ${plan.terminalId}. Switch to that terminal in Herdr.`);
  }
  const env = params.env ?? process.env;
  // Inside a terminal of the same core, `hc attach` would show the session a second time in this
  // tab (and in Herdr). Its own terminal is one switch away, so name it instead of nesting.
  if (env.HC_TERMINAL_SOCKET?.trim() === plan.socketPath) {
    if (env.HC_TERMINAL_ID?.trim() === plan.terminalId) throw new Error('This terminal already is the session terminal');
    throw new Error(`This session runs in herdr-core terminal ${plan.terminalId}. You are already inside herdr-core: `
      + 'switch to that terminal in Herdr, or run `happier attach` from a shell outside herdr-core.');
  }
  return await (params.runForeground ?? runHcForeground)({
    args: ['attach', plan.terminalId],
    // The recorded core, not whichever core this shell would otherwise resolve.
    env: { ...env, HC_SOCKET: plan.socketPath },
  });
}
