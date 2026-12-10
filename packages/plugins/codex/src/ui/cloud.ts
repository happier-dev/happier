import type { AgentUiBehaviorDeclarationV1 } from '@happier-dev/plugin-sdk/manifest';
import { CODEX_CLOUD_THREAD_ID_PATTERN, CODEX_CLOUD_URL } from '../protocol/runtimeDescriptorV1.js';

const key = (part: string) => 'newSession.codexCloud.' + part;

export const CODEX_CLOUD_UI = {
  destination: { labelKey: key('inCloud'), titleKey: key('provider'), mark: 'agent' },
  environment: {
    requiredKey: key('provideEnvironmentId'),
    supportsDefault: true,
    fields: [{ key: 'id', labelKey: key('environmentId'), kind: 'text', testId: 'new-session-codex-cloud-environment-id' }],
    selection: { kind: 'savedId' },
    helpKey: key('localFolderUnsupported'),
    helpLink: { labelKey: key('getEnvironmentId'), url: CODEX_CLOUD_URL },
  },
  readiness: {
    kind: 'native', testId: 'new-session-codex-cloud-readiness', readyKey: key('ready'),
    installKey: key('installRequired'), updateKey: key('updateRequired'), signInKey: key('signInRequired'),
  },
  payer: { labelKey: key('consequence'), controllerLabelKey: key('controllerConsequence') },
  textOnlyKey: key('textOnly'),
  vendorLink: {
    labelKey: key('open'), url: CODEX_CLOUD_URL,
    idPattern: { source: CODEX_CLOUD_THREAD_ID_PATTERN.source, ignoreCase: true },
    copyIdKey: key('copyThreadId'), resume: { labelKey: key('copyResumeCommand'), command: 'codex resume --cloud' },
    waitingKey: key('inputRequired'), pausedKey: key('statusPaused'), activePausedKey: key('activePaused'),
  },
} satisfies NonNullable<AgentUiBehaviorDeclarationV1['cloud']>;
