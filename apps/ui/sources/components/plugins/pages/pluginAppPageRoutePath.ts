import { normalizePluginUiSubPathV1 } from '@happier-dev/protocol/plugins/ui/semanticCommands';

export const PLUGIN_APP_PAGE_ROUTE_PREFIX = '/plugins';
export const APP_PAGE_MACHINE_SEGMENT = '~run-on';

export type PluginAppPageMachineQualifier = Readonly<{
    serverId: string;
    machineId: string;
    installationId: string;
}>;

/** The host owns the prefix and encodes each plugin-local identity/location segment. */
export function buildPluginAppPageRoutePath(input: Readonly<{
    pluginId: string; localId: string; subPath?: string;
    machine?: PluginAppPageMachineQualifier | null;
    /** The page's own declared view the location presents (`replacePageLocation` `view`), when not the page itself. */
    view?: string | null;
}>): string {
    const root = `${PLUGIN_APP_PAGE_ROUTE_PREFIX}/${encodeURIComponent(input.pluginId)}/${encodeURIComponent(input.localId)}`;
    const normalized = input.subPath === undefined ? '' : (normalizePluginUiSubPathV1(input.subPath) ?? '');
    const segments = input.machine
        ? [APP_PAGE_MACHINE_SEGMENT, input.machine.serverId, input.machine.machineId, input.machine.installationId]
        : [];
    if (normalized) segments.push(...normalized.split('/'));
    const path = segments.length === 0 ? root : `${root}/${segments.map(encodeURIComponent).join('/')}`;
    return input.view == null || input.view === input.localId ? path : `${path}?view=${encodeURIComponent(input.view)}`;
}
