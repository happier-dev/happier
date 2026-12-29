import { randomUUID } from 'node:crypto';

import { cmd, fail, ok, yellow } from '@happier-dev/cli-common/output';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { readActionCliServerId, resolveActionCliCredentialTarget } from '@/cli/actions/actionServerTarget';
import type { StoredCredentials } from '@/persistence';
import { invalidCommandArguments, readIntFlagValue, readFlagValue, hasFlag, hasFlagValue, readCommandPositionals } from '@/cli/commands/shared/argvFlags';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { isNetworkConnectionErrorCode } from '@/api/client/classifyServerEndpointError';
import { retryHomeOperation } from '@/api/client/retryHomeOperation';
import { normalizeTranscriptHistoryResult } from '@/session/services/transcript/transcriptHistoryRows';
import {
  formatCliActionFailureText,
  normalizeActionExecuteResult,
  normalizeCliActionThrownError,
  projectCliActionFailure,
  throwCliActionFailure,
  type NormalizedCliActionExecuteResult,
} from './shared/normalizeActionExecuteResult';
import { tryHandleApprovalRequestCreated } from './shared/tryHandleApprovalRequestCreated';
import { assertSessionCommandArguments } from './shared/assertSessionCommandArguments';
import { SESSION_HELP_LINES, SESSION_HISTORY_VALUE_FLAGS } from './shared/sessionCommandUsage';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const SESSION_HISTORY_FOLLOW_POLL_MS = 250;
const SESSION_HISTORY_USAGE = `Usage: ${SESSION_HELP_LINES.history}`;
const MAX_COMPACT_HISTORY_MESSAGE_CHARS = 2_000;
const MAX_COMPACT_HISTORY_MESSAGE_LINES = 24;
const COMPACT_HISTORY_TRUNCATION_SUFFIX = '… [truncated; use --json for full text]';

type SessionHistoryDependencies = Readonly<{
  readCredentialsFn: () => Promise<StoredCredentials | null>;
  signal?: AbortSignal;
  /** Internal creation-flow boundary; ordinary history follows from the current tail. */
  initialFollowCursor?: string;
}>;

import { readScopedSessionCommandExecutor } from './shared/createSessionCommandExecutor';

type SessionActionExecutor = Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>;

function throwNormalizedActionError(
  result: Extract<NormalizedCliActionExecuteResult, { ok: false }>,
  message = result.errorMessage ?? result.errorCode,
): never {
  if (result.failureCause || result.requestId || result.effectAttempted !== undefined) {
    throwCliActionFailure({ ...result, error: message }, formatCliActionFailureText(message, result));
  }
  throw Object.assign(new Error(message), { code: result.errorCode });
}

function readRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function truncateCompactHistoryText(text: string): string {
  let end = Math.min(text.length, MAX_COMPACT_HISTORY_MESSAGE_CHARS);
  let lines = 1;
  for (let index = 0; index < end; index += 1) {
    if (text[index] !== '\n') continue;
    lines += 1;
    if (lines > MAX_COMPACT_HISTORY_MESSAGE_LINES) {
      end = index;
      break;
    }
  }
  if (end === text.length) return text;
  return `${text.slice(0, end).trimEnd()}\n${COMPACT_HISTORY_TRUNCATION_SUFFIX}`;
}

function formatCompactHistoryMessage(value: unknown): string {
  const message = readRecord(value);
  const role = typeof message?.role === 'string' && message.role.trim().length > 0
    ? message.role
    : 'unknown';
  const text = typeof message?.text === 'string' ? message.text : '';
  if (text.length > 0) {
    return `${role}: ${truncateCompactHistoryText(text)}`;
  }
  const kind = typeof message?.kind === 'string' && message.kind.trim().length > 0
    ? message.kind
    : null;
  return kind ? `${role} (${kind})` : role;
}

function readFollowPage(value: unknown): Readonly<{
  items: unknown[];
  nextCursor: string | null;
  truncated: boolean;
}> {
  const result = readRecord(value);
  if (!result || !Array.isArray(result.items)) {
    throw new Error('invalid_transcript_follow_result');
  }
  return {
    items: result.items,
    nextCursor: typeof result.nextCursor === 'string' && result.nextCursor.trim().length > 0
      ? result.nextCursor
      : null,
    truncated: result.truncated === true,
  };
}

