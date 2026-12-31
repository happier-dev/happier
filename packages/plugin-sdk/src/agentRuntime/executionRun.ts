import type { PluginDiagnosticData } from '../diagnostics.js';
import { isPluginError } from '../errors.js';
import type { PluginContributionRef } from '../identity.js';
import type { Disposable } from '../lifecycle.js';
import type { PluginJsonSchemaV2 } from '../actions/actionTypeMap.generated.js';
import type { AgentExecutionTargetV1, ProviderBoundModelRef } from '@happier-dev/protocol';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { AgentExecutionRunEventV1 } from '@happier-dev/protocol/runtime';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import type { AgentExecutionRunHostServicesV1, AgentRuntimeContext, AgentSessionRuntimeContext } from './context.js';
import type {
  AgentLaunchEnvironment,
  AgentPermissionIntent,
  AgentSessionConfigurationSnapshot,
  AgentSessionInput,
  AgentSessionOpenRequest,
  AgentSessionProviderBinding,
  AgentSessionRuntime,
  AgentSessionRuntimeEvent,
  AgentSessionSendRequest,
} from './session.js';

/**
 * Exact result requested for one Agent execution turn. This SDK-owned
 * structural projection keeps external author declarations independent from
 * Protocol's private declaration graph while Protocol remains the runtime
 * schema owner.
 */
export type AgentExecutionRunResultContractV1 =
  | { kind: 'text' }
  | { kind: 'json'; schema: PluginJsonSchemaV2 }
  | { kind: 'decision'; decisions: string[] };

/** Host custody for a finite Review's vendor work files, confined to its admitted Run. */
type AgentFiniteReviewWorkV1 = Readonly<{
  directory: string;
  phase: 'prepare' | 'continue';
  markPrepared(): Promise<void>;
}>;

export type AgentExecutionRunOpenRequest =
  Readonly<{
    runId: string;
    cwd: string;
    profile: PluginContributionRef;
    /** Admitted Agent whose existing credential binding this engine drives. */
    runnerAgentTarget?: AgentExecutionTargetV1;
    /** Process-local launch for the exact selected runner. Throws a typed diagnostic if the nested vendor cannot launch it. */
    resolveRunnerExecutable?: (pathCommand?: string) => Promise<Readonly<{
      command: string;
      /** Child-only environment overlay for a vendor that spawns pathCommand by name. */
      environment?: Readonly<Record<string, string>>;
    }>>;
    /** Host-produced model-source purposes, independent of inherited environment contents. */
    runnerConnectedAccountPurposes?: AgentSessionOpenRequest['runnerConnectedAccountPurposes'];
    /** Runner Agent-owned translation of those selected credentials for the engine. */
    runnerConnectedAccountMaterialization?: AgentSessionProviderBinding['materialization'];
    launchEnvironment?: AgentLaunchEnvironment;
    modelSelection?: ProviderBoundModelRef;
    configuration?: AgentSessionConfigurationSnapshot;
    providerBinding?: AgentSessionProviderBinding;
    /** Exact immutable authority admitted for the host input that opened this Run. */
    causalPermissionAuthority?: AgentSessionSendRequest['causalPermissionAuthority'];
    /** Same host-resolved policy an Agent session open carries. */
    stateSharing?: AgentSessionOpenRequest['stateSharing'];
    backgroundTask?: AgentSessionOpenRequest['backgroundTask'];
    /** Exact host-resolved MCP process bindings for this Run open. */
    mcpServers?: AgentSessionOpenRequest['mcpServers'];
    mcpServersStrictMode?: AgentSessionOpenRequest['mcpServersStrictMode'];
    mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
    /** Exact host-resolved session-private skills for this Run. */
    skills?: AgentSessionOpenRequest['skills'];
  }> & (
    | Readonly<{
        kind: 'create';
        input: AgentSessionInput;
        /** Acquires work only for an adapter that can continue a prepared finite Review. */
        openReviewWork?: () => Promise<AgentFiniteReviewWorkV1>;
        /** Stable host-authored identity for this initial input. */
        localInputId?: string;
        /** Exact result requested for this initial turn only. */
        resultContract?: AgentExecutionRunResultContractV1;
      }>
    | Readonly<{
        kind: 'resume';
        checkpointId: string;
      }>
    | Readonly<{
        kind: 'fork';
        sourceRunId: string;
        checkpointId?: string;
      }>
  );

export type AgentExecutionRunEvent = AgentExecutionRunEventV1;

export type AgentExecutionRunSendResult = Readonly<{
  status: 'admitted' | 'rejected' | 'unavailable' | 'unsupported';
  diagnostic?: PluginDiagnosticData;
}>;

