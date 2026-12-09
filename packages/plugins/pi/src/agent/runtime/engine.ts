import { readSessionRuntimeFailureCause, projectSessionRuntimeFailureCause } from '@happier-dev/plugin-sdk/sessions';
import {
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntime,
  type AgentExecutionRunRuntimeContextV1,
  type AgentRuntimeFactory,
  type AgentSessionOpenRequest,
  type AgentSessionRuntime,
  type AgentSessionRuntimeContext,
  createExecutionRunHostBackendFromConversationRuntime,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError, redactBugReportSensitiveText, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import { SESSION_CAPABILITY_NOTICE_SIDECAR_KEY } from '@happier-dev/plugin-sdk/sessions';

import {
  createPiRuntimeOperations,
  createPiExecutionRunConversation,
  createPiSessionOpenLifecycle,
} from './rpc/operations.js';
import {
  preparePiQualifiedConnectedAccounts,
  type PreparedPiQualifiedConnectedAccounts,
} from './qualifiedConnectedAccounts.js';
import {
  preparePiHappierToolsExtension,
  type PreparedPiHappierToolsExtension,
} from '../tools/assets.js';
import { readPiNoToolsRefusal, resolvePiConfiguredPermissionMode } from './rpc/permissions.js';
import { readPiNativeTurnFork } from './rpc/turnFork.js';
import { readStrictCanonicalPiAgentRuntimeDescriptorV1 } from '../../protocol/runtimeDescriptorV1.js';
import { readPiProviderModelImageSupport } from '../providerBinding.js';

export {
  piExternalSessionsContribution,
} from '../externalSessions/contribution.js';

function readEnvironment(request: AgentSessionOpenRequest): Readonly<{
  values: Readonly<Record<string, string>>;
  unset: readonly string[];
}> {
  return request.launchEnvironment ?? { values: {}, unset: [] };
}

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
  const message = redactBugReportSensitiveText(
    `Pi rejected its initial configuration (${code})${detail ? `: ${detail}` : ''}`,
  );
  // Pi's set_model negative acknowledgement names a missing native catalog entry.
  const modelUnavailable = code === 'pi_configuration_failed' && detail?.startsWith('Model not found: ') === true;
  const startupCode = modelUnavailable ? 'agent_startup_model_reconciliation_failed' : 'agent_startup_failed';
  return new PluginError({
    code: startupCode, retryable: false, message,
    details: { failureCause: readSessionRuntimeFailureCause(result.diagnostic, 'client_start') ?? { code: startupCode, phase: 'client_start',
      failureReason: modelUnavailable ? 'model_selection_required' : 'unclassified_provider_error',
      retryable: false, providerErrorCode: code, providerErrorMessage: message } },
  });
}

function assertPiToolPolicySupported(configuration: AgentSessionOpenRequest['configuration']): void {
  const refusal = readPiNoToolsRefusal(configuration);
  if (refusal) throw new PluginError(refusal);
}

