import type { AgentPreflightSessionControlsContributionV1, AgentPreflightSessionControlsCommandV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCursorAcpArgs } from '../acp/connection.js';
import { CURSOR_API_KEY_ENV } from '../auth/status.js';
import { CURSOR_CLOUD_SESSION_PURPOSE } from '../cloudIdentity.js';
import { parseCursorCliModelsOutput } from '../cli/models.js';
import { selectCursorAcpAuthentication } from '../connectedAccount.js';
import { createCursorCloudHttp } from '../runtime/cloudHttp.js';
import { readCursorCloudModels } from '../runtime/cloudModels.js';
import { buildCursorEndpointArgs, resolveCursorRuntimeSettingsFromValues } from '../settings.js';

export type CursorPreflightModel = Readonly<{
  id: string;
  name: string;
}>;

const CURSOR_CLI_MODELS_COMMAND_ARGS = ['models'] as const;
export function buildCursorPreflightModelsFromModelsOutput(output: string): readonly CursorPreflightModel[] | null {
  const models = parseCursorCliModelsOutput(output).map((model) => ({
    id: model.id,
    name: model.name,
  }));
  return models.length > 0 ? models : null;
}

const selectedTools = Object.freeze({
  commandToolIds: Object.freeze(['cursor-agent', 'cursor-agent-no-fallback']),
  resolveCommandToolId: ({ pluginSettings }: Parameters<NonNullable<NonNullable<AgentPreflightSessionControlsContributionV1['models']>['resolveCommandToolId']>>[0]) =>
    resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon).agentFallbackEnabled ? 'cursor-agent' : 'cursor-agent-no-fallback',
});
const prepareModels: NonNullable<AgentPreflightSessionControlsCommandV1['prepareCommand']> = ({ pluginSettings }) => {
  const settings = resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon);
  return { args: [...buildCursorEndpointArgs(settings.apiEndpoint), ...CURSOR_CLI_MODELS_COMMAND_ARGS], ...(settings.binaryPath ? { preferredPath: settings.binaryPath } : {}) };
};
const prepareCatalogs: NonNullable<AgentPreflightSessionControlsCommandV1['prepareCommand']> = ({ pluginSettings }) => {
  const settings = resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon);
  return { args: buildCursorAcpArgs(null, settings.apiEndpoint), ...(settings.binaryPath ? { preferredPath: settings.binaryPath } : {}) };
};
export const CURSOR_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  cloudModels: Object.freeze({
    purpose: CURSOR_CLOUD_SESSION_PURPOSE,
    async read({ http, signal }: Parameters<Extract<AgentPreflightSessionControlsContributionV1['cloudModels'], { purpose: unknown }>['read']>[0]) {
      return [...(await readCursorCloudModels(createCursorCloudHttp(http), signal)).values()];
    },
  }),
  catalogs: Object.freeze({
    kind: 'acp' as const,
    ...selectedTools,
    command: Object.freeze({ toolId: 'cursor-agent', args: Object.freeze(['acp']), prepareCommand: prepareCatalogs }),
    selectAuthentication: ({ probe }) => selectCursorAcpAuthentication(probe.nonblankEnvironment?.[CURSOR_API_KEY_ENV] === true),
  }),
  models: Object.freeze({
    ...selectedTools,
    command: Object.freeze({
      toolId: 'cursor-agent',
      args: CURSOR_CLI_MODELS_COMMAND_ARGS,
      ci: 'omit',
      prepareCommand: prepareModels,
    }),
    parseOutput: ({ stdout, stderr }) =>
      buildCursorPreflightModelsFromModelsOutput(stdout)
      ?? buildCursorPreflightModelsFromModelsOutput(stderr),
  }),
} satisfies AgentPreflightSessionControlsContributionV1);
