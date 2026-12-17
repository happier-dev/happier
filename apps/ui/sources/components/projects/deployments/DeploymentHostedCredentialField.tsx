import * as React from 'react';
import { HomeTokenInformation } from '@happier-dev/plugin-ui/components';
import type { HostedWorkerSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useHostedWorkerSecretChoice } from '@/components/secrets/useHostedWorkerSecretChoice';

import type { DeploymentHostedCredentialPin } from './platformTargetLink';

/** The one consent a platform deploy from the Home reads: the Home's always-on worker deploying through the provider API. */
export const HOME_DEPLOY_TOKEN_CONSENT = { service: 'always_on', purpose: 'api_deploy' } as const satisfies HostedWorkerSecretConsentV1;
const NEW_TOKEN = 'new-token';

/**
 * The token a Home deploy uses, in place of a Machine's connected account: one of the person's saved tokens they let
 * the Home read to deploy, or a new one saved with that consent. A new token is saved readable by the Home (not end to
 * end encrypted) only after the person read that here and pressed Save; an existing end-to-end encrypted secret is
 * never offered or converted.
 */
export function DeploymentHostedCredentialField(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  /** The platform's name ("Vercel"). */
  platform: string;
  value: DeploymentHostedCredentialPin | null;
  onChange: (next: DeploymentHostedCredentialPin) => void;
  disabled?: boolean;
}>) {
  const { lifetime } = props;
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [token, setToken] = React.useState('');
  const { read, retry, choose, save: saveToken, saving, saveFailed, offer, sessionsEndToEndEncrypted } = useHostedWorkerSecretChoice({
    lifetime, consent: HOME_DEPLOY_TOKEN_CONSENT, value: props.value, onChange: props.onChange,
    discloseSessionEncryption: true,
  });
  const value = props.value;

  const save = async () => {
    if (await saveToken(token, t('projects.deployments.platformLink.homeTokenName', { platform: props.platform }))) {
      setToken('');
      setAdding(false);
    }
  };

  if (read.status === 'loading') {
    return <SurfaceStateCard testID="project-deployments.platform.homeToken.loading" size="line" kind="loading"
      title={t('projects.deployments.platformLink.homeToken')} />;
  }
  if (read.status === 'failed') {
    return <SurfaceStateCard testID="project-deployments.platform.homeToken.failed" size="line" kind="error"
      title={t('projects.deployments.platformLink.homeTokensFailed')} diagnosticCode={read.code}
      action={{ label: t('common.retry'), onPress: retry,
        testID: 'project-deployments.platform.homeToken.retry' }} />;
  }
  const showForm = adding || read.choices.length === 0;
  const items: DropdownMenuItem[] = [
    ...read.choices.map(choice => ({ id: choice.resourceId, title: choice.name,
      testID: `project-deployments.platform.homeToken.choice:${choice.resourceId}` })),
    { id: NEW_TOKEN, title: t('projects.deployments.platformLink.homeTokenNew'), testID: 'project-deployments.platform.homeToken.new' },
  ];
  const disabled = props.disabled === true || saving;
  return (
    <>
      {read.choices.length ? <DropdownMenu
        testID="project-deployments.platform.homeToken"
        open={menuOpen}
        onOpenChange={setMenuOpen}
        items={items}
        selectedId={adding ? NEW_TOKEN : value?.resourceId ?? null}
        onSelect={(id) => {
          setMenuOpen(false);
          if (id === NEW_TOKEN) { setAdding(true); return; }
          const choice = read.choices.find(entry => entry.resourceId === id);
          if (!choice) return;
          setAdding(false);
          choose(choice);
        }}
        itemTrigger={{
          title: t('projects.deployments.platformLink.homeToken'),
          ...(value || adding ? {} : { subtitle: t('projects.deployments.platformLink.homeTokenChoose') }),
          itemProps: { disabled },
        }}
      /> : null}
      {showForm ? <>
        <Item testID="project-deployments.platform.homeToken.form" showChevron={false} accessoryLayout="adaptive"
          title={t('projects.deployments.platformLink.homeTokenNewTitle', { platform: props.platform })}
          rightElement={<FieldTextInput value={token} onChangeText={setToken} secureTextEntry autoCapitalize="none"
            editable={!disabled} placeholder={t('projects.deployments.platformLink.homeTokenPlaceholder', { platform: props.platform })}
            accessibilityLabel={t('projects.deployments.platformLink.homeTokenNewTitle', { platform: props.platform })} />} />
        {/* Read before Save: the Home must read this one token to deploy, so it is the stated exception to E2EE. */}
        <CorePluginUiPresentationScope>
          <HomeTokenInformation testID="project-deployments.platform.homeToken.information" offer={offer}
            providerName={props.platform} purpose="deploy" sessionsEndToEndEncrypted={sessionsEndToEndEncrypted} />
        </CorePluginUiPresentationScope>
        {saveFailed ? <SurfaceStateCard testID="project-deployments.platform.homeToken.saveFailed" size="line" kind="error"
          title={t('projects.deployments.platformLink.homeTokenSaveFailed')} diagnosticCode={saveFailed} /> : null}
        <SectionActionButton testID="project-deployments.platform.homeToken.save" icon="lock"
          title={t('projects.deployments.platformLink.homeTokenSave')} loading={saving}
          disabled={disabled || token.trim().length === 0} onPress={() => { void save(); }} />
      </> : null}
    </>
  );
}