async function openPiSession(
  request: AgentSessionOpenRequest,
  context: AgentSessionRuntimeContext,
): Promise<AgentSessionRuntime> {
  const nativeTurnFork = request.kind === 'fork' ? readPiNativeTurnFork(request.source) : null;
  assertPiToolPolicySupported(request.configuration);
  const permissionMode = resolvePiConfiguredPermissionMode(request.configuration);
  const startupInstructions = request.kind === 'fork' ? undefined : request.startupInstructions;
  if (startupInstructions && !context.session.services.happierTools) {
    throw new PluginError({
      code: 'agent_session_startup_instructions_unsupported',
      retryable: false,
    });
  }
  const lifecycle = createPiSessionOpenLifecycle({
    signal: context.signal,
    onLateCleanupError: (error) => {
      context.services.logger.warn('[PiRuntime] Late session-open resource cleanup failed', {
        error: error instanceof Error ? error.message : String(error),
      });
    },
  });
  try {
    let prepared: PreparedPiQualifiedConnectedAccounts | null = null;
    let preparedTools: PreparedPiHappierToolsExtension | null = null;
    let runtime: AgentSessionRuntime | null = null;
    try {
      const preparedConnectedAccounts = preparePiQualifiedConnectedAccounts({
        request,
        launchEnvironment: readEnvironment(request),
        context: { ...context, signal: lifecycle.signal },
      });
      prepared = await lifecycle.waitFor(
        preparedConnectedAccounts,
        'qualified Connected Account preparation',
        async (latePreparation) => await latePreparation.dispose(),
      );
      const { models, happierTools } = context.session.services;
      if (happierTools || Object.keys(request.mcpServers ?? {}).length > 0) {
        const nativeBridgeResolution = happierTools?.resolveNativeBridge({
          systemPrompt: startupInstructions?.instructions,
        }, { signal: lifecycle.signal });
        const config = nativeBridgeResolution ? await lifecycle.waitFor(
          nativeBridgeResolution, 'Happier tools bridge resolution',
        ) : undefined;
        const toolPreparation = preparePiHappierToolsExtension({
          permissionMode,
          ...(config ? { config } : { directory: request.cwd }),
          ...(nativeTurnFork ? { nativeTurnFork } : {}),
          mcpServersStrictMode: request.mcpServersStrictMode,
          mcpServers: request.mcpServers, mcpToolPolicy: request.mcpToolPolicy });
        preparedTools = await lifecycle.waitFor(
          toolPreparation,
          'Happier tools extension preparation',
          async (lateTools) => await lateTools.dispose(),
        );
      }
      if (prepared.isInvalidated()) {
        throw new Error('Pi qualified Connected Account launch was invalidated before opening the runtime.');
      }
      runtime = await lifecycle.waitFor(
        createPiRuntimeOperations({
          skills: request.skills,
          services: context.services,
          models,
          inputFiles: context.session.services.inputFiles,
          logger: context.services.logger,
          cwd: request.cwd,
          env: prepared.launchEnvironment.values,
          providerModelId: request.providerBinding?.model.id,
          providerModelAcceptsImageInput: readPiProviderModelImageSupport(request.providerBinding?.model),
          unsetEnvKeys: prepared.launchEnvironment.unset,
          permissionMode,
          resumeSessionSelector: resolvePiResumeSessionSelector(request),
          resumeProviderSessionId: request.kind === 'resume' ? request.providerSessionId : null,
          ...(request.kind === 'fork' ? { forkSourceProviderSessionId: request.source.providerSessionId } : {}),
          ...(nativeTurnFork ? { nativeTurnFork } : {}),
          sessionId: request.sessionId,
          adoptsHeldAgent: context.session.services.adoptsHeldAgent === true,
          ...(context.session.services.nativeLaunch ? { nativeLaunch: context.session.services.nativeLaunch } : {}),
          eagerStart: true,
          sessionOpenLifecycle: lifecycle,
          mcpServersStrictMode: request.mcpServersStrictMode,
          mcpServerNames: Object.keys(request.mcpServers ?? {}),
          async publishCapabilityNotice(notice) {
            await context.session.services.transcripts.publishSessionEvent({
              type: 'message',
              message: notice.items.map(item => `${item.name} couldn't start · ${item.detail ?? item.code}`).join('\n'),
              [SESSION_CAPABILITY_NOTICE_SIDECAR_KEY]: notice,
            });
          },
          ...(preparedTools ? { happierToolsExtension: preparedTools } : {}),
        }),
        undefined, // The nested runtime owns the active startup phase.
        async (lateRuntime) => await lateRuntime.dispose('runtime_recovery'),
      );
      if (preparedTools) {
        const inner = runtime;
        const tools = preparedTools;
        runtime = {
          ...inner,
          async dispose(reason) {
            try {
              await inner.dispose(reason);
            } finally {
              await tools.dispose();
            }
          },
        };
      }
      runtime = prepared.bind(runtime);
    } catch (error) {
      try {
        await Promise.all([
          runtime?.dispose('runtime_recovery'),
          prepared?.dispose(),
          runtime ? undefined : preparedTools?.dispose(),
        ]);
      } catch (disposeError) {
        throw Object.assign(new AggregateError([error, disposeError], 'Pi session preparation failed', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
      }
      throw error;
    }

    if (request.configuration === undefined) {
      lifecycle.remainingMs('session open completion');
      return runtime;
    }
    const configurationUpdate = runtime.updateConfiguration!(request.configuration, { signal: lifecycle.signal });
    let result: Awaited<typeof configurationUpdate>;
    try {
      result = await lifecycle.waitFor(configurationUpdate, 'initial session configuration');
    } catch (error) {
      try {
        await runtime.dispose('runtime_recovery');
      } catch (disposeError) {
        throw Object.assign(new AggregateError([error, disposeError], 'Pi initial session configuration failed', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
      }
      throw error;
    }
    if (result.status === 'applied') {
      lifecycle.remainingMs('session open completion');
      return runtime;
    }
    const failure = initialConfigurationFailure(result);
    try {
      await runtime.dispose();
    } catch (disposeError) {
      throw Object.assign(new AggregateError([failure, disposeError], failure.message, { cause: failure }), {
          failureCause: projectSessionRuntimeFailureCause(failure, 'client_start', 'agent.launch'),
        });
    }
    throw failure;
  } finally {
    lifecycle.dispose();
  }
}

async function openPiExecutionRun(
  request: AgentExecutionRunOpenRequest,
  context: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunRuntime> {
  if (request.kind === 'fork') {
    throw new Error('Pi does not support native execution-run fork');
  }
  assertPiToolPolicySupported(request.configuration);
  const permissionMode = resolvePiConfiguredPermissionMode(request.configuration);
  return await createExecutionRunHostBackendFromConversationRuntime({
    request,
    async openConversation() {
      const lifecycle = createPiSessionOpenLifecycle({
        signal: context.signal,
        onLateCleanupError: (error) => {
          context.services.logger.warn('[PiRuntime] Late execution-run resource cleanup failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        },
      });
      let prepared: PreparedPiQualifiedConnectedAccounts | null = null;
      let preparedTools: PreparedPiHappierToolsExtension | null = null;
      let conversation: Awaited<ReturnType<typeof createPiExecutionRunConversation>> | null = null;
      try {
        prepared = await lifecycle.waitFor(
          preparePiQualifiedConnectedAccounts({
            request,
            launchEnvironment: request.launchEnvironment,
            context: { ...context, signal: lifecycle.signal },
          }),
          'qualified Connected Account preparation',
          async (latePreparation) => await latePreparation.dispose(),
        );
        if (prepared.isInvalidated()) {
          throw new Error('Pi qualified Connected Account launch was invalidated before opening the runtime.');
        }
        if (Object.keys(request.mcpServers ?? {}).length > 0) {
          preparedTools = await lifecycle.waitFor(preparePiHappierToolsExtension({
            permissionMode,
            directory: request.cwd,
            mcpServersStrictMode: request.mcpServersStrictMode,
            mcpServers: request.mcpServers, mcpToolPolicy: request.mcpToolPolicy,
          }), 'MCP tools extension preparation', async lateTools => await lateTools.dispose());
        }
        conversation = await lifecycle.waitFor(
          createPiExecutionRunConversation({
            skills: request.skills,
            services: context.services,
            inputFiles: context.executionRun.services.inputFiles,
            logger: context.services.logger,
            cwd: request.cwd,
            env: prepared.launchEnvironment.values,
            providerModelId: request.providerBinding?.model.id,
            providerModelAcceptsImageInput: readPiProviderModelImageSupport(request.providerBinding?.model),
            unsetEnvKeys: prepared.launchEnvironment.unset,
            permissionMode,
            resumeSessionSelector: request.kind === 'resume' ? request.checkpointId : null,
            resumeProviderSessionId: request.kind === 'resume' ? request.checkpointId : null,
            ...(context.executionRun.services.nativeLaunch ? { nativeLaunch: context.executionRun.services.nativeLaunch } : {}),
            eagerStart: true,
            sessionOpenLifecycle: lifecycle,
            mcpServersStrictMode: request.mcpServersStrictMode,
            mcpServerNames: Object.keys(request.mcpServers ?? {}),
            ...(preparedTools ? { happierToolsExtension: preparedTools } : {}),
          }),
          undefined, // The nested runtime owns the active startup phase.
          async (lateRuntime) => await lateRuntime.dispose(),
        );
        if (preparedTools) {
          const inner = conversation;
          const tools = preparedTools;
          conversation = { ...inner, async dispose() {
            try { await inner.dispose(); }
            finally { await tools.dispose(); }
          } };
        }
        conversation = prepared.bindExecutionRun(conversation);
        if (request.configuration !== undefined) {
          const result = await lifecycle.waitFor(
            conversation.updateConfiguration!(request.configuration, { signal: lifecycle.signal }),
            'initial execution-run configuration',
          );
          if (result.status !== 'applied') {
            throw initialConfigurationFailure(result);
          }
        }
        return conversation;
      } catch (error) {
        try {
          await Promise.all([
            conversation?.dispose(),
            prepared?.dispose(),
            conversation ? undefined : preparedTools?.dispose(),
          ]);
        } catch (disposeError) {
          throw Object.assign(new AggregateError([error, disposeError], 'Pi execution-run preparation failed', { cause: error }), {
          failureCause: projectSessionRuntimeFailureCause(error, 'client_start', 'agent.launch'),
        });
        }
        throw error;
      } finally {
        lifecycle.dispose();
      }
    },
    readCheckpointId(event) {
      return event.kind === 'provider-session-id' ? event.providerSessionId : null;
    },
  });
}

export const createPiAgentRuntime: AgentRuntimeFactory = () => ({
  sessions: {
    open: openPiSession,
    executionRunContextV1: { open: openPiExecutionRun },
  },
});
