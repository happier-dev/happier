import type { DatabaseDescriptorV1, DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { encodeWorkbenchPageSubPath, type WorkbenchPlace } from './subPath.js';
import { ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, WORKBENCH_PAGE_VIEW_ID } from './views.js';

/** Open from the Environment's scoped navigation binding using the selected Data descriptor. */
export async function openEnvironmentWorkbenchPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    descriptor: DatabaseDescriptorV1,
    place: WorkbenchPlace,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (!('environment' in descriptor.target)) return { status: 'unavailable' };
    const subPath = encodeWorkbenchPageSubPath(descriptor, place, 'deploymentEnvironment');
    await ui.openSurface(ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, undefined, { subPath });
    return { status: 'opened', subPath };
}

/** Send a location intent through the same surface navigation port on the panel and the Action. */
export async function openWorkbenchPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    target: DatabaseDescriptorV1 | DatabaseWorktreeTargetV1,
    place?: WorkbenchPlace,
    signal?: AbortSignal,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (signal?.aborted) return { status: 'unavailable' };
    const subPath = encodeWorkbenchPageSubPath(target, place);
    await ui.openSurface(WORKBENCH_PAGE_VIEW_ID, undefined, { subPath, ...(signal ? { signal } : {}) });
    return { status: 'opened', subPath };
}
