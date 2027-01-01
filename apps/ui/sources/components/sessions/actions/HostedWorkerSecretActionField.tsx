import * as React from 'react';
import { View } from 'react-native';
import { HomeTokenInformation } from '@happier-dev/plugin-ui/components';
import {
  HappierInputField,
  HappierText,
  HappierValidationMessage,
} from '@happier-dev/plugin-ui/presentation';
import type { EffectiveActionInputField } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import {
  HostedWorkerSecretPinV1Schema,
  type HostedWorkerSecretConsentV1,
  type HostedWorkerSecretPinV1,
  type HostedWorkerSecretPurposeV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useHostedWorkerSecretChoice } from '@/components/secrets/useHostedWorkerSecretChoice';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { CHOICE_ACTION_VALUE, MarkedActionChoice } from './ActionInputFields';

/**
 * Each purpose whose Home reading the person can be told about before saving a new token: the disclosure beside Save,
 * and the reason the Home needs it, which stands with the field whichever token is chosen. A purpose without one only
 * offers tokens that already carry its consent: the field never saves a Home-readable token it cannot explain.
 */
const DISCLOSED_PURPOSES: Partial<
  Record<
    HostedWorkerSecretPurposeV1,
    Readonly<{ disclosure: 'statusNotice' | 'automationResult'; reason: (home: string) => string }>
  >
> = {
  // Webhooks reach only the Home, so only the Home can tell the chat it is waking the machine.
  channel_status_notice: {
    disclosure: 'statusNotice',
    reason: (home) => t('alwaysOnLookAfter.statusNoticeReason', { home }),
  },
  // What the Home finds or puts together itself, it also sends itself.
  telegram_automation_result: {
    disclosure: 'automationResult',
    reason: (home) => t('alwaysOnLookAfter.automationResultReason', { home }),
  },
};

const GAP_STYLE = { gap: 10 } as const;
const SAVE_STYLE = { alignSelf: 'flex-start' } as const;

type HostedWorkerSecretActionFieldProps = Readonly<{
  field: EffectiveActionInputField;
  consent: HostedWorkerSecretConsentV1;
  /** The form's Account; the token is read and saved there. */
  lifetime: ServerAccountScopeLifetime | undefined;
  value: unknown;
  onChange: (next: HostedWorkerSecretPinV1) => void;
  disabled: boolean;
  frame: 'field' | 'none' | undefined;
  issue?: string;
  testID?: string;
  theme: React.ComponentProps<typeof HappierInputField>['theme'];
}>;

/**
 * An Action field that pins one of the person's saved tokens their Home may read for the field's one consent. Choosing
 * a token that already carries it, or saving a new token beside the Home token disclosure, is the consent; the pin is
 * the field's whole value, so a required field cannot submit until the person has given it.
 */
export function HostedWorkerSecretActionField(
  props: HostedWorkerSecretActionFieldProps,
): React.ReactElement {
  if (!props.lifetime) {
    return (
      <SurfaceStateCard
        testID={`${props.testID ?? `action-input.hostedWorkerSecret.${props.field.path}`}.failed`}
        size="line"
        kind="error"
        title={t('projects.deployments.platformLink.homeTokensFailed')}
        diagnosticCode="host_unavailable"
      />
    );
  }
  return (
    <AccountHostedWorkerSecretField {...props} lifetime={props.lifetime} />
  );
}

