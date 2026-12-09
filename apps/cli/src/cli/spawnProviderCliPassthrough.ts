import { spawnSync } from 'node:child_process';
import { writeSync } from 'node:fs';

import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/windowsCommandInvocation';
import type { AgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';

const PROVIDER_CLI_PASSTHROUGH_MAX_BUFFER = 16 * 1024 * 1024;

function writeProviderCliPassthroughOutput(
  fd: 1 | 2,
  output: Buffer | string | null | undefined,
): void {
  if (typeof output === 'string') {
    if (output.length > 0) writeSync(fd, output);
    return;
  }
  if (Buffer.isBuffer(output) && output.length > 0) {
    writeSync(fd, output);
  }
}

export function spawnProviderCliPassthrough(params: Readonly<{
  launch: Pick<AgentCliLaunchSpec, 'command' | 'args'>;
  providerArgs: readonly string[];
  processEnv: NodeJS.ProcessEnv;
  cwd: string;
}>): void {
  const { launch, processEnv } = params;
  const invocation = resolveWindowsCommandInvocation({
    command: launch.command,
    args: [...launch.args, ...params.providerArgs],
    env: processEnv,
    resolveCommandOnPath: false,
  });
  const result = spawnSync(invocation.command, invocation.args, {
    cwd: params.cwd,
    env: processEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: PROVIDER_CLI_PASSTHROUGH_MAX_BUFFER,
    windowsHide: true,
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  });

  writeProviderCliPassthroughOutput(1, result.stdout);
  writeProviderCliPassthroughOutput(2, result.stderr);

  if (result.error) {
    throw result.error;
  }
  if (typeof result.status === 'number' && result.status !== 0) {
    process.exit(result.status);
  }
  if (result.signal) {
    process.exit(1);
  }
}
