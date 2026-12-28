import { isRecord } from '@happier-dev/plugin-sdk';
import type {
  AgentAcpRuntimeOptions,
  AgentExecutionRunConversationSendOptionsV1,
  AgentRuntimeContext,
  AgentRuntimeFactory,
  AgentSessionConfigurationSnapshot,
  AgentSessionOpenRequest,
  AgentSessionRuntime,
  AgentSessionSendRequest,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { createAcpConversationOpener, OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG, normalizeAcpPermissionIntent } from '@happier-dev/plugin-sdk/agents/runtime';
import { KILO_PERMISSION_ENV } from '../permissions/kiloPermissionPolicy.js';

import { buildKiloAcpEnv, buildKiloAcpToolNameResolver } from '../acp/callbacks.js';
import { KILO_ACP_RUNTIME_DEFINITION, projectKiloTerminalEvidence } from '../acp/definition.js';
import { createKiloAcpHistory } from '../acp/fork.js';
import { KILO_ACP_COMMAND } from '../acp/command.js';
import { AGENT_DEFINITION } from '../definition.js';
import { KILO_CLOUD_QUALIFIED_PURPOSE } from '../../connectedAccounts/cloudIdentity.js';
import { kiloProviderModelControls } from '../providerBinding/models.js';
import { openKiloCloudSession } from './cloud.js';
import { readKiloCloudRepository } from './cloudRepository.js';
import { readKiloCloudTaskId } from './cloudCli.js';
import { prepareKiloConnectedAccount } from './connectedAccounts.js';
import { describeOpenedKiloTranscriptSource } from '../externalSessions/source.js';
export { kiloExternalSessionsContribution } from '../externalSessions/contribution.js';

const KILO_CONFIG_CONTENT_ENV = 'KILO_CONFIG_CONTENT';
const DEFAULT_KILO_MODE = 'code';

function projectKiloModePermission(
  mode: string,
  permission: Readonly<Record<string, unknown>>,
  intent: AgentSessionConfigurationSnapshot['permissionIntent']['value'],
) {
  const action = (name: string) => permission[name] ?? permission['*'];
  switch (mode) {
    case DEFAULT_KILO_MODE:
      return permission;
    case 'debug':
      return { ...permission, plan_exit: 'deny', repo_clone: 'deny', repo_overview: 'deny' };
    case 'orchestrator': {
      // Kilo 7.11.3 loads the launch catch-all after Orchestrator's deny. Restore the native
      // ceiling, with the launch decision for each tool Orchestrator permits.
      const tools = ['read', 'grep', 'glob', 'list', 'question', 'skill', 'suggest',
        'task', 'todoread', 'todowrite', 'webfetch', 'websearch', 'board_read', 'board_post'];
      return { '*': 'deny', ...Object.fromEntries(tools.map(name => [name, action(name) ?? 'deny'])) };
    }
    case AGENT_DEFINITION.sessionModeDescriptor.planModeId:
    case 'ask': {
      // Kilo reapplies native read-only shell and Plan file rules after the global policy.
      // A mode-level ask would reopen forbidden shell commands, and Plan ignores edit asks.
      // Default's ordinary shell ask leaves native shell patterns in charge. A restrictive
      // catch-all can also have a scoped shell ask, which must keep its launch denial here.
      const nativeShell = normalizeAcpPermissionIntent(intent) === 'default'
        && permission['*'] === 'ask' && action('bash') === 'ask';
      const reads = ['read', 'grep', 'glob', 'list', 'question'];
      return {
        ...(permission['*'] === 'deny' ? Object.fromEntries(reads.map(name => [name, action(name)])) : {}),
        ...(action('bash') !== 'allow' && !nativeShell ? { bash: 'deny' } : {}),
        ...(mode === AGENT_DEFINITION.sessionModeDescriptor.planModeId && action('edit') !== 'allow' ? { edit: 'deny' } : {}),
      };
    }
    default:
      return undefined;
  }
}

/** Kilo reads Agent rules after the shared ones. Repeat launch permissions without widening native mode restrictions. */
function composeKiloConfigContent(
  generated: string | undefined,
  permissions: string | undefined,
  configuration: Pick<AgentSessionConfigurationSnapshot, 'mode' | 'permissionIntent'>,
) {
  const mode = configuration.mode.value ?? DEFAULT_KILO_MODE;
  const config: Readonly<{ experimental?: Readonly<{ primary_tools?: readonly string[] }> }> =
    generated ? JSON.parse(generated) : {};
  const permission: Readonly<Record<string, unknown>> | undefined = permissions ? JSON.parse(permissions) : undefined;
  // Kilo 7.11.3 drops ACP permission requests from native children. Keep named tools that
  // need an answer on the primary Agent, where Kilo can ask. Preserve the catch-all's exceptions.
  const primaryTools = Object.entries(permission ?? {})
    .filter(([name, action]) => name !== '*' && action === 'ask')
    .map(([name]) => name);
  const modePermission = permission && projectKiloModePermission(mode, permission, configuration.permissionIntent.value);
  const content = JSON.stringify({
    ...OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG,
    ...config,
    ...(primaryTools.length ? {
      experimental: {
        ...OPEN_CODE_STYLE_CONTINUE_AFTER_REJECT_CONFIG.experimental,
        ...config.experimental,
        primary_tools: [...new Set([...(config.experimental?.primary_tools ?? []), ...primaryTools])],
      },
    } : {}),
    ...(permission ? {
      agent: {
        [DEFAULT_KILO_MODE]: { permission },
        ...(mode !== DEFAULT_KILO_MODE && modePermission ? { [mode]: { permission: modePermission } } : {}),
      },
    } : {}),
  });
  return { content, hasModePermission: modePermission !== undefined };
}

async function createKiloAcpOptions(
  request: Pick<AgentSessionOpenRequest, 'launchEnvironment' | 'mcpServers' | 'mcpToolPolicy' | 'providerBinding' | 'connectedAccounts'> & Readonly<{
    configuration?: AgentSessionConfigurationSnapshot;
  }>,
  services: AgentRuntimeContext['services'],
): Promise<Readonly<{
  options: AgentAcpRuntimeOptions;
  launchEnvironment: AgentSessionOpenRequest['launchEnvironment'];
  hasModePermission: boolean;
}>> {
  if (!request.configuration) throw new Error('Kilo requires the host-projected Agent session configuration');
  const account = await prepareKiloConnectedAccount({ ...request, modelId: request.configuration.model.value });
  const models = account.models ?? kiloProviderModelControls(request);
  const launchEnvironment = account.launchEnvironment ?? request.launchEnvironment;
  const policyEnv = buildKiloAcpEnv({
    launchEnvironment: request.launchEnvironment,
    permissionIntent: request.configuration.permissionIntent.value,
    mcpToolPolicy: request.mcpToolPolicy,
    mcpServers: request.mcpServers,
    toolPolicy: request.configuration,
  });
  const launchContent = launchEnvironment?.values[KILO_CONFIG_CONTENT_ENV];
  // A person's own content stays as it is.
  const isOwnContent = launchContent !== undefined && !account.launchEnvironment && !request.providerBinding;
  const composed = isOwnContent ? undefined : composeKiloConfigContent(
    launchContent ?? account.env[KILO_CONFIG_CONTENT_ENV],
    policyEnv[KILO_PERMISSION_ENV],
    request.configuration,
  );
  const config: Readonly<Record<string, string>> = composed ? { [KILO_CONFIG_CONTENT_ENV]: composed.content } : {};
  // The launch environment wins over the transport's, so what it already names is replaced there.
  const replaced = Object.fromEntries(Object.entries({ ...policyEnv, ...config })
    .filter(([name]) => [KILO_PERMISSION_ENV, KILO_CONFIG_CONTENT_ENV].includes(name) && launchEnvironment?.values[name] !== undefined));
  return { hasModePermission: composed?.hasModePermission ?? false,
    launchEnvironment: launchEnvironment && { ...launchEnvironment, values: { ...launchEnvironment.values, ...replaced } }, options: {
    ...(launchContent === undefined ? { hostPolicyEnvKeys: [KILO_CONFIG_CONTENT_ENV] } : {}),
    transport: {
      kind: 'stdio',
      executable: { kind: 'systemTool', id: KILO_ACP_COMMAND.toolId },
      args: [...KILO_ACP_COMMAND.args],
      env: { ...policyEnv, ...account.env, ...(launchContent === undefined ? config : {}) },
    },
    prepareExternalTranscriptSource: ({ environment }) => {
      const source = describeOpenedKiloTranscriptSource(environment);
      return () => source;
    },
    definition: { ...KILO_ACP_RUNTIME_DEFINITION, history: createKiloAcpHistory(services), toolNameResolver: buildKiloAcpToolNameResolver(request),
      ...(models ? { models } : {}),
      sessionUpdates: { ...KILO_ACP_RUNTIME_DEFINITION.sessionUpdates,
        projectTerminalEvidence: evidence => projectKiloTerminalEvidence(evidence, account.connectedServiceId) } },
  } };
}

function verifiesKiloLaunchPermission(
  request: Pick<AgentSessionOpenRequest, 'configuration' | 'mcpServers' | 'mcpToolPolicy'>,
  prepared: Awaited<ReturnType<typeof createKiloAcpOptions>>,
  requestedIntent: AgentSessionConfigurationSnapshot['permissionIntent']['value'],
): boolean {
  const environment = prepared.launchEnvironment;
  const isPermissionKey = (key: string) => key.toUpperCase() === KILO_PERMISSION_ENV;
  const isConfigKey = (key: string) => key.toUpperCase() === KILO_CONFIG_CONTENT_ENV;
  if (!prepared.hasModePermission
    || Object.keys(environment?.values ?? {}).some(key => isPermissionKey(key) || (isConfigKey(key) && key !== KILO_CONFIG_CONTENT_ENV))
    || (environment?.unset ?? []).some(key => isPermissionKey(key) || isConfigKey(key))) return false;

  const transport = prepared.options.transport;
  const launchPolicy = transport.kind === 'stdio' ? transport.env?.[KILO_PERMISSION_ENV] : undefined;
  const expectedPolicy = buildKiloAcpEnv({
    permissionIntent: requestedIntent,
    mcpToolPolicy: request.mcpToolPolicy,
    mcpServers: request.mcpServers,
    toolPolicy: request.configuration,
  })[KILO_PERMISSION_ENV];
  return typeof launchPolicy === 'string' && launchPolicy === expectedPolicy
    && normalizeAcpPermissionIntent(requestedIntent)
      === normalizeAcpPermissionIntent(request.configuration?.permissionIntent.value ?? 'default');
}

function refuseUnverifiedKiloIntent(
  launchIntent: AgentSessionConfigurationSnapshot['permissionIntent'],
  updateConfiguration: NonNullable<AgentSessionRuntime['updateConfiguration']>,
): NonNullable<AgentSessionRuntime['updateConfiguration']> {
  return async (update, options) => {
    // A repeated intent can acknowledge only the policy this native process actually received.
    if (update.permissionIntent.updatedAtMs > launchIntent.updatedAtMs && update.permissionIntent.value === launchIntent.value) {
      return { status: 'unsupported', diagnostic: { code: 'kilo_launch_permission_intent_unverified',
        severity: 'error', message: 'Kilo cannot verify that its native process opened with this permission policy.' } };
    }
    return await updateConfiguration(update, options);
  };
}

export const createKiloAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: {
    cloudCliCredentialPurpose: KILO_CLOUD_QUALIFIED_PURPOSE,
    resolveCloudSourceDescriptor(selection) {
      if (selection.kind === 'environment') {
        const environment = selection.selection;
        const repository = isRecord(environment) && Object.keys(environment).length === 1
          ? readKiloCloudRepository(environment.repository) : null;
        return repository ? { v: 1, agentId: AGENT_DEFINITION.id, agent: { source: 'cloud', repository } } : null;
      }
      const providerSessionId = readKiloCloudTaskId(selection.providerSessionId);
      return providerSessionId ? { v: 1, agentId: AGENT_DEFINITION.id, agent: { source: 'cloud', providerSessionId } } : null;
    },
    open: createAcpConversationOpener(async (request, context) => {
      const prepared = await createKiloAcpOptions(request, context.services);
      const launchIntent = request.configuration?.permissionIntent;
      return {
        options: prepared.options,
        request: { launchEnvironment: prepared.launchEnvironment },
        // Kilo reads its permission policy once, at launch. A Session asks for another one by
        // configuration, a Run with each message; both are answered from what this process received.
        overrides: conversation => ({
          ...('updateConfiguration' in conversation && conversation.updateConfiguration
            && launchIntent && !verifiesKiloLaunchPermission(request, prepared, launchIntent.value)
            ? { updateConfiguration: refuseUnverifiedKiloIntent(launchIntent, conversation.updateConfiguration.bind(conversation)) } : {}),
          async send(input: AgentSessionSendRequest, options?: AgentExecutionRunConversationSendOptionsV1) {
            if (options?.permissionIntent === undefined) return await conversation.send(input, options);
            const { permissionIntent, ...verifiedOptions } = options;
            if (!verifiesKiloLaunchPermission(request, prepared, permissionIntent)) {
              return { status: 'unsupported' as const, retryable: false, diagnostic: { code: 'execution_run_permission_intent_unsupported',
                severity: 'error' as const, message: 'Kilo cannot change or prove this input permission policy without reopening its native process.' } };
            }
            return await conversation.send(input, verifiedOptions);
          },
        }),
      };
    }, { openCloudSession: openKiloCloudSession }),
  },
})) satisfies AgentRuntimeFactory;
