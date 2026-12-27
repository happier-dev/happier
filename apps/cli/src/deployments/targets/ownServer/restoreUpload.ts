import { posix } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentRestoreDestinationV1, DeploymentRestoreNativeRequestV1, DeploymentRestoreNativeResultV1 } from '@happier-dev/deployments';
import type { DeploymentRestoreUploadFormatV1 } from '@happier-dev/deployments/contracts/v1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { configuration } from '@/configuration';
import { readTransferPayloadChunk, type TransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import type { AdmittedDeploymentRestoreUpload } from '@/transfers/targets/deploymentRestoreUpload';
import { admitPsqlInput } from './postgresqlInput';

async function* readUploadChunks(upload: AdmittedDeploymentRestoreUpload, signal: AbortSignal) {
    const source: TransferPayloadSource = { kind: 'native', sizeBytes: upload.sizeBytes,
        manifestHash: `sha256:${upload.sha256}`, readChunk: upload.readChunk };
    let offset = 0;
    while (offset < upload.sizeBytes) {
        signal.throwIfAborted();
        const chunk = await readTransferPayloadChunk({ source, offset,
            length: Math.min(configuration.filesTransferChunkBytes, upload.sizeBytes - offset) });
        if (!chunk.length) throw new PluginError({ code: 'restore_upload_unavailable',
            message: 'The admitted upload reader ended before its complete payload' });
        offset += chunk.length;
        yield chunk;
    }
}

const escapesRoot = (path: string) => posix.isAbsolute(path) || path.split('/').includes('..');

/** A workload writes its own volume, so its archive is untrusted. The image's
 * tar sanitizes names in both its listing and extraction, which hides hostile
 * members, so admission reads the raw headers before any native reader runs.
 * Strict parsing fails on headers it cannot read, and an ignored entry (an
 * unknown type or an oversized extension header) fails too: the native tar
 * might apply it. */
async function admitVolumeArchiveMembers(upload: AdmittedDeploymentRestoreUpload, signal: AbortSignal): Promise<void> {
    const refusal = () => new PluginError({ code: 'backup_integrity_failed',
        message: 'The archive has a member that cannot be restored inside its volume' });
    const { Parser } = await import('tar');
    const parser = new Parser({ strict: true });
    const inspect = () => {
        try {
            for (let event = parser.next(); event; event = parser.next()) {
                if (event.type !== 'entry') continue;
                const { entry } = event;
                const path = entry.path.replace(/\/+$/u, '');
                const link = entry.linkpath;
                if (entry.ignore || escapesRoot(path)
                    || entry.type === 'Link' && (!link || escapesRoot(link))
                    || entry.type === 'SymbolicLink' && (!link || escapesRoot(posix.join(posix.dirname(path), link))
                        || posix.isAbsolute(link))) throw refusal();
            }
        } catch {
            throw refusal();
        }
    };
    const consume = async (archive: AsyncIterable<Uint8Array>) => {
        for await (const chunk of archive) {
            signal.throwIfAborted();
            parser.push(chunk);
            inspect();
        }
        parser.end();
        inspect();
    };

    // Detect gzip before the raw parser with the same admitted bytes used for inspection.
    const source = readUploadChunks(upload, signal);
    const head: Buffer[] = [];
    let headBytes = 0;
    try {
        while (headBytes < 2) {
            const chunk = await source.next();
            if (chunk.done) break;
            head.push(chunk.value);
            headBytes += chunk.value.length;
        }
        const prefix = Buffer.concat(head, headBytes);
        async function* archive() {
            yield prefix;
            yield* source;
        }
        if (prefix[0] === 0x1f && prefix[1] === 0x8b) {
            await pipeline(Readable.from(archive()), createGunzip(), consume, { signal }).catch(error => {
                if (typeof error?.code === 'string' && error.code.startsWith('Z_')) throw refusal();
                throw error;
            });
        } else {
            await consume(archive());
        }
    } finally {
        await source.return(undefined);
    }
}

/** Finite transfer owns bytes and scope. The destination's actual tool/grammar
 * owns format admission, before a safety backup or destination mutation. */
export async function admitOwnServerRestoreUpload(input: Readonly<{
    upload: AdmittedDeploymentRestoreUpload; operationId: string;
    destination: DeploymentRestoreDestinationV1;
    signal: AbortSignal;
    execute(request: DeploymentRestoreNativeRequestV1): Promise<DeploymentRestoreNativeResultV1>;
}>): Promise<DeploymentRestoreUploadFormatV1> {
    if (input.destination.adapter === 'sqlite-v1') {
        const result = await input.execute({ kind: 'sqliteStage', destination: input.destination, operationId: input.operationId,
            source: { kind: 'upload', transferId: input.upload.transferId, sizeBytes: input.upload.sizeBytes, sha256: input.upload.sha256 } });
        if (result.kind !== 'completed') throw new PluginError({ code: 'outcome_unknown', message: 'The SQLite preflight did not settle' });
        if (result.exitCode !== 0) throw new PluginError({ code: 'backup_integrity_failed', message: 'The SQLite API refused the uploaded database' });
        return 'sqlite';
    }
    if (input.destination.adapter === 'volume-v1') {
        await admitVolumeArchiveMembers(input.upload, input.signal);
        const result = await input.execute({ kind: 'volumeArchive', mode: 'list', source: { kind: 'upload',
            transferId: input.upload.transferId, sizeBytes: input.upload.sizeBytes, sha256: input.upload.sha256 } });
        if (result.kind !== 'completed') throw new PluginError({ code: 'deployment_operation_not_started', message: 'The archive preflight did not settle' });
        if (result.exitCode !== 0) throw new PluginError({ code: 'backup_integrity_failed', message: 'The native TAR reader refused the archive',
            details: projectNativeJsonValueForTransport({ nativeFailure: { exitCode: result.exitCode, stderr: result.stderr, stderrTruncated: result.stderrTruncated } }) });
        return 'volumeTar';
    }
    if (input.destination.adapter !== 'postgres-v1') throw new PluginError({ code: 'unsupported_action',
        message: 'The selected destination has no native upload adapter' });
    const source: TransferPayloadSource = { kind: 'native', sizeBytes: input.upload.sizeBytes,
        manifestHash: `sha256:${input.upload.sha256}`, readChunk: input.upload.readChunk };
    // This prefix only selects the proving tool; it is never format proof.
    const prefixChunks: Buffer[] = [];
    const prefixLength = Math.min(5, input.upload.sizeBytes);
    let prefixOffset = 0;
    while (prefixOffset < prefixLength) {
        input.signal.throwIfAborted();
        const chunk = await readTransferPayloadChunk({ source, offset: prefixOffset, length: prefixLength - prefixOffset });
        if (!chunk.length) throw new PluginError({ code: 'restore_upload_unavailable',
            message: 'The admitted upload reader ended before its complete payload' });
        prefixChunks.push(chunk);
        prefixOffset += chunk.length;
    }
    const prefix = Buffer.concat(prefixChunks);
    if (prefix.equals(Buffer.from('PGDMP'))) {
        const result = await input.execute({ kind: 'restoreUpload', source: { kind: 'upload',
            transferId: input.upload.transferId, sizeBytes: input.upload.sizeBytes, sha256: input.upload.sha256 },
            consumer: { mode: 'exec', service: input.destination.service, argv: ['pg_restore', '--list'], environmentOverrides: {} } });
        if (result.kind !== 'completed') throw new PluginError({ code: 'deployment_operation_not_started',
            message: 'The archive format preflight did not settle' });
        if (result.exitCode !== 0) throw new PluginError({ code: 'backup_integrity_failed',
            message: 'The native archive reader refused the uploaded archive',
            details: projectNativeJsonValueForTransport({ nativeFailure: { exitCode: result.exitCode, stderr: result.stderr, stderrTruncated: result.stderrTruncated } }) });
        return 'postgresCustom';
    }
    await admitPsqlInput(readUploadChunks(input.upload, input.signal), 'dump');
    return 'postgresSql';
}
