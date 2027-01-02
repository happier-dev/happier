import { createHash } from 'node:crypto';

import { isPluginError, isRecord, PluginError, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  AgentInputImageUnavailableError,
  AgentRuntimeJsonValueSchema,
  createCloudTurnRuntime,
  describeCloudInputCustodyUnknown,
  readAgentInputImageReferences,
  resolveVerifiedAgentInputImages,
  publishAgentSessionInputCustody,
  type AgentSessionConfigurationSnapshot,
  type AgentSessionModesSnapshot,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  type RuntimeDescriptorV1,
} from '@happier-dev/plugin-sdk/agents/runtime';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { CURSOR_CLOUD_ORIGIN } from '../connectedAccount.js';
import { CURSOR_CLOUD_SESSION_PURPOSE, readCursorCloudAgentId } from '../cloudIdentity.js';
import { CURSOR_CLOUD_MODES } from '../cloudSessionOptions.js';
import { AGENT_DEFINITION } from '../definition.js';
import { cursorCloudAgentPath, readCursorCloudRun } from '../externalSessions/cloudApi.js';
import { createCursorCloudHttp } from './cloudHttp.js';
import { readCursorCloudModels, type CursorCloudModelParameter } from './cloudModels.js';
import { readCursorCloudFrames } from './cloudStream.js';

type CloudHttp = ReturnType<typeof createCursorCloudHttp>;
type PoolCredential = Readonly<{ account: ConnectedAccountRef; client: CloudHttp }>;
type TerminalRun = Readonly<{ status: string; text?: string; git?: unknown }>;
type Run = {
  path: string; id: string; turnId: string; agentId: string; text: string;
  replyStart: number; tools: Map<string, 'running' | 'completed'>;
  checkpointReplay?: { assistant?: string; reasoning?: string };
  ended: boolean | PluginDiagnosticData; streamFailure?: string; readUsage?: () => Promise<void>;
};

const agentId = AGENT_DEFINITION.id;
const terminalStatuses = new Set(['FINISHED', 'ERROR', 'CANCELLED', 'EXPIRED']);

function problem(code: string, message: string): PluginDiagnosticData {
  return { code, message, severity: 'error' };
}

function diagnostic(error: unknown, fallback: PluginDiagnosticData): PluginDiagnosticData {
  return isPluginError(error)
    ? { code: error.code, severity: 'error', message: error.message, details: error.details }
    : fallback;
}

function readExplicitModel(configuration: AgentSessionConfigurationSnapshot | undefined): string | null {
  const model = configuration?.model;
  return model?.selectionSource === 'explicit' && model.value !== 'default' ? model.value : null;
}

function readModelParameters(configuration: AgentSessionConfigurationSnapshot | undefined): readonly CursorCloudModelParameter[] {
  return Object.entries(configuration?.options ?? {}).flatMap(([id, option]) =>
    option.value == null ? [] : [{ id, value: String(option.value) }]);
}

function sameModelParameters(left: readonly CursorCloudModelParameter[], right: readonly CursorCloudModelParameter[]) {
  return left.length === right.length && left.every(parameter =>
    right.some(candidate => candidate.id === parameter.id && candidate.value === parameter.value));
}

function readCloudMode(mode: string | null) {
  if (mode === null || mode === 'default') return null;
  return CURSOR_CLOUD_MODES.find(option => option.id === mode)?.id;
}

const unavailableMode = problem('cursor_cloud_mode_unavailable', 'Select Agent or Plan for Cursor Cloud.');

export function buildCursorCloudDescriptor(selection: { savedEnvironmentId: string } | { providerSessionId: string }): RuntimeDescriptorV1 {
  return { v: 1, agentId, agent: { source: 'cloud', ...selection } };
}

export function readCursorCloudDescriptor(descriptor: RuntimeDescriptorV1 | undefined) {
  return descriptor?.agent.source === 'cloud' ? descriptor.agent : null;
}

function readTerminalRun(status: unknown, text: unknown, git: unknown): TerminalRun | null {
  return typeof status === 'string' && terminalStatuses.has(status)
    ? { status, ...(typeof text === 'string' ? { text } : {}), git } : null;
}

