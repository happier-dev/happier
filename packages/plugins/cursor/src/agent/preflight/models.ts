import type { AgentPreflightSessionControlsContributionV1, AgentPreflightSessionControlsCommandV1, AgentPreflightSessionControlsProbeInputV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCursorAcpArgs, CURSOR_ACP_RUNTIME_DEFINITION } from '../acp/connection.js';
import { CURSOR_API_KEY_ENV } from '../auth/status.js';
import { CURSOR_CLOUD_SESSION_PURPOSE } from '../cloudIdentity.js';
import { selectCursorAcpAuthentication } from '../connectedAccount.js';
import { createCursorCloudHttp } from '../runtime/cloudHttp.js';
import { readCursorCloudModels } from '../runtime/cloudModels.js';
import { resolveCursorRuntimeSettingsFromValues } from '../settings.js';

const selectedTools = Object.freeze({
  commandToolIds: Object.freeze(['cursor-agent', 'cursor-agent-no-fallback']),
  resolveCommandToolId: ({ pluginSettings }: Pick<AgentPreflightSessionControlsProbeInputV1, 'pluginSettings'>) =>
    resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon).agentFallbackEnabled ? 'cursor-agent' : 'cursor-agent-no-fallback',
});
const prepareCatalogs: NonNullable<AgentPreflightSessionControlsCommandV1['prepareCommand']> = ({ pluginSettings }) => {
  const settings = resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon);
  return { args: buildCursorAcpArgs(null, settings.apiEndpoint), ...(settings.binaryPath ? { preferredPath: settings.binaryPath } : {}) };
};
export const CURSOR_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  resolveProbeVariant: selectedTools.resolveCommandToolId,
  cloudModels: Object.freeze({
    purpose: CURSOR_CLOUD_SESSION_PURPOSE,
    async read({ http, signal }: Parameters<Extract<AgentPreflightSessionControlsContributionV1['cloudModels'], { purpose: unknown }>['read']>[0]) {
      return Array.from((await readCursorCloudModels(createCursorCloudHttp(http), signal)).values(), model => model.descriptor);
    },
  }),
  catalogs: Object.freeze({
    kind: 'acp' as const,
    parameterizedModelPicker: CURSOR_ACP_RUNTIME_DEFINITION.parameterizedModelPicker,
    ...selectedTools,
    command: Object.freeze({ toolId: 'cursor-agent', args: Object.freeze(['acp']), prepareCommand: prepareCatalogs }),
    selectAuthentication: ({ probe }) => selectCursorAcpAuthentication(probe.nonblankEnvironment?.[CURSOR_API_KEY_ENV] === true),
  }),
} satisfies AgentPreflightSessionControlsContributionV1);
