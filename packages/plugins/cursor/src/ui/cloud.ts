import type { AgentUiBehaviorDeclarationV1 } from '@happier-dev/plugin-sdk/manifest';
import { CURSOR_CLOUD_ACCOUNT_SERVICE, CURSOR_CLOUD_AGENT_ID_PATTERN, CURSOR_CLOUD_AGENTS_URL, CURSOR_CLOUD_ENVIRONMENT_ACTION, CURSOR_CLOUD_SESSION_PURPOSE } from '../agent/cloudIdentity.js';

const key = (part: string) => 'newSession.cursorCloud.' + part;

export const CURSOR_CLOUD_UI = {
  cloudResumeById: true,
  destination: { labelKey: key('placement'), titleKey: key('title'), mark: 'agent' },
  environment: {
    requiredKey: key('environmentRequired'),
    fields: [{ key: 'id', labelKey: key('environment'), kind: 'text', testId: 'new-session-cursor-cloud-environment-id' }],
    selection: { kind: 'savedId' },
    options: {
      actionId: `${CURSOR_CLOUD_ENVIRONMENT_ACTION.pluginId}/actions/${CURSOR_CLOUD_ENVIRONMENT_ACTION.localId}`,
      fieldPath: CURSOR_CLOUD_ENVIRONMENT_ACTION.fieldPath,
      credentialService: CURSOR_CLOUD_ACCOUNT_SERVICE,
      repositoryFilter: true,
    },
  },
  readiness: {
    kind: 'credential', testId: 'new-session-cursor-cloud-readiness', purpose: CURSOR_CLOUD_SESSION_PURPOSE,
    checkingKey: key('checking'), unavailableKey: key('unknown'), missingKey: key('needsKey'),
  },
  payer: { labelKey: key('consequence') },
  textOnlyKey: key('textOnly'),
  // Cursor Cloud Agents API prompt.images limits.
  // https://cursor.com/docs/cloud-agent/api/endpoints
  inputPictures: { maxCount: 5, maxFileBytes: 15_000_000 },
  vendorLink: {
    labelKey: key('open'), url: CURSOR_CLOUD_AGENTS_URL, appendSessionId: true,
    idPattern: { source: CURSOR_CLOUD_AGENT_ID_PATTERN.source, ignoreCase: true },
    copyIdKey: key('copyAgentId'), waitingKey: key('waiting'), pausedKey: key('paused'),
  },
} satisfies NonNullable<AgentUiBehaviorDeclarationV1['cloud']>;
