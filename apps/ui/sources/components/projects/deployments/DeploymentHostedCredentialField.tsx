import * as React from 'react';
import { HomeTokenInformation, type AlwaysOnOffer } from '@happier-dev/plugin-ui/components';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import type { HostedWorkerSecretConsentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';

import { readHomeName, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMountedShouldContinue } from '@/hooks/ui/useMountedShouldContinue';
import { readHostedWorkerSecretChoices, type HostedWorkerSecretChoice } from '@/sync/api/account/apiSavedSecretCatalog';
import { homeDomainFailureCode } from '@/sync/api/home/homeDomainActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { t, tLoose } from '@/text';
import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';

import type { DeploymentHostedCredentialPin } from './platformTargetLink';

/** The one consent a platform deploy from the Home reads: the Home's always-on worker deploying through the provider API. */
export const HOME_DEPLOY_TOKEN_CONSENT = { service: 'always_on', purpose: 'api_deploy' } as const satisfies HostedWorkerSecretConsentV1;
const NEW_TOKEN = 'new-token';

type ChoicesRead =
  | Readonly<{ status: 'loading' }>
  | Readonly<{ status: 'ready'; choices: readonly HostedWorkerSecretChoice[] }>
  | Readonly<{ status: 'failed'; code: string }>;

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
  const { lifetime, onChange, value } = props;
  const shouldContinue = useMountedShouldContinue();
  const [read, setRead] = React.useState<ChoicesRead>({ status: 'loading' });
  const [readCount, setReadCount] = React.useState(0);
  const [menuOpen, setMenuOpen] = React.useState(false);
  const [adding, setAdding] = React.useState(false);
  const [token, setToken] = React.useState('');
  const [saving, setSaving] = React.useState(false);
  const [saveFailed, setSaveFailed] = React.useState<string | null>(null);
  React.useEffect(() => {
    const controller = new AbortController();
    setRead({ status: 'loading' });
    readHostedWorkerSecretChoices(lifetime.scope, HOME_DEPLOY_TOKEN_CONSENT, controller.signal).then(result => {
      if (controller.signal.aborted || !lifetime.isCurrent()) return;
      setRead(result.ok ? { status: 'ready', choices: result.choices } : { status: 'failed', code: homeDomainFailureCode(result.failure) });
    }, (error: unknown) => {
      if (controller.signal.aborted || !lifetime.isCurrent()) return;
      const code = (error as { code?: unknown } | null)?.code;
      setRead({ status: 'failed', code: typeof code === 'string' && code ? code : 'unknown_error' });
    });
    return () => controller.abort();
  }, [lifetime, readCount]);
  const choices = read.status === 'ready' ? read.choices : null;
  // The only consented token is chosen for the person, as the connection chooser does for its only account.
  const sole = choices?.length === 1 ? choices[0]! : null;
  React.useEffect(() => {
    if (value === null && sole) onChange({ resourceId: sole.resourceId, resourceRevision: sole.revision });
  }, [value, sole, onChange]);

  const serverId = lifetime.scope.serverId;
  const activeOffer = useActiveHomeAlwaysOnOffer(serverId);
  const offer = React.useMemo<AlwaysOnOffer>(() => activeOffer.kind === 'unavailable'
    ? { kind: 'selfHosted', homeName: readHomeName(serverId) } : activeOffer, [activeOffer, serverId]);

  const save = async () => {
    const secret = token.trim();
    if (!secret || saving) return;
    setSaving(true);
    setSaveFailed(null);
    let failure: string | null = null;
    let saved: DeploymentHostedCredentialPin | null = null;
    try {
      const create = (termsAcceptance?: { version: typeof HAPPIER_CLOUD_TERMS_VERSION }) => createSavedSecretResource({ scope: lifetime.scope,
        name: t('projects.deployments.platformLink.homeTokenName', { platform: props.platform }), kind: 'token', value: secret,
        accountGrants: [], teamGrants: [], groupGrants: [], hostedWorkerConsents: [HOME_DEPLOY_TOKEN_CONSENT],
        ...(termsAcceptance ? { termsAcceptance } : {}) });
      let result = await create();
      if (!result.ok && ('failure' in result ? result.failure?.code : result.reason) === 'terms_acceptance_required') {
        const accepted = await requestHostedTermsAcceptance(undefined, tLoose('settingsAccount.nativePassword.cloudHostedSecretTermsConsent'));
        if (accepted && shouldContinue() && lifetime.isCurrent()) result = await create({ version: HAPPIER_CLOUD_TERMS_VERSION });
      }
      const ref = result.ok ? parseSavedSecretRefV1(result.resourceRef) : null;
      if (result.ok && ref?.kind === 'shared_resource') saved = { resourceId: ref.resourceId, resourceRevision: result.revision };
      else failure = result.ok ? 'invalid_action_output' : ('failure' in result ? result.failure?.code : undefined) ?? result.reason;
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      failure = typeof code === 'string' && code ? code : 'unknown_error';
    }
    if (!shouldContinue() || !lifetime.isCurrent()) return;
    setSaving(false);
    if (!saved) { setSaveFailed(failure); return; }
    setToken('');
    setAdding(false);
    onChange(saved);
    setReadCount(count => count + 1);
  };

  if (read.status === 'loading') {
    return <SurfaceStateCard testID="project-deployments.platform.homeToken.loading" size="line" kind="loading"
      title={t('projects.deployments.platformLink.homeToken')} />;
  }
  if (read.status === 'failed') {
    return <SurfaceStateCard testID="project-deployments.platform.homeToken.failed" size="line" kind="error"
      title={t('projects.deployments.platformLink.homeTokensFailed')} diagnosticCode={read.code}
      action={{ label: t('common.retry'), onPress: () => setReadCount(count => count + 1),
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
          onChange({ resourceId: choice.resourceId, resourceRevision: choice.revision });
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
            providerName={props.platform} purpose="deploy" />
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
