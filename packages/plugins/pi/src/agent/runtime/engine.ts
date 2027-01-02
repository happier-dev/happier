import { readSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import {
  type AgentConversationOpener,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentExecutionRunRuntimeContextV1,
  type AgentRuntimeFactory,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { connectedAccountUnavailable } from '@happier-dev/plugin-sdk/connected-accounts';
import { SESSION_CAPABILITY_NOTICE_SIDECAR_KEY } from '@happier-dev/plugin-sdk/sessions';

import {
  createPiRuntimeOperations,
  createPiExecutionRunConversation,
  createPiSessionOpenLifecycle,
  type PiExecutionRunConversationParams,
} from './rpc/operations.js';
import {
  preparePiQualifiedConnectedAccounts,
  type PreparedPiQualifiedConnectedAccounts,
} from './qualifiedConnectedAccounts.js';
import {
  preparePiHappierToolsExtension,
  type PreparedPiHappierToolsExtension,
} from '../tools/assets.js';
import { PI_NATIVE_TERMINAL_ENV, PI_NATIVE_TERMINAL_LANGUAGE_ENV, PI_PROVIDER_SECRET_ENV_KEY } from '../launchEnvironment.js';
import { readPiConnectedServiceIdFromEnv } from './rpc/args.js';
import { readPiToolListRefusal, resolvePiConfiguredPermissionMode } from './rpc/permissions.js';
import { readPiNativeTurnFork } from './rpc/turnFork.js';
import { readPiTerminalNotices } from './terminal/notices.js';
import { PI_NATIVE_TERMINAL_SETTING } from '../../agentSettings/definition.js';
import { disposeFailedPiOpenResource } from './failedOpenCleanup.js';
import { readStrictCanonicalPiAgentRuntimeDescriptorV1 } from '../../protocol/runtimeDescriptorV1.js';

export {
  piExternalSessionsContribution,
} from '../externalSessions/contribution.js';

function resolvePiResumeSessionSelector(request: AgentSessionOpenRequest): string | null {
  if (request.kind === 'create') return null;
  const providerSessionId = request.kind === 'resume'
    ? request.providerSessionId
    : request.source.providerSessionId;
  const descriptor = readStrictCanonicalPiAgentRuntimeDescriptorV1(
    request.runtimeDescriptorV1,
  );
  if (
    descriptor?.resumeStrategy === 'sessionFileAbsolutePreferred'
    && descriptor.providerSessionId === providerSessionId
    && descriptor.sessionFile
  ) {
    return descriptor.sessionFile;
  }
  return providerSessionId;
}

function initialConfigurationFailure(result: Readonly<{
  status: string;
  diagnostic?: Pick<PluginDiagnosticData, 'code' | 'message' | 'details'>;
}>): PluginError {
  const code = result.diagnostic?.code ?? result.status;
  const detail = result.diagnostic?.message;
  if (code === 'AGENT_RESUME_PROVIDER_STATE_MISSING') {
    return new PluginError({ code, message: detail, details: result.diagnostic?.details, retryable: false });
  }
  const message = redactBugReportSensitiveText(
    `Pi rejected its initial configuration (${code})${detail ? `: ${detail}` : ''}`,
  );
  // Pi's set_model negative acknowledgement names a missing native catalog entry.
  const modelUnavailable = code === 'pi_configuration_failed' && detail?.startsWith('Model not found: ') === true;
  const startupCode = modelUnavailable ? 'agent_startup_model_reconciliation_failed' : 'agent_startup_failed';
  return new PluginError({
    code: startupCode, retryable: false, message,
    details: { failureCause: readSessionRuntimeFailureCause(result.diagnostic, 'client_start') ?? { code: startupCode, phase: 'client_start',
      failureReason: modelUnavailable ? 'model_selection_invalid' : 'unclassified_provider_error',
      retryable: false, providerErrorCode: code, providerErrorMessage: message } },
  });
}

function openPiConversation(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1>;
function openPiConversation(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
): Promise<AgentSessionRuntime>;
async function openPiConversation(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
  const admission = 'executionRun' in context
    ? ('runId' in request ? { kind: 'execution_run' as const, request, context } : null)
    : ('sessionId' in request ? { kind: 'session' as const, request, context } : null);
  if (!admission) throw new Error('Pi conversation request must match the admitted host scope');
  if (admission.kind === 'execution_run' && request.kind === 'fork') {
    throw new Error('Pi does not support native execution-run fork');
  }
  const session = admission.kind === 'session' ? admission : null;
  const hostServices = admission.kind === 'session'
    ? admission.context.session.services : admission.context.executionRun.services;
  const sessionServices = session?.context.session.services;
  const nativeTurnFork = session?.request.kind === 'fork' ? readPiNativeTurnFork(session.request.source) : null;
  const refusal = readPiToolListRefusal(request.configuration);
  if (refusal) throw new PluginError(refusal);
  const permissionMode = resolvePiConfiguredPermissionMode(request.configuration);
  const startupInstructions = session?.request.kind === 'fork' ? undefined : session?.request.startupInstructions;
  if (startupInstructions && !sessionServices?.happierTools) {
    throw new PluginError({ code: 'agent_session_startup_instructions_unsupported', retryable: false });
  }
  const lifecycle = createPiSessionOpenLifecycle({
    signal: context.signal,
    onLateCleanupError: (error) => {
      context.services.logger.warn('[PiRuntime] Late conversation-open resource cleanup failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  let prepared: PreparedPiQualifiedConnectedAccounts | null = null;
  let preparedTools: PreparedPiHappierToolsExtension | null = null;
  let runtime: AgentSessionRuntime | Awaited<ReturnType<typeof createPiExecutionRunConversation>> | null = null;
  try {
    prepared = await lifecycle.waitFor(
      preparePiQualifiedConnectedAccounts({ request, launchEnvironment: request.launchEnvironment,
        context: { ...context, signal: lifecycle.signal } }),
      'qualified Connected Account preparation',
      async latePreparation => await latePreparation.dispose(),
    );
    const mcpServerNames = Object.keys(request.mcpServers ?? {});
    if (sessionServices?.happierTools || mcpServerNames.length > 0) {
      const resolution = sessionServices?.happierTools?.resolveNativeBridge({
        systemPrompt: startupInstructions?.instructions,
      }, { signal: lifecycle.signal });
      const config = resolution ? await lifecycle.waitFor(resolution, 'Happier tools bridge resolution') : undefined;
      preparedTools = await lifecycle.waitFor(preparePiHappierToolsExtension({
        permissionMode,
        perTurnNativeTools: !session,
        ...(config ? { config } : { directory: request.cwd }),
        ...(nativeTurnFork ? { nativeTurnFork } : {}),
        mcpServersStrictMode: request.mcpServersStrictMode,
        mcpServers: request.mcpServers,
        mcpToolPolicy: request.mcpToolPolicy,
      }), 'Happier tools extension preparation', async lateTools => await lateTools.dispose());
    }
    if (prepared.isInvalidated()) {
      throw connectedAccountUnavailable(lifecycle.signal);
    }
    const resumeId = admission.request.kind === 'resume'
      ? admission.kind === 'session' ? admission.request.providerSessionId : admission.request.checkpointId
      : null;
    const common: PiExecutionRunConversationParams = {
      skills: request.skills,
      services: context.services,
      inputFiles: hostServices.inputFiles,
      logger: context.services.logger,
      cwd: request.cwd,
      env: prepared.launchEnvironment.values,
      nativeModelServices: prepared.nativeModelServices,
      providerModelId: request.providerBinding?.model.id,
      providerModelImageInput: request.providerBinding?.model.capabilities?.imageInput,
      unsetEnvKeys: prepared.launchEnvironment.unset,
      permissionMode,
      resumeSessionSelector: session ? resolvePiResumeSessionSelector(session.request) : resumeId,
      resumeProviderSessionId: resumeId,
      ...(hostServices.nativeLaunch ? { nativeLaunch: hostServices.nativeLaunch } : {}),
      eagerStart: true,
      sessionOpenLifecycle: lifecycle,
      mcpServersStrictMode: request.mcpServersStrictMode,
      mcpServerNames,
      ...(preparedTools ? { happierToolsExtension: preparedTools } : {}),
    };
    if (session) {
      const { request, context } = session;
      const services = context.session.services;
      const launchEnvironment = request.launchEnvironment?.values ?? {};
      const wantsNativeTerminal = launchEnvironment[PI_NATIVE_TERMINAL_ENV] === '1';
      const notices = readPiTerminalNotices(launchEnvironment[PI_NATIVE_TERMINAL_LANGUAGE_ENV]);
      const hasConnectedSignIn = Boolean(request.connectedAccounts?.length
        || readPiConnectedServiceIdFromEnv(launchEnvironment));
      const hasPreparedProviderAttach = request.providerBinding?.materialization.kind === 'configFile'
        && request.providerBinding.source?.kind !== 'team_resource'
        && Boolean(common.env.PI_CODING_AGENT_DIR && common.env[PI_PROVIDER_SECRET_ENV_KEY]);
      const hasTerminal = process.stdin.isTTY === true && process.stdout.isTTY === true;
      const unavailable = services.adoptsHeldAgent || request.kind === 'fork';
      let allowsPreparedProviderAttach = !unavailable && hasPreparedProviderAttach && wantsNativeTerminal;
      if (!unavailable && hasPreparedProviderAttach && !wantsNativeTerminal) {
        try {
          allowsPreparedProviderAttach = await context.services.settings.forScope({ kind: 'account' }).get(PI_NATIVE_TERMINAL_SETTING) === true;
        } catch {
          context.services.logger.warn('[PiRuntime] Could not read the native terminal preference');
        }
      }
      const fallbackNotice = !wantsNativeTerminal ? null : hasConnectedSignIn && !hasPreparedProviderAttach
        ? notices.connectedSignIn
        : !hasTerminal && !hasPreparedProviderAttach
          ? notices.noTerminal
          : (request.providerBinding && !hasPreparedProviderAttach) || unavailable
            ? notices.unavailable
            : null;
      if (fallbackNotice) await services.transcripts.publishSessionEvent({ type: 'message', message: fallbackNotice });
      const sessionRuntime = await lifecycle.waitFor(createPiRuntimeOperations({
        ...common,
        nativeTerminal: allowsPreparedProviderAttach || (!unavailable && wantsNativeTerminal && fallbackNotice === null),
        terminalWriterNotice: notices.writerOpen,
        models: services.models,
        activeInput: services.activeInput,
        providerConnectionId: request.providerBinding?.connectionId,
        ...(request.kind === 'fork' ? { forkSourceProviderSessionId: request.source.providerSessionId } : {}),
        ...(nativeTurnFork ? { nativeTurnFork } : {}),
        sessionId: request.sessionId,
        adoptsHeldAgent: services.adoptsHeldAgent === true,
        async publishTerminalWriterNotice(message) {
          await services.transcripts.publishSessionEvent({ type: 'message', message });
        },
        async publishCapabilityNotice(notice) {
          await services.transcripts.publishSessionEvent({
            type: 'message',
            message: notice.items.map(item => `${item.name} couldn't start · ${item.detail ?? item.code}`).join('\n'),
            [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: notice,
          });
        },
      }), undefined, async lateRuntime => await lateRuntime.dispose('runtime_recovery'));
      runtime = sessionRuntime;
      runtime = prepared.bind(sessionRuntime);
    } else {
      runtime = await lifecycle.waitFor(createPiExecutionRunConversation({
        ...common,
        workspaceWrites: request.configuration?.workspaceWrites,
      }), undefined, async lateRuntime => await lateRuntime.dispose());
      runtime = prepared.bindExecutionRun(runtime);
    }
    if (request.configuration !== undefined) {
      const result = await lifecycle.waitFor(runtime.updateConfiguration!(request.configuration, { signal: lifecycle.signal }),
        session ? 'initial session configuration' : 'initial execution-run configuration');
      if (result.status !== 'applied') throw initialConfigurationFailure(result);
    }
    if (session) lifecycle.remainingMs('session open completion');
    // Transfer the engine's tool bridge to the runtime only after startup succeeds.
    if (preparedTools) {
      const inner = runtime;
      const tools = preparedTools;
      return { ...inner, async dispose(reason?: Parameters<AgentSessionRuntime['dispose']>[0]) {
        try { await inner.dispose(reason); }
        finally { await tools.dispose(); }
      } };
    }
    return runtime;
  } catch (error) {
    const { logger } = context.services;
    await Promise.all([
      disposeFailedPiOpenResource(logger, 'runtime', () => runtime?.dispose('runtime_recovery')),
      disposeFailedPiOpenResource(logger, 'connected_accounts', () => prepared?.dispose()),
      disposeFailedPiOpenResource(logger, 'tool_bridge', () => preparedTools?.dispose()),
    ]);
    throw error;
  } finally {
    lifecycle.dispose();
  }
}

const open: AgentConversationOpener = openPiConversation;

export const createPiAgentRuntime = ((_context?: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: { open },
})) satisfies AgentRuntimeFactory;
