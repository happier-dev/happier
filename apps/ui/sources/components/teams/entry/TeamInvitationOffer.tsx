import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { WelcomeActionCard } from '@/components/onboarding/preAuth/WelcomeActionCard';
import type { TeamInvitationPreviewV1 } from '@happier-dev/protocol/teams';
import {
  TeamInvitationFactsLine,
  TeamInvitationPreviewDetails,
} from '@/components/teams/join/TeamInvitationPreviewDetails';
import { Text } from '@/components/ui/text/Text';
import type { TeamInvitationPreviewState } from '@/hooks/teams/useTeamInvitationPreview';
import { t } from '@/text';

/** The offer's question: who invited them to which Team. The connect family frame asks it. */
export function teamInvitationOfferTitle(preview: TeamInvitationPreviewV1, teamName: string): string {
  return preview.inviterLabel !== null
    ? t('teams.join.invitedYouTo', { name: preview.inviterLabel, team: teamName })
    : t('teams.join.invitedToTeam', { team: teamName });
}

/**
 * An invitation the Home says is still open, read as the offer itself under the connect family's
 * question (`teamInvitationOfferTitle`): one facts line, what the role means, then who they are and
 * the way to join. The entry surface owns loading the preview, the frame and admission; this view
 * only draws an already-read offer.
 */
export const TeamInvitationOffer = React.memo(function TeamInvitationOffer(
  props: Readonly<{
    testID: string;
    previewState: Extract<TeamInvitationPreviewState, { kind: 'ready' }>;
    homeLabel: string;
    /** Extra lines under the facts line inside the identity header (the sign-in service origin). */
    headerNotice?: React.ReactNode;
    /** An admission answer (failure, approval, terminal) replaces the offer's body when present. */
    status?: React.ReactNode;
    /** Whether a person is signed in here; `accountLabel` names that Account when it is known. */
    signedIn: boolean;
    accountLabel: string | null;
    /** The entry's own status sentence, read under the offer while nobody is signed in. */
    statusLine: string | null;
    onRetryPreview: () => void;
    actions: React.ReactNode;
  }>,
) {
  const preview = props.previewState.preview;
  // Who they are and where the invitation went: the signed-in Account, or the invited address and status.
  const identityLine =
    (props.signedIn && props.accountLabel
      ? [
          t('teams.entry.signedInTo', { account: props.accountLabel }),
          preview.recipientEmailMask !== null
            ? t('teams.join.sentToInline', { email: preview.recipientEmailMask })
            : null,
        ]
          .filter((part): part is string => part !== null)
          .join(' · ')
      : [
          preview.recipientEmailMask !== null
            ? t('teams.join.sentTo', { email: preview.recipientEmailMask })
            : null,
          props.statusLine,
        ]
          .filter((part): part is string => part !== null)
          .join(' ')) || null;
  return (
    <View testID={props.testID} style={styles.content}>
      <View>
        <TeamInvitationFactsLine preview={preview} homeLabel={props.homeLabel} />
        {props.headerNotice}
      </View>
      {props.status ?? (
        <>
          <TeamInvitationPreviewDetails
            state={props.previewState}
            onRetry={props.onRetryPreview}
          />
          <View testID="team-auth-entry-offer-foot" style={styles.offerFoot}>
            {identityLine ? (
              <View style={styles.offerIdentity}>
                <Text
                  testID={
                    props.signedIn
                      ? 'team-auth-entry-account-label'
                      : 'team-auth-entry-status'
                  }
                  accessibilityRole="text"
                  variant="label"
                  style={styles.offerIdentityText}
                >
                  {identityLine}
                </Text>
              </View>
            ) : null}
            {props.actions}
          </View>
        </>
      )}
    </View>
  );
});

/**
 * The signed-in invitee's way in: one Join, and, when the Home offers a switch, a way to use
 * another Account. Rendered inside the entry surface's `WelcomeActionList`, which owns admission.
 */
export function TeamInvitationJoinActions(
  props: Readonly<{
    joinTitle: string;
    joinSubtitle?: string;
    onJoin: () => void;
    /** Under a read offer the switch is a quiet link; while the offer is still unread it is a card. */
    offered: boolean;
    onUseAnotherAccount?: () => void;
  }>,
) {
  return (
    <>
      <WelcomeActionCard
        testID="team-auth-entry-join"
        primary
        iconName="caret-right"
        title={props.joinTitle}
        subtitle={props.joinSubtitle}
        onPress={props.onJoin}
      />
      {props.onUseAnotherAccount ? (
        <WelcomeActionCard
          testID="team-auth-entry-use-another-account"
          primary={false}
          presentation={props.offered ? 'link' : undefined}
          title={t('teams.join.useAnotherAccount')}
          subtitle={
            props.offered
              ? t('teams.join.useAnotherAccountKeeps')
              : t('teams.join.useAnotherAccountHint')
          }
          onPress={props.onUseAnotherAccount}
        />
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: {
    width: '100%',
    gap: 22,
  },
  offerFoot: {
    marginTop: theme.space.s10,
    paddingTop: theme.space.s20,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.colors.border.default,
    gap: theme.space.s16,
  },
  // Centred under the connect family question, like the facts line above it.
  offerIdentity: {
    alignItems: 'center',
  },
  offerIdentityText: {
    color: theme.colors.text.secondary,
    textAlign: 'center',
  },
}));
