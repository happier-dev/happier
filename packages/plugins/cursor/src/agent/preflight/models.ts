import type { AgentPreflightSessionControlsContributionV1, AgentPreflightSessionControlsCommandV1, AgentPreflightSessionControlsProbeInputV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import { buildCursorAcpArgs, CURSOR_ACP_RUNTIME_DEFINITION } from '../acp/connection.js';
import { cursorWorkspaceTrustRequiredError, projectCursorWorkspaceTrustEvidence } from '../acp/workspaceTrust.js';
import { CURSOR_API_KEY_ENV } from '../auth/status.js';
import { CURSOR_CLOUD_SESSION_PURPOSE } from '../cloudIdentity.js';
import { selectCursorAcpAuthentication } from '../connectedAccount.js';
import { createCursorCloudHttp } from '../runtime/cloudHttp.js';
import { readCursorCloudModels } from '../runtime/cloudModels.js';
import { resolveCursorRuntimeSettingsFromValues, selectCursorCliToolId } from '../settings.js';

const selectedTools = Object.freeze({
  commandToolIds: Object.freeze(['cursor-agent', 'cursor-agent-no-fallback']),
  resolveCommandToolId: ({ pluginSettings }: Pick<AgentPreflightSessionControlsProbeInputV1, 'pluginSettings'>) =>
    selectCursorCliToolId(resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon)),
});
const prepareCatalogs: NonNullable<AgentPreflightSessionControlsCommandV1['prepareCommand']> = ({ pluginSettings }) => {
  return { args: buildCursorAcpArgs(null, resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon).apiEndpoint) };
};
export const CURSOR_PREFLIGHT_SESSION_CONTROLS = Object.freeze({
  // Another program can offer other models, so its answers are kept apart.
  resolveProbeVariant: ({ pluginSettings }) => {
    const settings = resolveCursorRuntimeSettingsFromValues(pluginSettings?.daemon);
    return settings.binaryPath || selectCursorCliToolId(settings);
  },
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
    projectSessionOpenError: evidence => projectCursorWorkspaceTrustEvidence({ kind: 'request_error', ...evidence })
      ? cursorWorkspaceTrustRequiredError() : null,
  }),
} satisfies AgentPreflightSessionControlsContributionV1);
