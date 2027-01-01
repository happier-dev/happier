import { EXECUTION_RUN_PENDING_INPUT_ADMISSION, SESSION_PENDING_INPUT_ADMISSION, type RpcHandlerRegistrar } from '@/api/rpc/types';
import type { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { randomUUID } from 'node:crypto';
import { SESSION_RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { ACTION_IDS, isExecutionRunStartActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { RPC_ERROR_CODES, readMachineRpcFailureReply, readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { withExecutionRunStartFailureDetails } from '@happier-dev/protocol/execution/runs/responseSchemas';
import { z } from 'zod/mini';

import type { SessionProviderInputConsumer } from './_types';
import { SessionInputLiveWorkSchema } from './sessionInputLiveWorkSchema';
export { SessionInputLiveWorkSchema };
import { registerSessionGuardNoticeRpc, type SessionGuardNoticeOwner } from './sessionGuardNoticeRpc';
import { readSessionRunnerRestartAdmissionCurrent, SessionRunnerRestartAdmissionIdentitySchema,
  type SessionRunnerRestartAdmissionAttempt, type SessionRunnerRestartAdmissionRead } from '@/daemon/plannedRunnerRestart/sessionRunnerRestartAdmission';

// Load actionSpecs only on the first planned restart hold so Session startup
// never pays for the full Action catalog module graph or normalization cost.
let runCreationMethodsPromise: Promise<readonly string[]> | undefined;
function readRunCreationMethods(): Promise<readonly string[]> {
  return runCreationMethodsPromise ??= import('@happier-dev/protocol/actions/actionSpecs').then(({ getActionSpec }) =>
    ACTION_IDS.filter(isExecutionRunStartActionIdV1).flatMap(id => {
      const { bindings } = getActionSpec(id);
      return [bindings?.rpcMethod, ...(bindings?.rpcMethodAliases ?? [])].filter((method): method is string => typeof method === 'string');
    }),
  );
}
const restartAdmissionActionSchema = z.enum([
  'restart_hold', 'restart_prepare', 'restart_hold_at_boundary', 'restart_hold_for_account_choice', 'restart_prepare_at_boundary',
]);
const restartAdmissionRequestSchema = z.strictObject({
  action: restartAdmissionActionSchema,
  ...SessionRunnerRestartAdmissionIdentitySchema.shape,
});
type RestartAdmissionRequest = z.infer<typeof restartAdmissionRequestSchema>;
const restartAdmissionResponseSchema = z.strictObject({
  status: z.enum(['ready', 'busy', 'foreground_settled', 'released', 'unavailable', 'unsupported']),
});

export class SessionRunnerRestartAdmissionUnsupportedError extends Error {
  constructor() { super('restart_admission_unsupported'); }
}

export type SessionRunnerRestartAdmissionRelease = (() => Promise<void>) & Readonly<{ signal: AbortSignal }>;

export class SessionRunnerRestartAdmissionBusyError extends Error {
  constructor(readonly waitForBoundary: Promise<boolean>) { super('turn_in_progress'); }
}

async function untilAborted(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }));
}

async function waitForPreparation<T>(ready: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try { return await Promise.race([ready, cancelled]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

/** The receiving RPC owner closes admission before draining; the daemon owns physical replacement. */
export function createSessionRunnerRestartAdmission(readRpc: () => RpcHandlerManager, options: Readonly<{
  observeForegroundInputBoundary?: SessionProviderInputConsumer<unknown, unknown>['observeForegroundInputBoundary'];
  readHoldCurrent?: (request: SessionRunnerRestartAdmissionRead, signal: AbortSignal) => Promise<boolean | null>;
}> = {}) {
  const readHoldCurrent = options.readHoldCurrent ?? ((request, signal) =>
    readSessionRunnerRestartAdmissionCurrent(request, { signal }));
  let held: { requestId: string; attached: boolean; ready: Promise<'ready' | 'busy'>; resolve: (status: 'ready' | 'busy') => void; reject: (error: unknown) => void;
    boundaryReady?: Promise<'ready' | 'released'>;
    revalidate?: (signal: AbortSignal) => Promise<void>; signal?: AbortSignal } | null = null;
  const handle = async (raw: unknown, signal?: AbortSignal) => {
    const request = restartAdmissionRequestSchema.parse(raw);
    if (request.expectedPid !== process.pid || !signal || signal.aborted) return { status: 'unavailable' as const };
    if (held && held.requestId !== request.requestId) {
      await held.revalidate?.(signal);
      if (signal.aborted) return { status: 'unavailable' as const };
      if (held && held.requestId !== request.requestId) return { status: 'unavailable' as const };
    }
    if (request.action === 'restart_prepare_at_boundary') {
      const preparing = held;
      if (!preparing?.boundaryReady) return { status: 'unavailable' as const };
      const status = await waitForPreparation(preparing.boundaryReady, signal);
      return { status: held === preparing ? status : 'unavailable' as const };
    }
    if (!held) {
      let resolve!: (status: 'ready' | 'busy') => void;
      let reject!: (error: unknown) => void;
      const ready = new Promise<'ready' | 'busy'>((yes, no) => { resolve = yes; reject = no; });
      void ready.catch(() => undefined);
      held = { requestId: request.requestId, attached: false, ready, resolve, reject };
    }
    const preparing = held;
    if (request.action === 'restart_prepare') {
      try {
        const status = await waitForPreparation(preparing.ready, signal);
        return { status: held === preparing ? status : 'unavailable' as const };
      } finally {
        if (held === preparing && !preparing.attached) held = null;
      }
    }
    if (preparing.attached) return { status: 'unavailable' as const };
    preparing.attached = true;
    const retirement = new AbortController();
    const holdSignal = AbortSignal.any([signal, retirement.signal]);
    let release = () => {};
    const revalidate = async (callerSignal: AbortSignal) => {
      const signal = AbortSignal.any([callerSignal, holdSignal]);
      try {
        signal.throwIfAborted();
        const identity = { requestId: request.requestId, expectedPid: request.expectedPid };
        const current = await waitForPreparation(readHoldCurrent(identity, signal), signal);
        if (!signal.aborted && current === false && held === preparing) {
          release();
          held = null;
          retirement.abort();
        }
      } catch { /* An unanswered read cannot release a live hold. */ }
    };
    preparing.revalidate = revalidate;
    try {
      const rpc = readRpc();
      const runMethods = [...await readRunCreationMethods(), EXECUTION_RUN_PENDING_INPUT_ADMISSION];
      const methods = [...runMethods, SESSION_PENDING_INPUT_ADMISSION];
      if (holdSignal.aborted || held !== preparing) return { status: 'unavailable' as const };
      const closeAdmission = (methods: readonly string[]) => {
        const pause = new AbortController();
        const pauseSignal = AbortSignal.any([holdSignal, pause.signal]);
        const released = Promise.withResolvers<void>();
        const revalidatePause = (callerSignal: AbortSignal) =>
          revalidate(AbortSignal.any([callerSignal, pauseSignal]));
        const open = rpc.pauseRequestAdmission(methods, {
          details: withExecutionRunStartFailureDetails(undefined, 'noRunCreated'),
          revalidate: revalidatePause,
          wait: async callerSignal => {
            await revalidatePause(callerSignal);
            await waitForPreparation(released.promise, callerSignal);
          },
        });
        return { signal: pauseSignal, release: () => {
          pause.abort();
          open();
          released.resolve();
        } };
      };
      const accountChoice = request.action === 'restart_hold_for_account_choice';
      const holdAtBoundary = accountChoice || request.action === 'restart_hold_at_boundary';
      const sessionAdmission = accountChoice ? closeAdmission([SESSION_PENDING_INPUT_ADMISSION]) : undefined;
      const closeAtBoundary = () => {
        const admission = closeAdmission(sessionAdmission ? runMethods : methods);
        preparing.signal = sessionAdmission?.signal ?? admission.signal;
        release = () => {
          admission.release();
          sessionAdmission?.release();
        };
        return admission.release;
      };
      const releaseWhileAnswering = closeAtBoundary();
      await rpc.waitForIdle(holdSignal, methods);
      holdSignal.throwIfAborted();
      // Close admission in the boundary notification before the next queue pass.
      const foregroundBoundary = options.observeForegroundInputBoundary?.(
        holdSignal, holdAtBoundary ? closeAtBoundary : undefined,
      );
      if (foregroundBoundary) {
        // The active answer can start Runs and give them input. Only an explicit
        // account choice also holds Session messages during that answer.
        releaseWhileAnswering();
        if (holdAtBoundary) {
          preparing.boundaryReady = foregroundBoundary.then(async (settled): Promise<'ready' | 'released'> => {
            if (!settled || holdSignal.aborted) return 'released';
            await rpc.waitForIdle(holdSignal, methods);
            return 'ready';
          }).catch(() => 'released');
        }
        preparing.resolve('busy');
        if (!holdAtBoundary) {
          return { status: await foregroundBoundary ? 'foreground_settled' as const : 'released' as const };
        }
      } else {
        preparing.resolve('ready');
      }
      // This request remains in flight after readiness. Existing RPC cancellation
      // and transport retirement normally release it. Cluster room broadcasts can
      // lose CANCEL without disconnecting either socket; closed-gate demand then
      // checks the exact attempt through the existing local daemon channel.
      await untilAborted(holdSignal);
      return { status: 'released' as const };
    } finally {
      retirement.abort();
      preparing.reject(holdSignal.reason ?? new Error('Restart preparation retired'));
      release();
      if (held === preparing) held = null;
    }
  };
  return Object.assign(handle, {
    async readConnectedServiceReplacement(callerSignal?: AbortSignal, reason?: SessionRunnerRestartAdmissionRead['reason']): Promise<boolean> {
      const current = held;
      if (!current?.signal) return false;
      const signal = callerSignal ? AbortSignal.any([callerSignal, current.signal]) : current.signal;
      if (signal.aborted) return false;
      const admitted = await readHoldCurrent({
        requestId: current.requestId, expectedPid: process.pid, retirement: 'connected_service_switch', ...(reason ? { reason } : {}),
      }, signal).catch(() => null);
      return admitted === true && held === current && !signal.aborted;
    },
  });
}

/** Readiness observes the same still-live hold request; no remote release message is needed. */
export async function prepareSessionRunnerRestartAdmission(params: Readonly<{
  expectedPid: number;
  signal: AbortSignal;
  /** Existing outer deferrals can observe the boundary after a busy attempt gives up its hold. */
  boundarySignal?: AbortSignal;
  /** A deferred switch keeps the same attempt, and acknowledges the old turn while it can still run. */
  acknowledgeForegroundWait?: () => void;
  /** A person's choice keeps unhanded Session messages for the chosen account. */
  accountChoice?: boolean;
  onHold?: (attempt: SessionRunnerRestartAdmissionAttempt) => void;
  callRpc: (request: RestartAdmissionRequest, signal?: AbortSignal) => Promise<unknown>;
}>): Promise<SessionRunnerRestartAdmissionRelease | null> {
  const requestId = randomUUID();
  const lifetime = new AbortController();
  const admission = new AbortController();
  const cancel = () => lifetime.abort(params.signal.reason);
  params.signal.addEventListener('abort', cancel, { once: true });
  if (params.signal.aborted) cancel();
  const signal = lifetime.signal;
  const request = { requestId, expectedPid: params.expectedPid };
  const admissionSignal = AbortSignal.any([signal, admission.signal]);
  params.onHold?.({ ...request, signal: admissionSignal });
  const parseResponse = (raw: unknown) => {
    const code = readRpcErrorCode(raw) ?? (raw && typeof raw === 'object' && 'errorCode' in raw ? raw.errorCode : undefined);
    if (code === RPC_ERROR_CODES.METHOD_NOT_FOUND || code === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
      throw new SessionRunnerRestartAdmissionUnsupportedError();
    }
    const parsed = restartAdmissionResponseSchema.safeParse(raw);
    if (!parsed.success) {
      // A delivered response outside this private operation's contract is not
      // readiness. Pre-handshake receivers reject the action at their parser.
      if (code) throw new Error('Restart admission unavailable');
      throw new SessionRunnerRestartAdmissionUnsupportedError();
    }
    const response = parsed.data;
    if (response.status === 'unsupported') throw new SessionRunnerRestartAdmissionUnsupportedError();
    return response;
  };
  const acknowledgeForegroundWait = params.acknowledgeForegroundWait;
  const holdAction = !acknowledgeForegroundWait ? 'restart_hold'
    : params.accountChoice ? 'restart_hold_for_account_choice' : 'restart_hold_at_boundary';
  const hold = params.callRpc({ ...request, action: holdAction }, signal).then(parseResponse);
  // Losing the hold's observation also revokes readiness before the daemon signals.
  const finishHold = () => {
    lifetime.abort();
    params.signal.removeEventListener('abort', cancel);
    params.boundarySignal?.removeEventListener('abort', cancelBoundary);
  };
  const cancelBoundary = () => lifetime.abort(params.boundarySignal?.reason);
  void hold.then(finishHold, finishHold);
  const release = async () => {
    lifetime.abort();
    await hold.catch(() => undefined);
  };
  try {
    let result = await Promise.race([hold,
      params.callRpc({ ...request, action: 'restart_prepare' }, signal).then(parseResponse)]);
    if (result.status === 'busy' && acknowledgeForegroundWait) {
      acknowledgeForegroundWait();
      result = await Promise.race([hold,
        params.callRpc({ ...request, action: 'restart_prepare_at_boundary' }, signal).then(parseResponse)]);
    }
    if (result.status === 'ready' && !signal.aborted) return Object.assign(release, { signal: admissionSignal });
    if (result.status === 'busy' || result.status === 'foreground_settled') {
      admission.abort();
      params.signal.removeEventListener('abort', cancel);
      const waitForBoundary = params.boundarySignal
        ? hold.then(response => response.status === 'foreground_settled', () => false)
        : Promise.resolve(false);
      if (params.boundarySignal) {
        if (params.boundarySignal.aborted) cancelBoundary();
        else if (!signal.aborted) params.boundarySignal.addEventListener('abort', cancelBoundary, { once: true });
      } else {
        await release();
      }
      throw new SessionRunnerRestartAdmissionBusyError(waitForBoundary);
    }
  } catch (error) {
    if (error instanceof SessionRunnerRestartAdmissionBusyError) throw error;
    await release();
    if (error instanceof SessionRunnerRestartAdmissionUnsupportedError) throw error;
    if (readRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_FOUND || readRpcErrorCode(error) === RPC_ERROR_CODES.METHOD_NOT_AVAILABLE) {
      throw new SessionRunnerRestartAdmissionUnsupportedError();
    }
  }
  await release();
  return null;
}



const groupEnforceSchema = z.object({
  action: z.literal('enforce'),
  serviceId: z.string().check(z.trim(), z.minLength(1)),
  groupId: z.string().check(z.trim(), z.minLength(1)),
  reason: z.optional(z.enum(['group_unavailable', 'group_missing', 'generation_pending'])),
  epochId: z.optional(z.string().check(z.trim(), z.minLength(1))),
});
const admissionRequestSchema = z.union([
  groupEnforceSchema,
  z.object({
    action: z.literal('clear'),
    serviceId: z.string().check(z.trim(), z.minLength(1)),
    groupId: z.string().check(z.trim(), z.minLength(1)),
    epochId: z.optional(z.string().check(z.trim(), z.minLength(1))),
    applicationSettled: z.optional(z.literal(true)),
  }),
]).check(z.superRefine((request, ctx) => {
  if (
    request.action === 'enforce'
    && 'serviceId' in request
    && request.reason === 'generation_pending'
    && !request.epochId
  ) {
    ctx.addIssue({ code: "custom", message: 'generation_pending requires epochId' });
  }
}));

type AdmissionRequest = z.infer<typeof admissionRequestSchema>;

export function registerSessionProviderInputAdmissionRpc<Mode, Message>(params: Readonly<{
  consumer: SessionProviderInputConsumer<Mode, Message>;
  rpcHandlerRegistrar: RpcHandlerRegistrar;
  runnerRestartAdmission?: ReturnType<typeof createSessionRunnerRestartAdmission>;
  guardNotice?: SessionGuardNoticeOwner;
  onApplicationSettled?: (request: Readonly<{
    serviceId: string;
    groupId: string;
  }>) => Promise<void>;
}>): void {
  const guardNotice = params.guardNotice;
  if (guardNotice) registerSessionGuardNoticeRpc({
    get session() { return guardNotice.session; },
    machineId: guardNotice.machineId,
    agentId: guardNotice.agentId,
    sessionOnly: guardNotice.sessionOnly,
    notify: guardNotice.notify,
    rpcHandlerRegistrar: params.rpcHandlerRegistrar,
  });
  params.rpcHandlerRegistrar.registerHandler(
    SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION,
    async (raw: unknown, context) => {
      if (raw && typeof raw === 'object' && ('action' in raw)
        && restartAdmissionActionSchema.safeParse(raw.action).success) {
        return params.runnerRestartAdmission ? await params.runnerRestartAdmission(raw, context?.signal)
          : { status: 'unsupported' as const };
      }
      const activityRead = z.strictObject({ action: z.literal('activity_read') }).safeParse(raw);
      if (activityRead.success) return SessionInputLiveWorkSchema.parse(await params.consumer.readLiveWork());
      const request = admissionRequestSchema.parse(raw);
      if (request.action === 'enforce') {
        const disposition = request.reason === 'generation_pending'
          ? {
              kind: 'action_required' as const,
              reason: 'generation_pending' as const,
              serviceId: request.serviceId,
              groupId: request.groupId,
              epochId: request.epochId!,
            }
          : {
              kind: 'action_required' as const,
              reason: request.reason ?? 'group_unavailable',
              serviceId: request.serviceId,
              groupId: request.groupId,
            };
        await params.consumer.enforceProviderInputAdmission(disposition);
        return { status: 'enforced' as const };
      }
      const result = await params.consumer.clearProviderInputAdmission(request);
      if (result.status === 'cleared' && request.applicationSettled === true) {
        await params.onApplicationSettled?.({
          serviceId: request.serviceId,
          groupId: request.groupId,
        }).catch(() => undefined);
      }
      return result;
    },
  );
}

/** Read-only projection from the live host; unavailable predecessors remain unknown at the caller. */
export async function requestSessionInputLiveWork(params: Readonly<{
  callRpc: (method: string, request: Readonly<{ action: 'activity_read' }>) => Promise<unknown>;
}>): Promise<z.infer<typeof SessionInputLiveWorkSchema>> {
  return SessionInputLiveWorkSchema.parse(await params.callRpc(
    SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, { action: 'activity_read' },
  ));
}

export async function requestSessionProviderInputAdmission(params: Readonly<{
  callRpc: (method: string, request: AdmissionRequest) => Promise<unknown>;
}> & AdmissionRequest): Promise<Readonly<{ status: 'enforced' | 'cleared' | 'not_matched' }>> {
  const request = admissionRequestSchema.parse(params);
  const raw = await params.callRpc(SESSION_RPC_METHODS.SESSION_PROVIDER_INPUT_ADMISSION, request);
  const refusal = readMachineRpcFailureReply(raw);
  if (refusal) throw refusal;
  const result = z.object({ status: z.enum(['enforced', 'cleared', 'not_matched']) }).parse(raw);
  if (request.action === 'enforce' && result.status !== 'enforced') {
    throw new Error('provider_input_admission_not_enforced');
  }
  return result;
}
