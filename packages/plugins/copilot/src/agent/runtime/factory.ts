import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import { join } from 'node:path';
import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';

import type {
  AgentAcpRuntimeOptions,
  AgentRuntimeFactory,
  AgentSessionConfigurationSnapshot,
  AgentSessionRuntime,
  AgentExecutionRunConversationRuntimeV1,
  AgentExecutionRunOpenRequest,
  AgentExecutionRunRuntimeContextV1,
  AgentSessionOpenRequest,
  AgentSessionRuntimeContext,
  AgentSessionDisposeReason,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCopilotAcpArgv } from '../acp/callbacks.js';
import { COPILOT_ACP_RUNTIME_DEFINITION, projectCopilotOutputDiagnostic } from '../acp/definition.js';
import { COPILOT_ACP_COMMAND } from '../acp/preflight.js';
import { prepareCopilotConnectedAccount } from './connectedAccount.js';
import { createCopilotSessionQuotaReader } from './sessionQuota.js';
import { prepareOpenedCopilotTranscriptSource } from '../externalSessions/source.js';

export { copilotExternalSessionsContribution } from '../externalSessions/contribution.js';

function createCopilotAcpOptions(
  configuration: AgentSessionConfigurationSnapshot | undefined,
  refreshSessionAccountUsage: AgentAcpRuntimeOptions['refreshSessionAccountUsage'],
  prepared: Pick<Awaited<ReturnType<typeof prepareCopilotConnectedAccount>>, 'models' | 'connectedServiceId'>,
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
        projectOutputDiagnostic: text => projectCopilotOutputDiagnostic(text, prepared.connectedServiceId),
      },
    },
    prepareExternalTranscriptSource: ({ environment }) => prepareOpenedCopilotTranscriptSource(environment),
    refreshSessionAccountUsage,
  } satisfies AgentAcpRuntimeOptions;
}

export const createCopilotAgentRuntime: AgentRuntimeFactory = () => ({
  sessions: {
    open(request, context) {
      return openCopilot(request, context, (prepared, options) => context.protocols.acp.open(prepared, options));
    },
    executionRunContextV1: {
      async openConversation(request, context) {
        const open = requireAcpExecutionRunConversation(context.protocols.acp);
        return openCopilot(request, context, open);
      },
    },
  },
});

async function openCopilot<
  TRequest extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  TRuntime extends AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1,
>(request: TRequest, context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  open: (request: TRequest, options: AgentAcpRuntimeOptions) => TRuntime | Promise<TRuntime>,
): Promise<TRuntime> {
  const prepared = await prepareCopilotConnectedAccount(request, context, request.configuration?.model.value);
  let sessionHome: ReturnType<typeof createSecureTempDirectorySync> | undefined;
  const disposePrepared = () => { sessionHome?.cleanup(); prepared.dispose(); };
  try {
    const options = createCopilotAcpOptions(request.configuration, context.session
      ? createCopilotSessionQuotaReader(prepared.request, context)
      : undefined, prepared);
    let launchOptions: AgentAcpRuntimeOptions = options;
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
          // Copilot reserves '*' for all tools, while enabledTools carries exact names.
          tools: server.enabledTools?.filter(tool => tool !== '*') ?? ['*'],
        }])),
      }) });
      launchOptions = { ...options, transport: { ...options.transport,
        args: [...options.transport.args, '--additional-mcp-config', `@${configPath}`],
      }, requiredFiles: [configPath] };
    }
    const runtime = await open(prepared.request, launchOptions);
    if (!prepared.models && !sessionHome) return runtime;
    // ACP returns frozen closure handles. Preserve their live getter descriptors.
    return Object.create(Object.getPrototypeOf(runtime), {
      ...Object.getOwnPropertyDescriptors(runtime),
      dispose: { enumerable: true, value: async (reason?: AgentSessionDisposeReason) => {
        try { await runtime.dispose(reason); } finally { disposePrepared(); }
      } },
    }) as TRuntime;
  } catch (error) { disposePrepared(); throw error; }
}
