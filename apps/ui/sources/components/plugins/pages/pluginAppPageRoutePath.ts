import { normalizePluginUiSubPathV1 } from '@happier-dev/protocol/plugins/ui/semanticCommands';

export const PLUGIN_APP_PAGE_ROUTE_PREFIX = '/plugins';
export const APP_PAGE_MACHINE_SEGMENT = '~run-on';

export type PluginAppPageMachineQualifier = Readonly<{
    serverId: string;
    machineId: string;
    installationId: string;
}>;

/** The plugin's path has its own length budget. The Machine in front of it is the host's and doesn't count against it. */
export function normalizePluginPageRouteSubPath(value: string): string | null {
    const segments = value.split('/').filter(segment => segment.length > 0);
    const qualifierLength = segments[0] === APP_PAGE_MACHINE_SEGMENT ? 4 : 0;
    const qualifier = normalizePluginUiSubPathV1(segments.slice(0, qualifierLength).join('/'));
    const subPath = normalizePluginUiSubPathV1(segments.slice(qualifierLength).join('/'));
    return qualifier === null || subPath === null ? null : [qualifier, subPath].filter(Boolean).join('/');
}

/** The host owns the prefix and encodes each plugin-local identity/location segment. */
export function buildPluginAppPageRoutePath(input: Readonly<{
    pluginId: string; localId: string; subPath?: string;
    machine?: PluginAppPageMachineQualifier | null;
    /** The page's own declared view the location presents (`replacePageLocation` `view`), when not the page itself. */
    view?: string | null;
    /** The comment of the opened entry this address leads to. */
    commentId?: string | null;
}>): string {
    const root = `${PLUGIN_APP_PAGE_ROUTE_PREFIX}/${encodeURIComponent(input.pluginId)}/${encodeURIComponent(input.localId)}`;
    const normalized = input.subPath === undefined ? '' : (normalizePluginUiSubPathV1(input.subPath) ?? '');
    const segments = input.machine
        ? [APP_PAGE_MACHINE_SEGMENT, input.machine.serverId, input.machine.machineId, input.machine.installationId]
        : [];
    if (normalized) segments.push(...normalized.split('/'));
    const path = segments.length === 0 ? root : `${root}/${segments.map(encodeURIComponent).join('/')}`;
    const query = [
        ...(input.view == null || input.view === input.localId ? [] : [`view=${encodeURIComponent(input.view)}`]),
        ...(input.commentId ? [`commentId=${encodeURIComponent(input.commentId)}`] : []),
    ];
    return query.length === 0 ? path : `${path}?${query.join('&')}`;
}
