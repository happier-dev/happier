import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierFieldRow,
  HappierInlineStateRow,
  HappierRadioChoiceList,
  HappierSegmentedChoice,
} from '@happier-dev/plugin-ui/presentation';
import type {
  SessionHistoryAccessV1,
  TeamInvitationAdmissibleRoleV1,
} from '@happier-dev/protocol/teams';

import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useHappierSegmentedChoiceColors, usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalChromeCardConfig } from '@/modal/types';
import { t } from '@/text';

import { teamRoleLabel } from '../teamLabels';
import { sessionHistoryChoiceOptions } from '../teamPolicyPresentation';
import { TeamLinkDelivery } from '../TeamLinkDelivery';

/**
 * The invitation flow sheet's presentation (FLOW-GRAMMAR-DECISIONS-1203; lab coherence-map-1203 `invite`,
 * coherence-map-r2-1203 `ready-a`): a one-step flow, so the head carries no dots and the result's title says it.
 * `TeamInvitationForm` owns the state and the Home's answers; these views only draw them.
 */

export type TeamInvitationDelivery = 'link' | 'email';
const DELIVERIES: readonly TeamInvitationDelivery[] = Object.freeze([
  'email',
  'link',
]);
/** The everyday role first (lab `invite`): what most invitations are for. */
const ROLES: readonly TeamInvitationAdmissibleRoleV1[] = Object.freeze([
  'member',
  'admin',
  'guest',
]);

/** What a person invited with this role receives, said under the role's choice row. */
function invitationRoleHelp(role: TeamInvitationAdmissibleRoleV1): string {
  switch (role) {
    case 'admin':
      return t('teams.roleHelp.admin');
    case 'member':
      return t('teams.roleHelp.member');
    case 'guest':
      return t('teams.roleHelp.guest');
  }
}

/** The sheet's frame: one width for both steps, top-placed on the web, a bounded bottom sheet on a phone. */
export function teamInvitationSheetChrome(
  input: Readonly<{
    title: string;
    subtitle: string;
    subtitleTestID?: string;
    footer?: React.ReactNode;
    /** The step shown: the issued invitation is a new step, so the card fits it instead of keeping the draft's height. */
    step?: 'draft' | 'ready';
  }>,
): CustomModalChromeCardConfig {
  return {
    kind: 'card',
    header: 'question',
    phonePresentation: 'sheet',
    scrollHost: 'bounded',
    screenKey: input.step ?? 'draft',
    dimensions: { size: 'md' },
    testID: 'home-invite-people-dialog',
    title: input.title,
    subtitle: input.subtitle,
    ...(input.subtitleTestID ? { subtitleTestID: input.subtitleTestID } : {}),
    ...(input.footer !== undefined ? { footer: input.footer } : {}),
  };
}

/** How the Home can deliver an invitation, as the draft shows it. */
export type TeamInvitationEmailOffer =
  | Readonly<{ kind: 'choice' }>
  | Readonly<{
      kind: 'unavailable';
      setUp: Readonly<{ label: string; onPress: () => void }> | null;
      ask: string | null;
    }>
  | Readonly<{ kind: 'none' }>;

