import { resolveWebDeploymentBaseUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';
import { PIERRE_DIFFS_VERSION } from './pierreVersion';

export function createPierreDiffWorker(): Worker {
    const url = `${resolveWebDeploymentBaseUrl()}/pierre-diff-worker.${PIERRE_DIFFS_VERSION}.js`;
    return new Worker(url, { type: 'module' });
}
