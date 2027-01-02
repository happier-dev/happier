import * as React from 'react';
import { View } from 'react-native';
import { HomeTokenInformation } from '@happier-dev/plugin-ui/components';
import type { HostedWorkerSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { teamCredentialCreatePath } from '@/components/settings/teams/teamsRoutes';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useHostedWorkerSecretChoice } from '@/components/secrets/useHostedWorkerSecretChoice';

import { DeploymentTeamKeyNotice } from './DeploymentTeamKeyNotice';
import type { DeploymentHostedCredentialPin } from './platformTargetLink';

/** The one consent a platform deploy from the Home reads: the Home's always-on worker deploying through the provider API. */
export const HOME_DEPLOY_TOKEN_CONSENT = { service: 'always_on', purpose: 'api_deploy' } as const satisfies HostedWorkerSecretConsentV1;
const NEW_TOKEN = 'new-token';

/** Select or save a deployment token using the configured Home or Broker custody. */
export function DeploymentHostedCredentialField(props: Readonly<{
  lifetime: ServerAccountScopeLifetime;
  /** The platform's name ("Vercel"). */
  platform: string;
  value: DeploymentHostedCredentialPin | null;
  onChange: (next: DeploymentHostedCredentialPin) => void;
  disabled?: boolean;
  brokerCustody?: boolean;
  checkRefused?: boolean;
  /** The Team that owns the Environment. */
  teamId?: string;
}>) {
  const { lifetime, teamId } = props;
  const router = useRouter();
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [token, setToken] = React.useState('');
  const { read, retry, choose, save: saveToken, saving, saveFailed, offer, sessionsEndToEndEncrypted } = useHostedWorkerSecretChoice({
    lifetime, consent: HOME_DEPLOY_TOKEN_CONSENT, value: props.value, onChange: props.onChange,
    ...(props.brokerCustody ? {} : { discloseSessionEncryption: true }), teamId,
  });
  const value = props.value;

  const save = async () => {
    if (await saveToken(token, t('projects.deployments.platformLink.homeTokenName', { platform: props.platform }))) {
      if (!props.brokerCustody) setToken('');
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
  const showForm = adding || (!read.choices.length && (!props.brokerCustody || !value))
    || (props.brokerCustody && props.checkRefused && token.length > 0);
  const items: DropdownMenuItem[] = [
    ...read.choices.map(choice => ({ id: choice.resourceId, title: choice.name,
      testID: `project-deployments.platform.homeToken.choice:${choice.resourceId}` })),
    { id: NEW_TOKEN, title: t('projects.deployments.platformLink.homeTokenNew'), testID: 'project-deployments.platform.homeToken.new' },
  ];
  const disabled = props.disabled === true || saving;
  // Only the private service can let others deploy with a key they never see, so only there is there something to offer.
  const notShared = props.brokerCustody && teamId && !adding && value && !value.teamCredentialResourceId
    && read.choices.some(choice => choice.resourceId === value.resourceId) ? { teamId, resourceId: value.resourceId } : null;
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
          setToken('');
          choose(choice);
        }}
        itemTrigger={{
          title: t('projects.deployments.platformLink.homeToken'),
          ...(adding ? {} : !value ? { subtitle: t('projects.deployments.platformLink.homeTokenChoose') }
            : value.teamCredentialResourceId ? { subtitle: t('projects.deployments.platformLink.homeTokenTeam') } : {}),
          itemProps: { disabled },
        }}
      /> : null}
      {notShared ? <SectionContentRow showDivider={false}><DeploymentTeamKeyNotice testID="project-deployments.platform.homeToken.notShared"
        placement="inline" disabled={disabled}
        onLetTeamUse={() => router.pushRetainingCurrent(teamCredentialCreatePath({ serverId: lifetime.scope.serverId, teamId: notShared.teamId }, notShared.resourceId))} />
      </SectionContentRow> : null}
      {showForm ? <>
        <Item testID="project-deployments.platform.homeToken.form" showChevron={false} accessoryLayout="adaptive"
          title={t('projects.deployments.platformLink.homeTokenNewTitle', { platform: props.platform })}
          rightElement={<FieldTextInput testID="project-deployments.platform.homeToken.value" value={token} onChangeText={setToken} secureTextEntry autoCapitalize="none"
            editable={!disabled} placeholder={t('projects.deployments.platformLink.homeTokenPlaceholder', { platform: props.platform })}
            accessibilityLabel={t('projects.deployments.platformLink.homeTokenNewTitle', { platform: props.platform })} />} />
        {props.brokerCustody
          ? <Item mode="info" title={t('projects.deployments.platformLink.brokerPilot.savedSecretConsent')} />
          : <SectionContentRow showDivider={false}><CorePluginUiPresentationScope>
            <HomeTokenInformation testID="project-deployments.platform.homeToken.information" offer={offer}
              providerName={props.platform} purpose="deploy" sessionsEndToEndEncrypted={sessionsEndToEndEncrypted} />
          </CorePluginUiPresentationScope></SectionContentRow>}
        {saveFailed ? <SurfaceStateCard testID="project-deployments.platform.homeToken.saveFailed" size="line" kind="error"
          title={t('projects.deployments.platformLink.homeTokenSaveFailed')} diagnosticCode={saveFailed} /> : null}
        <SectionContentRow showDivider={false} continuesRow><View style={{ alignItems: 'flex-start' }}>
          <SectionActionButton testID="project-deployments.platform.homeToken.save" icon="lock"
            title={t('projects.deployments.platformLink.homeTokenSave')} loading={saving}
            disabled={disabled || token.trim().length === 0} onPress={() => { void save(); }} />
        </View></SectionContentRow>
      </> : null}
    </>
  );
}
