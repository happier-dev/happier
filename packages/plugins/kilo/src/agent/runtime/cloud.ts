import { isPluginError, isRecord, PluginError, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import {
  buildAgentProviderAuthDiagnostic,
  buildAgentResumeStateMissingDiagnostic,
  createCloudTurnRuntime,
  describeCloudInputCustodyUnknown,
  publishAgentSessionInputCustody,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';

import {
  KILO_CLOUD_KEY_ENV, KILO_CLOUD_ORIGIN, KILO_CLOUD_PURPOSE, KILO_CLOUD_SELECTED_KEY_ENV,
} from '../../connectedAccounts/cloudIdentity.js';
import { KILO_ACP_COMMAND } from '../acp/command.js';
import { createKiloCloudCli, isKiloCloudPreSubmitRefusal, isKiloCloudSignInRefusal, readKiloCloudTaskId, type KiloCloudReceipt } from './cloudCli.js';
import { createKiloCloudTextObserver } from './cloudStream.js';

export const KILO_CLOUD_ORGANIZATION_ENV = 'KILO_ORG_ID';

type Result = NonNullable<Awaited<ReturnType<ReturnType<typeof createKiloCloudCli>['result']>>>;
type Observation = { receipt: KiloCloudReceipt; turnId: string; settled?: Result };

function issue(code: string, message: string): PluginDiagnosticData {
  return { code, message, severity: 'error' };
}

/** A missing or refused Kilo sign-in is the person's to repair, so it is reported as one. */
function refusal(diagnostic: { code: string; message: string }): PluginDiagnosticData {
  return isKiloCloudSignInRefusal(diagnostic.code)
    ? buildAgentProviderAuthDiagnostic(diagnostic.message) : { ...diagnostic, severity: 'error' };
}

const observationUnavailable = issue('kilo_cloud_observation_unavailable', 'Kilo Cloud turn output is currently unavailable.');

export async function openKiloCloudSession(request: AgentSessionOpenRequest, context: AgentSessionRuntimeContext): Promise<AgentSessionRuntime> {
  const turn = createCloudTurnRuntime(request, context.signal);
  const descriptor = request.runtimeDescriptorV1?.agent;
  const repository = descriptor?.repository;
  const fresh = request.kind === 'create' && isRecord(repository)
    && typeof repository.repo === 'string' && typeof repository.branch === 'string'
    ? { repo: repository.repo, branch: repository.branch } : undefined;
  let taskId = request.kind === 'resume' ? readKiloCloudTaskId(request.providerSessionId) : null;
  if ((!fresh && !taskId) || (taskId && descriptor?.providerSessionId !== undefined && descriptor.providerSessionId !== taskId)) {
    throw new PluginError({ code: 'kilo_cloud_target_invalid', message: 'Select a Kilo Cloud GitHub repository and ref or an existing task.', effectAttempted: false });
  }

  const { connectedAccounts, exec, logger } = context.services;
  if (!connectedAccounts.resolveSelection) {
    throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', effectAttempted: false });
  }
  const selection = await connectedAccounts.resolveSelection(KILO_CLOUD_PURPOSE, { signal: context.signal });
  let observing = false;
  let current: Observation | undefined;
  const { emit, stamp } = turn;

  async function cli(signal: AbortSignal) {
    const tool = await exec.systemTools.resolve({ toolId: KILO_ACP_COMMAND.toolId, purpose: 'Open Kilo Cloud', signal });
    signal.throwIfAborted();
    let keyEnvironment: Readonly<Record<string, string>> = {};
    if (selection.credentialSource === 'connectedAccount') {
      const binding = selection.binding.target.kind === 'group'
        ? await connectedAccounts.getBinding(KILO_CLOUD_PURPOSE, { signal })
        : selection.binding;
      if (!binding) throw new PluginError({ code: 'plugin_connected_account_binding_unavailable', effectAttempted: false });
      const credential = await connectedAccounts.materialize(KILO_CLOUD_PURPOSE, {
        kind: 'httpHeaders', origin: KILO_CLOUD_ORIGIN, headerNames: ['authorization'],
      }, { signal, expectedAccount: binding.account });
      const token = credential.kind === 'httpHeaders' ? /^Bearer ([^\s]+)$/iu.exec(credential.headers.authorization ?? '')?.[1] : undefined;
      if (!token) throw new PluginError({ code: 'credential_unavailable', effectAttempted: false });
      // The pinned CLI derives a Gateway override from a URL-prefixed token.
      if (/^https?:\/\//iu.test(token)) {
        throw new PluginError({ code: 'kilo_cloud_key_origin_unsupported', effectAttempted: false,
          message: 'Use a Kilo Cloud key issued for the standard Kilo services.' });
      }
      keyEnvironment = { ...KILO_CLOUD_SELECTED_KEY_ENV, [KILO_CLOUD_KEY_ENV]: token };
    }
    signal.throwIfAborted();
    return createKiloCloudCli(exec, {
      executable: tool.executable,
      cwd: request.cwd,
      env: { ...request.launchEnvironment?.values, [KILO_CLOUD_ORGANIZATION_ENV]: '', ...keyEnvironment },
    }, { signal, nativeLaunch: context.session.services.nativeLaunch });
  }

  async function settle(transport: Awaited<ReturnType<typeof cli>>, observation: Observation) {
    if (observation.settled) return observation.settled;
    const result = await transport.result(observation.receipt);
    if (result) {
      turn.readingAnswered();
      if (result.status !== 'queued' && result.status !== 'running') observation.settled = result;
    }
    return result;
  }

  function terminalEvents(observation: Observation, result: Result) {
    const scope = { turnId: observation.turnId, agentTurnId: observation.receipt.messageId };
    const message = result.assistant?.text ? { kind: 'transcript-message-committed', role: 'assistant',
      messageId: result.assistant.messageId, text: result.assistant.text, turnId: scope.turnId } as const : undefined;
    const code = result.failure?.code;
    const safeCode = code && /^[a-z][a-z0-9_-]{0,80}$/.test(code) ? code : 'kilo_cloud_turn_failed';
    const reason = result.failure?.message;
    const failureMessage = reason ? redactBugReportSensitiveText(reason).trim() : '';
    const terminal = result.status === 'completed'
      ? { kind: 'turn-complete', ...scope } as const
      : { kind: 'turn-failed', diagnostic: issue(safeCode, failureMessage || 'Kilo Cloud did not complete this turn.'), ...scope } as const;
    const messages = message ? [message] : [];
    if (result.status !== 'completed' && failureMessage) {
      messages.push({ kind: 'transcript-message-committed', role: 'assistant',
        turnId: scope.turnId, messageId: `${scope.agentTurnId}:failure`, text: failureMessage });
    }
    return { messages, terminal };
  }

  function reportTaskReadRefusal(error: unknown, observation: Observation, signal: AbortSignal) {
    if (!isPluginError(error) || (!isKiloCloudSignInRefusal(error.code)
      && (!isRecord(error.details) || !('httpStatus' in error.details)))) return;
    const diagnostic = refusal(error);
    return turn.readingFailed(error, { ...diagnostic, details: diagnostic.details ?? error.details },
      observation === current && !observation.settled ? {
        turnId: observation.turnId,
        agentTurnId: observation.receipt.messageId,
        finish: () => { current = undefined; },
      } : undefined, signal);
  }

  /** Asks Kilo how the turn ended and, if it did, publishes the answer and the end. */
  async function finish(transport: Awaited<ReturnType<typeof cli>>, observation: Observation) {
    const result = await settle(transport, observation);
    if (!observation.settled) return result;
    const { messages, terminal } = terminalEvents(observation, observation.settled);
    for (const message of messages) emit(message);
    emit(terminal);
    return result;
  }

  return {
    ...(request.runtimeDescriptorV1 ? { runtimeDescriptorV1: request.runtimeDescriptorV1 } : {}),
    ...turn.runtime,
    // Kilo streams only the first message of a task and documents no interval, so this one is our choice.
    cloudTranscriptReadingIntervalMs: 10_000,
    takeUpCloudTurn({ turnId, agentTurnId }) {
      if (!taskId) return;
      current = { turnId, receipt: { cloudAgentSessionId: taskId, messageId: agentTurnId } };
      emit({ kind: 'turn-start', startedBy: 'provider', turnId, agentTurnId });
    },
    async readCloudTranscript({ after, signal: demand, retainedTurn }) {
      const observation: Observation | undefined = current ?? (retainedTurn && taskId ? { turnId: retainedTurn.turnId,
        receipt: { cloudAgentSessionId: taskId, messageId: retainedTurn.agentTurnId } } : undefined);
      if (!observation || observing || observation.receipt.messageId === after) return { status: 'replay', events: [], nextCursor: after };
      const signal = turn.signalFor(demand);
      try {
        if (observation === current && !observation.settled) {
          return await finish(await cli(signal), observation)
            ? { status: 'replay', events: [], nextCursor: after } : { status: 'unavailable', diagnostic: observationUnavailable };
        }
        const result = observation.settled ?? await settle(await cli(signal), observation);
        if (!result) return { status: 'unavailable', diagnostic: observationUnavailable };
        if (!observation.settled) return { status: 'replay', events: [], nextCursor: after };
        const { messages, terminal } = terminalEvents(observation, result);
        return { status: 'replay', events: messages.map(message => stamp(message)),
          nextCursor: observation.receipt.messageId, terminalTurn: stamp(terminal) };
      } catch (error) {
        return reportTaskReadRefusal(error, observation, signal) ?? { status: 'unavailable', diagnostic: isPluginError(error)
          ? { ...issue(error.code, error.message), details: error.details } : observationUnavailable };
      }
    },
    async send(input, options) {
      const signal = turn.signalFor(options?.signal);
      const rejection = turn.readTurnRefusal(input, signal,
        issue('provider_request_rejected', 'Kilo Cloud requires an ordinary text message.'));
      if (rejection) return turn.reject(input, rejection);
      if (observing || (current && !current.settled)) {
        return turn.reject(input, issue('turn_in_progress', 'Refresh the previous Kilo Cloud turn before sending another.'));
      }
      observing = true;
      let submitted = false;
      let accepted = false;
      const { turnId } = input.delivery;
      const accept = (receipt: KiloCloudReceipt) => {
        if (taskId === null) {
          taskId = receipt.cloudAgentSessionId;
          emit({ kind: 'provider-session-id', providerSessionId: taskId });
        }
        accepted = true;
        current = { receipt, turnId };
        publishAgentSessionInputCustody(input, { kind: 'accepted' }, emit);
        emit({ kind: 'turn-start', startedBy: 'host', turnId, agentTurnId: receipt.messageId });
      };
      const unknown = (diagnostic = issue('custody_unknown', 'Check the Kilo Cloud task before sending this message again.')) => {
        publishAgentSessionInputCustody(input, { kind: 'unknown',
          diagnostic: describeCloudInputCustodyUnknown(diagnostic, taskId !== null, 'the Kilo Cloud task') }, emit);
        return { status: 'admitted' as const };
      };
      try {
        const transport = await cli(signal);
        submitted = true;
        if (taskId) {
          const response = await transport.send(taskId, input.input.text);
          if (response.receipt) accept(response.receipt);
          else if (response.diagnostic && isKiloCloudPreSubmitRefusal(response.diagnostic)) {
            return turn.reject(input, response.diagnostic.code === 'agent_not_found'
              ? buildAgentResumeStateMissingDiagnostic({ providerErrorCode: response.diagnostic.code })
              : refusal(response.diagnostic));
          } else return unknown(response.diagnostic && { ...response.diagnostic, severity: 'error' });
        } else if (fresh) {
          let stream: ReturnType<typeof createKiloCloudTextObserver> | undefined;
          const model = request.configuration?.model;
          const mode = request.configuration?.mode.value;
          const started = await transport.start({ ...fresh, repoType: 'github', prompt: input.input.text,
            ...(model?.selectionSource === 'explicit' && model.value ? { model: model.value } : {}),
            ...(mode && mode !== 'default' ? { mode } : {}),
          }, {
            onReceipt(receipt, nativeId) {
              accept(receipt);
              if (nativeId) stream = createKiloCloudTextObserver(nativeId, receipt.messageId, (messageId, text) =>
                emit({ kind: 'message-delta', channel: 'assistant', messageId, text, turnId, agentTurnId: receipt.messageId }));
            },
            onFrame(frame) { stream?.(frame); },
          });
          if (started.cleanupFailed) logger?.warn('Kilo Cloud observer cleanup failed.');
          if (!started.receipt) {
            const diagnostic = started.diagnostic;
            if (diagnostic && isKiloCloudPreSubmitRefusal(diagnostic)) return turn.reject(input, refusal(diagnostic));
            return unknown(diagnostic && { ...diagnostic, severity: 'error' });
          }
          const observation = current;
          if (started.observation === 'ended' && observation && !signal.aborted) {
            await finish(transport, observation).catch((error: unknown) => {
              if (!reportTaskReadRefusal(error, observation, signal)) throw error;
            });
          }
        }
      } catch (error) {
        const failure = isPluginError(error) ? { ...issue(error.code, error.message), details: error.details } : undefined;
        if (!accepted && (!submitted || (isPluginError(error) && (error.execLaunch === 'notStarted' || error.data.effectAttempted === false)))) {
          return turn.reject(input, failure ?? issue('agent_startup_transport_failed', 'The Kilo CLI could not be launched.'));
        }
        if (!accepted) return unknown(failure);
        logger?.warn('Kilo Cloud turn observation stopped after submission.');
      } finally {
        observing = false;
      }
      return { status: 'admitted' };
    },
  };
}
