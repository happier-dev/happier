import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import {
  PreparedTransferRpcRequestV1Schema,
  PreparedTransferRpcResponseV1Schema,
  resolvePreparedTransferRpcPhaseV1,
  type PreparedTransferRpcRequestV1,
  type PreparedTransferRpcResponseV1,
} from '@happier-dev/protocol/machines/transfer/preparedTransferRpcV1';
import type { FiniteCarrierAdmission } from '@happier-dev/transfers';
import { decodeDirectPeerTransferPathKey } from '@/machines/transfer/directPeerTransport/protocol';
import type { RpcHandler, RpcHandlerRegistrar } from '../rpc/types';

function readPreparedTransferOperationId(path: string): string | null {
  const [, , , transferKey, uploadKey] = path.split('/');
  if (transferKey !== 'imports') return decodeDirectPeerTransferPathKey(transferKey ?? '');
  if (!uploadKey) return null;
  try {
    const uploadId = decodeURIComponent(uploadKey);
    return encodeURIComponent(uploadId) === uploadKey ? uploadId : null;
  } catch { return null; }
}

/** Home changes the carrier; the prepared HTTP owner retains capability and settlement admission. */
export function registerMachinePreparedTransferRpcHandlers(params: Readonly<{
  rpcHandlerManager: RpcHandlerRegistrar;
  request: (input: PreparedTransferRpcRequestV1, admission?: FiniteCarrierAdmission) => Promise<PreparedTransferRpcResponseV1>;
  readHomeId?: () => Promise<string | null>;
  rawTransferHandlers?: ReadonlyMap<string, RpcHandler<unknown, unknown>>;
}>): void {
  for (const method of [
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_INIT,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_CHUNK,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_FINALIZE,
    RPC_METHODS.DAEMON_TRANSFER_DOWNLOAD_ABORT,
    RPC_METHODS.DAEMON_TRANSFER_UPLOAD_CHUNK,
    RPC_METHODS.DAEMON_TRANSFER_UPLOAD_FINALIZE,
    RPC_METHODS.DAEMON_TRANSFER_UPLOAD_ABORT,
  ]) {
    params.rpcHandlerManager.registerHandler(method, async (raw: unknown, context) => {
      const rawHandler = params.rawTransferHandlers?.get(method);
      if (rawHandler && !(raw && typeof raw === 'object' && 't' in raw
        && PreparedTransferRpcRequestV1Schema.shape.t.safeParse(raw.t).success)) return await rawHandler(raw, context);
      const parsed = PreparedTransferRpcRequestV1Schema.safeParse(raw);
      if (!parsed.success || resolvePreparedTransferRpcPhaseV1(parsed.data.path, parsed.data.httpMethod, parsed.data.body) !== method) {
        return { error: 'Invalid prepared transfer phase', errorCode: 'invalid_request' };
      }
      const { path } = parsed.data;
      const accountId = context?.machineAdmission?.actorAccountId;
      if (!params.readHomeId || !accountId) {
        return PreparedTransferRpcResponseV1Schema.parse(await params.request(parsed.data));
      }
      const operationId = readPreparedTransferOperationId(path);
      const homeId = await params.readHomeId();
      if (!operationId || !homeId || (context?.verifyMachineAdmissionCurrent && !await context.verifyMachineAdmissionCurrent())) {
        return { error: 'Prepared transfer admission is unavailable', errorCode: 'not_authorized' };
      }
      return PreparedTransferRpcResponseV1Schema.parse(await params.request(parsed.data, { homeId, accountId, grantId: operationId }));
    });
  }
}