export function TeamInvitationDraftBody(
  props: Readonly<{
    email: TeamInvitationEmailOffer;
    /** No join target: the invitation will exist but has no way to reach anyone yet. */
    linkUnavailable: boolean;
    /** The Home has no address other networks can reach, or none its links can point to: who can set one, or whom to ask. */
    noPublicAddress: Readonly<{ setUp: Readonly<{ label: string; onPress: () => void }> | null; ask: string | null }> | null;
    delivery: TeamInvitationDelivery;
    onDelivery: (delivery: TeamInvitationDelivery) => void;
    address: string;
    onAddress: (address: string) => void;
    role: TeamInvitationAdmissibleRoleV1;
    onRole: (role: TeamInvitationAdmissibleRoleV1) => void;
    /** What each member and admin adds to the bill, where this owner's invitation is the yes to it. */
    seatPrice?: string | null;
    /** Null when the Home withholds the history choice for this role (a guest). */
    history: Readonly<{
      value: SessionHistoryAccessV1;
      onChange: (value: SessionHistoryAccessV1) => void;
    }> | null;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const segmentColors = useHappierSegmentedChoiceColors(theme);
  const roleOptions = React.useMemo(
    () =>
      ROLES.map((role) => ({
        id: role,
        title: teamRoleLabel(role),
        description: invitationRoleHelp(role),
        ...(!props.seatPrice ? {} : role === 'guest' ? { trailing: t('teams.billing.free') } : {
          trailing: `+${props.seatPrice}`,
          trailingUnit: t('teams.billing.perMonthUnit'),
          ...(role === props.role ? {
            detail: <Text variant="meta" style={styles.lineText} testID="team-invite-seat">{t('teams.billing.invitedSeat')}</Text>,
          } : {}),
        }),
      })),
    [props.role, props.seatPrice],
  );
  const historyOptions = React.useMemo(() => sessionHistoryChoiceOptions(), []);
  const historyChosen = props.history
    ? historyOptions.find((option) => option.id === props.history?.value)
    : undefined;

  const sendAs =
    props.email.kind === 'choice' ? (
      <HappierField label={t('teams.invitations.sendAs')} theme={pluginTheme}>
        <HappierSegmentedChoice
          accessibilityLabel={t('teams.invitations.sendAs')}
          fill
          segments={DELIVERIES.map((option) => ({
            key: option,
            label: option === 'email' ? t('teams.invitations.byEmail') : t('teams.invitations.byLink'),
            selected: option === props.delivery,
            disabled: false,
            testID: `team-invite-delivery:${option}`,
          }))}
          onSelect={(index) => {
            const option = DELIVERIES[index];
            if (option && option !== props.delivery) props.onDelivery(option);
          }}
          colors={segmentColors}
        />
      </HappierField>
    ) : null;
  const address =
    props.email.kind === 'choice' && props.delivery === 'email' ? (
      <HappierField
        label={t('teams.invitations.emailLabel')}
        theme={pluginTheme}
      >
        <FieldTextInput
          testID="team-invite-email"
          value={props.address}
          onChangeText={props.onAddress}
          placeholder={t('teams.invitations.emailPlaceholder')}
          accessibilityLabel={t('teams.invitations.emailLabel')}
          keyboardType="email-address"
          autoCapitalize="none"
          autoFocus
        />
      </HappierField>
    ) : null;

  return (
    <CorePluginUiPresentationScope>
      <View style={styles.body} testID="team-invite-draft">
        {props.linkUnavailable && props.email.kind !== 'choice' ? (
          <HappierInlineStateRow
            testID="team-invite-link-unavailable-notice"
            theme={pluginTheme}
            title={t('teams.invitations.linkUnavailableRow')}
            {...(props.noPublicAddress?.setUp ? {
              subtitle: t('homeGovernance.overviewPage.noAddressBody'),
              linkAction: props.noPublicAddress.setUp,
            } : { subtitle: t('teams.invitations.linkUnavailableBody') })}
          />
        ) : null}
        {props.noPublicAddress && !props.linkUnavailable ? (
          <HappierInlineStateRow
            testID="team-invite-no-public-address"
            theme={pluginTheme}
            title={t('homeGovernance.overviewPage.noAddressTitle')}
            subtitle={[t('homeGovernance.overviewPage.noAddressBody'), props.noPublicAddress.ask].filter(Boolean).join(' ')}
            {...(props.noPublicAddress.setUp ? { linkAction: props.noPublicAddress.setUp } : {})}
          />
        ) : null}
        {sendAs && address ? (
          <HappierFieldRow>{[sendAs, address]}</HappierFieldRow>
        ) : (
          sendAs
        )}
        {props.email.kind === 'unavailable' && !props.linkUnavailable ? (
          // The Home cannot mail: the link is the way, and the line says who can set email up.
          <HappierInlineStateRow
            testID="team-invite-delivery-link-only"
            theme={pluginTheme}
            title={t('teams.invitations.byLink')}
            subtitle={[t('teams.invitations.emailUnavailable'), props.email.ask].filter(Boolean).join(' ')}
            {...(props.email.setUp ? { linkAction: props.email.setUp } : {})}
          />
        ) : null}
        <HappierField label={t('teams.members.roleLabel')} theme={pluginTheme}>
          <HappierRadioChoiceList<TeamInvitationAdmissibleRoleV1>
            presentation="rows"
            theme={pluginTheme}
            accessibilityLabel={t('teams.members.roleLabel')}
            testIDPrefix="team-invite-role"
            options={roleOptions}
            value={props.role}
            onChange={props.onRole}
          />
        </HappierField>
        {props.history ? (
          <HappierField label={t('teams.history.label')} theme={pluginTheme}>
            <View style={styles.choice}>
              <HappierSegmentedChoice
                accessibilityLabel={t('teams.history.label')}
                fill
                segments={historyOptions.map((option) => ({
                  key: option.id,
                  label: option.label,
                  selected: option.id === props.history?.value,
                  disabled: false,
                  testID: `team-invite-history:${option.id}`,
                }))}
                onSelect={(index) => {
                  const option = historyOptions[index];
                  if (option && option.id !== props.history?.value) props.history?.onChange(option.id);
                }}
                colors={segmentColors}
              />
              {historyChosen?.description ? (
                <Text variant="meta" style={styles.lineText}>
                  {historyChosen.description}
                </Text>
              ) : null}
            </View>
          </HappierField>
        ) : null}
      </View>
    </CorePluginUiPresentationScope>
  );
}

/** The draft's footer: what the link gives away (or why it cannot be created), Cancel, and the one primary. */
export function TeamInvitationDraftFooter(
  props: Readonly<{
    note: string | null;
    /** A refusal, read before the primary. */
    status: string | null;
    onCancel?: () => void;
    busy: boolean;
    /** A way on beside the primary that a refusal asks for (its own control, built by the form). */
    secondary?: React.ReactNode;
    signIn: Readonly<{
      label: string;
      onPress: () => void;
      testID?: string;
    }> | null;
    /** Named on the button when pressing it is the owner's yes to the seat. */
    seatPrice?: string | null;
    submit: Readonly<{ disabled: boolean; onPress: () => void }>;
  }>,
) {
  return (
    <ModalCardFooterActions
      note={props.note}
      status={props.status}
      statusTestID="team-invite-status"
      cancel={props.onCancel ? { onPress: props.onCancel, disabled: props.busy, testID: 'team-invite-cancel' } : undefined}
    >
      {props.secondary}
      {props.signIn ? (
        <RoundButton
          testID={props.signIn.testID}
          title={props.signIn.label}
          onPress={props.signIn.onPress}
        />
      ) : (
        <RoundButton
          testID="team-invite-submit"
          title={props.seatPrice
            ? `${t('teams.invitations.create')} · +${t('teams.billing.perMonthShort', { price: props.seatPrice })}`
            : t('teams.invitations.create')}
          loading={props.busy}
          disabled={props.submit.disabled}
          onPress={props.submit.onPress}
        />
      )}
    </ModalCardFooterActions>
  );
}

/** What the issued invitation is, for the ready sheet's subtitle: whether it was mailed, to whom, and until when. */
export function teamInvitationReadyFacts(
  input: Readonly<{
    sent: boolean;
    recipientMask: string | null;
    expires: string | null;
  }>,
): string {
  return [
    input.sent ? t('teams.invitations.deliverySent') : null,
    input.recipientMask
      ? t('teams.invitations.maskedRecipient', { email: input.recipientMask })
      : null,
    input.expires
      ? t('teams.invitations.expires', { when: input.expires })
      : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** The issued invitation (lab `ready-a`): the link handed over once, or why there is none. */
export function TeamInvitationReadyBody(
  props: Readonly<{
    role: TeamInvitationAdmissibleRoleV1;
    joinUrl: string | null;
    emailBound: boolean;
    linkUnavailable: boolean;
    /** The Home's own facts about a mail that did not go out, with its retry. */
    deliveryFailure: Readonly<{
      description: string | null;
      retry: Readonly<{
        busy: boolean;
        disabled: boolean;
        onPress: () => void;
      }> | null;
    }> | null;
    error: string | null;
    reissue: Readonly<{
      busy: boolean;
      disabled: boolean;
      onPress: () => void;
    }>;
    deliveryKnown: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  return (
    <View style={styles.body} testID="team-invite-ready">
      {props.deliveryFailure ? (
        <AttentionBanner
          testID="team-invite-delivery-failed"
          tone="warning"
          title={t('teams.invitations.deliveryFailed')}
          description={props.deliveryFailure.description ?? undefined}
          action={
            props.deliveryFailure.retry
              ? {
                  label: t('teams.invitations.deliveryRetry'),
                  onPress: props.deliveryFailure.retry.onPress,
                  loading: props.deliveryFailure.retry.busy,
                  disabled: props.deliveryFailure.retry.disabled,
                  testID: 'team-invite-retry-delivery',
                }
              : null
          }
        />
      ) : null}
      {props.joinUrl === null && !props.emailBound && props.linkUnavailable ? (
        <HappierInlineStateRow
          testID="team-invite-link-unavailable"
          theme={pluginTheme}
          title={t('teams.invitations.linkUnavailableRow')}
          subtitle={props.error ?? t('teams.invitations.linkUnavailableBody')}
        />
      ) : props.joinUrl === null && !props.emailBound ? (
        // The bearer is not stored, so there is nothing to copy. Reissue atomically retires it before
        // handing over a replacement; a second create would leave two live invitations for one intent.
        <HappierInlineStateRow
          testID="team-invite-bearer-unavailable"
          theme={pluginTheme}
          title={props.deliveryKnown ? t('teams.invitations.linkRow') : t('teams.invitations.deliveryUnknown')}
          subtitle={props.error ?? t('teams.invitations.bearerUnavailable')}
          action={{
            label: t('teams.invitations.reissue'),
            onPress: props.reissue.onPress,
            disabled: props.reissue.disabled || props.reissue.busy,
          }}
        />
      ) : props.joinUrl !== null ? (
        <TeamLinkDelivery
          url={props.joinUrl}
          testIDPrefix="team-invite"
          presentation="sheet"
          title={t('teams.invitations.linkRow')}
          copyLabel={t('teams.invitations.copyLink')}
          shareLabel={t('teams.invitations.shareLink')}
          qrAccessibilityLabel={t('teams.invitations.qrLabel')}
          description={t('teams.invitations.linkNotice', {
            role: teamRoleLabel(props.role),
          })}
        />
      ) : null}
    </View>
  );
}

/** The ready sheet's footer: invite another, and Done as the one primary. */
export function TeamInvitationReadyFooter(
  props: Readonly<{
    busy: boolean;
    onAnother: () => void;
    onDone: () => void;
  }>,
) {
  return (
    <ModalCardFooterActions>
      <RoundButton
        testID="team-invite-another"
        display="secondary"
        title={t('teams.invitations.inviteAnother')}
        disabled={props.busy}
        onPress={props.onAnother}
      />
      <RoundButton
        testID="team-invite-done"
        title={t('common.done')}
        disabled={props.busy}
        onPress={props.onDone}
      />
    </ModalCardFooterActions>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The flow sheet's body edge (the head and footer stand on the same 24).
  body: {
    paddingHorizontal: theme.space.s24,
    gap: theme.space.s16,
  },
  lineText: {
    color: theme.colors.text.secondary,
  },
  choice: {
    gap: theme.space.s6,
  },
}));
