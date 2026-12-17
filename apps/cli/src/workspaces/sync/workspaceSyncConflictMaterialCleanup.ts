import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

export function reportConflictMaterialCleanup(
  error: unknown,
  operationId: string,
  resource: 'stage' | 'export' | 'capture',
): void {
  try {
    logger.warnLocalFile('[Workspace Sync] Conflict material cleanup failed', {
      operationId, resource, failureCause: projectActionFailureCauseV1(error, undefined, { allowUnknownErrorCode: true }),
    });
  } catch { /* Diagnostics cannot replace the settled outcome. */ }
}