function AccountHostedWorkerSecretField(
  props: HostedWorkerSecretActionFieldProps &
    Readonly<{ lifetime: ServerAccountScopeLifetime }>,
): React.ReactElement {
  const { field } = props;
  const label = typeof field.title === 'string' ? field.title : field.path;
  const parsed = HostedWorkerSecretPinV1Schema.safeParse(props.value);
  const value = parsed.success ? parsed.data : null;
  const { read, retry, choose, save, saving, saveFailed, offer, newTokenRefused } =
    useHostedWorkerSecretChoice({
      lifetime: props.lifetime,
      consent: props.consent,
      value,
      onChange: props.onChange,
    });
  const [adding, setAdding] = React.useState(false);
  const [token, setToken] = React.useState('');
  const testID =
    props.testID ?? `action-input.hostedWorkerSecret.${field.path}`;
  const disclosed = DISCLOSED_PURPOSES[props.consent.purpose];
  const disclosure = disclosed?.disclosure;

  if (read.status === 'failed') {
    return (
      <SurfaceStateCard
        testID={`${testID}.failed`}
        size="line"
        kind="error"
        title={t('projects.deployments.platformLink.homeTokensFailed')}
        diagnosticCode={read.code}
        action={{
          label: t('common.retry'),
          onPress: retry,
          testID: `${testID}.retry`,
        }}
      />
    );
  }
  const choices = read.status === 'ready' ? read.choices : [];
  // The Home sends results with the token as it is now, so one whose value was replaced since it was pinned is still the
  // chosen one. A status notice needs the exact pinned revision: there the person chooses again.
  const chosenEntry = props.consent.purpose === 'telegram_automation_result'
    ? choices.find((entry) => entry.resourceId === value?.resourceId)
    : undefined;
  const chosen = chosenEntry
    ? { resourceId: chosenEntry.resourceId, resourceRevision: chosenEntry.revision }
    : (value ?? undefined);
  const offersNewToken = disclosure !== undefined && !newTokenRefused;
  const showForm =
    offersNewToken &&
    read.status === 'ready' &&
    (adding || choices.length === 0);
  const refusesNewToken =
    disclosure !== undefined && newTokenRefused && read.status === 'ready' && choices.length === 0;
  const disabled = props.disabled || saving;

  const choice =
    read.status === 'loading' ||
    choices.length > 0 ||
    disclosure === undefined ? (
      <MarkedActionChoice
        label={label}
        // A field like its siblings in the form, so the chosen token takes the place its input had.
        frame={props.frame ?? 'field'}
        theme={props.theme}
        required={field.required}
        value={adding ? CHOICE_ACTION_VALUE : chosen}
        options={[
          ...choices.map((entry) => ({
            label: entry.name,
            value: {
              resourceId: entry.resourceId,
              resourceRevision: entry.revision,
            },
          })),
          ...(!offersNewToken
            ? []
            : [
                {
                  label: t('projects.deployments.platformLink.homeTokenNew'),
                  value: CHOICE_ACTION_VALUE,
                  icon: 'add' as const,
                },
              ]),
        ]}
        placeholder={
          read.status === 'loading'
            ? t('common.loading')
            : t('projects.deployments.platformLink.homeTokenChoose')
        }
        disabled={disabled || read.status === 'loading'}
        testID={testID}
        onChange={(next) => {
          if (next === CHOICE_ACTION_VALUE) {
            setAdding(true);
            return;
          }
          const picked = HostedWorkerSecretPinV1Schema.safeParse(next);
          const entry = picked.success
            ? choices.find(
                (candidate) => candidate.resourceId === picked.data.resourceId,
              )
            : undefined;
          if (!entry) return;
          setAdding(false);
          choose(entry);
        }}
      />
    ) : null;

  const reason = disclosed ? (
    <HappierText
      testID={`${testID}.reason`}
      variant="meta"
      tone="secondary"
    >
      {disclosed.reason(offer.kind === 'unavailable' ? '' : offer.homeName)}
    </HappierText>
  ) : null;

  return (
    <View style={GAP_STYLE}>
      {choice}
      {choice ? reason : null}
      {refusesNewToken ? (
        // The owner refuses a Home-readable token on an end-to-end encrypted Account: say so before anything is typed.
        <HappierText
          testID={`${testID}.e2eeUnavailable`}
          variant="meta"
          tone="secondary"
        >
          {t('alwaysOnLookAfter.statusNoticeE2eeUnavailable')}
        </HappierText>
      ) : null}
      {showForm ? (
        <>
          <HappierInputField<string>
            field={{
              path: field.path,
              title: label,
              widget: 'secret',
              required: field.required,
              ...(typeof field.placeholder === 'string'
                ? { placeholder: field.placeholder }
                : {}),
            }}
            // Under a choice the field above already names it; alone, it is the field.
            frame={choice ? 'none' : (props.frame ?? 'field')}
            value={token}
            onChange={(next) => setToken(typeof next === 'string' ? next : '')}
            disabled={disabled}
            controlTestID={`${testID}.token`}
            theme={props.theme}
          />
          {choice ? null : reason}
          {/* Read before Save: the Home must read this one token for this purpose, the stated exception to E2EE. */}
          <CorePluginUiPresentationScope>
            <HomeTokenInformation
              testID={`${testID}.information`}
              offer={offer}
              purpose={disclosure}
            />
          </CorePluginUiPresentationScope>
          {saveFailed ? (
            <SurfaceStateCard
              testID={`${testID}.saveFailed`}
              size="line"
              kind="error"
              title={t('projects.deployments.platformLink.homeTokenSaveFailed')}
              diagnosticCode={saveFailed}
            />
          ) : null}
          <View style={SAVE_STYLE}>
            <RoundButton
              size="small"
              display="secondary"
              testID={`${testID}.save`}
              title={t('projects.deployments.platformLink.homeTokenSave')}
              accessibilityLabel={t(
                'projects.deployments.platformLink.homeTokenSave',
              )}
              loading={saving}
              disabled={disabled || token.trim().length === 0}
              onPress={() => {
                void save(token, label).then((saved) => {
                  if (!saved) return;
                  setToken('');
                  setAdding(false);
                });
              }}
            />
          </View>
        </>
      ) : null}
      {props.issue ? (
        <HappierValidationMessage message={props.issue} theme={props.theme} />
      ) : null}
    </View>
  );
}
