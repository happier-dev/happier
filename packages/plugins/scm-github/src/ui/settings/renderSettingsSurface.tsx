import * as React from 'react';
import { Form, Stack, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import { resolveScmHostingConnectedAccountPurposeV1 } from '@happier-dev/plugin-sdk/scm/hosting';
import { GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID } from '@happier-dev/plugin-sdk/protocol';
import { projectTriageDisplayTextV1 } from '@happier-dev/triage-protocol/v1';
import { createTriageSourceSettingsSurface, type TriageSourceSettingsDraftFieldsPropsV1 } from '@happier-dev/triage-sources/ui';
import { GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID } from '../../adapter.js';
import { GITHUB_CONNECTED_ACCOUNT_ID, GITHUB_CONNECTED_ACCOUNT_PURPOSE, GITHUB_CONNECTED_ACCOUNT_SERVICE, GITHUB_PLUGIN_ID } from '../../observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_ACTION_IDS_V1, GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../triage/contribution.js';
import {
  buildGithubTriageAccountDraft,
  decodeGithubTriageConfiguration,
  encodeGithubTriageConfiguration,
  GITHUB_TRIAGE_INSTANCE_KEY_STABILITY_V1,
  readGithubTriageAlertFamilies,
  writeGithubTriageAlertFamiliesDraft,
} from '../../triage/configuration.js';

/**
 * Security alerts are opt-in beside the repository scope (plan 07, lab `forge-ci/b5` Source settings): one switch
 * per family inside the shared editor, saved by its one Save. Nothing is read from GitHub until a family is on.
 */
function GithubAlertFamilyFields({ draft, busy, onChange }: TriageSourceSettingsDraftFieldsPropsV1): React.ReactElement | null {
  const text = usePluginTranslation();
  const decoded = decodeGithubTriageConfiguration(draft.configuration.token);
  if (!decoded.ok) return null;
  const families = readGithubTriageAlertFamilies(decoded.configuration);
  const change = (next: typeof families) => {
    const written = writeGithubTriageAlertFamiliesDraft(draft, next);
    if (written !== null) onChange(written);
  };
  return (
    <Stack gap="small">
      <Stack gap="xsmall">
        <Text variant="heading" value={text('plugins.github.settings.alerts.title', 'Security alerts')} />
        <Text variant="meta" tone="secondary" value={text('plugins.github.settings.alerts.description',
          'Also show Dependabot and code scanning alerts for these repositories in PRs & Issues. Both are off until you turn them on.')} />
      </Stack>
      <Form.Toggle label={text('plugins.github.settings.alerts.dependabot', 'Dependabot alerts')} value={families.dependabot}
        disabled={busy} onChange={(value) => change({ ...families, dependabot: value })} />
      <Form.Toggle label={text('plugins.github.settings.alerts.codeScanning', 'Code scanning alerts')} value={families.codeScanning}
        disabled={busy} onChange={(value) => change({ ...families, codeScanning: value })} />
      {decoded.configuration.selection.kind === 'all' && (families.dependabot || families.codeScanning) ? (
        <Text variant="micro" tone="secondary" value={text('plugins.github.settings.alerts.allCost',
          'With all repositories chosen, alerts are read for every repository you can reach. Selected repositories keep this quick.')} />
      ) : null}
    </Stack>
  );
}

/** The shared page owns the control and lifecycle; GitHub owns only its private token. */
export const renderSurface = createTriageSourceSettingsSurface({
  pluginId: GITHUB_PLUGIN_ID,
  sourceLocalId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1,
  listInstancesLocalActionId: GITHUB_TRIAGE_ACTION_IDS_V1.listInstances,
  connectedAccountServiceLocalId: GITHUB_CONNECTED_ACCOUNT_ID,
  connectedAccountPurpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE,
  repositoryHostingSignIn: resolveScmHostingConnectedAccountPurposeV1(
    { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_SCM_HOSTING_PROVIDER_LOCAL_ID },
    GITHUB_CONNECTED_ACCOUNT_SERVICE,
  ).purpose,
  sourceDisplayName: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1.displayName,
  accountsDescription: { key: 'plugins.github.settings.involvement', fallback: 'PRs & Issues lists what you’re involved in: assigned to you, waiting for your review, mentioning you or written by you.' },
  createSavedAccountDraft: (account) => {
    // Installation credentials belong to the Channel owner. PRs & Issues uses a person's GitHub identity.
    if (account.authenticationModeId === GITHUB_CHANNEL_APP_CONNECTED_ACCOUNT_MODE_ID) return null;
    const displayLabel = projectTriageDisplayTextV1(account.displayName ?? account.ref.accountId).value;
    return buildGithubTriageAccountDraft({ purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: account.ref },
      { v: 1, displayLabel });
  },
  scopeSelection: {
    unitLabel: 'Repositories', unitLabelKey: 'plugins.github.kind.repositories',
    listScopeUnitsLocalActionId: GITHUB_TRIAGE_ACTION_IDS_V1.listScopeUnits,
    readSelection: (draft) => {
      const decoded = decodeGithubTriageConfiguration(draft.configuration.token);
      return decoded.ok ? decoded.configuration.selection : null;
    },
    writeSelection: (draft, selection, units) => {
      const decoded = decodeGithubTriageConfiguration(draft.configuration.token);
      if (!decoded.ok) return null;
      const token = encodeGithubTriageConfiguration({ ...decoded.configuration, selection, units });
      return token === null ? null : { ...draft, configuration: { v: 1, token } };
    },
  },
  DraftFields: GithubAlertFamilyFields,
  configuredInstanceKeyStability: GITHUB_TRIAGE_INSTANCE_KEY_STABILITY_V1,
  repositoryHostingDescription: { key: 'plugins.github.settings.repositoryAccess', fallback: 'Happier signs in with it to recognize, clone and push your repositories, and for Actions and Releases. It can differ from the accounts above.' },
  nativeLoginLabel: { key: 'plugins.github.settings.nativeLogin', fallback: 'Use this machine’s GitHub CLI login' },
  nativeAuthenticationFailureLabel: { key: 'plugins.github.settings.nativeLoginUnavailable', fallback: 'Sign in with gh CLI on this machine.' },
});
