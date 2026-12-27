import { isPluginErrorData, restorePluginErrorFromWire } from '@happier-dev/protocol/plugins/errors';
import { MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { createRpcCallError } from '@happier-dev/protocol/rpcErrors';
import { isMachineRpcTimeoutError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { PENDING_NATIVE_ANSWER_UNSUPPORTED } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { markRpcRequestDisposition } from './rpcDisposition.js';

export type SocketRpcContent =
  | Readonly<{ mode: 'plain' }>
  | Readonly<{ mode: 'e2ee'; responseContentVersion?: 1; cipher: Readonly<{
      encryptRaw(value: unknown, contentVersion?: 1): Promise<string>;
      decryptRaw(ciphertext: string): Promise<unknown | null>;
    }> }>;

export type SocketRpcRequestBinding = Readonly<{ method: string; callId: string }>;
export type DecodedSocketRpcRequest = Readonly<{ params: unknown; callId: string | null }>;

function acknowledgementError(
  error: string, errorCode?: string, failureCause?: unknown, details?: unknown, effectAttempted?: unknown,
  answeringClients?: unknown, machineAvailabilityDiagnostic?: unknown, refusedByHome = false,
) {
  const failure = createRpcCallError({ error, errorCode, failureCause, effectAttempted, machineAvailabilityDiagnostic,
    details: errorCode === RPC_ERROR_CODES.CLIENT_AMBIGUOUS ? { clients: answeringClients } : details });
  // Only the Home can establish that an unavailable target refused before dispatch.
  const refusedBeforeExecution = errorCode !== RPC_ERROR_CODES.OUTCOME_UNKNOWN
    && (Object.values(RPC_ERROR_CODES).some(code => code === errorCode)
      || (refusedByHome && effectAttempted === false
        && (errorCode === 'target_unavailable' || errorCode === PENDING_NATIVE_ANSWER_UNSUPPORTED))
      || (machineAvailabilityDiagnostic !== undefined
        && MachineAvailabilityDiagnosticV1Schema.safeParse(machineAvailabilityDiagnostic).success));
  return refusedBeforeExecution ? markRpcRequestDisposition(failure, 'notSent') : failure;
}
function updateRequired(): Error {
  return createRpcCallError({ error: 'Encrypted RPC binding is unavailable or invalid; update all Happier components', errorCode: RPC_ERROR_CODES.UPDATE_REQUIRED });
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isCallId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}
async function open(content: Extract<SocketRpcContent, { mode: 'e2ee' }>, value: unknown): Promise<Record<string, unknown>> {
  if (typeof value !== 'string') throw updateRequired();
  let opened: unknown;
  try { opened = await content.cipher.decryptRaw(value); } catch (error) {
    // The cipher adapter may also enforce the caller's lifetime. Its timeout or
    // cancellation says nothing about the authenticity/version of the ciphertext.
    if (isMachineRpcTimeoutError(error) || error instanceof Error && error.name === 'AbortError') throw error;
    throw updateRequired();
  }
  if (!isRecord(opened) || opened.v !== 2 || !isCallId(opened.c)) throw updateRequired();
  return opened;
}
async function encodeParams(content: SocketRpcContent, value: unknown, binding: SocketRpcRequestBinding): Promise<unknown> {
  if (content.mode === 'plain') return value;
  if (!isCallId(binding.callId)) throw updateRequired();
  return content.cipher.encryptRaw({ v: 2, k: 'req', m: binding.method, c: binding.callId, p: value });
}
async function decodeRequestParams(content: SocketRpcContent, value: unknown, method: string): Promise<DecodedSocketRpcRequest> {
  if (content.mode === 'plain') return { params: value, callId: null };
  const opened = await open(content, value);
  if (opened.k !== 'req' || opened.m !== method || Object.keys(opened).some(key => !['v', 'k', 'm', 'c', 'p'].includes(key))) throw updateRequired();
  return { params: opened.p, callId: opened.c as string };
}
async function encodeResponse(content: SocketRpcContent, value: unknown, callId: string | null, contentVersion?: 1): Promise<unknown> {
  if (content.mode === 'plain') return value;
  // Before a request can be authenticated, only a typed refusal can be returned.
  // The relay can already refuse delivery; this carrier never establishes success.
  if (callId === null && isRecord(value) && typeof value.error === 'string' && typeof value.errorCode === 'string') return value;
  if (!isCallId(callId)) throw updateRequired();
  const response = { v: 2, k: 'res', c: callId, r: value };
  return contentVersion === 1 ? content.cipher.encryptRaw(response, contentVersion) : content.cipher.encryptRaw(response);
}
function interpretDecodedResult(value: unknown): unknown {
  if (isPluginErrorData(value)) throw restorePluginErrorFromWire(value);
  return value;
}
async function decodeResult(content: SocketRpcContent, acknowledgement: unknown, callId: string): Promise<unknown> {
  if (!acknowledgement || typeof acknowledgement !== 'object') throw createRpcCallError({ error: 'Invalid RPC acknowledgement' });
  const ack = acknowledgement as { ok?: unknown; result?: unknown; error?: unknown; errorCode?: unknown; failureCause?: unknown; details?: unknown; effectAttempted?: unknown; answeringClients?: unknown; machineAvailabilityDiagnostic?: unknown };
  if (ack.ok === true) {
    if (content.mode === 'plain') return interpretDecodedResult(ack.result);
    if (isRecord(ack.result) && typeof ack.result.error === 'string' && typeof ack.result.errorCode === 'string') {
      throw acknowledgementError(ack.result.error, ack.result.errorCode, ack.result.failureCause, ack.result.details, ack.result.effectAttempted, ack.result.answeringClients);
    }
    const opened = await open(content, ack.result);
    if (opened.k !== 'res' || opened.c !== callId || Object.keys(opened).some(key => !['v', 'k', 'c', 'r'].includes(key))) throw updateRequired();
    return interpretDecodedResult(opened.r);
  }
  throw acknowledgementError(
    typeof ack.error === 'string' ? ack.error : 'RPC call failed',
    typeof ack.errorCode === 'string' ? ack.errorCode : undefined,
    ack.failureCause,
    ack.details,
    ack.effectAttempted,
    ack.answeringClients,
    ack.ok === false ? ack.machineAvailabilityDiagnostic : undefined,
    ack.ok === false,
  );
}
/** Responders encode their raw result; the relay owns the outer acknowledgement. */
export const socketRpcCodec = Object.freeze({ encodeParams, decodeResult, decodeRequestParams, encodeResponse });
