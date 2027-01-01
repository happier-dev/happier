import { RPC_METHODS } from '@happier-dev/protocol/rpc';

export function classifyBulkTransferRpcMethod(method: string): 'init' | 'continue' | 'abort' | undefined {
    switch (method) {
        case RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_INIT:
        case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_INIT:
            return 'init';
        case RPC_METHODS.DAEMON_BULK_TRANSFER_UPLOAD_ABORT:
        case RPC_METHODS.DAEMON_BULK_TRANSFER_DOWNLOAD_ABORT:
            return 'abort';
        default:
            return method.startsWith('daemon.bulkTransfer.') ? 'continue' : undefined;
    }
}