function isSessionActive(value: unknown): boolean {
  const result = readRecord(value);
  const session = readRecord(result?.session);
  return session?.active === true;
}

async function waitForHistoryFollowPoll(signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(finish, SESSION_HISTORY_FOLLOW_POLL_MS);
    const onAbort = () => finish();
    function finish(): void {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function isHistoryHomeUnreachable(result: Extract<NormalizedCliActionExecuteResult, { ok: false }>): boolean {
  const cause = result.failureCause;
  if (result.errorCode === 'server_unreachable') return true;
  const code = cause?.errorCode ?? result.errorCode;
  if (code === RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE || code === RPC_ERROR_CODES.OUTCOME_UNKNOWN) return true;
  if (result.errorCode === 'target_unavailable' && !cause && result.details === undefined
    && (!result.errorMessage || result.errorMessage === result.errorCode)) return true;
  if (isNetworkConnectionErrorCode(result.errorCode)) return true;
  return result.errorCode === 'action_failed'
    && cause?.phase === 'dispatch'
    && (isNetworkConnectionErrorCode(cause.errorCode) || (
      cause.errorClass === 'HttpStatusError'
      && (cause.errorCode === null || cause.errorCode === 'target_unavailable')
      && (cause.httpStatus === 502 || cause.httpStatus === 503 || cause.httpStatus === 504)
    ));
}

function createHistoryHomeConnectionNotice(signal?: AbortSignal) {
  let connected = true;
  let canRead = true;
  let waiting = false;
  const update = () => {
    const nowWaiting = !connected || !canRead;
    if (waiting === nowWaiting || signal?.aborted) return;
    waiting = nowWaiting;
    console.error(waiting ? 'Waiting for Home to reconnect…' : 'Home is back. Following session history.');
  };
  return {
    onConnectionChange(value: boolean) { connected = value; update(); },
    onReadChange(value: boolean) { canRead = value; update(); },
    isWaiting: () => waiting,
  };
}

async function followSessionHistory(params: Readonly<{
  sessionId: string;
  format: 'compact' | 'raw';
  includeMeta: boolean;
  includeStructuredPayload: boolean;
  jsonl: boolean;
  signal?: AbortSignal;
  executor: SessionActionExecutor;
  /** Lease release must outlive a caller cancellation. */
  releaseExecutor: SessionActionExecutor;
  initialCursor: string;
  stopWhenInactive: boolean;
  homeNotice: ReturnType<typeof createHistoryHomeConnectionNotice>;
}>): Promise<Readonly<{ stopped: 'inactive' | 'aborted' }>> {
  const leaseId = randomUUID();
  const { followTranscriptSourceWithFiniteActions } = await import(
    '@happier-dev/agents/runtime/facets/transcriptSource'
  );
  let canRelease = true;
  const actionContext = { surface: 'cli', defaultSessionId: null } as const;
  const retrySignal = params.signal ?? new AbortController().signal;

  async function read(
    action: 'transcript.follow' | 'session.status.get',
    input: { sessionId: string; cursor?: string; leaseId?: string; waitForChanges?: true },
  ): Promise<Extract<NormalizedCliActionExecuteResult, { ok: true }> | null> {
    try {
      return await retryHomeOperation({ signal: retrySignal, pollIntervalMs: SESSION_HISTORY_FOLLOW_POLL_MS }, async () => {
        const result = await params.executor.execute(action, input, actionContext).then(
          (value) => normalizeActionExecuteResult(value),
          (error: unknown) => ({ ok: false as const, ...normalizeCliActionThrownError(error).failure }),
        );
        retrySignal.throwIfAborted();
        if (result.ok) {
          params.homeNotice.onReadChange(true);
          return result;
        }
        const rateLimited = result.errorCode === 'rate_limited' || result.failureCause?.httpStatus === 429;
        if (!rateLimited && !isHistoryHomeUnreachable(result)) {
          const code = result.failureCause?.errorCode ?? result.errorCode;
          const status = result.failureCause?.httpStatus;
          if (code === 'session_not_found' || status === 404) {
            throwNormalizedActionError(result, 'This Session was deleted or you no longer have permission to read it.');
          }
          if (status === 401 || status === 403 || code === RPC_ERROR_CODES.FORBIDDEN || code === 'not_authenticated' || code === 'provider_authorization_changed') {
            canRelease = false;
            throwNormalizedActionError(result, 'You no longer have permission to read this Session.');
          }
          throwNormalizedActionError(result);
        }
        params.homeNotice.onReadChange(false);
        const retryAfterMs = readRecord(result.details)?.retryAfterMs;
        throw Object.assign(new Error('Home is temporarily unavailable.'), {
          status: rateLimited ? 429 : 503,
          ...(typeof retryAfterMs === 'number' ? { retryAfterMs } : {}),
        });
      });
    } catch (error) {
      if (!retrySignal.aborted) throw error;
      return null;
    }
  }

  return await followTranscriptSourceWithFiniteActions({
    initialCursor: params.initialCursor,
    leaseId,
    stopWhenInactive: params.stopWhenInactive,
    follow: async ({ cursor, leaseId: activeLeaseId }) => {
      const result = await read('transcript.follow', { sessionId: params.sessionId, cursor, leaseId: activeLeaseId,
        ...(!params.stopWhenInactive ? { waitForChanges: true } : {}) });
      return result ? readFollowPage(result.data) : { items: [], nextCursor: null, truncated: false };
    },
    release: async ({ leaseId: activeLeaseId }) => {
      // When interrupted during an outage, let the existing follow lease expire.
      if (!canRelease || (params.homeNotice.isWaiting() && params.signal?.aborted)) return;
      try {
        const normalized = normalizeActionExecuteResult(await params.releaseExecutor.execute(
          'transcript.unfollow',
          { sessionId: params.sessionId, leaseId: activeLeaseId },
          actionContext,
        ));
        if (!normalized.ok) throwNormalizedActionError(normalized);
      } catch (error) {
        console.error('Could not release the session history follow lease.',
          normalizeCliActionThrownError(error).failure.errorCode);
      }
    },
    isSessionActive: async () => {
      if (!params.stopWhenInactive) return true;
      const result = await read('session.status.get', { sessionId: params.sessionId });
      return result !== null && isSessionActive(result.data);
    },
    waitForNextPoll: async () => { if (params.stopWhenInactive) await waitForHistoryFollowPoll(params.signal); },
    shouldContinue: () => !params.signal?.aborted,
    onItems: async (page) => {
      const result = normalizeTranscriptHistoryResult({
        sessionId: params.sessionId,
        format: params.format,
        items: page.items,
      }, params.format, {
        includeMeta: params.includeMeta,
        includeStructuredPayload: params.includeStructuredPayload,
      });
      for (const message of result.messages) {
        if (params.jsonl || params.format === 'raw') {
          await writeJsonStdout(message, { pretty: !params.jsonl && process.stdout.isTTY === true });
        } else {
          console.log(formatCompactHistoryMessage(message));
        }
      }
    },
  });
}

export async function cmdSessionHistory(
  argv: string[],
  deps: SessionHistoryDependencies,
): Promise<void> {
  assertSessionCommandArguments(argv, {
    usage: SESSION_HISTORY_USAGE,
    startIndex: 1,
    booleanFlags: ['--raw', '--include-meta', '--include-structured-payload', '--json', '--follow', '--jsonl'],
    valueFlags: SESSION_HISTORY_VALUE_FLAGS,
    maxPositionals: 1,
  });
  const json = wantsJson(argv);
  const follow = hasFlag(argv, '--follow');
  const jsonl = hasFlag(argv, '--jsonl');

  const [idOrPrefix = ''] = readCommandPositionals(argv, { startIndex: 1, valueFlags: SESSION_HISTORY_VALUE_FLAGS });
  if (!idOrPrefix) {
    throw invalidCommandArguments(SESSION_HISTORY_USAGE);
  }

  if (hasFlagValue(argv, '--tail') && hasFlagValue(argv, '--limit')) {
    throw Object.assign(new Error('--tail conflicts with --limit; provide only one transcript limit.'), {
      code: 'invalid_arguments',
    });
  }
  if (follow && (hasFlagValue(argv, '--tail') || hasFlagValue(argv, '--limit'))) {
    throw Object.assign(new Error('--tail and --limit are only supported for snapshot history.'), {
      code: 'invalid_arguments',
    });
  }
  const limitRaw = readIntFlagValue(argv, '--tail', { min: 1 })
    ?? readIntFlagValue(argv, '--limit', { min: 1 });
  const limit = typeof limitRaw === 'number' && Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 250) : 50;
  const formatFlag = (readFlagValue(argv, '--format') ?? 'compact').trim();
  if (formatFlag !== 'compact' && formatFlag !== 'raw') {
    throw invalidCommandArguments(`Invalid --format value "${formatFlag}". Expected one of: compact, raw.`);
  }
  const format = hasFlag(argv, '--raw') ? 'raw' : formatFlag;
  const includeMeta = hasFlag(argv, '--include-meta');
  const includeStructuredPayload = hasFlag(argv, '--include-structured-payload');
  const machineId = readFlagValue(argv, '--machine-id');

  if (follow && json) {
    await printJsonEnvelope({
      ok: false,
      kind: 'session_history',
      error: { code: 'invalid_arguments', message: '--follow requires --jsonl instead of --json.' },
    }, { exitCode: 1 });
    return;
  }
  if (jsonl && !follow) {
    throw invalidCommandArguments('Usage: happier session history <session-id-or-prefix> --follow --jsonl');
  }

  const requestedServerId = readActionCliServerId(argv, true);
  const homeNotice = createHistoryHomeConnectionNotice(deps.signal);
  const scopedExecutor = readScopedSessionCommandExecutor(requestedServerId ? '--server-id' : machineId ? '--machine-id' : undefined);
  const person = scopedExecutor ? undefined : await (async () => {
    const readCredentialsForServerIdFn = async (serverId: string) =>
      (await import('@/persistence')).readStoredCredentials({ serverId });
    const selectedHome = requestedServerId === null ? null : await resolveActionCliCredentialTarget({
      requestedServerId,
      signal: deps.signal,
      deps: {
        readCredentialsFn: deps.readCredentialsFn,
        readCredentialsForServerIdFn,
        getServerProfileFn: (await import('@/server/serverProfiles')).getServerProfile,
      },
    });
    const credentials = selectedHome ? selectedHome.credentials : await deps.readCredentialsFn();
    if (!credentials) {
      if (json || jsonl) {
        await printJsonEnvelope({ ok: false, kind: 'session_history', error: { code: 'not_authenticated' } });
        return undefined;
      }
      console.error(fail(`Not signed in. Run ${cmd(`${readCliToolName()} auth login`)} first.`));
      process.exit(1);
    }

    const settledHistoryFollow = follow && deps.initialFollowCursor === undefined && machineId === null
      ? (await import('@/api/session/createServerBackedSessionTranscriptStore')).createSettledTranscriptHistoryFollow(homeNotice.onConnectionChange)
      : undefined;
    const transcriptFollowLeaseRegistry = settledHistoryFollow
      ? await import('@/api/session/followSessionTranscript').then(({ createSessionTranscriptFollowLeaseRegistry,
        DEFAULT_SESSION_TRANSCRIPT_FOLLOW_LEASE_IDLE_TTL_MS }) => createSessionTranscriptFollowLeaseRegistry({
        idleTtlMs: DEFAULT_SESSION_TRANSCRIPT_FOLLOW_LEASE_IDLE_TTL_MS,
      }))
      : undefined;
    const fixedServer = selectedHome?.fixedServer;
    const readCredentials = fixedServer ? () => readCredentialsForServerIdFn(fixedServer.serverId) : deps.readCredentialsFn;
    // Named on its own: spread inline among this many options, TypeScript forgets that both parts come together.
    const homeTarget: Readonly<{ serverId?: undefined; serverApiUrl?: undefined } | { serverId: string; serverApiUrl: string }> = fixedServer
      ? { serverId: fixedServer.serverId, serverApiUrl: fixedServer.serverApiUrl } : {};
    const actionExecutor = createCliActionExecutorFromCredentials({
      credentials,
      ...homeTarget,
      ...(selectedHome?.serverIdentityId ? { serverIdentityId: selectedHome.serverIdentityId } : {}),
      ...(!follow ? { includeInheritedHistory: true as const } : {}),
      ...(follow && deps.initialFollowCursor === undefined ? { readCredentials } : {}),
      ...(settledHistoryFollow ? { settledHistoryFollow, transcriptFollowLeaseRegistry } : {}),
      ...(machineId !== null ? { machineId } : {}),
    });
    return { actionExecutor, transcriptFollowLeaseRegistry };
  })();
  const actionExecutor = scopedExecutor ?? person?.actionExecutor;
  if (!actionExecutor) return;
  const executor: SessionActionExecutor = deps.signal
    ? person?.actionExecutor.bindInvocation(deps.signal) ?? {
      execute: (actionId, input, context) => actionExecutor.execute(actionId, input, { ...context, signal: deps.signal }),
    }
    : actionExecutor;
  if (follow) {
    const followResult = await followSessionHistory({
      sessionId: idOrPrefix,
      format,
      includeMeta,
      includeStructuredPayload,
      jsonl,
      initialCursor: deps.initialFollowCursor ?? 'tail',
      stopWhenInactive: deps.initialFollowCursor !== undefined,
      homeNotice,
      ...(deps.signal ? { signal: deps.signal } : {}),
      executor,
      releaseExecutor: actionExecutor,
    }).finally(async () => {
      await person?.transcriptFollowLeaseRegistry?.dispose().catch((error: unknown) => {
        console.error('Could not close the session history update connection.', error);
      });
    });
    if (followResult.stopped === 'aborted') {
      if (jsonl) {
        await printJsonEnvelope({
          ok: false,
          kind: 'session_history',
          error: { code: 'cancelled' },
        }, { exitCode: 1 });
      } else {
        console.error('Stopped following session history (interrupted).');
        if (process.exitCode === undefined || process.exitCode === 0 || process.exitCode === '0') {
          process.exitCode = 1;
        }
      }
    }
    return;
  }
  const actionRes = await executor.execute(
    'session.transcript.get',
    {
      sessionId: idOrPrefix,
      limit: Math.min(limit, 100),
      scope: 'all',
      includeTools: true,
      includeReasoning: true,
      includeEvents: true,
      includeRaw: true,
      maxRawPayloadChars: null,
      ...(includeStructuredPayload ? { includeStructuredPayload: true } : {}),
    },
    { surface: 'cli', defaultSessionId: null },
  );
  const normalized = normalizeActionExecuteResult(actionRes);
  if (!normalized.ok) {
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: 'session_history',
        error: projectCliActionFailure(normalized),
      });
      return;
    }
    throwNormalizedActionError(normalized);
  }

  if (await tryHandleApprovalRequestCreated({ envelopeKind: 'session_history', json, result: normalized.data })) {
    return;
  }

  const result = normalizeTranscriptHistoryResult(normalized.data, format, {
    includeMeta,
    includeStructuredPayload,
  });
  const inheritedHistoryIncomplete = readRecord(readRecord(normalized.data)?.diagnostics)?.inheritedHistoryIncomplete === true;
  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'session_history',
      data: {
        sessionId: result.sessionId,
        format: result.format,
        messages: result.messages,
        ...(inheritedHistoryIncomplete ? { inheritedHistoryIncomplete } : {}),
      },
    });
    return;
  }

  if (inheritedHistoryIncomplete) {
    console.warn(yellow('Earlier messages of the original Session could not be read.'));
  }
  if (result.format === 'raw') {
    for (const message of result.messages) {
      await writeJsonStdout(message, { pretty: true });
    }
  } else {
    for (const message of result.messages) {
      console.log(formatCompactHistoryMessage(message));
    }
  }
  if (result.format !== 'raw') {
    console.log(ok(`History fetched (${result.messages.length} messages)`));
  }
}
