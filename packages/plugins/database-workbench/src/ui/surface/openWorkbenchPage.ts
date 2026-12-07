import type { DatabaseDescriptorV1, DatabaseWorktreeTargetV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { WorkbenchLaunchInput } from './launch.js';
import { decodeWorkbenchSubPath, encodeWorkbenchPageSubPath, type WorkbenchPlace } from './subPath.js';
import { ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, WORKBENCH_PAGE_VIEW_ID } from './views.js';

/** Read the Environment address carried by a Workbench route intent. */
export function readEnvironmentWorkbenchAddress(view: string, subPath: string) {
    if (view !== ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID) return null;
    const { target } = decodeWorkbenchSubPath(subPath);
    return target && 'environment' in target ? target.environment : null;
}

/** Open the selected database through the Environment destination. */
export async function openEnvironmentWorkbenchPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    descriptor: DatabaseDescriptorV1,
    place?: WorkbenchPlace,
    signal?: AbortSignal,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (signal?.aborted || !('environment' in descriptor.target)) return { status: 'unavailable' };
    const subPath = encodeWorkbenchPageSubPath(descriptor, place, 'deploymentEnvironment');
    await ui.openSurface(ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, undefined, { subPath, ...(signal ? { signal } : {}) });
    return { status: 'opened', subPath };
}

/** Send a location intent through the same surface navigation port on the panel and the Action. */
export async function openWorkbenchPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    target: DatabaseDescriptorV1 | DatabaseWorktreeTargetV1 | { described: WorkbenchLaunchInput & { descriptor: DatabaseDescriptorV1 } },
    place?: WorkbenchPlace,
    signal?: AbortSignal,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (signal?.aborted) return { status: 'unavailable' };
    const subPath = encodeWorkbenchPageSubPath('described' in target ? target.described.descriptor : target, place);
    const input = 'described' in target ? projectNativeJsonValueForTransport(target.described) : undefined;
    await ui.openSurface(WORKBENCH_PAGE_VIEW_ID, input, { subPath, ...(signal ? { signal } : {}) });
    return { status: 'opened', subPath };
}
