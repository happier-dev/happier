import type { AgentUiBehaviorDeclarationV1 } from '@happier-dev/plugin-sdk/manifest';
import { KILO_CLOUD_QUALIFIED_PURPOSE } from '../connectedAccounts/cloudIdentity.js';

const key = (part: string) => 'newSession.kiloCloud.' + part;

export const KILO_CLOUD_UI = {
  cloudResumeById: true,
  destination: { labelKey: key('inCloud'), titleKey: key('title'), mark: 'agent' },
  environment: {
    requiredKey: key('repositoryRequired'),
    fields: [
      { key: 'repo', labelKey: key('repository'), kind: 'text', placeholder: 'owner/repository', testId: 'new-session-kilo-cloud-repository' },
      { key: 'branch', labelKey: key('branch'), kind: 'text', testId: 'new-session-kilo-cloud-branch' },
    ],
    selection: { kind: 'object', key: 'repository' },
  },
  readiness: {
    kind: 'native', testId: 'new-session-kilo-cloud-readiness', readyKey: key('ready'),
    installKey: key('installRequired'), updateKey: key('updateRequired'), signInKey: key('signInRequired'),
    credential: {
      purpose: KILO_CLOUD_QUALIFIED_PURPOSE,
      checkingKey: 'newSession.cloudWhere.checking',
      unavailableKey: 'newSession.cloudWhere.readinessUnknown',
      missingKey: key('selectedKeyUnavailable'), readyKey: key('selectedKeyReady'),
      recovery: 'connectedAccounts',
    },
  },
  payer: {
    labelKey: key('executionConsequence'),
    scopes: { personal: key('personal'), organization: key('organization'), unavailable: key('payerUnavailable') },
  },
} satisfies NonNullable<AgentUiBehaviorDeclarationV1['cloud']>;