export type AgentExecutionRunStopResult = Readonly<{
  status: 'requested' | 'notRunning' | 'unavailable' | 'unsupported';
}>;

export interface AgentExecutionRunRuntime extends Disposable {
  send(
    input: AgentSessionInput,
    options?: Readonly<{
      signal?: AbortSignal;
      /** Stable host-authored identity for this input. */
      localInputId?: string;
      /** Exact result requested for this turn only. */
      resultContract?: AgentExecutionRunResultContractV1;
      /** Exact immutable authority admitted for the host input that sends this turn. */
      causalPermissionAuthority?: AgentSessionSendRequest['causalPermissionAuthority'];
    }>,
  ): Promise<AgentExecutionRunSendResult>;
  stop(options?: Readonly<{ signal?: AbortSignal }>): Promise<AgentExecutionRunStopResult>;
  /**
   * Resolves when finite execution and its native cleanup have finished. Hosts
   * retain invocation resources until then, independently of Run terminal truth.
   * This does not request cancellation; call stop() before waiting on active work.
   */
  waitForSettlement?(): Promise<void>;
  /**
   * Subscribes to ordered Run events. The first watcher synchronously receives
   * events published before `open()` settled, closing the open/watch race; that
   * replay is then retired. Later watchers receive live fanout, or only the
   * terminal event after settlement.
   */
  watch(listener: (event: AgentExecutionRunEvent) => void): Disposable;
}

export interface AgentExecutionRunRuntimeFactory {
  /** Open finite Runs in the admitted Linux member process when required by Machine policy. */
  readonly memberProcess?: true | Readonly<{
    /** Decide whether this open consumes the host’s saved Review work. */
    needsSavedReviewWork(
      request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>,
      agentId: string,
      signal: AbortSignal,
    ): boolean;
  }>;
  /** Decode one saved native Review without launching a reviewer. */
  readSavedReview?(document: string): Readonly<{
    summary: ReviewFindingsV2['summary'];
    reviewOutcome: NonNullable<ReviewFindingsV2['reviewOutcome']>;
    findings: readonly ReviewFindingsV2['findings'][number][];
    extensions?: ReviewFindingsV2['extensions'];
  }>;
  open(
    request: AgentExecutionRunOpenRequest,
    context: AgentExecutionRunRuntimeContextV1,
  ): AgentExecutionRunRuntime | Promise<AgentExecutionRunRuntime>;
}

/** Truthful host context for a detached Execution Run. */
export type AgentExecutionRunRuntimeContextV1 = Omit<AgentRuntimeContext, 'session'> & Readonly<{
  scope: Readonly<{ kind: 'execution_run'; executionRunId: string }>;
  session?: never;
  executionRun: Readonly<{
    id: string;
    services: AgentExecutionRunHostServicesV1;
  }>;
}>;

/** A Session-primary Agent's opener when it accepts both host-owned scopes. */
export interface AgentConversationOpener {
  (request: AgentSessionOpenRequest, host: AgentSessionRuntimeContext): AgentSessionRuntime | Promise<AgentSessionRuntime>;
  (request: AgentExecutionRunOpenRequest, host: AgentExecutionRunRuntimeContextV1):
    AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>;
}

export type AgentExecutionRunConversationEventV1 = AgentSessionRuntimeEvent extends infer Event
  ? Event extends AgentSessionRuntimeEvent
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> & Readonly<{ emittedAtMs?: number }>
    : never
  : never;

/**
 * Scope-neutral provider conversation used by shared protocol composers. It
 * deliberately carries no Happier Session identity or Session-only services.
 */
export interface AgentExecutionRunConversationRuntimeV1<
  Event extends AgentExecutionRunConversationEventV1 = AgentExecutionRunConversationEventV1,
