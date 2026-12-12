import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

/**
 * Runs a post-result cleanup, teardown, or lease-release step without allowing a cleanup
 * error to overwrite, downgrade, or hide the primary result or primary typed failure.
 */
export async function settleDeploymentCleanup(
    step: string,
    dispose: (() => unknown) | undefined,
    phase = 'deployment.cleanup',
): Promise<void> {
    if (!dispose) return;
    try {
        await dispose();
    } catch (error) {
        logger.warnLocalFile(
            '[Deployment] Cleanup failed',
            { step, failureCause: projectActionFailureCauseV1(error, phase) },
        );
    }
}
