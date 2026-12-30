import type { AgentUiBehaviorDeclarationV1 } from '@happier-dev/plugin-sdk/manifest';
import { DEVIN_CLOUD_CREDENTIAL_PURPOSE, DEVIN_CLOUD_ORGANIZATION_ID_PATTERN, DEVIN_CLOUD_REPOSITORY_PATTERN } from '../agent/cloud/selection.js';

const key = (part: string) => 'newSession.devinCloud.' + part;

export const DEVIN_CLOUD_UI = {
  destination: { labelKey: key('inCloud'), titleKey: key('title'), mark: 'agent' },
  environment: {
    requiredKey: key('environmentRequired'),
    fields: [
      { key: 'organizationId', labelKey: key('organization'), kind: 'text', defaultFromProviderIdentity: 'organizationId', pattern: DEVIN_CLOUD_ORGANIZATION_ID_PATTERN.source, testId: 'new-session-devin-cloud-organization' },
      { key: 'repo', labelKey: key('repository'), kind: 'text', pattern: DEVIN_CLOUD_REPOSITORY_PATTERN.source, placeholder: 'owner/repository', testId: 'new-session-devin-cloud-repository' },
    ],
    selection: { kind: 'savedId', separator: '/' },
  },
  readiness: {
    kind: 'credential', testId: 'new-session-devin-cloud-readiness', purpose: DEVIN_CLOUD_CREDENTIAL_PURPOSE,
    checkingKey: key('checking'), unavailableKey: key('readinessUnknown'), missingKey: key('connectKey'), readyKey: key('ready'),
  },
  payer: { labelKey: key('consequence'), environmentFieldKey: 'organizationId', environmentLabelKey: key('organizationConsequence') },
  textOnlyKey: key('textOnly'),
  vendorLink: {
    labelKey: key('open'), url: 'https://app.devin.ai/sessions', appendSessionId: true,
    waitingKey: key('waiting'), pausedKey: key('paused'),
  },
} satisfies NonNullable<AgentUiBehaviorDeclarationV1['cloud']>;
