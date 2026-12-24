import * as React from 'react';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/plugin-sdk/scm/hosting';
import { usePluginHostApi, usePluginTranslation } from '@happier-dev/plugin-ui';
import type { ForgeCiAccountChoiceV1 } from '@happier-dev/forge-ci/ui';
import { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../adapter.js';
import { GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID } from '../../observations/githubProviderContracts.js';

const REPOSITORY_ACCOUNT_PURPOSE = resolveScmHostingConnectedAccountPurposeV1(
  { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID },
  GITHUB_CONNECTED_ACCOUNT_SERVICE,
).purpose;

/**
 * The one account a person chooses for GitHub repositories, the same choice as Repository access in PRs & Issues.
 * The page reads again whenever the sheet closes: going back to the computer's GitHub CLI login names no account.
 */
export function useGithubAccountChoiceV1(): ForgeCiAccountChoiceV1 {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  return React.useMemo(() => ({
    label: t('plugins.triage.sourceSettings.hostingSignIn', 'Choose account'),
    choose: async () => {
      try {
        await host.openConnectedAccounts({ service: GITHUB_CONNECTED_ACCOUNT_SERVICE, purpose: REPOSITORY_ACCOUNT_PURPOSE });
        return true;
      } catch {
        return false;
      }
    },
  }), [host, t]);
}
