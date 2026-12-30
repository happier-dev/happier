import { createHash, randomUUID } from 'node:crypto';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import type { WorktreeEnvironmentServiceV1 } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { TransferSessionStore } from '@happier-dev/transfers/node';
import type { WorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import type { PluginInvocationServicesSeed } from '@/plugins/runtime/invocation/services/types';
import { logger } from '@/ui/logger';

type TransferRead = Parameters<NonNullable<WorktreeEnvironmentServiceV1['readTransfer']>>[0];
type TransferClose = Parameters<NonNullable<WorktreeEnvironmentServiceV1['closeTransfer']>>[0];
type AdmittedCheckout = NonNullable<Awaited<ReturnType<NonNullable<WorktreeEnvironmentServiceV1['admitCheckout']>>>>;
type Cleanup = Parameters<NonNullable<PluginInvocationServicesSeed['retainCleanup']>>[0];
export type WorktreeReadTransfers = Readonly<{
    read(context: ActionExecutorContext, input: TransferRead): ReturnType<NonNullable<WorktreeEnvironmentServiceV1['readTransfer']>>;
    close(context: ActionExecutorContext, input: TransferClose): Promise<void>;
}>;

function custody(context: ActionExecutorContext): string | undefined {
    const binding = context.externalActionExecutionAuthorization?.binding;
    const admission = context.machineAdmission;
    const accountId = admission?.actorAccountId ?? binding?.accountId;
    const home = binding?.serverIdentityId ?? context.serverIdentityId ?? context.serverId;
    const machineId = admission?.machineId ?? binding?.machineId;
    const installationId = admission?.installationId ?? binding?.installationId;
    return accountId && home && machineId && installationId ? JSON.stringify([home, accountId, machineId, installationId]) : undefined;
}
export function createWorktreeCheckoutCustodyError(): PluginError {
    return new PluginError({ code: 'filesystem_identity_custody_unavailable', message: 'Requester-bound checkout access is unavailable' });
}

function unavailable(): never { throw new PluginError({ code: 'source_unavailable', message: 'The checkout transfer is no longer active.' }); }

/** Uses the Machine's existing finite download store, expiry and shutdown owner.
 * Promotion transfers the initializer's native cleanup and cancellation lifetime;
 * continuations compare admitted requester custody rather than re-reading Home. */
export function createWorktreeReadTransferHost(store: TransferSessionStore): WorktreeReadTransfers & Readonly<{
    open(input: Readonly<{ context: ActionExecutorContext; signal: AbortSignal;
        retainCleanup: NonNullable<PluginInvocationServicesSeed['retainCleanup']>;
        open(signal: AbortSignal, retainCleanup: NonNullable<PluginInvocationServicesSeed['retainCleanup']>): Promise<WorktreeCheckout | undefined>;
    }>): Promise<AdmittedCheckout | undefined>;
}> {
    return {
        async open(input) {
            const controller = new AbortController();
            let confirmingWrites = 0;
            const cancel = () => {
                if (confirmingWrites === 0) controller.abort(input.signal.reason);
            };
            input.signal.addEventListener('abort', cancel, { once: true });
            if (input.signal.aborted) cancel();
            const cleanups: Cleanup[] = [];
            let promoted = false;
            let disposed = false;
            const dispose = async () => {
                if (disposed) return;
                disposed = true;
                input.signal.removeEventListener('abort', cancel);
                controller.abort();
                const results = await Promise.allSettled(cleanups.map(value => value.dispose()));
                const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
                if (failures.length) throw new AggregateError(failures.map(value => value.reason), 'Checkout transfer cleanup failed');
            };
            input.retainCleanup({ dispose: async () => { if (!promoted) await dispose(); } });
            try {
                controller.signal.throwIfAborted();
                const checkout = await input.open(controller.signal, value => { cleanups.push(value); });
                if (!checkout) { await dispose(); return undefined; }
                const ownerCustody = custody(input.context);
                const replaceFile = checkout.replaceFile;
                return { ...checkout, ...(replaceFile ? {
                    async replaceFile({ confirmOnError, ...write }: Parameters<typeof replaceFile>[0]) {
                        if (!confirmOnError) return replaceFile(write);
                        input.signal.throwIfAborted();
                        // Keep this write and its one outcome check on the admitted channel through Stop.
                        confirmingWrites++;
                        try {
                            return await replaceFile(write);
                        } catch (error) {
                            const [observed] = await checkout.readFiles([write.path]).catch(() => []);
                            const hash = observed && createHash('sha256').update(observed).digest('hex');
                            if (hash === createHash('sha256').update(write.bytes).digest('hex')) return { success: true as const, hash };
                            throw error;
                        } finally {
                            confirmingWrites--;
                            if (input.signal.aborted && !promoted) cancel();
                        }
                    },
                } : {}), ...(checkout.readFileRange ? {
                    async openReadTransfer({ paths }: Readonly<{ paths: readonly string[] }>) {
                        controller.signal.throwIfAborted();
                        if (!ownerCustody) throw createWorktreeCheckoutCustodyError();
                        if (promoted || disposed) return unavailable();
                        const selected = new Set(paths);
                        const id = randomUUID();
                        store.retainNativeSession('download', id, {
                            promote() {
                                input.signal.throwIfAborted();
                                promoted = true;
                                input.signal.removeEventListener('abort', cancel);
                            },
                            async verifyInvocation(value) {
                                // The context is supplied only by the invocation bridge, never plugin input.
                                if (!value || typeof value !== 'object' || custody(value as ActionExecutorContext) !== ownerCustody) {
                                    throw new PluginError({ code: 'FILESYSTEM_TRANSFER_SCOPE_MISMATCH', message: 'Transfer belongs to another requester.' });
                                }
                            },
                            async invoke(_method, value) {
                                const request = value as TransferRead; // Host-private typed continuation, not a wire decoder.
                                if (!selected.has(request.path)) throw new PluginError({ code: 'access_denied' });
                                controller.signal.throwIfAborted();
                                return checkout.readFileRange!({ path: request.path, offset: request.offset, length: request.length });
                            }, dispose,
                        });
                        return { id };
                    },
                } : {}) };
            } catch (error) {
                await dispose().catch(() => logger.warn('[worktree-transfer] Initializer cleanup failed beside the original failure'));
                throw error;
            }
        },
        async read(context, input) {
            store.cleanupExpiredBestEffort();
            const retained = store.beginNativeSessionOperation('download', input.id);
            if (!retained) return unavailable();
            try {
                await retained.owner.verifyInvocation(context);
                const result = await retained.owner.invoke('worktree.read', input);
                store.refreshDownloadExpiry(input.id);
                if (result === undefined) return undefined;
                if (result && typeof result === 'object' && 'bytes' in result && result.bytes instanceof Uint8Array
                    && 'sizeBytes' in result && typeof result.sizeBytes === 'number') return { bytes: result.bytes, sizeBytes: result.sizeBytes };
                return unavailable();
            } finally { retained.release(); }
        },
        async close(context, input) {
            const retained = store.beginNativeSessionOperation('download', input.id);
            if (!retained) return;
            try { await retained.owner.verifyInvocation(context); }
            finally { retained.release(); }
            await store.closeDownloadSession(input.id);
        },
    };
}
