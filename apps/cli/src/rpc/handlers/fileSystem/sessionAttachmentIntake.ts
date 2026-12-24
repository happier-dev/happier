import type { HostRequesterExecutionIdentity } from '@/daemon/agentIsolation/agentIsolationLaunchPolicy';
import type { FilesystemEffectChannel } from './filesystemEffectChannel';
import type { FilesystemEffectConfiguration } from './filesystemEffectOperation';
import type { RpcHandlerRegistrar } from '@/api/rpc/types';
import type { TransferSessionStore } from '@happier-dev/transfers/node';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

/** Closed Session host composition, never supplied by an RPC caller. */
export type SessionAttachmentRequester = Readonly<{
    sessionId: string;
    homeServerIdentityId: string;
    identity: Extract<HostRequesterExecutionIdentity, { kind: 'isolated' }>;
}>;

export type SessionAttachmentNativeRuntime = Readonly<{
    requester: SessionAttachmentRequester;
    workingDirectory: string;
    prepareFilesystemEffect(configuration: FilesystemEffectConfiguration, signal?: AbortSignal): Promise<FilesystemEffectChannel>;
}>;

/** Without a native worker the Agent runs as this process's own user, so the Session takes the files itself. */
export type SessionAttachmentRuntime = SessionAttachmentNativeRuntime
    | Readonly<{ requester: SessionAttachmentRequester; prepareFilesystemEffect?: undefined }>;

/** This transport consumes the receiver's admission; native transfer handlers
 * remain the sole owners of paths, upload state and issued handles. */
export function createSessionAttachmentNativeRegistrar(input: Readonly<{
    delegate: RpcHandlerRegistrar;
    readRuntime?: () => SessionAttachmentRuntime | null | undefined;
    configuration: Pick<FilesystemEffectConfiguration, 'sessionAttachment' | 'sessionRpcTransferMaxBytes'>;
    store: TransferSessionStore;
}>) {
    let channel: Readonly<{ requester: SessionAttachmentRequester; opened: Promise<FilesystemEffectChannel> }> | undefined;
    const registrar: RpcHandlerRegistrar = {
        registerHandler(method, localHandler) {
            input.delegate.registerHandler(method, async (request, context) => {
                const runtime = input.readRuntime?.();
                if (!channel && !runtime?.prepareFilesystemEffect) return await localHandler(request, context);
                context?.signal.throwIfAborted();
                if (!channel && runtime?.prepareFilesystemEffect) channel = { requester: runtime.requester,
                    opened: runtime.prepareFilesystemEffect({ ...input.configuration,
                        workingDirectory: runtime.workingDirectory,
                        accessPolicy: { kind: 'restrictedRoots', roots: [runtime.workingDirectory] },
                    }).catch(error => {
                        channel = undefined;
                        throw error;
                    }),
                };
                // The closed host-selected worker emits this private projection.
                // It is not caller input and grants no path-based read authority.
                const result = await (await channel!.opened).request({ kind: 'rpc', method, input: request }) as Readonly<{
                    response: Awaited<ReturnType<typeof localHandler>>;
                    issuedAttachment?: NonNullable<ReturnType<TransferSessionStore['getIssuedAttachment']>>;
                }>;
                const issued = result.issuedAttachment;
                if (issued) input.store.issueAttachment({ ...issued, uploadId: issued.handle.id, sessionId: issued.handle.sessionId });
                return result.response;
            });
        },
    };
    return { registrar, readRequester(method: string, actorAccountId?: string): SessionAttachmentRequester | null | undefined {
        const runtime = input.readRuntime?.();
        // Without a native worker only the start's own person is admitted here; this computer's own rule decides anybody else.
        if (!channel && runtime && !runtime.prepareFilesystemEffect
            && runtime.requester.identity.requester.accountId !== actorAccountId) return undefined;
        // New uploads need a bound runtime. Continuations and issued-handle
        // reads keep the exact requester of the surviving native worker.
        if (method === RPC_METHODS.DAEMON_TRANSFER_UPLOAD_INIT && channel && !runtime) return null;
        return channel?.requester ?? runtime?.requester;
    }, async dispose() {
        // A failed open already refused its RPC and has no retained channel.
        await channel?.opened.then(opened => opened.dispose(), () => undefined);
    } };
}
