import { isPluginError, isRecord, PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  AgentInputImageUnavailableError,
  createCloudTurnRuntime,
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
import { CURSOR_CLOUD_ORIGIN } from '../connectedAccount.js';
import { readCursorCloudAgentId } from '../cloudIdentity.js';
import { CURSOR_CLOUD_MODES } from '../cloudSessionOptions.js';
import { AGENT_DEFINITION } from '../definition.js';
import { cursorCloudAgentPath, readCursorCloudRun } from '../externalSessions/cloudApi.js';
import { createCursorCloudHttp, cursorCloudRequestBinding } from './cloudHttp.js';
import { readCursorCloudModels, type CursorCloudModelParameter } from './cloudModels.js';
import { readCursorCloudFrames } from './cloudStream.js';

type TerminalRun = Readonly<{ status: string; text?: string; git?: unknown }>;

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
  const { http, logger } = context.services;
  const { inputFiles, modes } = context.session.services;
  const cloudHttp = createCursorCloudHttp(http);
  const { request: requestJson, readJson, json } = cloudHttp;
  const turn = createCloudTurnRuntime(request, context.signal, 'supported', { inputFiles });
  const { emit, stamp } = turn;
  const { explicitTurnCancellationSupported: _, ...runtime } = turn.runtime;
  let running = false;
  let latestRun: { path: string; id: string; turnId: string; agentId: string; complete: boolean; recovered: boolean } | undefined;
  let cancellableRun: typeof latestRun;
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

  async function checkModel(id: string | null, params: readonly CursorCloudModelParameter[], signal: AbortSignal) {
    const invalidParameters = problem('cursor_cloud_model_unavailable', 'Select options available for this Cursor Cloud model.');
    if (id === null) return params.length ? invalidParameters : null;
    const model = (await readCursorCloudModels(cloudHttp, signal)).get(id);
    if (!model) return problem('cursor_cloud_model_unavailable', 'Select a model available to this Cursor Cloud account.');
    if (params.length && (!params.every(parameter => model.descriptor.modelOptions?.some(option =>
      option.id === parameter.id && option.options?.some(choice => choice.value === parameter.value)))
      || (model.variants.length && !model.variants.some(variant => sameModelParameters(variant, params))))) {
      return invalidParameters;
    }
    return null;
  }
  const unreadableCatalog = problem('cursor_cloud_model_catalog_unavailable', 'Could not load the Cursor Cloud model catalog.');

  return {
    ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
    ...runtime,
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
      try {
        signal.throwIfAborted();
        if (modelChanged || optionsChanged) {
          const issue = await checkModel(id, params, signal);
          if (issue) return { status: 'rejected', diagnostic: issue };
        }
        signal.throwIfAborted();
        if (modelChanged || optionsChanged) modelSelection = { id, params, admitted: true };
        mode = nextMode;
        return { status: running ? 'deferred' : 'applied', changed };
      } catch (error) {
        return { status: 'unavailable', diagnostic: diagnostic(error, unreadableCatalog) };
      }
    },
    async cancel({ turnId, reason }, options) {
      if (reason !== 'user') return { status: 'unsupported' };
      const run = cancellableRun;
      const signal = turn.signalFor(options?.signal);
      if (!run || run.turnId !== turnId || signal.aborted) return { status: 'notRunning' };
      const unconfirmed = problem('cursor_cloud_cancel_unconfirmed', 'Cursor Cloud did not confirm the Stop request. Check the run in Cursor.');
      try {
        const response = await requestJson('POST', run.path + '/cancel', signal);
        if (response.status === 409) return { status: 'notRunning' };
        const receipt = readJson(response, 'POST');
        if (!isRecord(receipt) || receipt.id !== run.id) return { status: 'unavailable', diagnostic: unconfirmed };
        return { status: 'requested', turnId };
      } catch (error) {
        return { status: 'unavailable', diagnostic: diagnostic(error, unconfirmed) };
      }
    },
    async readCloudTranscript({ after, signal, retainedTurn }) {
      const run = latestRun ?? (retainedTurn && providerId ? { id: retainedTurn.agentTurnId, turnId: retainedTurn.turnId,
        path: cursorCloudAgentPath(providerId) + '/runs/' + encodeURIComponent(retainedTurn.agentTurnId),
        agentId: providerId, complete: false, recovered: false } : undefined);
      if (!run || run.complete) return { status: 'replay', events: [], nextCursor: after };
      if (run.recovered) return { status: 'unavailable', diagnostic: problem('cursor_cloud_observation_gap',
        'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.') };
      if (running) return { status: 'replay', events: [], nextCursor: after };
      const unavailable = () => ({ status: 'unavailable' as const, diagnostic: problem('cursor_cloud_observation_gap',
        'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.') });
      try {
        const raw = await json('GET', run.path, turn.signalFor(signal));
        const current = readCursorCloudRun(raw, run.agentId);
        if (!current || current.id !== run.id || !terminalStatuses.has(current.status)
          || typeof current.result !== 'string' || !current.result) return unavailable();
        // An exact GET recovers the final reply without claiming a vendor replay cursor.
        // Leave the record repeatable for the host's durable, message-ID keyed replay.
        return { status: 'replay', events: [stamp({ kind: 'transcript-message-committed', role: 'assistant',
          messageId: run.id, text: current.result } as const)], nextCursor: after };
      } catch (error) {
        return { status: 'unavailable', diagnostic: diagnostic(error, unavailable().diagnostic) };
      }
    },
    async send(input, options) {
      const signal = turn.signalFor(options?.signal);
      const { turnId } = input.delivery;
      const reject = (issue: PluginDiagnosticData) => turn.reject(input, issue);
      if (running) return reject(problem('turn_in_progress', 'Cursor Cloud is working on the previous turn.'));
      const refusal = turn.readTurnRefusal(input, signal,
        problem('provider_request_rejected', 'Cursor Cloud requires an ordinary text message.'));
      if (refusal) return reject(refusal);

      running = true;
      const selection = modelSelection;
      const runMode = mode;
      let submitted = false;
      let accepted = false;
      try {
        if (!selection.admitted) {
          try {
            const issue = await checkModel(selection.id, selection.params, signal);
            if (issue) return reject(issue);
            selection.admitted = true;
          } catch (error) {
            return reject(diagnostic(error, unreadableCatalog));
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
          const environment = await json('GET', '/v1/environments/' + encodeURIComponent(String(savedEnvironmentId)), signal);
          if (!isRecord(environment) || environment.id !== savedEnvironmentId || typeof environment.name !== 'string' || !environment.name) {
            return reject(problem('cursor_cloud_target_unavailable', 'The selected Cursor Cloud environment could not be found.'));
          }
          body = { ...body, env: { type: 'cloud', name: environment.name } };
        }
        signal.throwIfAborted();
        submitted = true;
        const receipt = await json('POST', path, signal, body);
        const createdAgent = providerId === null && isRecord(receipt) && isRecord(receipt.agent) ? receipt.agent : undefined;
        const retainedId = providerId ?? readCursorCloudAgentId(createdAgent?.id);
        const run = retainedId && isRecord(receipt) ? readCursorCloudRun(receipt.run, retainedId) : null;
        if (!run || !retainedId) throw new Error('Unverified Cursor Cloud receipt');
        if (!providerId) {
          providerId = retainedId;
          emit({ kind: 'provider-session-id', providerSessionId: providerId });
        }
        const scope = { turnId, agentTurnId: run.id };
        const target = cursorCloudAgentPath(retainedId);
        const runPath = target + '/runs/' + encodeURIComponent(run.id);
        const observation = { path: runPath, id: run.id, turnId, agentId: retainedId, complete: false, recovered: false };
        latestRun = observation;
        if (!terminalStatuses.has(run.status)) cancellableRun = observation;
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
          messageId: run.id + ':agent-link', text: vendorLink, turnId });

        let text = '';
        let cursor: string | undefined;
        let terminal: TerminalRun | null = null;
        let historyGap = false;
        const gap = problem('cursor_cloud_observation_gap', 'Some Cursor Cloud updates are unavailable. Open the Agent in Cursor for its full history.');
        while (!terminal && !signal.aborted) {
          const before = cursor;
          let response;
          try {
            response = await http.requestStream({
              url: CURSOR_CLOUD_ORIGIN + runPath + '/stream', method: 'GET', redirect: 'error',
              headers: { Accept: 'text/event-stream', ...(before ? { 'Last-Event-ID': before } : {}) },
              credentialBinding: cursorCloudRequestBinding('GET'),
            }, { signal });
            if (response.status === 410) {
              const exact = readCursorCloudRun(await json('GET', runPath, signal), retainedId);
              if (exact?.id === run.id) terminal = readTerminalRun(exact.status, exact.result, exact.git);
              historyGap = true;
              break;
            }
            if (response.status !== 200 || !response.headers['content-type']?.toLowerCase().startsWith('text/event-stream')) break;
            for await (const frame of readCursorCloudFrames(response.chunks)) {
              if (frame.id && frame.id === before && frame.type !== 'result') continue;
              if (frame.id) cursor = frame.id;
              if (frame.type === 'assistant' && typeof frame.payload.text === 'string') {
                text += frame.payload.text;
                emit({ kind: 'message-delta', channel: 'assistant', text: frame.payload.text, messageId: run.id, ...scope });
              } else if (frame.type === 'result' && frame.payload.runId === run.id) {
                terminal = readTerminalRun(frame.payload.status, frame.payload.text, frame.payload.git);
                if (terminal) break;
              } else if (frame.type === 'error' || frame.type === 'done') {
                break;
              }
            }
          } catch (error) {
            if (isPluginError(error) && cursor === before) throw error;
          } finally {
            if (terminal) cancellableRun = undefined;
            await response?.dispose().catch(() => logger?.warn('Cursor Cloud observer cleanup failed.'));
          }
          if (cursor === before) break;
        }

        if (!terminal) {
          emit({ kind: 'turn-failed', diagnostic: gap, ...scope });
          return { status: 'admitted' };
        }
        const result = terminal.text ?? text;
        if (result) emit({ kind: 'transcript-message-committed', role: 'assistant', text: result, messageId: run.id, turnId });
        const pullRequests = readPullRequests(terminal.git);
        if (pullRequests.length) emit({ kind: 'transcript-message-committed', role: 'assistant',
          messageId: run.id + ':pull-requests', text: ['Agent pull requests', ...pullRequests].join('\n'), turnId });
        observation.complete = !historyGap;
        observation.recovered = historyGap;
        if (historyGap) emit({ kind: 'turn-failed', diagnostic: gap, ...scope });
        else if (terminal.status === 'FINISHED') emit({ kind: 'turn-complete', ...scope });
        else if (terminal.status === 'CANCELLED') emit({ kind: 'turn-cancelled', cause: 'providerCancelled', ...scope });
        else emit({ kind: 'turn-failed', diagnostic: problem('cursor_cloud_run_failed', 'The Cursor Cloud run ended. Open the Agent in Cursor for details.'), ...scope });
        try {
          const tokens = readUsage(await json('GET', target + '/usage?' + new URLSearchParams({ runId: run.id }), signal), run.id);
          if (tokens) emit({ kind: 'usage-observed', source: 'provider', scope: 'turn_delta', observationId: run.id, tokens, turnId,
            accounting: { nativeSessionId: retainedId, inferenceId: run.id, inputIncludesCache: false } });
        } catch {
          if (!signal.aborted) logger?.warn('Cursor Cloud run usage is unavailable.');
        }
      } catch (error) {
        if (error instanceof AgentInputImageUnavailableError) return reject(error.toSendResult().diagnostic);
        const failure = diagnostic(error, problem('custody_unknown', 'Check the Cursor Cloud Agent before sending this message again.'));
        if (accepted) emit({ kind: 'turn-failed', turnId, diagnostic: failure });
        else if (!submitted || (isPluginError(error) && error.data.effectAttempted === false)) return reject(failure);
        else publishAgentSessionInputCustody(input, { kind: 'unknown', diagnostic: providerId ? failure : {
          ...failure,
          message: 'The first conversation may still be running. Check the Cursor Cloud Agent before sending a new message, which could start a second conversation.',
          details: { ...(isRecord(failure.details) ? failure.details : {}), firstConversationMayStillBeRunning: true },
        } }, emit);
      } finally {
        cancellableRun = undefined;
        running = false;
      }
      return { status: 'admitted' };
    },
  };
}
