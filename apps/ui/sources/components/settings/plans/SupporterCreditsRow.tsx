import * as React from 'react';
import { z } from 'zod/mini';

import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { SettingAnchor, SettingRow } from '@/components/settings/shell/SettingRow';
import { PLAN_SUPPORTER_SETTINGS } from './planSupporterSettings';
import { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { t } from '@/text';

/** The server's limit on a public name (`PATCH /v1/supporter/profile`). */
const PUBLIC_NAME_MAX = 48;
const ProfileSchema = z.object({
  publicName: z.nullable(z.string()),
  label: z.optional(z.boolean()),
});

type Status = 'idle' | 'saving' | 'saved' | 'nameInvalid' | 'failed' | 'withdrawFailed' | 'labelWithdrawFailed';

/**
 * Whether this supporter appears in the credits and on the public supporters wall, and under what
 * name. Being listed IS having a public name: the switch on with a name saved puts them there, the
 * switch off clears it. The name is free text, so it works without a username.
 *
 * A name only, by decision: links on the wall are kept for company sponsorships, so every write
 * sends `publicLink: null` and a link set before that decision does not linger. Reads and writes go
 * through the `supporter.profile.*` Actions, which own the Cloud and self-hosted record paths.
 */
export function SupporterCreditsRow({ settingsPage = false }: Readonly<{ settingsPage?: boolean }>) {
  const [opened, setOpened] = React.useState(false);
  if (settingsPage && !opened) {
    return (
      <SettingRow
        setting={PLAN_SUPPORTER_SETTINGS.settings.supporterCredits}
        testID="plan-supporter-credits"
        subtitleLines={0}
        onPress={() => setOpened(true)}
      />
    );
  }
  return <SupporterCreditsEditor settingsPage={settingsPage} />;
}

function SupporterCreditsEditor({ settingsPage }: Readonly<{ settingsPage: boolean }>) {
  const actions = React.useMemo(() => createDefaultActionExecutor(), []);
  const [saved, setSaved] = React.useState<z.infer<typeof ProfileSchema>>();
  const savedName = saved?.publicName;
  const [loadFailed, setLoadFailed] = React.useState(false);
  const [enabled, setEnabled] = React.useState(false);
  const [name, setName] = React.useState('');
  const [status, setStatus] = React.useState<Status>('idle');

  React.useEffect(() => {
    let current = true;
    void actions
      .execute('supporter.profile.get', {}, { surface: 'ui' })
      .then(
        (result) => {
          if (!current) return;
          const profile = result.ok
            ? ProfileSchema.safeParse(result.result)
            : null;
          if (!profile?.success) return setLoadFailed(true);
          setSaved(profile.data);
          setEnabled(profile.data.publicName !== null);
          setName(profile.data.publicName ?? '');
        },
        () => {
          if (current) setLoadFailed(true);
        },
      );
    return () => {
      current = false;
    };
  }, [actions]);

  const write = React.useCallback(
    async (change: { publicName: string | null } | { label: false }) => {
      setStatus('saving');
      const failure = 'label' in change
        ? 'labelWithdrawFailed'
        : change.publicName === null ? 'withdrawFailed' : 'failed';
      try {
        const result = await actions.execute(
          'supporter.profile.update',
          'label' in change ? change : { ...change, publicLink: null },
          { surface: 'ui' },
        );
        if (!result.ok) return setStatus(failure);
        setSaved((profile) => profile && { ...profile, ...change });
        if ('label' in change) {
          setStatus('idle');
          return;
        }
        if (change.publicName === null) {
          setEnabled(false);
          setName('');
        }
        setStatus('saved');
      } catch {
        setStatus(failure);
      }
    },
    [actions],
  );

  const toggle = React.useCallback(
    (on: boolean) => {
      if (!on && savedName != null) {
        void write({ publicName: null });
        return;
      }
      setEnabled(on);
      setStatus('idle');
      if (!on) setName('');
    },
    [savedName, write],
  );

  // The name commits when the field is left or submitted, like the app's other draft fields.
  const commitName = React.useCallback(() => {
    const publicName = name.trim();
    if (publicName === (savedName ?? '')) return;
    if (publicName.length < 1 || publicName.length > PUBLIC_NAME_MAX)
      return setStatus('nameInvalid');
    void write({ publicName });
  }, [name, savedName, write]);

  const error =
    status === 'nameInvalid'
      ? t('planSurface.creditsOptInNameInvalid')
      : status === 'failed'
        ? t('planSurface.creditsOptInSaveFailed')
        : null;

  const preference = (
    <Item
      testID="plan-supporter-credits"
      title={t(PLAN_SUPPORTER_SETTINGS.settings.supporterCredits.titleKey)}
      titleLines={0}
      subtitle={
        loadFailed
          ? t('planSurface.creditsOptInLoadFailed')
          : status === 'withdrawFailed'
            ? t('planSurface.creditsOptInSaveFailed')
            : t('planSurface.creditsOptInSubtitle')
      }
      subtitleLines={0}
      showChevron={false}
      rightElement={
        <Switch
          testID="plan-supporter-credits-switch"
          value={enabled}
          // Until the current setting is known, a flip could take down a name it never saw.
          disabled={saved === undefined || status === 'saving'}
          onValueChange={toggle}
          accessibilityLabel={t(PLAN_SUPPORTER_SETTINGS.settings.supporterCredits.titleKey)}
        />
      }
    />
  );
  return (
    <>
      {settingsPage ? <SettingAnchor setting={PLAN_SUPPORTER_SETTINGS.settings.supporterCredits}>{preference}</SettingAnchor> : preference}
      {enabled ? (
        <Item
          testID="plan-supporter-credits-name-row"
          title={t('planSurface.creditsOptInNameLabel')}
          subtitle={
            status === 'saved' ? t('planSurface.creditsOptInSaved') : undefined
          }
          accessoryLayout="adaptive"
          showChevron={false}
          rightElement={
            <FieldTextInput
              testID="plan-supporter-credits-name"
              value={name}
              onChangeText={(value) => {
                setName(value);
                setStatus('idle');
              }}
              onBlur={commitName}
              onSubmitEditing={commitName}
              returnKeyType="done"
              accessibilityLabel={t('planSurface.creditsOptInNameLabel')}
              placeholder={t('planSurface.creditsOptInNamePlaceholder')}
              error={error}
              maxLength={PUBLIC_NAME_MAX}
              autoCapitalize="words"
              editable={status !== 'saving'}
            />
          }
        />
      ) : null}
      {saved?.label === true ? (
        <Item
          title={t('planSurface.publishGitHubLogin')}
          titleLines={0}
          subtitle={status === 'labelWithdrawFailed' ? t('planSurface.creditsOptInSaveFailed') : undefined}
          subtitleLines={0}
          showChevron={false}
          rightElement={
            <Switch
              testID="plan-supporter-github-label-switch"
              value={true}
              disabled={status === 'saving'}
              onValueChange={() => { void write({ label: false }); }}
              accessibilityLabel={t('planSurface.publishGitHubLogin')}
            />
          }
        />
      ) : null}
    </>
  );
}
