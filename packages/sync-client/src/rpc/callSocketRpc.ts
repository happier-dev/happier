import { SocketRpcWorkflowProjectFilesCopyV1Schema, type SocketRpcWorkflowProjectFilesCopyV1 } from '@happier-dev/protocol/socketRpc';
import { createRequestOrigin, encodeRequestOrigin, type RequestOrigin } from '@happier-dev/protocol/telemetryRequestOrigin';
import { isPluginError } from '@happier-dev/protocol/plugins/errors';
import { resolveSessionBrowserRpcCapabilityV1, resolveSocketRpcSessionAuthorization, SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS, SocketRpcTimeoutMsSchema } from '@happier-dev/protocol/socketRpc';
import { ANSWERING_CLIENT_RPC_PREFIX_V1, SocketRpcAnsweringClientV1Schema, type SocketRpcAnsweringClientV1 } from '@happier-dev/protocol/socketRpc';
import type { SocketRpcAuthorizationContext } from '@happier-dev/protocol/socketRpc';
import { SOCKET_RPC_EVENTS, SessionTransferRoutingV1Schema, SocketRpcSessionActionAuthorizationContextSchema, WorkspaceSyncSourceRoutingV1Schema, WorkspaceSyncTargetRoutingV1Schema, WorkspaceSyncSourceWriterTargetRoutingV1Schema, isSessionActionRpcMethodV1 } from '@happier-dev/protocol/socketRpc';
import type { SessionTransferRoutingV1, SocketRpcRequestPayload, WorkspaceSyncSourceRoutingV1, WorkspaceSyncTargetRoutingV1, WorkspaceSyncSourceWriterTargetRoutingV1 } from '@happier-dev/protocol/socketRpc';
import { socketRpcCodec, type SocketRpcContent } from './socketRpcCodec.js';
import { markRpcRequestDisposition, readRpcRequestDisposition } from './rpcDisposition.js';
import { createSocketRpcAbortError, createSocketRpcRequestId, isSocketIoAckTimeoutError, issueSocketRpcCallWithCancellation, raceSocketIoAckTimeout } from './socketRpcCancellation.js';
import type { ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { readStructuredMessageActionRoutingV1 } from '@happier-dev/protocol/plugins/actions/daemonInvocationV1';
import { createRpcCallError, readRpcErrorCode, RpcError, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readOriginalActionEnvelopeMachineRpcKindV1, supportsSocketRpcResponseContentV1 } from '@happier-dev/protocol/socketRpc';
import { WorkspaceSyncSourceExecutionV1Schema, WorkspaceSyncSeedRoutingV1Schema,
  type WorkspaceSyncSourceExecutionV1, type WorkspaceSyncSeedRoutingV1 } from '@happier-dev/protocol/socketRpc';
import { SocketRpcContinuationDeliveryV1Schema, type SocketRpcContinuationReturnV1 } from '@happier-dev/protocol/socketRpc';

export type SocketRpcAckScope<Event extends string = string> = Readonly<{
  emit?(event: Event, ...args: unknown[]): unknown;
  emitWithAck?(event: Event, ...args: unknown[]): Promise<unknown>;
}>;

type CancelEvent = typeof SOCKET_RPC_EVENTS.CANCEL;
type CallEvent = typeof SOCKET_RPC_EVENTS.CALL;
type ContinuationEvent = typeof SOCKET_RPC_EVENTS.CONTINUATION;

type SocketRpcAckTransport<Event extends string = string> = SocketRpcAckScope<Event> & Readonly<{
  connected?: boolean;
  emit(event: Event | CancelEvent, ...args: unknown[]): unknown;
  timeout?(timeoutMs: number): SocketRpcAckScope<Event>;
  /** Retain a pooled transport independently of its logical caller until native ACK settlement. */
  retain?(): () => void;
}>;

export type SocketRpcSocket = SocketRpcAckTransport<CallEvent> & Readonly<{
  emit(event: CallEvent | CancelEvent | ContinuationEvent, ...args: unknown[]): unknown;
  on?(event: ContinuationEvent, listener: (...args: unknown[]) => void): unknown;
  off?(event: ContinuationEvent, listener: (...args: unknown[]) => void): unknown;
}>;

export type SocketRpcContinuationCall = (params: unknown) => Promise<unknown>;
export type SocketRpcContinuationHandler = ((params: unknown, call: SocketRpcContinuationCall) => Promise<unknown>) & { dispose?(): void };

/** A live call's existing codec and relay-selected peer; no operation or credential is created. */
export function createSocketRpcContinuation(input: Readonly<{
  socket: SocketRpcSocket; requestId: string; method: string; content: SocketRpcContent;
  returnTo?: SocketRpcContinuationReturnV1; signal?: AbortSignal; onRequest: SocketRpcContinuationHandler;
}>) {
  if (!input.socket.on || !input.socket.off) throw new Error('RPC continuation transport is unavailable');
  let selectedSocketId = input.returnTo?.socketId;
  let disposed = false;
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: unknown): void }>();
  const send = (callId: string, params: unknown, reply?: true, notification?: true) => input.socket.emit(SOCKET_RPC_EVENTS.CONTINUATION, {
    requestId: input.requestId, callId, params, ...(reply ? { reply } : {}), ...(notification ? { notification } : {}),
    ...(input.returnTo ? { returnTo: input.returnTo } : {}),
  });
  const notify = async (value: unknown): Promise<void> => {
    if (disposed || !selectedSocketId) throw createSocketRpcAbortError();
    const callId = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const encoded = await socketRpcCodec.encodeParams(input.content, value, { method: input.method, callId });
    if (!disposed) send(callId, encoded, undefined, true);
  };
  const call: SocketRpcContinuationCall = async value => {
    if (disposed || !selectedSocketId || input.signal?.aborted) throw createSocketRpcAbortError();
    const callId = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    const encoded = await socketRpcCodec.encodeParams(input.content, value, { method: input.method, callId });
    if (disposed || input.signal?.aborted) throw createSocketRpcAbortError();
    const ack = await new Promise<unknown>((resolve, reject) => {
      pending.set(callId, { resolve, reject });
      try { send(callId, encoded); } catch (error) { pending.delete(callId); reject(error); }
    });
    return socketRpcCodec.decodeResult(input.content, ack, callId);
  };
  const listener = (value: unknown) => {
    const delivery = SocketRpcContinuationDeliveryV1Schema.safeParse(value);
    if (!delivery.success || delivery.data.requestId !== input.requestId || disposed) return;
    if ('closed' in delivery.data) { dispose(); return; }
    if ('selectedSocketId' in delivery.data) {
      // Only the relay emits selection deliveries; callers submit frame schema instead.
      if (!input.returnTo && selectedSocketId === undefined) selectedSocketId = delivery.data.selectedSocketId;
      return;
    }
    if (delivery.data.senderSocketId !== selectedSocketId) return;
    const frame = delivery.data;
    if (frame.reply) {
      const waiter = pending.get(frame.callId);
      if (waiter) { pending.delete(frame.callId); waiter.resolve(frame.params); }
      return;
    }
    void (async () => {
      const decoded = await socketRpcCodec.decodeRequestParams(input.content, frame.params, input.method);
      if (decoded.callId !== null && decoded.callId !== frame.callId) throw new Error('RPC continuation correlation mismatch');
      const result = await input.onRequest(decoded.params, call);
      if (!disposed && !frame.notification) send(frame.callId, { ok: true, result: await socketRpcCodec.encodeResponse(input.content, result, decoded.callId) }, true);
    })().catch(error => {
      if (disposed || frame.notification) return;
      const failureCause = projectActionFailureCauseV1(error, 'rpc.continuation');
      const errorCode = readRpcErrorCode(error) ?? failureCause.errorCode;
      send(frame.callId, { ok: false, error: 'RPC continuation failed',
        ...(errorCode ? { errorCode } : {}), failureCause }, true);
    });
  };
  const cancel = () => { for (const waiter of pending.values()) waiter.reject(createSocketRpcAbortError()); pending.clear(); };
  input.socket.on(SOCKET_RPC_EVENTS.CONTINUATION, listener);
  input.signal?.addEventListener('abort', cancel, { once: true });
  function dispose() {
    disposed = true;
    cancel();
    input.signal?.removeEventListener('abort', cancel);
    input.socket.off!(SOCKET_RPC_EVENTS.CONTINUATION, listener);
  }
  return { call, notify, dispose };
}

