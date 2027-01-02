import {
    PluginUiPickWorkspaceFileRequestV1Schema,
    PluginUiPickWorkspaceFileResultV1Schema,
    type PluginUiHostApiSurfaceTargetV1,
} from '@happier-dev/protocol/plugins/ui';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { workspaceReadFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { isAbsoluteLocalPath, resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiMethodHandler } from './createPluginSurfaceHostApi';

export function createPluginWorkspaceFilePicker(input: Readonly<{
    readTarget: () => PluginUiHostApiSurfaceTargetV1 | undefined;
    /** The computer this surface's Actions run on; null while it can't answer. */
    readMachine: () => Readonly<{ machineId: string; serverId: string | null }> | null;
    lifetimeSignal: AbortSignal;
}>): PluginSurfaceHostApiMethodHandler {
    return async (request, options) => {
        const asked = PluginUiPickWorkspaceFileRequestV1Schema.safeParse(request.payload);
        if (!asked.success) {
            return createPluginSurfaceHostApiError('invalid_payload', ['pick_workspace_file_payload_invalid']);
        }
        const target = input.readTarget();
        const checkout = target?.kind === 'project' ? target.checkout
            : target?.kind === 'session' || target?.kind === 'services' ? target.project?.checkout : undefined;
        const root = checkout?.rootPath.replace(/\\/g, '/');
        const machine = checkout ?? (asked.data.content ? input.readMachine() : null);
        if (!machine || checkout && (!root || !isAbsoluteLocalPath(root))) {
            return { kind: 'unavailable', reason: 'checkout_unavailable' };
        }
        const merged = mergeAbortSignals([input.lifetimeSignal, options?.signal]);
        try {
            const path = await openMachinePathBrowserModal({
                machineId: machine.machineId,
                serverId: machine.serverId,
                ...(root ? { rootDirectoryPath: root } : {}),
                selectionMode: 'file',
                signal: merged.signal,
            });
            if (path === null) return { kind: 'cancelled' };
            const folder = root ?? path.replace(/[\\/][^\\/]*$/u, '/');
            const relativePath = resolvePathRelativeToRoot({ path, root: folder, preservePathSpelling: true });
            const picked = PluginUiPickWorkspaceFileResultV1Schema.safeParse({ kind: 'picked', relativePath });
            if (!picked.success) return { kind: 'unavailable', reason: 'outside_checkout' };
            if (!asked.data.content || picked.data.kind !== 'picked') return picked.data;
            // The same read as the Files page, as the person who picked the file.
            const rootPath = folder.replace(/([^\\/:])\/$/u, '$1');
            const read = await workspaceReadFile({ machineId: machine.machineId, serverId: machine.serverId, rootPath },
                picked.data.relativePath, { wholeFile: true, signal: merged.signal });
            return read.success ? { ...picked.data, base64: read.content }
                : createPluginSurfaceHostApiError(read.errorCode ?? 'file_unavailable');
        } finally {
            merged.dispose();
        }
    };
}
