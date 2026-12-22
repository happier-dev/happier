import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { decodeWorkbenchSubPath, encodeWorkbenchPageSubPath, type WorkbenchPlace, type WorkbenchSavedQueryIntent } from './subPath.js';
import { ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, WORKBENCH_PAGE_VIEW_ID } from './views.js';

export { databaseOriginName } from './engines.js';
export { workbenchTargetKey } from '../../targetIdentity.js';

/** Read the Environment address carried by a Workbench route intent. */
export function readEnvironmentWorkbenchAddress(view: string, subPath: string) {
    if (view !== ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID) return null;
    const { target } = decodeWorkbenchSubPath(subPath);
    return target && 'environment' in target ? target.environment : null;
}

type WorkbenchPageRoute = Readonly<{ destination: string; subPath: string }>;

function workbenchPageRoute(
    descriptor: DatabaseDescriptorV1,
    place?: WorkbenchPlace,
    savedQuery?: WorkbenchSavedQueryIntent,
): WorkbenchPageRoute {
    return 'environment' in descriptor.target
        ? { destination: ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID, subPath: encodeWorkbenchPageSubPath(descriptor, place, 'deploymentEnvironment') }
        : { destination: WORKBENCH_PAGE_VIEW_ID, subPath: encodeWorkbenchPageSubPath(descriptor, place, 'app', savedQuery) };
}

/**
 * The page a database's place opens on, as a host destination (a rail row's open-in and drag): an Environment's
 * database on its Environment page, any other on the App page, as the Open workbench Action decides.
 */
export function workbenchPageDestination(
    descriptor: DatabaseDescriptorV1,
    place?: WorkbenchPlace,
    savedQuery?: WorkbenchSavedQueryIntent,
): WorkbenchPageRoute & Readonly<{ backLocation?: string }> {
    const page = workbenchPageRoute(descriptor, place, savedQuery);
    const root = workbenchPageRoute(descriptor);
    return { ...page, ...(root.subPath === page.subPath ? {} : { backLocation: root.subPath }) };
}

/** Open a database's place on the page `workbenchPageDestination` names: the Open workbench Action's one rule. */
export async function openWorkbenchDescriptorPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    descriptor: DatabaseDescriptorV1,
    place?: WorkbenchPlace,
    signal?: AbortSignal,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (signal?.aborted) return { status: 'unavailable' };
    const page = workbenchPageDestination(descriptor, place);
    // A place stands on its database's root, the rail a phone shows, so Back reaches the tables before leaving.
    await ui.openSurface(page.destination, undefined, { subPath: page.subPath,
      ...(page.backLocation === undefined ? {} : { backLocation: page.backLocation }), ...(signal ? { signal } : {}) });
    return { status: 'opened', subPath: page.subPath };
}

/** Open the Workbench page with no database named: its catalogue. An empty `subPath` is the catalogue's address. */
export async function openWorkbenchCatalogue(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    signal?: AbortSignal,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (signal?.aborted) return { status: 'unavailable' };
    await ui.openSurface(WORKBENCH_PAGE_VIEW_ID, undefined, signal ? { signal } : undefined);
    return { status: 'opened', subPath: '' };
}

/** Open the selected database through the Environment destination; any other database is unavailable here. */
export async function openEnvironmentWorkbenchPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    descriptor: DatabaseDescriptorV1,
    place?: WorkbenchPlace,
    signal?: AbortSignal,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (!('environment' in descriptor.target)) return { status: 'unavailable' };
    return openWorkbenchDescriptorPage(ui, descriptor, place, signal);
}

/** Send a location intent through the same surface navigation port on the panel and the Action. */
export async function openWorkbenchPage(
    ui: Pick<PluginUiHostApi, 'openSurface'>,
    target: Parameters<typeof encodeWorkbenchPageSubPath>[0],
    place?: WorkbenchPlace,
    signal?: AbortSignal,
    savedQuery?: WorkbenchSavedQueryIntent,
): Promise<{ status: 'opened'; subPath: string } | { status: 'unavailable' }> {
    if (signal?.aborted) return { status: 'unavailable' };
    const subPath = encodeWorkbenchPageSubPath(target, place, 'app', savedQuery);
    // Machine-qualified App Pages open by location. The destination describes the selected target.
    await ui.openSurface(WORKBENCH_PAGE_VIEW_ID, undefined, { subPath, ...(signal ? { signal } : {}) });
    return { status: 'opened', subPath };
}
