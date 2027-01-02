import type { PluginUiHostApi, SurfaceContext } from '@happier-dev/plugin-sdk/ui';
import type { OfficePlace, OfficeSource } from '../address.js';
import { DOCUMENT_PREVIEWS_PLUGIN_ID } from '../officeActionIds.js';

/** The path below the conversation's folder, or null for a file that stands elsewhere. */
function pathBelow(root: string, path: string): string | null {
    if (!/^(?:[\\/]|[A-Za-z]:[\\/])/.test(path)) return path;
    const folder = /[\\/]$/.test(root) ? root : `${root}${root.includes('\\') ? '\\' : '/'}`;
    return path.startsWith(folder) && path.length > folder.length ? path.slice(folder.length) : null;
}

/** Opens another Office file at a place, the way the App opens it: beside the conversation this page belongs to, else on its own page. */
export async function openOfficePlace({ host, surface, signal }: Readonly<{
    host: Pick<PluginUiHostApi, 'executeAction' | 'activeComposer'>;
    surface: Pick<SurfaceContext, 'target' | 'accountScope'>;
    signal: AbortSignal;
}>, source: OfficeSource, place: OfficePlace): Promise<void> {
    const filePosition = { pluginId: DOCUMENT_PREVIEWS_PLUGIN_ID, position: place };
    const { target } = surface;
    const serverId = surface.accountScope?.serverId;
    const open = (input: Parameters<typeof host.executeAction<'workspace.tabs.open'>>[1]) => host.executeAction('workspace.tabs.open', input, { signal });
    if (source.kind === 'workspaceFile') {
        const checkout = target.kind === 'session' ? target.project?.checkout : undefined;
        const path = checkout?.id === source.workspaceId && checkout.machineId === source.machineId ? pathBelow(checkout.rootPath, source.path) : null;
        await open(target.kind === 'session' && checkout && path
            ? { mode: 'preview', file: { target: { kind: 'session', sessionId: target.sessionId, ...serverId ? { serverId } : {} },
                rootPath: checkout.rootPath, path, filePosition } }
            : { resource: { kind: 'workspace_file', workspaceId: source.workspaceId, machineId: source.machineId, path: source.path, filePosition } });
        return;
    }
    const composer = target.kind === 'session' ? target : await host.activeComposer();
    const sessionId = composer?.kind === 'session' ? composer.sessionId : undefined;
    const query = new URLSearchParams({
        ...serverId ? { serverId } : {},
        ...sessionId ? { details: 'artifact', artifactId: source.artifactId } : {},
        filePosition: JSON.stringify(filePosition),
    });
    await open({ href: `${sessionId ? `/session/${encodeURIComponent(sessionId)}` : `/artifacts/${encodeURIComponent(source.artifactId)}`}?${query.toString()}` });
}
