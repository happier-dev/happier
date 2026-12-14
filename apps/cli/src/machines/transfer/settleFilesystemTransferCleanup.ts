import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

/** Record an independent release failure without replacing the transfer result. */
export async function settleFilesystemTransferCleanup(
  phase: string,
  dispose: () => unknown,
  detail = 'Cleanup failed',
): Promise<void> {
  try {
    await dispose();
  } catch (error) {
    logger.warnLocalFile(`[Filesystem transfer] ${detail}`,
      projectActionFailureCauseV1(error, phase, { allowUnknownErrorCode: false }));
  }
}
