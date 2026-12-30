import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { projectCopilotPreflightModels } from './modelControls.js';
import { prepareCopilotConnectedAccount } from '../runtime/connectedAccount.js';
import { COPILOT_ACP_COMMAND, COPILOT_HEADLESS_COMMAND } from './command.js';
import { readCopilotAutoTierModels } from './autoTiers.js';

export { COPILOT_ACP_COMMAND } from './command.js';

export const COPILOT_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  async prepareLaunchEnvironment({ environment, connectedAccounts, signal, modelId }) {
    const prepared = await prepareCopilotConnectedAccount({ launchEnvironment: { values: environment, unset: [] } },
      { services: { connectedAccounts }, signal }, modelId);
    return { environment: prepared.request.launchEnvironment.values, unset: prepared.request.launchEnvironment.unset,
      catalogConfidence: prepared.models?.catalogConfidence, dispose: prepared.dispose };
  },
  catalogs: Object.freeze({ kind: 'acp' as const, command: COPILOT_ACP_COMMAND }),
  jsonRpcCommands: [COPILOT_ACP_COMMAND, COPILOT_HEADLESS_COMMAND],
  async probeModels(context, observePartialModels) {
    const acp = async () => {
      const controls = await context.probeDeclaredAcpSessionControls?.(COPILOT_ACP_COMMAND);
      if (!controls) return null;
      const models = projectCopilotPreflightModels(controls);
      const { observedAt, refreshErrorMessage, failureCause } = controls;
      const refresh = controls.refreshError ? {
        source: models === null ? 'unavailable' : 'dynamic',
        refreshError: true,
        ...(observedAt === undefined ? {} : { observedAt }),
        ...(refreshErrorMessage === undefined ? {} : { refreshErrorMessage }),
        ...(failureCause === undefined ? {} : { failureCause }),
      } : null;
      const project = (availableModels: unknown[] | null) => refresh
        ? { ...refresh, availableModels: availableModels ?? [] }
        : availableModels;
      observePartialModels?.(project(models));
      return { models, project };
    };
    const native = context.withDeclaredJsonRpcClient?.(COPILOT_HEADLESS_COMMAND, async client =>
      readCopilotAutoTierModels(await client.request('models.list', {})),
    ).catch(() => []);
    const [baseline, tiers] = await Promise.all([acp(), native]);
    if (!baseline) return null;
    const { models, project } = baseline;
    return project(models && tiers?.length ? [...models, ...tiers] : models);
  },
} satisfies AgentPreflightSessionControlsContributionV1);
