import {
    PluginUiPickWorkspaceFileRequestV1Schema,
    PluginUiPickWorkspaceFileResultV1Schema,
    type PluginUiHostApiSurfaceTargetV1,
} from '@happier-dev/protocol/plugins/ui';
import { resolveFilesystemErrorReason } from '@/components/ui/filesystemBrowser/filesystemErrorReason';
import { openMachinePathBrowserModal } from '@/components/ui/pathBrowser/openMachinePathBrowserModal';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storageStore';
import { classifyTransferFailure } from '@/sync/domains/transfers/runtime/transferRuntime/plumbing/transferFailureCode';
import { workspaceReadFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { t } from '@/text';
import { isAbsoluteLocalPath, resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { createPluginSurfaceHostApiError, type PluginSurfaceHostApiMethodHandler } from './createPluginSurfaceHostApi';

/** Why the picked file wasn't read, in the App's own words. A computer that can't answer stays a code: the page knows it. */
function describePickedFileNotRead(errorCode: string | undefined): string | undefined {
    switch (classifyTransferFailure({ errorCode })) {
        case 'unreachable': case 'carrierUnavailable': case 'carrierInterrupted': return undefined;
        case 'tooLarge': return t('attachments.alerts.fileTooLargeTitle');
        case 'permission': return t('errors.permissionDenied');
        default: return resolveFilesystemErrorReason(errorCode) ?? t('files.fileReadFailed');
    }
}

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
                // Without a checkout the choice opens at the computer's home folder, like the folder choices elsewhere.
                ...(root ? { rootDirectoryPath: root }
                    : { initialPath: resolveServerScopedMachine(storage.getState(), machine.serverId, machine.machineId)?.metadata?.homeDir ?? null }),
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
                : createPluginSurfaceHostApiError(read.errorCode ?? 'file_unavailable', [], describePickedFileNotRead(read.errorCode));
        } finally {
            merged.dispose();
        }
    };
}
