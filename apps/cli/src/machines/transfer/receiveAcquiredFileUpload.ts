import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHappierTempDir, removeHappierTempDirAsync } from '@happier-dev/cli-common/tempDirs';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { FilesystemPreparedImportSchema, type FileUploadSourceV1, type FilesystemUploadOutput } from '@happier-dev/protocol/actions/filesystemActionFamily';

import { logger } from '@/ui/logger';
import type { DirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { readFilesystemTransferErrorCode, type PreparedFilesystemTransferScope } from './preparedFilesystemTransferScope';

/** Bind a selected upload after signed Action ingress admits the exact requester. */
export function createSignedFileUploadReceiver(input: Readonly<{
    lifecycle: Parameters<typeof receiveAcquiredFileUpload>[0]['lifecycle'];
    context: ActionExecutorContext;
    machineId: string;
    installationId: string | null | undefined;
    isHomeCurrent: () => Promise<boolean>;
}>): ActionExecutorContext['receiveFileUpload'] {
    const { context, machineId, installationId } = input;
    const binding = context.externalActionExecutionAuthorization?.binding;
    if (!binding || binding.actionId !== ACTION_INVOKE_ACTION_ID_V1 || binding.machineId !== machineId
        || binding.installationId !== installationId || binding.target.kind !== 'machine' || binding.target.machineId !== machineId
        || context.externalActionTarget?.kind !== 'machine' || context.externalActionTarget.machineId !== machineId
        || (binding.restrictedTarget && binding.accountId !== binding.custodianAccountId)
        || (binding.admittedMachineRole !== 'use' && binding.admittedMachineRole !== 'manage')) return undefined;
    return async (source, options) => {
        if (!await input.isHomeCurrent()) {
            throw new PluginError({ code: 'filesystem_transfer_custody_required', message: 'File upload custody is unavailable.' });
        }
        return await receiveAcquiredFileUpload({ lifecycle: input.lifecycle, source, requesterAccountId: binding.accountId, ...options });
    };
}

/** The incumbent transfer owns the private payload until it settles. Only the Action can use the bytes. */
export async function receiveAcquiredFileUpload(input: Readonly<{
    lifecycle: Pick<DirectTransferServerLifecycle, 'prepareImportSession' | 'waitForImportTransferSettlement' | 'abortImportSession'>;
    source: FileUploadSourceV1;
    requesterAccountId: string;
    signal: AbortSignal;
    retirementSignal: AbortSignal;
    operationAcceptance: NonNullable<ActionExecutorContext['operationAcceptance']>;
}>): Promise<Uint8Array> {
    const signal = AbortSignal.any([input.signal, input.retirementSignal]);
    const { source, lifecycle, operationAcceptance } = input;
    signal.throwIfAborted();
    const directory = createHappierTempDir({ purpose: 'file-upload-source' });
    const path = join(directory, 'payload');
    const scope = { kind: 'acquired', sourceId: source.sourceId, requesterAccountId: input.requesterAccountId,
        assertCurrentAuthority: async () => { signal.throwIfAborted(); } } satisfies PreparedFilesystemTransferScope;
    try {
        const prepared = await lifecycle.prepareImportSession({ t: 'session_file_upload_v1', workingDirectory: directory, path,
            sizeBytes: source.sizeBytes, sha256: source.sha256, overwrite: false }, scope, directory, true);
        const settlement = lifecycle.waitForImportTransferSettlement(prepared.uploadId, scope);
        const cancel = () => { void lifecycle.abortImportSession({ uploadId: prepared.uploadId }, scope).catch(() => {
            logger.warn('Could not abort the acquired file import');
        }); };
        signal.addEventListener('abort', cancel, { once: true });
        if (signal.aborted) cancel();
        try {
            if (!signal.aborted) operationAcceptance.accept({ success: true, status: 'accepted', operationId: operationAcceptance.operationId,
                sourceId: source.sourceId, prepared: FilesystemPreparedImportSchema.parse({ ...prepared, destDisplayPath: 'selected file' }),
            } satisfies FilesystemUploadOutput);
            const result = await settlement;
            if (!result.success) throw new PluginError({ code: result.errorCode ?? 'filesystem_transfer_failed', message: result.error });
            return await readFile(path, { signal });
        } finally {
            signal.removeEventListener('abort', cancel);
        }
    } catch (error) {
        if (error instanceof PluginError) throw error;
        throw new PluginError({ code: readFilesystemTransferErrorCode(error, 'filesystem_transfer_failed'),
            message: 'The selected file could not be received.' });
    } finally {
        await removeHappierTempDirAsync(directory).catch(() => { logger.warn('Could not remove the acquired file staging directory'); });
    }
}
