import type { PluginDiagnosticData } from '../diagnostics.js';
import { createNativeAgentInputRequest, createNativeAgentTurnInteraction } from '@happier-dev/agents';
import { isPluginError } from '../errors.js';
import type { PluginContributionRef } from '../identity.js';
import type { Disposable } from '../lifecycle.js';
import type { PluginJsonSchemaV2 } from '../actions/actionTypeMap.generated.js';
import type { AgentExecutionTargetV1, ProviderBoundModelRef } from '@happier-dev/protocol';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { AgentExecutionRunEventV1 } from '@happier-dev/protocol/runtime';
import type { ReviewFindingsV2 } from '@happier-dev/protocol/messages/structured/reviewFindingsV2';
import type { AgentExecutionRunHostServicesV1, AgentRuntimeContext, AgentSessionRuntimeContext } from './context.js';
import type { AgentSessionRuntimeFactory } from './controls.js';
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
    runnerConnectedAccountPurposes?: readonly string[];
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

/**
 * Additive detached-run facet for Session-primary Agents. Its lifecycle is an
 * Execution Run; it must not call the Session V1 factory with a Run id.
 */
export interface AgentSessionExecutionRunRuntimeFactoryV1 {
  /** Opens without submitting input. The host chooses the finite or retained lifetime. */
  openConversation(
    request: AgentExecutionRunOpenRequest,
    context: AgentExecutionRunRuntimeContextV1,
  ): AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>;
}

/** A Session-primary Agent's opener when it accepts both host-owned scopes. */
export interface AgentConversationOpener {
  readonly acceptsExecutionRunContextV1: true;
  (request: AgentSessionOpenRequest, host: AgentSessionRuntimeContext): AgentSessionRuntime | Promise<AgentSessionRuntime>;
  (request: AgentExecutionRunOpenRequest, host: AgentExecutionRunRuntimeContextV1):
    AgentExecutionRunConversationRuntimeV1 | Promise<AgentExecutionRunConversationRuntimeV1>;
}

function acceptsExecutionRunContext(open: unknown): open is AgentConversationOpener {
  return typeof open === 'function' && 'acceptsExecutionRunContextV1' in open && open.acceptsExecutionRunContextV1 === true;
}

export function readAgentConversationOpener(
  factory: AgentSessionRuntimeFactory | undefined,
): AgentConversationOpener | undefined {
  const open = factory?.open;
  return acceptsExecutionRunContext(open) ? open : undefined;
}

export function readAgentExecutionRunConversationFactory(
  factory: AgentSessionRuntimeFactory | undefined,
): AgentSessionExecutionRunRuntimeFactoryV1 | undefined {
  if (!factory) return undefined;
  const open = readAgentConversationOpener(factory);
  if (open) {
    return { openConversation: (request, host) => open.call(factory, request, host) };
  }
  const separate = factory.executionRunContextV1;
  return typeof separate?.openConversation === 'function' ? separate : undefined;
}

export type AgentExecutionRunConversationEventV1 = AgentSessionRuntimeEvent extends infer Event
  ? Event extends AgentSessionRuntimeEvent
    ? Omit<Event, 'sequence' | 'sessionId' | 'emittedAtMs'> & Readonly<{ emittedAtMs?: number }>
      & (Event extends { kind: 'turn-complete' }
        ? Readonly<{ /** The provider's length-stop diagnostic, used by finite Runs. */ lengthStop?: PluginDiagnosticData }>
        : unknown)
    : never
  : never;

/**
 * Scope-neutral provider conversation used by shared protocol composers. It
 * deliberately carries no Happier Session identity or Session-only services.
 */
export interface AgentExecutionRunConversationRuntimeV1<
  Event extends AgentExecutionRunConversationEventV1 = AgentExecutionRunConversationEventV1,