function readUsage(value: unknown, runId: string) {
  const row: unknown = isRecord(value) && Array.isArray(value.runs)
    ? value.runs.find((run: unknown) => isRecord(run) && run.id === runId) : undefined;
  if (!isRecord(row) || !isRecord(row.usage)) return null;
  const { inputTokens: input, outputTokens: output, cacheWriteTokens: cacheWrite, cacheReadTokens: cacheRead, totalTokens: total } = row.usage;
  const isCount = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!isCount(input) || !isCount(output) || !isCount(cacheWrite) || !isCount(cacheRead) || !isCount(total) || total === 0) return null;
  return { input, output, cacheWrite, cacheRead, total, reasoning: null };
}

function readVendorLink(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function readPullRequests(git: unknown) {
  if (!isRecord(git) || !Array.isArray(git.branches)) return [];
  return [...new Set(git.branches.flatMap((branch: unknown) => {
    const url = isRecord(branch) ? readVendorLink(branch.prUrl) : null;
    return url ? [url] : [];
  }))];
}

function pullRequestMessages(urls: readonly string[], resultRunId?: string) {
  return urls.map(url => {
    const linkId = `cursor-pull-request:${createHash('sha256').update(url).digest('hex')}`;
    return { messageId: resultRunId ? `${linkId}:${resultRunId}` : linkId, text: `Agent pull requests\n${url}` };
  });
}

export function openCursorCloudSession(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): AgentSessionRuntime {
  const descriptor = readCursorCloudDescriptor(request.runtimeDescriptorV1);
  const savedEnvironmentId = descriptor?.savedEnvironmentId;
  let providerId = request.kind === 'resume' ? readCursorCloudAgentId(request.providerSessionId) : null;
  if ((request.kind === 'resume' && (!providerId || (descriptor?.providerSessionId !== undefined && descriptor.providerSessionId !== providerId)))
    || (request.kind !== 'resume' && (request.kind !== 'create' || typeof savedEnvironmentId !== 'string' || !savedEnvironmentId))) {
    throw new PluginError({ code: 'cursor_cloud_target_invalid', message: 'Select a saved Cursor Cloud environment or an existing Cursor Cloud Agent.' });
  }
  const initialMode = readCloudMode(request.configuration?.mode.value ?? null);
  if (initialMode === undefined) {
    throw new PluginError({ code: unavailableMode.code, message: unavailableMode.message, effectAttempted: false, retryable: false });
  }
  const { http, logger, connectedAccounts } = context.services;
  const { purpose } = CURSOR_CLOUD_SESSION_PURPOSE;
  const namedAccount = request.connectedAccounts?.find(selection => selection.purpose === purpose)?.account;
  const { inputFiles, modes, observesTurnUsage, bindTurnUsage } = context.session.services;
  const cloudHttp = clientForAccount(namedAccount);
  const turn = createCloudTurnRuntime(request, context.signal, observesTurnUsage || bindTurnUsage ? 'supported' : 'unsupported', { inputFiles });
  const { emit, stamp } = turn;
  const { explicitTurnCancellationSupported: _, ...runtime } = turn.runtime;
  let running: { stream: AbortController; lastReadTextLength: number } | undefined;
  /** The newest run of this process. It stays open until Cursor itself says that it ended. */
  let latestRun: Run | undefined;
  let reachedBy: string | null = null;
  const initialModel = readExplicitModel(request.configuration);
  const initialParams = readModelParameters(request.configuration);
  let modelSelection = { id: initialModel, params: initialParams, admitted: initialModel === null && initialParams.length === 0 };

  let mode = initialMode;
  let observedModes: AgentSessionModesSnapshot = { modes: CURSOR_CLOUD_MODES };
  const modeListeners = new Set<(snapshot: AgentSessionModesSnapshot) => void>();
  const modeBinding = modes.bind({
    read: () => observedModes,
    subscribe(listener) {
      modeListeners.add(listener);
      return { dispose() { modeListeners.delete(listener); } };
    },
  });

  function clientForAccount(account?: ConnectedAccountRef, pool = false) {
    return createCursorCloudHttp(http, {
      ...(pool ? {} : { namedAccount: true }),
      async authorization(requestSignal) {
        try {
          const material = await connectedAccounts.materialize(purpose,
            { kind: 'httpHeaders', origin: CURSOR_CLOUD_ORIGIN, headerNames: ['authorization'] },
            { ...(account ? { expectedAccount: account } : {}), signal: requestSignal });
          const authorization = material.kind === 'httpHeaders' ? Object.entries(material.headers).find(([name]) => name.toLowerCase() === 'authorization')?.[1] : undefined;
          if (!authorization) throw new PluginError({ code: 'credential_unavailable' });
          return authorization;
        } catch (error) {
          throw new PluginError({
            ...(isPluginError(error) ? error.data : { code: 'credential_unavailable' }),
            effectAttempted: false,
          }, { cause: error });
        }
      },
    });
  }

  async function selectPoolCredential(signal: AbortSignal): Promise<PoolCredential | undefined> {
    if (namedAccount || !context.session.services.auth) return;
    const binding = await connectedAccounts.getBinding(purpose, { signal });
    if (binding?.target.kind !== 'group') return;
    return { account: binding.account, client: clientForAccount(binding.account, true) };
  }

  async function leaveRefusedKey(credential: PoolCredential | undefined, details: unknown, signal: AbortSignal, whileReading?: true) {
    if (!credential || !isRecord(details)) return false;
    const limit = details.usageLimit;
    const refusal = details.httpStatus === 401 ? { kind: 'auth_expired' } as const
      : isRecord(limit) && limit.limitCategory === 'usage_limit' && limit.quotaScope === 'account' ? {
        kind: 'usage_limit' as const,
        resetAtMs: typeof limit.resetAtMs === 'number' ? limit.resetAtMs : null,
        retryAfterMs: typeof limit.retryAfterMs === 'number' ? limit.retryAfterMs : null,
      } : undefined;
    return refusal !== undefined && await turn.leaveRefusedAccount(context,
      { purpose, account: credential.account, refusal, ...(whileReading ? { whileReading } : {}) }, signal);
  }

  async function checkModel(id: string | null, params: readonly CursorCloudModelParameter[], signal: AbortSignal, client = cloudHttp) {
    const invalidParameters = problem('cursor_cloud_model_unavailable', 'Select options available for this Cursor Cloud model.');
    if (id === null) return params.length ? invalidParameters : null;
    const model = (await readCursorCloudModels(client, signal)).get(id);
    if (!model) return problem('cursor_cloud_model_unavailable', 'Select a model available to this Cursor Cloud account.');
    if (params.length && (!params.every(parameter => model.descriptor.modelOptions?.some(option =>
      option.id === parameter.id && option.options?.some(choice => choice.value === parameter.value)))
      || (model.variants.length && !model.variants.some(variant => sameModelParameters(variant, params))))) {
      return invalidParameters;
    }
    return null;
  }
  const historyUnavailable = problem('cursor_cloud_observation_gap',
    'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.');

  function describeAccountMismatch(error: unknown, credential: PoolCredential | undefined, answerPending: boolean) {
    return turn.describeCloudTaskAccountMismatch(error, {
      account: credential?.account, reachedBy, vendor: 'Cursor', task: 'Cursor Cloud task', answerPending,
    });
  }

  function openRun(id: string, turnId: string, runAgentId: string): Run {
    return { id, turnId, agentId: runAgentId, path: cursorCloudAgentPath(runAgentId) + '/runs/' + encodeURIComponent(id),
      text: '', replyStart: 0, tools: new Map(), ended: false };
  }

  /** How the run ended; null while Cursor still works on it. */
  async function readRunEnd(run: Run, signal: AbortSignal, credential?: PoolCredential): Promise<TerminalRun | null> {
    const client = credential?.client ?? cloudHttp;
    const response = await client.json('GET', run.path, signal).catch(async (error: unknown) => {
      if (isPluginError(error) && await leaveRefusedKey(credential, error.details, signal, true)) {
        throw new PluginError({ code: 'connected_account_refused',
          message: 'Cursor declined this account. The next reading uses the current account of the pool.' });
      }
      throw error;
    });
    const current = readCursorCloudRun(response, run.agentId);
    if (current?.id !== run.id) throw new PluginError({ code: historyUnavailable.code, message: historyUnavailable.message });
    if (credential) reachedBy = credential.account.accountId;
    return readTerminalRun(current.status, current.result, current.git);
  }

  function finishRun(run: Run, end: TerminalRun, credential?: PoolCredential) {
    if (run.ended) return;
    run.ended = true;
    if (run === latestRun) running?.stream.abort();
    const { turnId } = run;
    const scope = { turnId, agentTurnId: run.id };
    const reply = run.text.slice(run.replyStart);
    // Cursor can return either the complete text or just its final answer. Earlier rows have already closed.
    const earlier = run.text.slice(0, run.replyStart);
    const final = earlier && end.text?.startsWith(earlier) ? end.text.slice(run.replyStart) : end.text;
    const result = !final || run.text.endsWith(final)
      ? reply
      : final.startsWith(reply) ? final : [reply, final].join('\n\n');
    if (result) emit({ kind: 'transcript-message-committed', role: 'assistant', text: result,
      messageId: run.id, streamMessageId: run.id, turnId });
    // A pull request is the turn's result only when Cursor returned no answer.
    const pullRequestIsResult = end.status === 'FINISHED' && !result.trim();
    for (const message of pullRequestMessages(readPullRequests(end.git), pullRequestIsResult ? run.id : undefined)) {
      emit({ kind: 'transcript-message-committed', role: 'assistant', ...message, ...(pullRequestIsResult ? { turnId } : {}) });
    }
    if (end.status === 'FINISHED') emit({ kind: 'turn-complete', ...scope });
    else if (end.status === 'CANCELLED') emit({ kind: 'turn-cancelled', cause: 'providerCancelled', ...scope });
    else {
      const failure = end.status === 'ERROR' ? run.streamFailure : undefined;
      if (failure) emit({ kind: 'transcript-message-committed', role: 'assistant',
        messageId: `${run.id}:failure`, text: failure, turnId });
      emit({ kind: 'turn-failed', diagnostic: problem('cursor_cloud_run_failed', end.status === 'EXPIRED'
        ? 'The Cursor Cloud run expired.'
        : failure || 'The Cursor Cloud run failed. Open the Agent in Cursor for details.'), ...scope });
    }
    if (observesTurnUsage === true) void readRunUsage(run, credential);
    else if (run.readUsage) void run.readUsage().catch(() => {
      if (!turn.signalFor().aborted) logger?.warn('Cursor Cloud run usage is unavailable.');
    });
  }

  async function readRunUsage(run: Run, credential?: PoolCredential) {
    // Usage belongs to the finished run and can arrive while a later turn is active.
    const signal = turn.signalFor();
    try {
      const client = credential?.client ?? cloudHttp;
      const tokens = readUsage(await client.json('GET', cursorCloudAgentPath(run.agentId) + '/usage?' + new URLSearchParams({ runId: run.id }), signal), run.id);
      if (tokens) emit({ kind: 'usage-observed', source: 'provider', scope: 'turn_delta', observationId: run.id, tokens, turnId: run.turnId,
        accounting: { nativeSessionId: run.agentId, inferenceId: run.id, inputIncludesCache: false } });
    } catch (error) {
      if (isPluginError(error)) await leaveRefusedKey(credential, error.details, signal, true);
      if (!signal.aborted) logger?.warn('Cursor Cloud run usage is unavailable.');
    }
  }

  function followTool(run: Run, payload: Record<string, unknown>) {
    const { callId, name, status, args, result } = payload;
    if (typeof callId !== 'string' || callId.trim() === '' || typeof name !== 'string' || name.trim() === ''
      || (status !== 'running' && status !== 'completed')) return;
    const toolCallId = `${run.id}:${callId}`;
    const previous = run.tools.get(toolCallId);
    if (previous === 'completed') return;
    const scope = { turnId: run.turnId, agentTurnId: run.id, toolCallId };
    if (!previous) {
      const input = AgentRuntimeJsonValueSchema.safeParse(args ?? {});
      if (!input.success) return;
      run.checkpointReplay = undefined;
      run.replyStart = run.text.length;
      emit({ kind: 'tool-call', toolName: name === 'run_terminal_cmd' ? 'Bash' : name, input: input.data, ...scope });
    }
    if (status === 'completed') {
      const output = AgentRuntimeJsonValueSchema.safeParse(isRecord(result) ? result.success ?? result : result ?? null);
      if (output.success) emit({ kind: 'tool-result', output: output.data, ...scope });
    }
    run.tools.set(toolCallId, status);
  }

  function consumeCheckpointReplay(run: Run, channel: 'assistant' | 'reasoning', text: string): string {
    const checkpoint = run.checkpointReplay;
    const remaining = checkpoint?.[channel];
    if (!checkpoint || !remaining) return text;
    if (remaining.startsWith(text)) {
      checkpoint[channel] = remaining.slice(text.length);
      return '';
    }
    checkpoint[channel] = undefined;
    return text.startsWith(remaining) ? text.slice(remaining.length) : text;
  }

  async function followRun(observed: Run, signal: AbortSignal, stream: AbortController, credential?: PoolCredential) {
    const client = credential?.client ?? cloudHttp;
    const scope = { turnId: observed.turnId, agentTurnId: observed.id };
    let cursor: string | undefined;
    let end: TerminalRun | null = null;
    while (!end && !observed.ended && !signal.aborted) {
      const before = cursor;
      let response;
      try {
        const streamSignal = AbortSignal.any([signal, stream.signal]);
        const auth = await client.authentication('GET', streamSignal);
        response = await http.requestStream({
          url: CURSOR_CLOUD_ORIGIN + observed.path + '/stream', method: 'GET', redirect: 'error',
          ...auth,
          headers: { Accept: 'text/event-stream', ...(before ? { 'Last-Event-ID': before } : {}), ...auth.headers },
        }, { signal: streamSignal });
        if (response.status !== 200) {
          await leaveRefusedKey(credential, { httpStatus: response.status }, signal, true);
          break;
        }
        if (!response.headers['content-type']?.toLowerCase().startsWith('text/event-stream')) break;
        for await (const frame of readCursorCloudFrames(response.chunks)) {
          if (observed.ended) break;
          if (frame.id && frame.id === before && frame.type !== 'result') continue;
          if (frame.id) cursor = frame.id;
          if (frame.type === 'assistant' && typeof frame.payload.text === 'string') {
            const text = consumeCheckpointReplay(observed, 'assistant', frame.payload.text);
            if (!text) continue;
            observed.text += text;
            // The common projector ends unnamed text at tool or reasoning boundaries and attaches the final reply ID.
            emit({ kind: 'message-delta', channel: 'assistant', text, streamMessageId: observed.id, ...scope });
          } else if (frame.type === 'thinking' && typeof frame.payload.text === 'string' && frame.payload.text) {
            const text = consumeCheckpointReplay(observed, 'reasoning', frame.payload.text);
            if (!text) continue;
            observed.replyStart = observed.text.length;
            emit({ kind: 'message-delta', channel: 'reasoning', text, ...scope });
          } else if (frame.type === 'tool_call') {
            followTool(observed, frame.payload);
          } else if (frame.type === 'result' && frame.payload.runId === observed.id) {
            end = readTerminalRun(frame.payload.status, frame.payload.text, frame.payload.git);
            if (end) break;
          } else if (frame.type === 'error') {
            if (typeof frame.payload.message === 'string') {
              observed.streamFailure = redactBugReportSensitiveText(frame.payload.message).trim();
            }
            // The stream's error is only diagnostic context until the run confirms failure.
            break;
          } else if (frame.type === 'done') {
            break;
          }
        }
      } catch {
        // Losing the stream says nothing about the run, so the run itself is asked below.
      } finally {
        await response?.dispose().catch(() => logger?.warn('Cursor Cloud observer cleanup failed.'));
      }
      if (cursor === before) break;
    }
    if (!end && !observed.ended && !signal.aborted) {
      // The vendor can confirm the result even if the stream ended without it.
      end = await readRunEnd(observed, signal, credential).catch(() => null);
    }
    if (end) finishRun(observed, end, credential);
  }

  const unreadableCatalog = problem('cursor_cloud_model_catalog_unavailable', 'Could not load the Cursor Cloud model catalog.');

  return {
    ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
    ...runtime,
    cloudStopTargetsRun: true,
    // Cursor documents no fallback interval. A quiet stream still needs the exact run status.
    cloudTranscriptReadingIntervalMs: 10_000,
    async dispose() {
      runtime.dispose();
      modeListeners.clear();
      await modeBinding.dispose();
    },
    async updateConfiguration(update) {
      const refusal = turn.readFixedConfigurationRefusal(update);
      if (refusal) return { status: 'unsupported', diagnostic: refusal };
      const nextMode = readCloudMode(update.mode.value);
      if (nextMode === undefined) return { status: 'rejected', diagnostic: unavailableMode };
      const id = readExplicitModel(update);
      const params = readModelParameters(update);
      const optionsChanged = !sameModelParameters(modelSelection.params, params);
      const modelChanged = id !== modelSelection.id || !modelSelection.admitted;
      const changed = [...(modelChanged ? ['model'] : []), ...(optionsChanged ? ['options'] : []), ...(mode !== nextMode ? ['mode'] : [])];
      if (changed.length === 0) return { status: 'applied', changed };
      const signal = turn.signalFor();
      let credential: PoolCredential | undefined;
      try {
        signal.throwIfAborted();
        if (modelChanged || optionsChanged) {
          if (id !== null) credential = await selectPoolCredential(signal);
          const issue = await checkModel(id, params, signal, credential?.client);
          if (issue) return { status: 'rejected', diagnostic: issue };
        }
        signal.throwIfAborted();
        if (modelChanged || optionsChanged) modelSelection = { id, params, admitted: true };
        mode = nextMode;
        return { status: running ? 'deferred' : 'applied', changed };
      } catch (error) {
        const failure = diagnostic(error, unreadableCatalog);
        await leaveRefusedKey(credential, failure.details, signal);
        return { status: 'unavailable', diagnostic: failure };
      }
    },
    async cancel({ turnId, reason }, options) {
      if (reason !== 'user') return { status: 'unsupported' };
      const run = latestRun;
      const signal = turn.signalFor(options?.signal);
      if (!run || run.turnId !== turnId || signal.aborted) return { status: 'notRunning' };
      if (typeof run.ended === 'object') return { status: 'unavailable', diagnostic: run.ended };
      if (run.ended) return { status: 'notRunning' };
      const unconfirmed = problem('cursor_cloud_cancel_unconfirmed', 'Cursor Cloud did not confirm the Stop request. Check the run in Cursor.');
      try {
        const credential = await selectPoolCredential(signal);
        const client = credential?.client ?? cloudHttp;
        const response = await client.request('POST', run.path + '/cancel', signal);
        if (response.status === 409) {
          // A conflict alone cannot end the local turn or stop its reader.
          const end = run.ended ? null : await readRunEnd(run, signal, credential);
          if (end) finishRun(run, end, credential);
          return run.ended ? { status: 'requested', turnId } : { status: 'unavailable', diagnostic: unconfirmed };
        }
        try {
          const receipt = client.readJson(response, 'POST');
          if (!isRecord(receipt) || receipt.id !== run.id) return { status: 'unavailable', diagnostic: unconfirmed };
          return { status: 'requested', turnId, providerStopAccepted: true };
        } catch (error) {
          if (isPluginError(error)) await leaveRefusedKey(credential, error.details, signal);
          throw error;
        }
      } catch (error) {
        if (run.ended) return { status: 'requested', turnId };
        return { status: 'unavailable', diagnostic: diagnostic(error, unconfirmed) };
      }
    },
    takeUpCloudTurn({ turnId, agentTurnId, transcriptCheckpoint }) {
      if (!providerId || running || (latestRun && !latestRun.ended)) return;
      const signal = turn.signalFor();
      if (signal.aborted) return;
      const observed = openRun(agentTurnId, turnId, providerId);
      if (transcriptCheckpoint) {
        const { assistant, closedAssistant = '', reasoning, tools = [] } = transcriptCheckpoint;
        observed.text = closedAssistant + (assistant ?? '');
        observed.replyStart = closedAssistant.length;
        observed.checkpointReplay = { assistant: observed.text, reasoning };
        for (const { callId, status } of tools) observed.tools.set(callId, status);
      }
      const observation = { stream: new AbortController(), lastReadTextLength: observed.text.length };
      latestRun = observed;
      running = observation;
      const selectedCredential = selectPoolCredential(signal);
      observed.readUsage = bindTurnUsage?.(async () => readRunUsage(observed, await selectedCredential));
      emit({ kind: 'turn-start', startedBy: 'provider', turnId, agentTurnId });
      void selectedCredential.then(credential => followRun(observed, signal, observation.stream, credential))
        .catch(() => {
          if (!signal.aborted) logger?.warn('Cursor Cloud run observation is unavailable.');
        }).finally(() => {
          if (running === observation) running = undefined;
        });
    },
    async readCloudTranscript({ after, signal: demand, retainedTurn }) {
      const nothingNew = { status: 'replay', events: [], nextCursor: after } as const;
      const signal = turn.signalFor(demand);
      const run = latestRun;
      if (run?.ended) return nothingNew;
      // A stream can stay open after the connection stops delivering progress.
      if (run && running && running.lastReadTextLength !== run.text.length) {
        running.lastReadTextLength = run.text.length;
        return nothingNew;
      }
      // A turn that an earlier process ended without its answer: an exact GET recovers the final reply.
      const target = run ?? (retainedTurn && providerId ? openRun(retainedTurn.agentTurnId, retainedTurn.turnId, providerId) : undefined);
      if (!target) return nothingNew;
      let credential: PoolCredential | undefined;
      try {
        credential = await selectPoolCredential(signal);
        const end = await readRunEnd(target, signal, credential);
        turn.readingAnswered();
        if (run) {
          if (end) finishRun(run, end, credential);
          return nothingNew;
        }
        const pullRequests = readPullRequests(end?.git);
        // As in a live answer, pull requests are the result only when the finished run returned no text.
        const pullRequestIsResult = end?.status === 'FINISHED' && !end.text?.trim() && pullRequests.length > 0;
        const text = pullRequestIsResult ? undefined : end?.text;
        if (!text && !pullRequestIsResult) return { status: 'unavailable', diagnostic: historyUnavailable };
        const messages = pullRequestMessages(pullRequests, pullRequestIsResult ? target.id : undefined);
        if (text) messages.unshift({ messageId: target.id, text });
        // Leave the record repeatable for the host's durable, message-ID keyed replay.
        return { status: 'replay', events: messages.map(message =>
          stamp({ kind: 'transcript-message-committed', role: 'assistant', ...message,
            ...(pullRequestIsResult ? { turnId: target.turnId } : {}) } as const)), nextCursor: after };
      } catch (error) {
        const failure = diagnostic(error, historyUnavailable);
        if (failure.code === 'connected_account_refused') return { status: 'unavailable', diagnostic: failure };

        const active = run && run === latestRun && !run.ended ? run : undefined;
        const mismatch = signal.aborted ? undefined : describeAccountMismatch(error, credential, true);
        if (mismatch) {
          if (active) {
            active.ended = mismatch;
            emit({ kind: 'turn-failed', turnId: active.turnId, agentTurnId: active.id, diagnostic: mismatch });
          }
          return { status: 'unavailable', diagnostic: mismatch };
        }
        const readFailure = failure.code === 'provider_endpoint_auth_required'
          ? { ...failure, code: 'credential_unavailable' } : failure;
        if (!run) return { status: 'unavailable', diagnostic: readFailure };
        return turn.readingFailed(error, readFailure, active ? {
          turnId: active.turnId,
          agentTurnId: active.id,
          finish: () => { active.ended = true; },
        } : undefined, signal);
      }
    },
    async send(input, options) {
      const signal = turn.signalFor(options?.signal);
      const { turnId } = input.delivery;
      const reject = (issue: PluginDiagnosticData) => turn.reject(input, issue);
      if (running || (latestRun && !latestRun.ended)) return reject(problem('turn_in_progress', 'Cursor Cloud is working on the previous turn.'));
      const refusal = turn.readTurnRefusal(input, signal,
        problem('provider_request_rejected', 'Cursor Cloud requires an ordinary text message.'));
      if (refusal) return reject(refusal);

      const stream = new AbortController();
      running = { stream, lastReadTextLength: 0 };
      const selection = modelSelection;
      const runMode = mode;
      let submitted = false;
      let accepted = false;
      let credential: PoolCredential | undefined;
      try {
        credential = await selectPoolCredential(signal);
        const client = credential?.client ?? cloudHttp;
        if (!selection.admitted) {
          try {
            const issue = await checkModel(selection.id, selection.params, signal, client);
            if (issue) return reject(issue);
            selection.admitted = true;
          } catch (error) {
            const failure = diagnostic(error, unreadableCatalog);
            await leaveRefusedKey(credential, failure.details, signal);
            return reject(failure);
          }
        }
        const images = await resolveVerifiedAgentInputImages(readAgentInputImageReferences(input.input.structuredInput), inputFiles, { signal });
        let path = '/v1/agents';
        let body: Record<string, unknown> = {
          prompt: { text: input.input.text, ...(images.length ? {
            images: images.map(({ base64, mimeType }) => ({ data: base64, mimeType })),
          } : {}) },
          ...(selection.id ? { model: {
            id: selection.id, ...(selection.params.length ? { params: selection.params } : {}),
          } } : {}),
          ...(runMode ? { mode: runMode } : {}),
        };
        if (providerId) {
          path = cursorCloudAgentPath(providerId) + '/runs';
        } else {
          const environment = await client.json('GET', '/v1/environments/' + encodeURIComponent(String(savedEnvironmentId)), signal);
          if (!isRecord(environment) || environment.id !== savedEnvironmentId || typeof environment.name !== 'string' || !environment.name) {
            return reject(problem('cursor_cloud_target_unavailable', 'The selected Cursor Cloud environment could not be found.'));
          }
          body = { ...body, env: { type: 'cloud', name: environment.name } };
        }
        signal.throwIfAborted();
        submitted = true;
        const receipt = await client.json('POST', path, signal, body);
        const createdAgent = providerId === null && isRecord(receipt) && isRecord(receipt.agent) ? receipt.agent : undefined;
        const retainedId = providerId ?? readCursorCloudAgentId(createdAgent?.id);
        const run = retainedId && isRecord(receipt) ? readCursorCloudRun(receipt.run, retainedId) : null;
        if (!run || !retainedId) throw new Error('Unverified Cursor Cloud receipt');
        if (!providerId) {
          providerId = retainedId;
          emit({ kind: 'provider-session-id', providerSessionId: providerId });
        }
        const scope = { turnId, agentTurnId: run.id };
        reachedBy = credential?.account.accountId ?? null;
        const observed = openRun(run.id, turnId, retainedId);
        observed.readUsage = bindTurnUsage?.(() => readRunUsage(observed, credential));
        latestRun = observed;
        accepted = true;
        publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
        // Cursor defaults to Agent on create and inherits the retained mode on follow-up.
        const acceptedMode = runMode ?? (createdAgent ? 'agent' : null);
        if (acceptedMode && acceptedMode !== observedModes.currentModeId) {
          observedModes = { modes: CURSOR_CLOUD_MODES, currentModeId: acceptedMode, observedAt: Date.now() };
          for (const listener of modeListeners) listener(observedModes);
        }
        emit({ kind: 'turn-start', startedBy: 'host', ...scope });
        const vendorLink = readVendorLink(createdAgent?.url);
        if (vendorLink) emit({ kind: 'transcript-message-committed', role: 'assistant',
          messageId: run.id + ':agent-link', text: vendorLink });

        await followRun(observed, signal, stream, credential);
      } catch (error) {
        if (error instanceof AgentInputImageUnavailableError) return reject(error.toSendResult().diagnostic);
        const failure = diagnostic(error, problem('custody_unknown', 'Check the Cursor Cloud Agent before sending this message again.'));
        const unsent = turn.readUnsentPrompt(error);
        if (accepted) {
          if (latestRun) latestRun.ended = true;
          emit({ kind: 'turn-failed', turnId, diagnostic: failure });
          return { status: 'admitted' };
        }
        if (unsent) return reject(unsent);
        const mismatch = submitted && providerId
          ? describeAccountMismatch(error, credential, typeof latestRun?.ended === 'object') : undefined;
        if (mismatch) return reject(mismatch);
        const missingTask = submitted && providerId ? turn.readMissingTaskForPrompt(error) : undefined;
        if (missingTask) return reject(missingTask);
        // The host reports a lost answer as 'outcome_unknown'; an unavailable credential was never sent or was refused.
        if (!submitted || (isPluginError(error)
          && (error.data.effectAttempted === false || error.code === 'credential_unavailable'))) {
          await leaveRefusedKey(credential, failure.details, signal);
          return reject(failure);
        }
        else publishAgentSessionInputCustody(input, { kind: 'unknown',
          diagnostic: describeCloudInputCustodyUnknown(failure, providerId !== null, 'the Cursor Cloud Agent') }, emit);
      } finally {
        running = undefined;
      }
      return { status: 'admitted' };
    },
  };
}
