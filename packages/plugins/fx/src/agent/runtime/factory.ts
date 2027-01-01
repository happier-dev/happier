import { compareVersions, createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildQualifiedPluginContributionKey, isRecord, PluginError } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeOptions, AgentExecutionRunOpenRequest, AgentExecutionRunRuntimeContextV1, AgentRuntimeFactory, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';

import { FX_PERMISSION_MODE_MAPPING } from '../acp/permissionModes.js';
import { FX_ACP_STEERING } from '../acp/steering.js';
import { FX_SESSION_UPDATES, projectFxOutputDiagnostic } from '../acp/sessionUpdates.js';
import { FX_PROMPT_USAGE } from '../acp/usage.js';
import { FX_AUTH_STATUS_COMMAND, parseFxStatusCommand } from '../auth/status.js';
import { FX_ACP_COMMAND } from '../preflight.js';
import { FX_NATIVE_KEY_PURPOSES, prepareFxConnectedAccount, hasFxConnectedAccount } from '../auth/connectedAccount.js';
import { prepareOpenedFxTranscriptSource } from '../externalSessions/source.js';
export { fxExternalSessionsContribution } from '../externalSessions/contribution.js';

/** The first FX whose `acp` takes a permission mode. */
const FX_MINIMUM_VERSION = '0.0.17';

const options = {
  transport: { kind: 'stdio', executable: { kind: 'systemTool', id: FX_ACP_COMMAND.toolId }, args: [...FX_ACP_COMMAND.args] },
  definition: { modelConfigOptionId: 'model', allowExplicitUnlistedModels: true, sessionUpdates: FX_SESSION_UPDATES, usage: FX_PROMPT_USAGE,
    history: { forkCommand: {
      kind: 'jsonOutput',
        childSessionMethod: 'resume',
      buildArgs: sourceProviderSessionId => ['session', 'fork', '--id', sourceProviderSessionId, '--json'],
      readProviderSessionId: (response, sourceProviderSessionId) =>
        isRecord(response) && response.kind === 'session_fork' && response.source_id === sourceProviderSessionId
          && typeof response.fork_id === 'string' ? response.fork_id : null,
      isSourceUnavailable: response => isRecord(response) && response.kind === 'session' && response.code === 'SessionNotFound',
    } },
    mcp: { policy: 'pass_through' }, delivery: { steer: FX_ACP_STEERING } },
  prepareExternalTranscriptSource: ({ environment }) => prepareOpenedFxTranscriptSource(environment),
} satisfies AgentAcpRuntimeOptions;

function createFxAcpOptions(
  request: Pick<AgentSessionOpenRequest, 'providerBinding' | 'launchEnvironment'>,
  permissionMode: string,
  workspaceAsks: boolean,
): AgentAcpRuntimeOptions {
  // The start argument holds for this process only; an ACP mode call would replace the person's own FX default.
  const launched = workspaceAsks ? {
    ...options,
    definition: { ...options.definition, permissionModeArgv: { flag: '--permission-mode', map: FX_PERMISSION_MODE_MAPPING } },
  } : { ...options, transport: { ...options.transport, args: [...options.transport.args, '--permission-mode', permissionMode] } };
  if (!request.providerBinding && !hasFxConnectedAccount(request.launchEnvironment)) return launched;
  const selectedKey = FX_NATIVE_KEY_PURPOSES.find(row => Object.hasOwn(request.launchEnvironment?.values ?? {}, row.environmentKey));
  const connectedServiceId = selectedKey && buildQualifiedPluginContributionKey(selectedKey.service);
  // Native choices carry no independent observation of membership in the selected source.
  return { ...launched, definition: { ...launched.definition, sessionUpdates: { ...FX_SESSION_UPDATES,
    projectOutputDiagnostic: (text, turn) => projectFxOutputDiagnostic(text, turn, connectedServiceId) }, models: {
    catalogConfidence: 'account_unverified',
    projectModel: (_raw, model) => model,
  } } };
}

