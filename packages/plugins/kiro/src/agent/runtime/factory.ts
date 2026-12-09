import { createAcpAgentRuntime, type AgentAcpRuntimeOptions, type AgentRuntimeContext, type AgentRuntimeFactory } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginError } from '@happier-dev/plugin-sdk/errors';

import { isKiroAcpCredentialCurrent, KIRO_CREDENTIAL_FIELDS, readKiroAcpCredential } from '../../connectedAccounts/nativeCredentials.js';
import { KIRO_ACCOUNT_PURPOSE } from '../../connectedAccounts/runtime.js';
import { KIRO_ACP_COMMAND } from '../acp/preflight.js';
import { KIRO_ACP_RUNTIME_DEFINITION } from '../acp/runtimeDefinition.js';

export { kiroExternalSessionsContribution } from '../externalSessions/contribution.js';

const options = {
  transport: {
    kind: 'stdio',
    executable: { kind: 'systemTool', id: KIRO_ACP_COMMAND.toolId },
    args: KIRO_ACP_COMMAND.args,
  },
  definition: KIRO_ACP_RUNTIME_DEFINITION,
} satisfies AgentAcpRuntimeOptions;

const selectedTransport = {
  ...options.transport,
  args: [...KIRO_ACP_COMMAND.args, '--agent-engine=v3', '--auth-method=client'],
} satisfies AgentAcpRuntimeOptions['transport'];

function requireKiroAccountReimport(): never {
  throw new PluginError({ code: 'kiro_account_reimport_required', message: 'Import the selected Kiro CLI sign-in again.' });
}

async function resolveRuntimeOptions(context: AgentRuntimeContext): Promise<AgentAcpRuntimeOptions> {
  const accounts = context.services.connectedAccounts;
  const binding = await accounts.getBinding(KIRO_ACCOUNT_PURPOSE, { signal: context.signal });
  if (!binding) return options;
  const { account } = binding;

  async function materialize(signal: AbortSignal) {
    const material = await accounts.materialize(KIRO_ACCOUNT_PURPOSE, { kind: 'environment', keys: [...KIRO_CREDENTIAL_FIELDS] },
      { expectedAccount: account, signal });
    const credential = readKiroAcpCredential(material.kind === 'environment' ? material.env : null, Date.now());
    if (!credential) requireKiroAccountReimport();
    return credential;
  }

  // First acquisition preserves the host's typed launch failure before starting Kiro.
  let initialCredential: Awaited<ReturnType<typeof materialize>> | null = await materialize(context.signal);
  return {
    ...options,
    transport: selectedTransport,
    extensions: { requestResultsContainSecrets: true, requests: { async '_kiro/auth/getAccessToken'(_params, { signal }) {
      signal.throwIfAborted();
      const credential = initialCredential;
      initialCredential = null;
      if (!credential) return materialize(signal);
      if (!isKiroAcpCredentialCurrent(credential.expiresAt, Date.now())) requireKiroAccountReimport();
      return credential;
    } } },
  };
}

export const createKiroAgentRuntime: AgentRuntimeFactory = () =>
  createAcpAgentRuntime(resolveRuntimeOptions, { executionRunContextV1: true });
