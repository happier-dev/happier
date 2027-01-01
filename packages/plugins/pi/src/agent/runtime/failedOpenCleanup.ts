import type { LoggerService } from '@happier-dev/plugin-sdk';

type PiOpenResource = 'native_process' | 'runtime' | 'tool_bridge' | 'model_discovery' | 'connected_accounts';

export async function disposeFailedPiOpenResource(
  logger: Pick<LoggerService, 'diagnostic'>,
  resource: PiOpenResource,
  dispose: () => void | Promise<void>,
): Promise<void> {
  try {
    await dispose();
  } catch {
    try {
      logger.diagnostic({
        code: 'pi_session_open_cleanup_failed', severity: 'warning',
        message: 'Pi could not release a resource after startup failed.', details: { resource },
      });
    } catch { /* A retired diagnostic service cannot replace the startup refusal. */ }
  }
}
