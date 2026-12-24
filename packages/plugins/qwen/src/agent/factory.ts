import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk';
import { join } from 'node:path';
import type { AgentAcpRuntimeOptions, AgentRuntimeContext, AgentRuntimeFactory, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { QWEN_ACP_RUNTIME_DEFINITION } from './acp/definition.js';
import { QWEN_ACP_COMMAND } from './acp/preflight.js';
import { prepareQwenConnectedAccount } from './connectedAccount.js';
import { QWEN_PROVIDER_SETTINGS_ENV_KEY, QWEN_PROVIDER_SETTINGS_PATH, projectQwenProviderRefusal, qwenProviderLaunchArgs, qwenProviderModelControls } from './providerBinding.js';
export { qwenExternalSessionsContribution } from './externalSessions/contribution.js';

async function prepare(
  request: Pick<AgentSessionOpenRequest, 'configuration' | 'launchEnvironment' | 'providerBinding'>,
  context: AgentRuntimeContext,
) {
  const account = await prepareQwenConnectedAccount({ modelId: request.configuration?.model.value,
    environment: request.launchEnvironment?.values,
    ...(request.providerBinding ? { providerBinding: request.providerBinding } : {}) }, context);
  const providerBinding = request.providerBinding;
  let launchEnvironment = request.launchEnvironment;
  const definition: NonNullable<AgentAcpRuntimeOptions['definition']> = QWEN_ACP_RUNTIME_DEFINITION;
  if (providerBinding) {
    if (providerBinding.materialization.kind !== 'configFile') throw new PluginError({ code: 'qwen_provider_materialization_invalid', message: 'Qwen requires its Provider settings file.' });
    const key = QWEN_PROVIDER_SETTINGS_ENV_KEY;
    // Replace the binding's ambient-settings removal with its own private file.
    // ACP launch unsets still govern every other inherited key.
    launchEnvironment = {
      values: { ...request.launchEnvironment?.values, [key]: join(providerBinding.materialization.rootPath, QWEN_PROVIDER_SETTINGS_PATH) },
      unset: request.launchEnvironment?.unset.filter(name => name.toUpperCase() !== key) ?? [],
    };
  }
  if (account) {
    // The host removes inherited values under these names, so the chosen account's own stand among the start's values.
    launchEnvironment = { values: { ...request.launchEnvironment?.values, ...account.env },
      unset: (request.launchEnvironment?.unset ?? []).filter(name => !Object.hasOwn(account.env, name.toUpperCase())) };
  }
  const providerArgs = providerBinding ? qwenProviderLaunchArgs(providerBinding) : [];
  const nativeSandbox = request.configuration?.nativeSandbox;
  const options: AgentAcpRuntimeOptions = { transport: { kind: 'stdio',
    executable: { kind: 'systemTool', id: QWEN_ACP_COMMAND.toolId }, args: [...QWEN_ACP_COMMAND.args, ...providerArgs, ...(account?.args ?? [])],
    ...(nativeSandbox !== undefined ? { env: { QWEN_SANDBOX: nativeSandbox === 'on' ? 'true' : 'false' } } : {}) },
  definition: { ...definition, ...(account?.models ? { models: account.models } : {}), ...(providerBinding ? {
    models: qwenProviderModelControls(providerBinding),
    sessionUpdates: { ...definition.sessionUpdates, project: definition.sessionUpdates?.project ?? (() => null),
      projectTerminalEvidence: evidence => projectQwenProviderRefusal(evidence) ?? definition.sessionUpdates?.projectTerminalEvidence?.(evidence) ?? null },
  } : {}) } };
  return { request: { launchEnvironment }, options, dispose: () => account?.dispose() };
}

export const createQwenAgentRuntime = ((_context: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: { open: createAcpConversationOpener(prepare) },
})) satisfies AgentRuntimeFactory;