/** Local native observation, distinct from identically worded remote error ACKs. */
class SocketRpcDisconnectedError extends RpcError {
  readonly cause: Error;
  constructor(cause: Error) {
    super(cause.message, RPC_ERROR_CODES.OUTCOME_UNKNOWN);
    this.cause = cause;
  }
}

function prepareSocketRpcEmission<Event extends string>(socket: SocketRpcAckTransport<Event>, nativeTimeout: number | undefined) {
  // Socket.IO 4.8.3: timeout() returns the physical socket even through the
  // scoped pool; undefined clears the per-emit override without adding a timer.
  // sendBuffer is public, but acks is private. Keep that boundary here: emit
  // buffers synchronously, and invoking its ACK wrapper also clears its timer.
  type BufferedSocket = SocketRpcAckScope<Event> & {
    sendBuffer?: { id?: number; data?: unknown[] }[];
    acks?: Record<number, ((error: Error) => void) | undefined>;
  };
  const scope: BufferedSocket = socket.timeout ? Reflect.apply(socket.timeout, socket, [nativeTimeout]) : socket;
  // Non-Socket.IO adapters retain their raw callback convention for unbounded
  // deadlines; only a native socket needs its physical scope for buffer custody.
  const emission = nativeTimeout !== undefined || Array.isArray(scope.sendBuffer) ? scope : socket;
  const bufferStart = scope.sendBuffer?.length ?? 0;
  return {
    emission,
    rejectBuffered: (event: string, payload: unknown): boolean => {
      const buffer = scope.sendBuffer;
      const index = buffer?.findIndex((packet, index) => index >= bufferStart && packet.data?.[0] === event && packet.data[1] === payload) ?? -1;
      if (!buffer || index < 0) return false;
      const [packet] = buffer.splice(index, 1);
      if (packet.id !== undefined && scope.acks) {
        const ack = scope.acks[packet.id];
        delete scope.acks[packet.id];
        ack?.(createRpcCallError({ error: 'Socket did not dispatch RPC', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE }));
      }
      return true;
    },
  };
}
export async function emitWithAckCancellable<T, Event extends string = string>(params: Readonly<{
  socket: SocketRpcAckTransport<Event>; event: Event; payload: unknown;
  timeoutMs?: number | null; signal?: AbortSignal; requestId?: string; onIssued?: () => void;
  waitForResultOnCancel?: boolean;
  cancelIssuedRequest?: false;
}>): Promise<T> {
  let issued = false;
  try {
    if (params.signal?.aborted) throw createSocketRpcAbortError();
    if (params.socket.connected === false) throw createRpcCallError({
      error: 'Socket not connected', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
    });
    const timeout = typeof params.timeoutMs === 'number' && params.timeoutMs > 0 ? params.timeoutMs : undefined;
    // Socket.IO's native timer overflows above this platform boundary; the
    // existing acknowledgement race owns those longer authored deadlines.
    const nativeTimeout = timeout !== undefined && timeout <= 2_147_483_647 ? timeout : undefined;
    const { emission, rejectBuffered } = prepareSocketRpcEmission(params.socket, nativeTimeout);
    const emit = emission.emit;
    const emitWithAck = emission.emitWithAck;
    if (!emitWithAck && !emit) throw new Error('Socket acknowledgement scope cannot emit');
    return await issueSocketRpcCallWithCancellation<T>({
      signal: params.signal, requestId: params.requestId, onIssued: params.onIssued,
      waitForResultOnCancel: params.waitForResultOnCancel,
      ...(params.cancelIssuedRequest === false ? {} : {
        emitCancel: (requestId: string) => { params.socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId }); },
      }),
      issue: () => {
        const release = params.socket.retain?.();
        let result: Promise<unknown>;
        try {
          result = emitWithAck
            ? emitWithAck.call(emission, params.event, params.payload)
            : new Promise<unknown>((resolve, reject) => {
                emit!.call(emission, params.event, params.payload, (...args: unknown[]) => {
                  if (nativeTimeout !== undefined && params.socket.timeout) {
                    if (args[0]) reject(args[0]); else resolve(args[1]);
                  } else resolve(args[0]);
                });
              });
        } catch (error) {
          release?.();
          throw error;
        }
        // Local cancellation or a portable deadline may settle the caller first.
        // Keep the entry alive until the native ACK itself resolves or rejects.
        if (release) result = result.finally(release);
        if (rejectBuffered(params.event, params.payload)) {
          // Its native ACK was rejected during cleanup. Consume that promise;
          // this synchronous refusal must never acquire issued/cancel custody.
          void result.catch(() => {});
          throw createRpcCallError({ error: 'Socket did not dispatch RPC', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE });
        }
        issued = true;
        return raceSocketIoAckTimeout(result as Promise<T>, timeout, params.waitForResultOnCancel ? undefined : params.signal);
      },
    });
  } catch (error) {
    if (
      issued
      && params.requestId
      && params.cancelIssuedRequest !== false
      && !params.signal?.aborted
      && isSocketIoAckTimeoutError(error)
    ) {
      // Caller gave up waiting on the RPC deadline: tell the relay and target
      // to stop in-flight work rather than leaving orphaned child processes running.
      try {
        params.socket.emit(SOCKET_RPC_EVENTS.CANCEL, { requestId: params.requestId });
      } catch {
        /* Failed cancellation delivery retains the existing local timeout error. */
      }
    }
    // Socket.IO 4.8 clears issued ACKs with this untyped error on disconnect.
    // Preserve uncertainty in the public code as well as the local disposition:
    // callers that serialize the failure must not lose the recovery contract.
    const failure = issued && error instanceof Error && error.message === 'socket has been disconnected'
      ? new SocketRpcDisconnectedError(error)
      : error;
    throw markRpcRequestDisposition(failure, issued ? 'outcomeUnknown' : 'notSent');
  }
}
/** Checks RPC governance first and loads at most one ActionSpec family on disconnect retry. */
async function isReadOnlyMachineRpcMethodLazy(method: string): Promise<boolean> {
  const { resolveMachineRpcGovernance } = await import('@happier-dev/protocol/machines/peer/mediation/rpc/governanceV1');
  const governance = resolveMachineRpcGovernance(method);
  if (governance.rpcClassification !== 'action_spec_bound') {
    return governance.readOnly === true;
  }
  const { loadActionSpecAsync } = await import('@happier-dev/protocol/actions/actionSpecsAsync');
  const spec = governance.actionSpecId ? await loadActionSpecAsync(governance.actionSpecId) : undefined;
  if (spec) return spec.sideEffectClass === 'none' || spec.sideEffectClass === 'read';
  const { isReadOnlyMachineRpcMethod } = await import('@happier-dev/protocol/actions/actionSpecs');
  return isReadOnlyMachineRpcMethod(method);
}