> extends Disposable {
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

export type AgentExecutionRunConversationAdapterOptionsV1<
  Event extends AgentExecutionRunConversationEventV1 = AgentExecutionRunConversationEventV1,
> = Readonly<{
  /** Opening is host-supplied. Only a create request carries an initial input. */
  request: AgentExecutionRunOpenRequest;
  openConversation():
    | AgentExecutionRunConversationRuntimeV1<Event>
    | Promise<AgentExecutionRunConversationRuntimeV1<Event>>;
  readCheckpointId?: (event: Event) => string | null;
  /** Observes only the active turn's usage, preserving the provider's exact event. */
  observeUsage?: (event: Extract<Event, { kind: 'usage-observed' | 'skill-usage' }>) => void;
}>;

type AgentExecutionRunEventInput = AgentExecutionRunEvent extends infer Event
  ? Event extends AgentExecutionRunEvent
    ? Omit<Event, 'sequence' | 'runId' | 'emittedAtMs'>
    : never
  : never;

export type AgentFiniteExecutionRunProgressEvent =
  | Readonly<{ kind: 'run-progress' }>
  | Readonly<{
      kind: 'output-delta';
      channel: 'assistant' | 'reasoning';
      text: string;
    }>
  | Readonly<{ kind: 'checkpoint'; checkpointId: string }>
  | Extract<AgentExecutionRunEventInput, { kind: 'usage-observed' }>;

export type AgentFiniteExecutionRunResult =
  | Readonly<{ status: 'complete' }>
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
 * disposal. Session-backed and direct finite projections supply only their
 * distinct admission, cancellation, and native-cleanup operations.
 */
function createExecutionRunLifecycle(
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

function readPluginErrorDiagnostic(error: unknown): PluginDiagnosticData | undefined {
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
      lifecycle.emit({ kind: 'run-complete' });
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

function createExecutionRunRuntimeFromConversation<Event extends AgentExecutionRunConversationEventV1>(
  options: Omit<AgentExecutionRunConversationAdapterOptionsV1<Event>, 'openConversation'>,
  session: AgentExecutionRunConversationRuntimeV1<Event>,
): AgentExecutionRunRuntime {
  const interaction = createNativeAgentTurnInteraction(options.request.runId);
  let initialLocalInputId = options.request.kind === 'create' ? options.request.localInputId : undefined;
  let subscription: Disposable | null = null;
  const disposeAfterTerminal = (): void => {
    void Promise.resolve().then(async () => await lifecycle.runtime.dispose()).catch(() => {
      // The terminal Run fact remains authoritative when provider cleanup fails.
    });
  };
  const lifecycle = createExecutionRunLifecycle({
    runId: options.request.runId,
    async send({ emit }, input, sendOptions) {
      if (interaction.read()) return { status: 'unavailable' };
      const occurrence = interaction.begin(sendOptions?.localInputId ?? initialLocalInputId);
      initialLocalInputId = undefined;
      let result: AgentExecutionRunSendResult;
      try {
        const causalPermissionAuthority = sendOptions?.causalPermissionAuthority
          ?? options.request.causalPermissionAuthority;
        const request = createNativeAgentInputRequest(occurrence, input, { kind: 'newTurn', turnId: occurrence.turnId }, causalPermissionAuthority);
        result = await interaction.send(occurrence, () => session.send(request, sendOptions));
      } catch (error) {
        const diagnostic = readPluginErrorDiagnostic(error);
        emit({ kind: 'run-failed', ...(diagnostic === undefined ? {} : { diagnostic }) });
        try {
          await lifecycle.runtime.dispose();
        } catch {
          // Preserve the send failure after cleanup has been attempted.
        }
        throw error;
      }
      if (result.status === 'admitted') return { status: 'admitted' };
      emit({
        kind: 'run-failed',
        ...(result.diagnostic ? { diagnostic: result.diagnostic } : {}),
      });
      try {
        await lifecycle.runtime.dispose();
      } catch {
        // Preserve the provider rejection after cleanup has been attempted.
      }
      return { status: result.status, diagnostic: result.diagnostic };
    },
    async stop(_lifecycle, stopOptions) {
      const result = await interaction.cancel(async turnId => await session.cancel?.({ turnId, reason: 'user' }, stopOptions)
        ?? { status: 'unsupported' as const });
      if (result?.status === 'notRunning') {
        await lifecycle.runtime.dispose();
      }
      return { status: result?.status ?? 'notRunning' };
    },
    async dispose() {
      try {
        subscription?.dispose();
      } finally {
        await session.dispose();
      }
    },
  });
  subscription = session.watch((event) => {
    if (lifecycle.isTerminal()) return;
    if (event.kind === 'usage-observed' || event.kind === 'skill-usage') {
      if (event.turnId === undefined ? !interaction.read() : !interaction.observe(event)) {
        return;
      }
      try {
        if (event.kind === 'usage-observed' && !options.observeUsage) {
          // Session-backed callers already own publication through their
          // explicit observer. Detached finite Runs carry the same payload.
          const { sessionId: _sessionId, sequence: _sequence, emittedAtMs, ...usage } = event as
            Extract<Event, { kind: 'usage-observed' }> & { sessionId?: string; sequence?: number };
          lifecycle.emit(usage, emittedAtMs);
        }
        // The kind check narrows the generic event to its usage members.
        options.observeUsage?.(event as Extract<Event, { kind: 'usage-observed' | 'skill-usage' }>);
      } catch {
        // Usage publication is observational and cannot change Run lifecycle.
      }
      return;
    }
    const checkpointId = options.readCheckpointId?.(event);
    if (checkpointId !== undefined && checkpointId !== null) {
      lifecycle.emit({ kind: 'checkpoint', checkpointId }, event.emittedAtMs);
      return;
    }
    const occurrence = interaction.observe(event);
    if (event.kind === 'runtime-ended') {
      lifecycle.emit({
        kind: 'run-failed',
        ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
      }, event.emittedAtMs);
      disposeAfterTerminal();
      return;
    }
    if (!occurrence) return;
    if (
      event.kind === 'input-rejected'
      || event.kind === 'input-custody-unknown'
      || event.kind === 'input-delivery-failed'
    ) {
      lifecycle.emit({
        kind: 'run-failed',
        diagnostic: event.kind === 'input-rejected' ? event.diagnostic : event.issue,
      }, event.emittedAtMs);
      disposeAfterTerminal();
      return;
    }
    if (event.kind !== 'message-delta'
      && event.kind !== 'transcript-message-committed'
      && event.kind !== 'turn-progress'
      && event.kind !== 'turn-complete'
      && event.kind !== 'turn-failed'
      && event.kind !== 'turn-cancelled') {
      return;
    }
    if ((event.kind === 'message-delta' || event.kind === 'transcript-message-committed')
      && event.sidechainId !== undefined) return;
    switch (event.kind) {
      case 'message-delta':
        lifecycle.emit({ kind: 'output-delta', channel: event.channel, text: event.text,
          ...(event.messageId ? { messageId: event.messageId } : {}),
          ...(event.phase ? { phase: event.phase } : {}) }, event.emittedAtMs);
        return;
      case 'transcript-message-committed':
        if (event.role !== 'assistant') return;
        lifecycle.emit({ kind: 'output-message-committed', channel: 'assistant',
          messageId: event.messageId, text: event.text }, event.emittedAtMs);
        return;
      case 'turn-progress':
        lifecycle.emit({ kind: 'run-progress' }, event.emittedAtMs);
        return;
      case 'turn-complete':
        lifecycle.emit(event.lengthStop
          ? { kind: 'run-failed', diagnostic: event.lengthStop }
          : { kind: 'run-complete' }, event.emittedAtMs);
        disposeAfterTerminal();
        return;
      case 'turn-failed':
        lifecycle.emit({ kind: 'run-failed', diagnostic: event.diagnostic }, event.emittedAtMs);
        disposeAfterTerminal();
        return;
      case 'turn-cancelled':
        lifecycle.emit({
          kind: 'run-cancelled',
          ...(event.diagnostic ? { diagnostic: event.diagnostic } : {}),
        }, event.emittedAtMs);
        disposeAfterTerminal();
        return;
    }
  });
  return lifecycle.runtime;
}

/**
 * Adapts a provider conversation that has no Happier Session identity into the
 * canonical Execution Run lifecycle. This is the truthful path used by
 * versioned protocol composers such as ACP execution-run V1.
 */
export async function createExecutionRunHostBackendFromConversationRuntime<
  Event extends AgentExecutionRunConversationEventV1 = AgentExecutionRunConversationEventV1,
>(
  options: AgentExecutionRunConversationAdapterOptionsV1<Event>,
): Promise<AgentExecutionRunRuntime> {
  let conversation: AgentExecutionRunConversationRuntimeV1<Event> | null = null;
  let runtime: AgentExecutionRunRuntime | null = null;
  try {
    conversation = await options.openConversation();
    runtime = createExecutionRunRuntimeFromConversation(options, conversation);
    if (options.request.kind === 'create') {
      const result = await runtime.send(options.request.input, {
        ...(options.request.localInputId ? { localInputId: options.request.localInputId } : {}),
        ...(options.request.resultContract ? { resultContract: options.request.resultContract } : {}),
        ...(options.request.causalPermissionAuthority
          ? { causalPermissionAuthority: options.request.causalPermissionAuthority }
          : {}),
      });
      if (result.status !== 'admitted') await runtime.dispose();
    }
    return runtime;
  } catch (error) {
    try {
      await (runtime?.dispose() ?? conversation?.dispose());
    } catch {
      // Preserve the opening or initial admission failure after cleanup.
    }
    throw error;
  }
}
