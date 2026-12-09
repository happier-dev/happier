import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { AgentPreflightSessionControlsContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV } from '../install/cliRuntime.js';
import { ANTIGRAVITY_CLI_SYSTEM_TOOL_ID } from '../systemTool.js';
import { resolveAntigravityAuthentication, resolveAntigravityLaunch, selectAntigravityAuthentication } from './factory.js';
import { ANTIGRAVITY_MODEL_CONFIG_ID } from './modelControls.js';

function isJsonRecord(value: JsonValue | undefined): value is Readonly<{ [key: string]: JsonValue }> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readAgentVersion(initializeResult: JsonValue): string | undefined {
  const info = isJsonRecord(initializeResult) ? initializeResult.agentInfo : undefined;
  const version = isJsonRecord(info) ? info.version : undefined;
  return typeof version === 'string' ? version : undefined;
}

/**
 * Sessionless model, mode and command discovery through a temporary native `agy acp` Session.
 * agy reports `thought_level` only for the selected model, so the models preflight selects each
 * family once to record its effort levels; the user's Session model is never touched.
 */
export const ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  catalogs: Object.freeze({
    kind: 'acp' as const,
    command: Object.freeze({ toolId: ANTIGRAVITY_CLI_SYSTEM_TOOL_ID, args: Object.freeze(['acp']) }),
    modelConfigOptionId: ANTIGRAVITY_MODEL_CONFIG_ID,
    modelScopedOptionsDiscovery: 'select_each_model' as const,
    selectAuthentication: ({ initializeResult, probe }) => {
      return selectAntigravityAuthentication({
        agentVersion: readAgentVersion(initializeResult),
        ...resolveAntigravityAuthentication({
          has: key => probe.nonblankEnvironment?.[key] === true,
          matches: probe.matchesEnvironment ?? (key => key === ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV
            && probe.nonblankEnvironment?.[key] === true),
        }),
      });
    },
  }),
  // A selected Connected Account opens the probe in its own materialized profile, as a Session would.
  async prepareLaunchEnvironment({ environment }) {
    const launch = resolveAntigravityLaunch({ launchEnvironment: { values: environment, unset: [] } });
    const transport = launch.options.transport;
    return {
      environment: launch.launchEnvironment.values,
      unset: launch.launchEnvironment.unset,
      commandArgsSuffix: transport.kind === 'stdio' ? (transport.args ?? []).slice(1) : [],
      dispose() {},
    };
  },
} satisfies AgentPreflightSessionControlsContributionV1);
