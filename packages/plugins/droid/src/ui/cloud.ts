import type { AgentUiBehaviorDeclarationV1 } from '@happier-dev/plugin-sdk/manifest';
import { FACTORY_CLOUD_APP_URL, FACTORY_CLOUD_QUALIFIED_PURPOSE } from '../connectedAccounts/cloudIdentity.js';

const key = (part: string) => 'newSession.factoryCloud.' + part;

export const DROID_CLOUD_UI = {
  cloudResumeById: true,
  destination: { labelKey: key('title'), titleKey: key('title'), mark: 'agent' },
  environment: {
    requiredKey: key('workspaceRequired'),
    fields: [{ key: 'id', labelKey: key('environmentId'), kind: 'text', testId: 'new-session-factory-cloud-workspace-id' }],
    selection: {
      kind: 'savedId', choiceTestIdPrefix: 'new-session-factory-cloud-target',
      choices: [
        { id: 'environment', labelKey: 'newSession.cloudWhere.environment', fieldLabelKey: key('environmentId') },
        { id: 'computer', labelKey: key('computer'), fieldLabelKey: key('computerId') },
      ],
    },
  },
  readiness: {
    kind: 'credential', purpose: FACTORY_CLOUD_QUALIFIED_PURPOSE, recovery: 'connectedAccounts',
    checkingKey: 'common.loading', unavailableKey: 'common.unavailable', missingKey: key('connect'),
  },
  payer: { labelKey: key('consequence') },
  textOnlyKey: key('textOnly'),
  vendorLink: {
    labelKey: key('open'), url: FACTORY_CLOUD_APP_URL, copyIdKey: 'sessionInfo.copyProviderSessionId',
    waitingKey: key('waiting'), pausedKey: key('paused'),
  },
} satisfies NonNullable<AgentUiBehaviorDeclarationV1['cloud']>;
