import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { DatabaseOperationInputV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { normalizeSqliteStatement } from '@happier-dev/databases/sqlite';
import { cancelled, connectionUnavailable, type SqliteWorkerData, type SqliteWorkerRequest, type SqliteWorkerResponse } from './sqliteWorker.js';

export interface SqliteConnection {
    normalizeStatementShape(sql: string): string;
    execute(input: DatabaseOperationInputV1, signal?: AbortSignal): Promise<DatabaseOperationResultV1>;
    close(): Promise<void>;
}

export async function openSqliteConnection(filePath: string, options: { readOnly: boolean }): Promise<SqliteConnection> {
    // This specifier resolves only in Workbench's package. The "#database-workbench-sqlite" import
    // in package.json keeps this module there; a shared host chunk could not find the worker.
    const packageRequire = createRequire(import.meta.url);
    const workerUrl = pathToFileURL(packageRequire.resolve('#database-workbench-sqlite-worker'));
    const worker = new Worker(workerUrl, {
        workerData: { kind: 'happier.database-workbench.sqlite', filePath, readOnly: options.readOnly } satisfies SqliteWorkerData,
    });
    let closed = false; let exited = false; let failure: unknown;
    let activeCancellation: Int32Array | undefined;
    let sequence = Promise.resolve(); let closePromise: Promise<void> | undefined;
    worker.on('error', error => { failure = error; closed = true; });
    const exit = new Promise<void>(resolve => worker.once('exit', () => { exited = true; closed = true; resolve(); }));
    const exchange = (request?: SqliteWorkerRequest) => new Promise<SqliteWorkerResponse>((resolve, reject) => {
        if (failure || exited) { reject(failure ?? new Error('SQLite worker closed')); return; }
        const cleanup = () => { worker.off('message', message); worker.off('error', error); worker.off('exit', ended); };
        const message = (response: SqliteWorkerResponse) => { cleanup(); resolve(response); };
        const error = (cause: unknown) => { cleanup(); reject(cause); };
        const ended = () => { cleanup(); reject(new Error('SQLite worker closed')); };
        worker.once('message', message); worker.once('error', error); worker.once('exit', ended);
        try { if (request) worker.postMessage(request); } catch (cause) { cleanup(); reject(cause); }
    });
    try {
        const response = await exchange();
        if (response.kind === 'open_error') {
            const missing = response.nativeErrorCode === 'ENOENT';
            const code = missing ? 'database_target_unavailable' : 'database_engine_error';
            throw new PluginError({
                code,
                message: missing
                    ? 'Happier couldn’t find the SQLite file on this Machine. Check the file path and try again.'
                    : 'Happier couldn’t open the SQLite database. Check that the selected file is a readable SQLite database.',
                failureCause: {
                    phase: 'database.connection.open', errorClass: 'Error', errorCode: code,
                    httpStatus: null,
                    ...(response.nativeErrorCode === undefined ? {} : { nativeErrorCode: response.nativeErrorCode }),
                },
            });
        }
        if (response.kind !== 'ready') throw new Error('SQLite worker did not open');
    } catch (error) { await exit; throw error; }
    return {
        normalizeStatementShape: sql => normalizeSqliteStatement(sql).shape,
        execute(input, signal) {
            // Preserve the native connection's serial operation order without
            // sharing cancellation between queued requests.
            const operation = sequence.then(async () => {
                if (closed) return connectionUnavailable();
                if (signal?.aborted) return cancelled();
                const cancellation = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
                const abort = () => { Atomics.store(cancellation, 0, 1); };
                activeCancellation = cancellation;
                signal?.addEventListener('abort', abort, { once: true });
                if (signal?.aborted) abort();
                try {
                    const response = await exchange({ kind: 'execute', input, cancellation: cancellation.buffer as SharedArrayBuffer });
                    // The worker decides cancellation before COMMIT. A later
                    // AbortSignal cannot reinterpret an already-settled write.
                    return response.kind === 'result' ? response.result : connectionUnavailable();
                } catch { return connectionUnavailable(); }
                finally { signal?.removeEventListener('abort', abort); activeCancellation = undefined; }
            });
            sequence = operation.then(() => undefined, () => undefined);
            return operation;
        },
        close() {
            if (closePromise) return closePromise;
            closed = true;
            if (activeCancellation) Atomics.store(activeCancellation, 0, 1);
            closePromise = sequence.then(async () => {
                if (!exited && !failure) await exchange({ kind: 'close' });
                await exit;
            });
            return closePromise;
        },
    };
}