export type NativeAnswerRetentionOptions = true | Readonly<{ observedAgentStateVersion: number }>;

export async function callSocketRpc<R>(params: Readonly<{
  socket: SocketRpcSocket; target: Readonly<{ kind: 'session' | 'machine'; id: string }>;
  method: string; params: unknown; content: SocketRpcContent;
  authorization?: SocketRpcAuthorizationContext; timeoutMs?: number | null;
  answeringClient?: SocketRpcAnsweringClientV1;
  transferRouting?: SessionTransferRoutingV1;
  workspaceSyncSourceRouting?: WorkspaceSyncSourceRoutingV1;
  workspaceSyncTargetRouting?: WorkspaceSyncTargetRoutingV1;
  workspaceSyncSourceWriterTargetRouting?: WorkspaceSyncSourceWriterTargetRoutingV1;
  workspaceSyncSourceExecution?: WorkspaceSyncSourceExecutionV1;
  workspaceSyncSeedRouting?: WorkspaceSyncSeedRoutingV1;
  originalActionEnvelope?: ExternalActionRequestEnvelope;
  workflowProjectFilesCopy?: SocketRpcWorkflowProjectFilesCopyV1;
  signal?: AbortSignal; onIssued?: () => void; requestId?: string;
  retainNativeAnswer?: NativeAnswerRetentionOptions;
  origin?: RequestOrigin;
  /** Send cooperative cancellation while retaining this call's result custody. */
  waitForResultOnCancel?: boolean;
  /** Records the transport reply before asynchronous result admission/decoding. */
  onResponse?: (response: unknown) => void;
  randomBytes?: (length: number) => Uint8Array;
  transportResponseEnvelopeVersion?: SocketRpcRequestPayload['transportResponseEnvelopeVersion'];
  createExternalActionExecution?: (request: Readonly<{ method: string; requestId: string; params: unknown }>) => SocketRpcRequestPayload['externalActionExecution'];
  onContinuation?: SocketRpcContinuationHandler;
  continuationContent?: SocketRpcContent;
}>): Promise<R> {
  let acknowledged = false;
  let continuation: ReturnType<typeof createSocketRpcContinuation> | undefined;
  try {
    if (params.signal?.aborted) throw createSocketRpcAbortError();
    const timeoutMs = SocketRpcTimeoutMsSchema.parse(params.timeoutMs);
    // Leaving this wait does not withdraw an admitted irreversible debit.
    const waitOnly = params.target.kind === 'machine' && params.method === RPC_METHODS.DAEMON_CONNECTED_SERVICE_QUOTA_RECOVERY_CREDIT_CONSUME;
    const waitForResultOnCancel = !waitOnly && params.waitForResultOnCancel;
    const answeringClient = params.answeringClient === undefined ? undefined
      : SocketRpcAnsweringClientV1Schema.parse(params.answeringClient);
    if (answeringClient && params.target.kind !== 'machine') throw new Error('Answering-client routing requires a Machine continuation');
    const sessionActionAuthorization = params.authorization?.kind === SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_ACTION
      ? SocketRpcSessionActionAuthorizationContextSchema.parse(params.authorization) : undefined;
    if (sessionActionAuthorization && (params.target.kind !== 'session'
      || sessionActionAuthorization.sessionId !== params.target.id || !isSessionActionRpcMethodV1(params.method))) {
      throw new Error('Session Action authorization does not match the RPC target');
    }
    const transferRouting = params.transferRouting === undefined ? undefined : SessionTransferRoutingV1Schema.parse(params.transferRouting);
    const workspaceSyncSourceRouting = params.workspaceSyncSourceRouting === undefined
      ? undefined : WorkspaceSyncSourceRoutingV1Schema.parse(params.workspaceSyncSourceRouting);
    const workspaceSyncTargetRouting = params.workspaceSyncTargetRouting === undefined
      ? undefined : WorkspaceSyncTargetRoutingV1Schema.parse(params.workspaceSyncTargetRouting);
    const workspaceSyncSourceWriterTargetRouting = params.workspaceSyncSourceWriterTargetRouting === undefined
      ? undefined : WorkspaceSyncSourceWriterTargetRoutingV1Schema.parse(params.workspaceSyncSourceWriterTargetRouting);
    const originalActionEnvelope = params.originalActionEnvelope === undefined
      ? undefined
      : (await import('@happier-dev/protocol/actions/externalActionApi')).ExternalActionRequestEnvelopeSchema.parse(params.originalActionEnvelope);
    const workspaceSyncSourceExecution = params.workspaceSyncSourceExecution === undefined
      ? undefined : WorkspaceSyncSourceExecutionV1Schema.parse(params.workspaceSyncSourceExecution);
    const workspaceSyncSeedRouting = params.workspaceSyncSeedRouting === undefined
      ? undefined : WorkspaceSyncSeedRoutingV1Schema.parse(params.workspaceSyncSeedRouting);
    const workflowProjectFilesCopy = params.workflowProjectFilesCopy === undefined
      ? undefined : SocketRpcWorkflowProjectFilesCopyV1Schema.parse(params.workflowProjectFilesCopy);
    if (workflowProjectFilesCopy && (params.target.kind !== 'machine' || params.method !== RPC_METHODS.DAEMON_WORKFLOW_PROJECT_FILES_COPY)) {
      throw new Error('Project files copy does not match the RPC target');
    }
    if (workspaceSyncSeedRouting && (params.target.kind !== 'machine' || params.method !== RPC_METHODS.DAEMON_DIRECT_TRANSFER_EXPORT_PREPARE
      || !params.createExternalActionExecution || workspaceSyncSourceRouting
      || workspaceSyncTargetRouting || workspaceSyncSourceWriterTargetRouting || originalActionEnvelope || transferRouting)) {
      throw new Error('Seed routing does not match its signed workspace export carrier');
    }
    if (originalActionEnvelope && (params.target.kind !== 'machine'
      || !params.createExternalActionExecution)) throw new Error('Original Project envelope does not match its signed carrier');
    if (transferRouting && (params.target.kind !== 'session'
      || transferRouting.sessionId !== params.target.id || transferRouting.method !== params.method)) {
      throw new Error('Session transfer routing does not match the RPC target');
    }
    const callId = Array.from(params.randomBytes ? params.randomBytes(16) : globalThis.crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const method = `${params.target.id}:${params.method}`;
    const structuredMessageRouting = params.target.kind === 'machine'
      ? readStructuredMessageActionRoutingV1(params.method, params.params) : null;
    const encoded = await socketRpcCodec.encodeParams(params.content, params.params, { method, callId });
    if (params.signal?.aborted) throw createSocketRpcAbortError();
    const requestId = params.requestId ?? (params.signal || params.createExternalActionExecution || params.onContinuation ? createSocketRpcRequestId() : undefined);
    if (params.onContinuation && requestId) continuation = createSocketRpcContinuation({ socket: params.socket,
      requestId, method, content: params.continuationContent ?? params.content, onRequest: params.onContinuation, ...(params.signal ? { signal: params.signal } : {}) });
    const sessionBrowserCapability = params.target.kind === 'session'
      ? resolveSessionBrowserRpcCapabilityV1(params.method) : null;
    const authorization = sessionActionAuthorization ?? (params.target.kind === 'session'
      ? sessionBrowserCapability || resolveSocketRpcSessionAuthorization(params.method)
        ? { kind: sessionBrowserCapability === 'readTranscript'
          ? SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_READ : SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE,
          sessionId: params.target.id } as const
        : undefined
      : params.authorization);
    const externalActionExecution = params.createExternalActionExecution && requestId ? params.createExternalActionExecution({ method, requestId, params: encoded }) : undefined;
    if (originalActionEnvelope && readOriginalActionEnvelopeMachineRpcKindV1({
      method: params.method, machineId: params.target.id, execution: externalActionExecution,
      envelope: originalActionEnvelope, params: params.params,
    }) === null) {
      throw new Error('Original Project envelope does not match its signed carrier');
    }
    const traceId = requestId ?? createSocketRpcRequestId();
    const origin = params.origin ?? createRequestOrigin({ process: 'unattributed' });
    const payload: SocketRpcRequestPayload = {
      method: answeringClient ? `${params.target.id}:${ANSWERING_CLIENT_RPC_PREFIX_V1}${params.method}` : method,
      params: encoded,
      ...(params.retainNativeAnswer ? { pendingAnswerLocalId: callId } : {}),
      ...(typeof params.retainNativeAnswer === 'object'
        ? { pendingAnswerObservedAgentStateVersion: params.retainNativeAnswer.observedAgentStateVersion } : {}),
      ...(params.content.mode === 'e2ee' && params.content.responseContentVersion === 1
        && params.target.kind === 'machine' && supportsSocketRpcResponseContentV1(params.method)
        ? { responseContentVersion: 1 as const } : {}),
      ...(structuredMessageRouting ? { structuredMessageRouting } : {}),
      ...(answeringClient ? { answeringClient } : {}),
      ...(transferRouting ? { transferRouting } : {}),
      ...(workspaceSyncSourceRouting ? { workspaceSyncSourceRouting } : {}),
      ...(workspaceSyncTargetRouting ? { workspaceSyncTargetRouting } : {}),
      ...(workspaceSyncSourceWriterTargetRouting ? { workspaceSyncSourceWriterTargetRouting } : {}),
      ...(workspaceSyncSourceExecution ? { workspaceSyncSourceExecution } : {}),
      ...(workspaceSyncSeedRouting ? { workspaceSyncSeedRouting } : {}),
      ...(workflowProjectFilesCopy ? { workflowProjectFilesCopy } : {}),
      ...(originalActionEnvelope ? { originalActionEnvelope } : {}),
      // requestId also opts into cancellation custody. Ordinary calls need an
      // observational identity without changing their disconnect semantics.
      ...(requestId ? { requestId } : { traceId }),
      requestOrigin: encodeRequestOrigin({ ...origin, traceId: origin.traceId ?? traceId }),
      ...(waitForResultOnCancel ? { waitForResultOnCancel: true } : {}),
      ...(params.onContinuation ? { continuation: true } : {}),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(authorization ? { authorization } : {}),
      ...(externalActionExecution ? { externalActionExecution } : {}),
      ...(params.transportResponseEnvelopeVersion === undefined ? {} : { transportResponseEnvelopeVersion: params.transportResponseEnvelopeVersion }),
    };
    const ack = await emitWithAckCancellable<unknown, CallEvent>({
      ...params, event: SOCKET_RPC_EVENTS.CALL, payload, requestId, waitForResultOnCancel,
      ...(waitOnly ? { cancelIssuedRequest: false } : {}),
    });
    acknowledged = true;
    params.onResponse?.(ack);
    if (ack && typeof ack === 'object' && 'pendingAnswerLocalId' in ack) {
      if (params.retainNativeAnswer && 'ok' in ack && ack.ok === true
        && ack.pendingAnswerLocalId === callId && Object.keys(ack).length === 2) {
        return { ok: true, pendingAnswerLocalId: callId } as R;
      }
      throw createRpcCallError({ error: 'Invalid retained answer acknowledgement' });
    }
    // Home can commit an admitted Stop while no Session runner is available.
    // The empty transport acknowledgement carries no encrypted runner result.
    if (params.content.mode === 'e2ee' && params.target.kind === 'session' && params.method === 'abort'
      && authorization?.kind === SOCKET_RPC_AUTHORIZATION_CONTEXT_KINDS.SESSION_WRITE && !answeringClient
      && ack && typeof ack === 'object' && 'ok' in ack && ack.ok === true
      && 'result' in ack && ack.result === null && Object.keys(ack).length === 2) {
      return null as R;
    }
    const result = await socketRpcCodec.decodeResult(params.content, ack, callId);
    // Pending-call cancellation is settled by the ACK owner. A valid decoded
    // acknowledgement remains authoritative even if cancellation arrives later.
    return result as R;
  } catch (error) {
    // A decoded handler rejection is an admitted response, not a lost transport result.
    if (acknowledged && isPluginError(error)) throw error;
    // A local socket loss interrupts a declared read, not a potentially applied
    // mutation. Preserve issued disposition; unavailable never means notSent.
    // A relay's uncertain ACK or a post-ACK decoding error is not this fact.
    if (!acknowledged && error instanceof SocketRpcDisconnectedError
      && await isReadOnlyMachineRpcMethodLazy(params.method)) {
      throw markRpcRequestDisposition(Object.assign(createRpcCallError({
        error: 'Socket disconnected before the read completed', errorCode: RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE,
      }), { cause: error }), 'outcomeUnknown');
    }
    throw readRpcRequestDisposition(error) === null ? markRpcRequestDisposition(error, acknowledged ? 'outcomeUnknown' : 'notSent') : error;
  } finally { continuation?.dispose(); params.onContinuation?.dispose?.(); }
}