> extends Disposable {
  /** False when the provider could not load the supplied native skill delivery. */
  readonly skillsDelivered?: boolean;
  /** Live support for correlating provider-started turns to an admitted tool call. */
  readonly runtimeCapabilities?: Pick<NonNullable<AgentSessionRuntime['runtimeCapabilities']>, 'providerContinuations'>;
  send(
    request: AgentSessionSendRequest,
    options?: AgentExecutionRunConversationSendOptionsV1,
  ): Promise<AgentExecutionRunSendResult>;
  cancel?(
    request: Readonly<{
      turnId: string;
      reason: 'user' | 'hostShutdown' | 'sessionDispose' | 'runtimeRecovery';
    }>,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<Readonly<{
    status: 'requested' | 'notRunning' | 'unavailable' | 'unsupported';
    turnId?: string;
    diagnostic?: PluginDiagnosticData;
  }>>;
  watch(listener: (event: Event) => void): Disposable;
}

export type AgentExecutionRunConversationSendOptionsV1 = Readonly<{
  signal?: AbortSignal;
  /** Resolved native policy for this input; apply before effects or refuse the input. */
  permissionIntent?: AgentPermissionIntent;
  /** Exact host-authored identity also carried in `request.inputIds`. */
  localInputId?: string;
  /** Per-turn result contract; never retained as conversation-wide configuration. */
  resultContract?: AgentExecutionRunResultContractV1;
  /** Exact current admission authority also carried on the native send request. */
  causalPermissionAuthority?: AgentSessionSendRequest['causalPermissionAuthority'];
}>;

type AgentExecutionRunEventInput = AgentExecutionRunEvent extends infer Event
  ? Event extends AgentExecutionRunEvent
    ? Omit<Event, 'sequence' | 'runId' | 'emittedAtMs'>
    : never
  : never;

export type AgentFiniteExecutionRunProgressEvent =
  | Extract<AgentExecutionRunEventInput, { kind: 'run-progress' }>
  | Readonly<{
      kind: 'output-delta';
      channel: 'assistant' | 'reasoning';
      text: string;
    }>
  | Readonly<{ kind: 'checkpoint'; checkpointId: string }>
  | Extract<AgentExecutionRunEventInput, { kind: 'usage-observed' }>;

export type AgentFiniteExecutionRunResult =
  | Readonly<{ status: 'complete'; diagnostic?: PluginDiagnosticData }>
  | Readonly<{ status: 'failed'; diagnostic?: PluginDiagnosticData }>
  | Readonly<{ status: 'cancelled'; diagnostic?: PluginDiagnosticData }>;

export type AgentFiniteExecutionRunHostOptions = Readonly<{
  request: Extract<AgentExecutionRunOpenRequest, { kind: 'create' }>;
  signal?: AbortSignal;
  execute(context: Readonly<{
    signal: AbortSignal;
    emit(event: AgentFiniteExecutionRunProgressEvent): void;
  }>): Promise<AgentFiniteExecutionRunResult>;
  /** Supplies a diagnostic for an untyped execution failure. */
  mapFailure(error: unknown): PluginDiagnosticData;
  unsupportedSendDiagnostic: PluginDiagnosticData;
}>;

function isTerminalExecutionRunEvent(event: AgentExecutionRunEventInput): boolean {
  return event.kind === 'run-complete'
    || event.kind === 'run-failed'
    || event.kind === 'run-cancelled';
}

type AgentExecutionRunLifecycle = Readonly<{
  runtime: AgentExecutionRunRuntime;
  emit(event: AgentExecutionRunEventInput, emittedAtMs?: number): void;
  isTerminal(): boolean;
}>;

type AgentExecutionRunLifecycleOptions = Readonly<{
  runId: string;
  send(
    lifecycle: AgentExecutionRunLifecycle,
    input: AgentSessionInput,
    options?: Parameters<AgentExecutionRunRuntime['send']>[1],
  ): Promise<AgentExecutionRunSendResult>;
  stop(
    lifecycle: AgentExecutionRunLifecycle,
    options?: Readonly<{ signal?: AbortSignal }>,
  ): Promise<AgentExecutionRunStopResult>;
  dispose(): Promise<void>;
}>;

/**
 * The single owner of Execution Run publication, replay, terminalization, and
 * disposal for direct finite execution engines.
 */
export function createExecutionRunLifecycle(
  options: AgentExecutionRunLifecycleOptions,
): AgentExecutionRunLifecycle {
  const listeners = new Set<(event: AgentExecutionRunEvent) => void>();
  let preWatchReplay: AgentExecutionRunEvent[] | null = [];
  let terminalEvent: AgentExecutionRunEvent | null = null;
  let sequence = 0;
  let terminal = false;
  let disposed = false;
  let disposePromise: Promise<void> | null = null;

  const emit = (event: AgentExecutionRunEventInput, emittedAtMs = Date.now()): void => {
    if (terminal) return;
    if (isTerminalExecutionRunEvent(event)) terminal = true;
    const published = Object.freeze({
      ...event,
      sequence: ++sequence,
      runId: options.runId,
      emittedAtMs,
    }) as AgentExecutionRunEvent;
    preWatchReplay?.push(published);
    if (isTerminalExecutionRunEvent(event)) terminalEvent = published;
    for (const listener of Array.from(listeners)) {
      try {
        listener(published);
      } catch {
        // One projection cannot interrupt ordered publication or terminal cleanup.
      }
    }
  };

  let lifecycle!: AgentExecutionRunLifecycle;
  const runtime: AgentExecutionRunRuntime = {
    async send(input, sendOptions) {
      if (terminal || disposed) return { status: 'unavailable' };
      return await options.send(lifecycle, input, sendOptions);
    },
    async stop(stopOptions) {
      if (terminal || disposed) return { status: 'notRunning' };
      return await options.stop(lifecycle, stopOptions);
    },
    watch(listener) {
      if (preWatchReplay !== null) {
        const replay = preWatchReplay;
        preWatchReplay = null;
        for (const event of replay) listener(event);
      } else if (terminalEvent !== null) {
        listener(terminalEvent);
      }
      if (!terminal && !disposed) listeners.add(listener);
      return {
        dispose() {
          listeners.delete(listener);
        },
      };
    },
    async dispose() {
      if (disposePromise) return await disposePromise;
      // Establish the exactly-once fence before terminal publication: a Run
      // subscriber may synchronously re-enter dispose while receiving the
      // cancellation event.
      disposePromise = Promise.resolve();
      disposed = true;
      emit({ kind: 'run-cancelled' });
      listeners.clear();
      // Terminal truth and controller retirement are host-owned settlement.
      // Provider cleanup is exactly-once, detached, and best effort: a plugin
      // promise that never settles must not retain a completed Run forever.
      void Promise.resolve()
        .then(async () => await options.dispose())
        .catch(() => undefined);
      return await disposePromise;
    },
  };
  lifecycle = Object.freeze({
    runtime: Object.freeze(runtime),
    emit,
    isTerminal: () => terminal,
  });
  emit({ kind: 'run-start' });
  return lifecycle;
}

export function readPluginErrorDiagnostic(error: unknown): PluginDiagnosticData | undefined {
  if (!isPluginError(error)) return undefined;
  const { details, failureCause, remediation } = error.data;
  return {
    code: error.code,
    severity: 'error',
    message: error.message,
    details: failureCause === undefined ? details : {
      ...(isJsonObject(details) ? details : details === undefined ? {} : { producerDetails: details }),
      failureCause,
    },
    ...(remediation === undefined ? {} : { remediation }),
  };
}

/**
 * A finite Run that failed has no other result, so its own sentence is what the person reads. The host keeps a
 * failure's words only from its typed cause; a cause the operation already gave stands.
 */
function withFiniteFailureReason(diagnostic: PluginDiagnosticData): PluginDiagnosticData {
  const { message, details } = diagnostic;
  const facts = isJsonObject(details) ? details : {};
  if (!message || facts.failureCause !== undefined) return diagnostic;
  return { ...diagnostic, details: { ...facts,
    failureCause: { phase: 'client_start', failureReason: 'unknown', providerErrorMessage: message } } };
}

/**
 * Runs one native finite operation behind the canonical Execution Run event,
 * cancellation, replay, terminalization, and disposal lifecycle.
 */
export function createFiniteExecutionRunHostRuntime(
  options: AgentFiniteExecutionRunHostOptions,
): AgentExecutionRunRuntime {
  const abortController = new AbortController();
  const signal = options.signal
    ? AbortSignal.any([options.signal, abortController.signal])
    : abortController.signal;
  let execution: Promise<void>;
  const lifecycle = createExecutionRunLifecycle({
    runId: options.request.runId,
    async send() {
      return {
        status: 'unsupported',
        diagnostic: options.unsupportedSendDiagnostic,
      };
    },
    async stop() {
      abortController.abort(new Error('Finite Agent execution run stopped'));
      return { status: 'requested' };
    },
    async dispose() {
      abortController.abort(new Error('Finite Agent execution run disposed'));
      void execution.catch(() => undefined);
    },
  });
  execution = (async () => {
    let result: AgentFiniteExecutionRunResult;
    try {
      result = await options.execute({ signal, emit: lifecycle.emit });
    } catch (error) {
      result = signal.aborted
        ? { status: 'cancelled' }
        : { status: 'failed', diagnostic: readPluginErrorDiagnostic(error) ?? options.mapFailure(error) };
    }
    if (result.status === 'complete') {
      lifecycle.emit({
        kind: 'run-complete',
        ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
      });
    } else if (result.status === 'failed') {
      lifecycle.emit({
        kind: 'run-failed',
        ...(result.diagnostic ? { diagnostic: withFiniteFailureReason(result.diagnostic) } : {}),
      });
    } else {
      lifecycle.emit({
        kind: 'run-cancelled',
        ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
      });
    }
  })();
  return Object.freeze({
    ...lifecycle.runtime,
    waitForSettlement: () => execution,
  });
}
