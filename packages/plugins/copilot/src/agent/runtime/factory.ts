import { PluginError } from '@happier-dev/plugin-sdk';
import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { join } from 'node:path';
import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';

import type {
  AgentAcpConversationLaunch,
  AgentAcpRuntimeOptions,
  AgentRuntimeFactory,
  AgentSessionConfigurationSnapshot,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntimeContext,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCopilotAcpArgv } from '../acp/callbacks.js';
import { COPILOT_ACP_RUNTIME_DEFINITION, projectCopilotOutputDiagnostic, projectCopilotTerminalEvidence } from '../acp/definition.js';
import { COPILOT_ACP_COMMAND } from '../acp/preflight.js';
import { COPILOT_PROVIDERS_CONFIG_ENV_KEY, prepareCopilotConnectedAccount } from './connectedAccount.js';
import { createCopilotSessionQuotaReader } from './sessionQuota.js';
import { prepareOpenedCopilotTranscriptSource } from '../externalSessions/source.js';
import { prepareCopilotAutoTierReadback } from '../externalSessions/transcript.js';
import { readCopilotAutoTierId } from '../acp/autoTiers.js';

export { copilotExternalSessionsContribution } from '../externalSessions/contribution.js';

function createCopilotAcpOptions(
  configuration: AgentSessionConfigurationSnapshot | undefined,
  refreshSessionAccountUsage: AgentAcpRuntimeOptions['refreshSessionAccountUsage'],
  prepared: Pick<Awaited<ReturnType<typeof prepareCopilotConnectedAccount>>, 'models' | 'connectedServiceId' | 'request'>,
) {
  if (!configuration) throw new Error('Copilot requires the host-projected Agent session configuration');
  return {
    transport: {
      kind: 'stdio',
      executable: { kind: 'systemTool', id: COPILOT_ACP_COMMAND.toolId },
      args: buildCopilotAcpArgv({
        baseArgs: [...COPILOT_ACP_COMMAND.args],
        permissionIntent: configuration.permissionIntent.value,
        nativeSandbox: configuration.nativeSandbox,
      }),
    },
    definition: {
      ...COPILOT_ACP_RUNTIME_DEFINITION,
      ...(prepared.models ? { models: prepared.models } : {}),
      sessionUpdates: {
        ...COPILOT_ACP_RUNTIME_DEFINITION.sessionUpdates,
        projectTerminalEvidence: evidence => projectCopilotTerminalEvidence(evidence, prepared.connectedServiceId),
        projectOutputDiagnostic: (text, turn) => projectCopilotOutputDiagnostic(
          text, prepared.connectedServiceId, turn?.hasNativeMessageId, prepared.request.providerBinding,
        ),
      },
    },
    prepareExternalTranscriptSource: ({ environment }) => prepareOpenedCopilotTranscriptSource(environment),
    refreshSessionAccountUsage,
  } satisfies AgentAcpRuntimeOptions;
}

export const createCopilotAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: { open: createAcpConversationOpener(prepareCopilot) },
})) satisfies AgentRuntimeFactory;

// COPILOT_ALLOW_ALL answers for the person in Ask. A limit chosen for this Session or Run is narrower, so it goes first.
function limitCopilotEnvironment({ configuration, launchEnvironment }: Pick<AgentSessionOpenRequest, 'configuration' | 'launchEnvironment'>) {
  const permission = configuration?.permissionIntent.value;
  const limited = permission === 'read-only' || permission === 'plan'
    || (configuration?.unlistedTools === 'deny' && Boolean(configuration.allowedTools?.length));
  return limited ? { values: { ...launchEnvironment?.values, COPILOT_ALLOW_ALL: 'false' },
    unset: (launchEnvironment?.unset ?? []).filter(name => name !== 'COPILOT_ALLOW_ALL') } : launchEnvironment;
}

async function prepareCopilot(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentAcpConversationLaunch> {
  const prepared = await prepareCopilotConnectedAccount(request, context, request.configuration?.model.value);
  let sessionHome: ReturnType<typeof createSecureTempDirectorySync> | undefined;
  const dispose = () => { sessionHome?.cleanup(); prepared.dispose(); };
  try {
    let options: AgentAcpRuntimeOptions & Pick<ReturnType<typeof createCopilotAcpOptions>, 'transport'> = createCopilotAcpOptions(
      request.configuration, context.session ? createCopilotSessionQuotaReader(prepared.request, context) : undefined, prepared);
    const modelId = request.configuration?.model.value;
    const autoTier = readCopilotAutoTierId(modelId);
    if (modelId && autoTier) {
      if (prepared.models?.catalogConfidence === 'account_unverified') throw new PluginError({
        code: 'copilot_auto_tier_unavailable',
        message: 'Copilot Auto tiers require a GitHub Copilot model source.',
      });
      options = {
        ...options,
        transport: { ...options.transport, args: [...options.transport.args, '--model', 'auto', '--auto-tier', autoTier] },
        launchModel: { id: modelId, prepareReadback: prepareCopilotAutoTierReadback },
      };
    }
    if (prepared.emptyProvidersFile) {
      // Only the private empty registry is launch policy. The Provider still supplies the credentials.
      options = { ...options, hostPolicyEnvKeys: [COPILOT_PROVIDERS_CONFIG_ENV_KEY],
        requiredFiles: [prepared.emptyProvidersFile] };
    }
    const servers = Object.entries(request.mcpServers ?? {});
    if (servers.length > 0) {
      sessionHome = createSecureTempDirectorySync({ prefix: 'copilot-session' });
      const configPath = join(sessionHome.path, 'mcp-config.json');
      // Copilot 1.0.111 ignores ACP mcpServers. Its supported per-launch file
      // overrides same-name global entries without changing the user's home.
      // https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference
      await writeAtomicTextFile({ path: configPath, mode: 0o600, contents: JSON.stringify({
        mcpServers: Object.fromEntries(servers.map(([name, server]) => [name, {
          type: 'local', command: server.command, args: [...(server.args ?? [])],
          env: { ...server.env },
          // Copilot's per-server timeout is in milliseconds. Allow a day for private approvals.
          ...(name === 'happier' ? { timeout: 86_400_000 } : {}),
          // Copilot reserves '*' for all tools, while enabledTools carries exact names.
          tools: server.enabledTools?.filter(tool => tool !== '*') ?? ['*'],
        }])),
      }) });
      options = { ...options, transport: { ...options.transport,
        args: [...options.transport.args, '--additional-mcp-config', `@${configPath}`],
      }, requiredFiles: [...(options.requiredFiles ?? []), configPath] };
    }
    return { options, request: { launchEnvironment: limitCopilotEnvironment({ ...request, launchEnvironment: prepared.request.launchEnvironment }) }, dispose };
  } catch (error) { dispose(); throw error; }
}
