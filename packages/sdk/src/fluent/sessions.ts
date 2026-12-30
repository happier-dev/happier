import type { PublicActionInputById, PublicActionResultById } from '../actions/generated.js';
import type { SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';
import type { FollowTranscriptOptions, HappierTranscriptItem } from '../subscriptions.js';
import type { HappierSessionController, HappierSessionLiveOptions } from '../live/types.js';
import type { ActionExecute, ActionExecutionOptions, ActionTarget } from '../types.js';
import { HappierActionError, HappierTransportError } from '../errors.js';
import { loadSdkActionSpec } from '../actions/loadPublicActionSpec.js';
import { bindPublicActionInput, correspondenceOptions } from './boundActionCall.js';
import { createSessionExecutionRuns, type HappierSessionExecutionRuns } from './sessionExecutionRuns.js';

type WithoutSessionId<T> = T extends object ? Omit<T, 'sessionId'> : never;
type SessionSpawnActionInput = PublicActionInputById['session.spawn_new'];
type MachineSessionSpawnActionInput = Exclude<SessionSpawnActionInput, { sessionPlacement: { kind: 'home' } }>;
type SessionSpawnSuccessResult = Extract<
  PublicActionResultById['session.spawn_new'],
  Readonly<{ type: 'success' }>
>;
type SessionSpawnInitialInputFailure = Exclude<
  SessionSpawnSuccessResult['initialInput'],
  Readonly<{ status: 'accepted' }> | Readonly<{ status: 'alreadyAccepted' }>
>;
type SessionSpawnSuccessWithInitialInputFailure = SessionSpawnSuccessResult & Readonly<{
  initialInput: SessionSpawnInitialInputFailure;
}>;
type AgentBackendInventoryItem = PublicActionResultById['agents.backends.list']['items'][number];
type AgentTarget = NonNullable<SessionSpawnActionInput['agentTarget']>;

/**
 * Author-facing Session creation input for a client already bound to a
 * Machine. Transport routing remains at `machine(machineId)`; the current
 * Machine inventory resolves the friendly Agent id to the canonical target.
 */
export type HappierSessionSpawnInput = Readonly<
  Omit<MachineSessionSpawnActionInput, 'agentTarget' | 'executionTarget' | 'initialInput'> & Readonly<{
    /** Friendly Agent id resolved through inventory, or an already qualified canonical Agent target key. */
    agent: string;
    initialMessage?: string;
  }>
>;

/** Additional Action input for `session.sendAndWait()`, whose Session and reply mode are fixed by the fluent handle. */
export type HappierSessionSendAndWaitInput = Readonly<
  Omit<Extract<PublicActionInputById['session.message.send'], { message: string }>, 'sessionId' | 'message' | 'wait' | 'reply' | 'returnToSessionId'>
>;

/** Per-call controls for an unbound fluent Session client. */
export type HappierSessionSpawnOptions = ActionExecutionOptions;

/** Exact folder membership and tag membership each use ANY; the two filters combine with AND. */
export type HappierSessionListInput = Readonly<Partial<Pick<SessionListQueryV1,
  'folderIds' | 'storage' | 'includeInactive' | 'cursor' | 'limit'
>> & { tagIds?: SessionListQueryV1['tagIds']['include'] }>;

export function buildFluentSessionListQuery(input: HappierSessionListInput): NonNullable<PublicActionInputById['session.list']['query']> {
  const { folderIds, tagIds, cursor, limit, storage, includeInactive, ...query } = input;
  return {
    v: 1,
    storage: storage === undefined ? 'active' : storage,
    includeInactive: includeInactive === undefined ? true : includeInactive,
    scope: 'all_accessible',
    attention: 'any',
    audiences: { include: [], exclude: [] },
    ...query,
    tagIds: { include: [...(tagIds ?? [])], exclude: [] },
    ...(folderIds === undefined ? {} : { folderIds: [...folderIds] }),
    ...(cursor === undefined ? {} : { cursor }),
    ...(limit === undefined ? {} : { limit }),
  };
}

type HappierMachineSessionOptions = Readonly<Omit<ActionExecutionOptions, 'target'>>;

export type HappierAgentUnavailableReason = 'not_installed' | 'disabled' | 'identity_unavailable';

/** The requested Agent cannot be selected from this Machine's current inventory. */
export class HappierAgentUnavailableError extends Error {
  readonly agentId: string;
  readonly reason: HappierAgentUnavailableReason;

  constructor(agentId: string, reason: HappierAgentUnavailableReason) {
    super(
      reason === 'not_installed'
        ? `The Agent ${JSON.stringify(agentId)} is not installed on this Machine.`
        : reason === 'disabled'
          ? `The Agent ${JSON.stringify(agentId)} is disabled on this Machine.`
          : `The Agent ${JSON.stringify(agentId)} cannot be used to create a Session on this Machine.`,
    );
    this.name = 'HappierAgentUnavailableError';
    this.agentId = agentId;
    this.reason = reason;
  }
}

export class HappierSessionSpawnError extends Error {
  readonly result: Exclude<PublicActionResultById['session.spawn_new'], Readonly<{ type: 'success' }>>;
  readonly requestId: string | undefined;

  constructor(
    result: Exclude<PublicActionResultById['session.spawn_new'], Readonly<{ type: 'success' }>>,
    requestId?: string,
  ) {
    super(`${formatSessionSpawnFailure(result)}${requestId === undefined ? '' : ` (requestId=${requestId})`}`);
    this.name = 'HappierSessionSpawnError';
    this.result = result;
    this.requestId = requestId;
  }
}

function formatSessionSpawnFailure(
  result: Exclude<PublicActionResultById['session.spawn_new'], Readonly<{ type: 'success' }>>,
): string {
  if (result.type === 'pending') {
    return `Session creation is pending (${result.outcome}); retry with the same creation key.`;
  }
  const detail = 'launchError' in result && result.launchError
    ? `/${result.launchError.code}): ${result.launchError.message}`
    : 'providerError' in result && result.providerError
      ? `/${result.providerError.code})`
      : 'terminalHostError' in result && result.terminalHostError
        ? `/${result.terminalHostError.host}:${result.terminalHostError.reason})`
        : ')';
  return `Session creation failed (${result.code}${detail}`;
}

export type HappierSession<TOptions extends ActionExecutionOptions = ActionExecutionOptions> = Readonly<{
  id: string;
  runs: HappierSessionExecutionRuns<TOptions>;
  send: (
    message: string,
    options?: TOptions,
  ) => Promise<PublicActionResultById['session.message.send']>;
  sendAndWait: (
    message: string,
    input?: HappierSessionSendAndWaitInput,
    options?: TOptions,
  ) => Promise<PublicActionResultById['session.message.send']>;
  waitForIdle: (
    input?: WithoutSessionId<PublicActionInputById['session.wait.idle']>,
    options?: TOptions,
  ) => Promise<PublicActionResultById['session.wait.idle']>;
  history: (
    input?: WithoutSessionId<PublicActionInputById['session.transcript.get']>,
    options?: TOptions,
  ) => Promise<PublicActionResultById['session.transcript.get']>;
  followTranscript: (options?: FollowTranscriptOptions) => AsyncIterable<HappierTranscriptItem>;
  live: (options?: HappierSessionLiveOptions) => Promise<HappierSessionController>;
  stop: (options?: TOptions) => Promise<PublicActionResultById['session.stop']>;
}>;

/**
 * A Session was committed, but the initial message requested through the
 * fluent API was not admitted. Continue with `session`; inspect
 * `result.initialInput` for the canonical admission disposition.
 */
export class HappierSessionInitialInputError<TOptions extends ActionExecutionOptions = ActionExecutionOptions> extends Error {
  readonly session: HappierSession<TOptions>;
  readonly result: SessionSpawnSuccessWithInitialInputFailure;
  readonly requestId: string | undefined;

  constructor(
    session: HappierSession<TOptions>,
    result: SessionSpawnSuccessWithInitialInputFailure,
    requestId?: string,
  ) {
    super(
      `Session ${JSON.stringify(result.sessionId)} was committed, but its initial message was not admitted: ${result.initialInput.status}.`,
    );
    this.name = 'HappierSessionInitialInputError';
    this.session = session;
    this.result = result;
    this.requestId = requestId;
  }
}

/** A fluent Session list, including any named grant sources that could not answer. */
export type HappierSessionListResult = PublicActionResultById['session.list'] & Readonly<{
  unavailableSources?: readonly Readonly<{
    kind: 'session';
    id: string;
    cause: HappierActionError | HappierTransportError;
  }>[];
}>;

export type HappierSessions<TOptions extends ActionExecutionOptions = ActionExecutionOptions> = Readonly<{
  list: (
    input?: HappierSessionListInput,
    options?: TOptions,
  ) => Promise<HappierSessionListResult>;
  spawn: (
    input: HappierSessionSpawnInput,
    options?: TOptions,
  ) => Promise<HappierSession<TOptions> & Readonly<{ requestId: string }>>;
  get: (sessionId: string) => HappierSession<TOptions>;
  followTranscript: (
    sessionId: string,
    options?: FollowTranscriptOptions,
  ) => AsyncIterable<HappierTranscriptItem>;
}>;

/** The same fluent Session collection, with routing fixed by its bound client. */
export type HappierMachineSessions = HappierSessions<HappierMachineSessionOptions>;

type SessionCollectionParams = Readonly<{
  execute: ActionExecute;
  sessionTarget?: (sessionId: string) => ActionTarget;
  readNamedSessionListGrant?: (signal?: AbortSignal) => Promise<readonly string[] | undefined>;
  spawn: (
    input: SessionSpawnActionInput,
    options?: ActionExecutionOptions,
  ) => Promise<Readonly<{ result: PublicActionResultById['session.spawn_new']; requestId: string }>>;
  followTranscript: (
    sessionId: string,
    options?: FollowTranscriptOptions,
  ) => AsyncIterable<HappierTranscriptItem>;
  requireSessionId: (sessionId: string) => string;
  live: (sessionId: string, options?: HappierSessionLiveOptions) => Promise<HappierSessionController>;
}>;

function resolveAgentTarget(
  items: readonly AgentBackendInventoryItem[],
  agentId: string,
): AgentTarget {
  const candidate = items.find((item) => item.agentId === agentId);
  if (candidate === undefined) throw new HappierAgentUnavailableError(agentId, 'not_installed');
  if (!candidate.enabled) throw new HappierAgentUnavailableError(agentId, 'disabled');
  if (candidate.identity === undefined) {
    throw new HappierAgentUnavailableError(agentId, 'identity_unavailable');
  }
  return { kind: 'agent', identity: candidate.identity };
}

/**
 * A token may allow creating Sessions without allowing the Agent list. Names
 * with one fixed meaning still work: a bundled Agent's short name and an
 * installed Agent's `<plugin>/<agent>` name. The spawn owner checks whether
 * the Agent can be used on this Machine.
 */
async function resolveAgentTargetWithoutInventory(agentId: string, refusal: unknown): Promise<AgentTarget> {
  if (!(refusal instanceof HappierActionError || refusal instanceof HappierTransportError)
    || refusal.code !== 'credential_scope_denied') throw refusal;
  const { normalizeBackendTargetKeyV2Input, parseBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
  const key = normalizeBackendTargetKeyV2Input(`backend:${agentId}`);
  const target = typeof key === 'string' && key.startsWith('agent:') ? parseBackendTargetKeyV2(key) : null;
  if (target?.kind === 'agent' && target.definitionId === undefined) return target;
  const error = new HappierActionError(
    refusal.code,
    `This token is not allowed to look up Agent names, so ${JSON.stringify(agentId)} cannot be resolved. Use the Agent's full target key (agent:<plugin>/<agent>), or allow agents.backends.list for the token.`,
    refusal.details,
    refusal.requestId,
  );
  error.cause = refusal;
  throw error;
}

function hasInitialInputFailure(
  result: SessionSpawnSuccessResult,
): result is SessionSpawnSuccessWithInitialInputFailure {
  return result.initialInput.status !== 'accepted' && result.initialInput.status !== 'alreadyAccepted';
}

export function createSessions<TOptions extends ActionExecutionOptions = ActionExecutionOptions>(
  params: SessionCollectionParams,
): HappierSessions<TOptions> {
  const get = (sessionId: string): HappierSession<TOptions> => {
    const id = params.requireSessionId(sessionId);
    const optionsForSession = (options: TOptions | undefined): ActionExecutionOptions | undefined => {
      const target = options?.target ?? params.sessionTarget?.(id);
      return target === undefined ? options : { ...(options ?? {}), target };
    };
    return Object.freeze({
      id,
      runs: createSessionExecutionRuns<TOptions>({ sessionId: id, execute: params.execute, optionsForSession }),
      send: async (message: string, options?: TOptions) => await params.execute(
        'session.message.send',
        await bindPublicActionInput('session.message.send', { sessionId: id, message }, options?.requestId),
        optionsForSession(options),
      ),
      sendAndWait: async (message: string, input = {}, options?: TOptions) => {
        // Remove the predecessor field even for untyped callers; an undefined
        // property is not valid in the encrypted JSON request envelope.
        const { wait: _legacyWait, ...fields } = { ...input, wait: undefined };
        return await params.execute(
          'session.message.send',
          await bindPublicActionInput(
            'session.message.send',
            { ...fields, sessionId: id, message, reply: 'wait' },
            options?.requestId,
          ),
          optionsForSession(options),
        );
      },
      waitForIdle: async (input = {}, options?: TOptions) => await params.execute(
        'session.wait.idle',
        await bindPublicActionInput('session.wait.idle', { ...input, sessionId: id }, options?.requestId),
        optionsForSession(options),
      ),
      history: async (input = {}, options?: TOptions) => await params.execute(
        'session.transcript.get',
        await bindPublicActionInput('session.transcript.get', { ...input, sessionId: id }, options?.requestId),
        optionsForSession(options),
      ),
      followTranscript: (options?: FollowTranscriptOptions) => params.followTranscript(id, options),
      live: (options?: HappierSessionLiveOptions) => params.live(id, options),
      stop: async (options?: TOptions) => await params.execute(
        'session.stop',
        await bindPublicActionInput('session.stop', { sessionId: id }, options?.requestId),
        optionsForSession(options),
      ),
    });
  };

  return Object.freeze({
    list: async (input: HappierSessionListInput = {}, options?: TOptions) => {
      const { limit } = input;
      const actionInput = await bindPublicActionInput('session.list', {
        query: buildFluentSessionListQuery(input),
      }, options?.requestId);
      const granted = options?.target === undefined
        ? await params.readNamedSessionListGrant?.(options?.signal) : undefined;
      if (!granted) return await params.execute('session.list', actionInput, options);

      // Each request carries its own proof and correlation id.
      const results = await Promise.allSettled(granted.map(sessionId => params.execute('session.list', actionInput, {
        signal: options?.signal,
        surface: options?.surface,
        ...(granted.length === 1 ? { requestId: options?.requestId } : {}),
        target: { kind: 'session', sessionId },
      })));
      options?.signal?.throwIfAborted();
      const answered = results.filter(result => result.status === 'fulfilled');
      const failures = results.flatMap((result, index) => {
        if (result.status === 'fulfilled') return [];
        const cause: unknown = result.reason;
        const typed = cause instanceof HappierActionError || cause instanceof HappierTransportError;
        if (typed && cause.code === 'session_not_found') return [];
        return [{
          kind: 'session' as const,
          id: granted[index]!,
          original: cause,
          cause: typed ? cause : new HappierTransportError('Session lookup failed.'),
        }];
      });
      if (answered.length === 0 && failures.length > 0) throw failures[0]!.original;
      const [{ markSessionListQueryResultV1 }, { SessionListResultSchema }] = await Promise.all([
        import('@happier-dev/protocol/sessions/awareness/action'),
        import('@happier-dev/protocol/sessions/control/listResult'),
      ]);
      const pages = answered.map(({ value }) => SessionListResultSchema.parse(value));
      const sessions = pages.flatMap(page => page.sessions)
        .sort((a, b) => b.activeAt - a.activeAt || b.id.localeCompare(a.id));
      return markSessionListQueryResultV1({
        sessions: sessions.slice(0, limit),
        nextCursor: null,
        hasNext: (limit !== undefined && sessions.length > limit)
          || pages.some(page => page.hasNext === true || page.nextCursor != null),
        attentionNextCursor: null,
        attentionHasNext: false,
        ...(failures.length === 0 ? {} : {
          unavailableSources: failures.map(({ kind, id, cause }) => ({ kind, id, cause })),
        }),
      });
    },
    async spawn(input: HappierSessionSpawnInput, options?: TOptions) {
      const { agent, initialMessage, ...actionInput } = input;
      // Overlap cold ActionSpec family loading with backend-target resolution.
      void loadSdkActionSpec('session.spawn_new').catch(() => undefined);
      let agentTarget: AgentTarget;
      if (agent.startsWith('agent:')) {
        const { parseBackendTargetKeyV2 } = await import('@happier-dev/protocol/backends/targets/backendTargetRefV2');
        const target = parseBackendTargetKeyV2(agent);
        if (target.kind !== 'agent') throw new HappierAgentUnavailableError(agent, 'identity_unavailable');
        // A create-only grant need not admit catalog discovery. The canonical
        // spawn owner checks this qualified Agent's current availability.
        agentTarget = target;
      } else {
        agentTarget = await params.execute(
          'agents.backends.list',
          { includeDisabled: true },
          correspondenceOptions(options),
        ).then(
          (inventory) => resolveAgentTarget(inventory.items, agent),
          (refusal: unknown) => resolveAgentTargetWithoutInventory(agent, refusal),
        );
      }
      const { result, requestId } = await params.spawn(await bindPublicActionInput('session.spawn_new', {
        ...actionInput,
        ...(initialMessage === undefined ? {} : { initialInput: { text: initialMessage } }),
        agentTarget,
      }, options?.requestId), options);
      if (result.type !== 'success') throw new HappierSessionSpawnError(result, requestId);
      const session = Object.freeze({ ...get(result.sessionId), requestId });
      if (initialMessage !== undefined && hasInitialInputFailure(result)) {
        throw new HappierSessionInitialInputError<TOptions>(session, result, requestId);
      }
      return session;
    },
    get,
    followTranscript: params.followTranscript,
  });
}

export function createMachineSessions(
  params: SessionCollectionParams,
): HappierMachineSessions {
  return createSessions<HappierMachineSessionOptions>(params);
}
