/**
 * The GitLab PRs & Issues settings surface artifact entry.
 *
 * The page itself is `@happier-dev/triage-sources`. Every source's page
 * reads the same three published contracts — this source's own `listInstances`,
 * the target's caller-scoped configured-instance read, and the target's single
 * administration Action — and reaches the same conclusions from the same bytes,
 * so it is written once. What GitLab contributes is the three facts no shared page
 * can derive: which plugin is asking, which of its Actions enumerates what it
 * can reach, and what to call this source in a sentence.
 *
 * This file is that contribution AND the module the manifest's
 * `gitlab-triage-sources-native` artifact is built from, so the exported name
 * stays `renderSurface`.
 */

import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/plugin-sdk/scm/hosting';
import { createTriageSourceSettingsSurface } from '@happier-dev/triage-sources/ui';
import { GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../hostingIdentity.js';
import { decodeGitlabConfiguration, encodeGitlabConfiguration } from '../../triage/configuration.js';

import {
  GITLAB_PLUGIN_ID,
  GITLAB_CONNECTED_ACCOUNT_ID,
  GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  GITLAB_TRIAGE_ACTION_IDS,
  GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID,
  GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1,
} from '../../triage/contribution.js';

const gitlabAccountService = { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_CONNECTED_ACCOUNT_ID };
const gitlabHostingSignIn = resolveScmHostingConnectedAccountPurposeV1(
  { pluginId: GITLAB_PLUGIN_ID, localId: GITLAB_SCM_HOSTING_PROVIDER_LOCAL_ID },
  gitlabAccountService,
);

export const renderSurface = createTriageSourceSettingsSurface({
  pluginId: GITLAB_PLUGIN_ID,
  sourceLocalId: GITLAB_TRIAGE_CONTRIBUTION_LOCAL_ID,
  listInstancesLocalActionId: GITLAB_TRIAGE_ACTION_IDS.listInstances,
  connectedAccountServiceLocalId: GITLAB_CONNECTED_ACCOUNT_ID,
  connectedAccountPurpose: GITLAB_CONNECTED_ACCOUNT_PURPOSE,
  repositoryHostingSignIn: gitlabHostingSignIn.purpose,
  sourceDisplayName: GITLAB_TRIAGE_SOURCE_DESCRIPTOR_V1.displayName,
  accountsDescription: { key: 'plugins.gitlab.settings.involvement', fallback: 'PRs & Issues lists what you’re involved in: assigned to you, waiting for your review or written by you.' },
  scopeSelection: {
    unitLabel: 'Projects', unitLabelKey: 'plugins.gitlab.kind.projects',
    listScopeUnitsLocalActionId: GITLAB_TRIAGE_ACTION_IDS.listScopeUnits,
    readSelection: (draft) => decodeGitlabConfiguration(draft.configuration)?.selection ?? null,
    writeSelection: (draft, selection, units) => {
      const configuration = encodeGitlabConfiguration({ v: 1, selection, units });
      return configuration === null ? null : { ...draft, configuration };
    },
  },
});
