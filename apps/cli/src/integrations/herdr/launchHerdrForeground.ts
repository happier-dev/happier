import { HERDR_ACTION_TIMEOUT_MS, HERDR_STARTUP_TIMEOUT_MS, resolveHerdrRuntimeBinary } from './runtimeBinary';
import { createHerdrClient } from './client';
import { runHerdrForeground } from './foreground';

export async function launchHerdrForeground(): Promise<void> {
  const binary = await resolveHerdrRuntimeBinary({
    actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS,
  });
  if (!binary) throw new Error('A supported Herdr installation is required.');
  const client = createHerdrClient({ binary, sessionName: 'default',
    actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS, startupTimeoutMs: HERDR_STARTUP_TIMEOUT_MS });
  const socketPath = await client.ensureServer();
  const exitCode = await runHerdrForeground({ binary, args: [], socketPath });
  if (exitCode !== 0) process.exitCode = exitCode;
}