async function verifyProviderBinding(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<void> {
  const binding = request.providerBinding;
  if (!binding) return;
  const refuse = (reason: 'unsupported_binding' | 'native_launch_unavailable' | 'native_status_failed'
    | 'native_status_exit_failed' | 'native_status_truncated' | 'native_status_invalid'
    | 'auth_not_confirmed' | 'credential_source_mismatch' | 'model_mismatch', providerErrorMessage?: string) => new PluginError({
    code: 'fx_provider_credential_source_mismatch',
    message: 'FX could not confirm the selected Provider and model in its private native settings. Retry the connection or inspect FX status.',
    // Preserve only the predicate we decided here, never native status values,
    // model IDs, output or credentials. The host already carries this envelope.
    details: { failureCause: { phase: 'authentication', failureReason: 'unknown', providerErrorCode: `fx_provider_${reason}`,
      ...(providerErrorMessage ? { providerErrorMessage } : {}) } },
  });
  if (binding.materialization.kind !== 'configFile') throw refuse('unsupported_binding');
  const nativeLaunch = context.session
    ? context.session.services.nativeLaunch
    : context.executionRun.services.nativeLaunch;
  if (!nativeLaunch) throw refuse('native_launch_unavailable');
  // Both commands use the host's finalized launch environment. Confirm the
  // native source and model before ACP so a different account is never silently
  // billed. This explicit check runs once per bound spawn, not at
  // idle or after native provider changes (configOptions owns the live route).
  // Exec owns launch refusal and cancellation. Preserve its typed cause rather
  // than relabeling an unavailable executable or working directory as auth.
  const runFx = (args: readonly string[]) => context.services.exec.run({ executable: { kind: 'systemTool', id: FX_ACP_COMMAND.toolId },
    args, cwd: request.cwd }, { signal: context.signal, nativeLaunch });
  const result = await runFx(FX_AUTH_STATUS_COMMAND.args);
  const observed = result.termination.observed;
  if (observed.kind !== 'exit') throw refuse('native_status_failed');
  if (observed.exitCode !== 0) {
    // An FX below our minimum can't read these settings; its status names no version.
    const version = new TextDecoder().decode((await runFx(['--version'])).stdout).match(/\d+\.\d+\.\d+/u)?.[0];
    if (version && compareVersions(version, FX_MINIMUM_VERSION) < 0) {
      const code = 'agent_cli_update_required';
      const message = `Happier needs FX ${FX_MINIMUM_VERSION} or newer. Run fx upgrade on this computer, then try again.`;
      throw new PluginError({ code, message, retryable: false, details: { failureCause: {
        phase: 'client_start', code, failureReason: 'unknown', providerErrorMessage: message,
      } } });
    }
    throw refuse('native_status_exit_failed', `FX status exited with code ${observed.exitCode}`);
  }
  if (result.stdoutTruncated) throw refuse('native_status_truncated');
  const facts = parseFxStatusCommand({ ok: true, exitCode: observed.exitCode,
    stdout: new TextDecoder().decode(result.stdout), stderr: '' });
  if (facts.status.state === 'unknown' && facts.status.reason === 'probe_failed') throw refuse('native_status_invalid');
  if (facts.status.state !== 'logged_in') throw refuse('auth_not_confirmed');
  if (facts.credentialSource !== 'AI_GATEWAY_API_KEY' && facts.credentialSource !== 'configured provider') throw refuse('credential_source_mismatch');
  if (facts.model !== binding.model.id) throw refuse('model_mismatch');
}

// A list holds only while FX asks: `auto` edits files itself, and pages are fetched without asking in every mode.
// The host refuses a list under YOLO. An empty one stays open, because Happier's own text tasks arrive that way.
function readFxLaunchPermissionMode(
  configuration: AgentSessionOpenRequest['configuration'],
  intent = configuration?.permissionIntent.value ?? 'default',
): string {
  if (configuration?.unlistedTools !== 'deny' || !configuration.allowedTools?.length) {
    return FX_PERMISSION_MODE_MAPPING[intent];
  }
  if (configuration.allowedTools.includes('WebFetch') && intent !== 'safe-yolo') {
    return FX_PERMISSION_MODE_MAPPING[intent === 'default' ? 'read-only' : intent];
  }
  throw new PluginError({ code: 'agent_tool_list_unsupported', retryable: false,
    message: 'FX cannot keep to this tool list. Use Ask with WebFetch in the list, or choose another Agent.' });
}

export const createFxAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({ sessions: {
  open: createAcpConversationOpener(async (request, context) => {
    const permissionMode = readFxLaunchPermissionMode(request.configuration);
    await verifyProviderBinding(request, context);
    const launchEnvironment = await prepareFxConnectedAccount(request.launchEnvironment, context.signal, request.configuration?.model.value);
    return {
      options: createFxAcpOptions(request, permissionMode, request.configuration?.workspaceWrites === 'ask'),
      request: launchEnvironment ? { launchEnvironment } : {},
      ...(!('runId' in request) && request.configuration && request.configuration.permissionIntent.value !== 'default'
        && permissionMode === readFxLaunchPermissionMode(request.configuration, 'default') ? {
        // FX applies this profile at process launch. An ACP mode write would also change the person's FX default.
        overrides(conversation) {
          // This override is installed only for a Session open.
          const session = conversation as AgentSessionRuntime;
          return {
            send(input, options) {
              if (options?.permissionIntent !== 'default') return session.send(input, options);
              const { permissionIntent: _launchProfile, ...sendOptions } = options;
              return session.send(input, sendOptions);
            },
          } satisfies Pick<AgentSessionRuntime, 'send'>;
        },
      } : {}),
    };
  }),
} })) satisfies AgentRuntimeFactory;
