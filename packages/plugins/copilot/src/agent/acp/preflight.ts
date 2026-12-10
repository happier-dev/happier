import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { projectCopilotPreflightModels } from './modelControls.js';
import { prepareCopilotConnectedAccount } from '../runtime/connectedAccount.js';
import { COPILOT_ACP_COMMAND } from './command.js';
import { COPILOT_ACP_PERMISSION_MODE_CONFIG_ID } from './transport.js';

export { COPILOT_ACP_COMMAND } from './command.js';

export const COPILOT_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  async prepareLaunchEnvironment({ environment, connectedAccounts, signal, modelId }) {
    const prepared = await prepareCopilotConnectedAccount({ launchEnvironment: { values: environment, unset: [] } },
      { services: { connectedAccounts }, signal }, modelId);
    return { environment: prepared.request.launchEnvironment.values, unset: prepared.request.launchEnvironment.unset,
      catalogConfidence: prepared.models?.catalogConfidence, dispose: prepared.dispose };
  },
  catalogs: Object.freeze({ kind: 'acp' as const, command: COPILOT_ACP_COMMAND,
    readOnlyPermissionModeConfigOptionId: COPILOT_ACP_PERMISSION_MODE_CONFIG_ID,
  }),
  jsonRpcCommands: [COPILOT_ACP_COMMAND],
  async probeModels(context) {
    const controls = await context.probeDeclaredAcpSessionControls?.(COPILOT_ACP_COMMAND);
    if (!controls) return null;
    const models = projectCopilotPreflightModels(controls);
    if (!controls.refreshError) return models;
    const { observedAt, refreshErrorMessage, failureCause } = controls;
    return {
      availableModels: models ?? [],
      source: models === null ? 'unavailable' : 'dynamic',
      refreshError: true,
      ...(observedAt === undefined ? {} : { observedAt }),
      ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
      ...(failureCause === undefined ? {} : { failureCause }),
    };
  },
} satisfies AgentPreflightSessionControlsContributionV1);
