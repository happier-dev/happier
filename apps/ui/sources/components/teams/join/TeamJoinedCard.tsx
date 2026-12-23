import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierDivider } from '@happier-dev/plugin-ui/presentation';
import type { TeamInvitationAcceptResultV1 } from '@happier-dev/protocol/teams';

import { getCurrentAuth } from '@/auth/context/currentAuth';
import { AccountNameField } from '@/components/account/AccountNameField';
import type { ExactHomeArrivalOutcome } from '@/components/account/auth/useExactHomeDestination';
import { useSyncedAccountName } from '@/components/account/useSyncedAccountName';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { FlowSurfaceActions } from '@/components/ui/flowSurface';
import { useHappyAction } from '@/hooks/ui/useHappyAction';
import { setAccountName } from '@/sync/api/account/apiAccountName';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { HappyError } from '@/utils/errors/errors';

import { TeamJoinedSummaryForTeam } from './TeamJoinedSummary';
import { shouldOfferTeamJoinName } from './teamJoinOutcome';

type TeamAdmissionSuccess = Extract<
  TeamInvitationAcceptResultV1,
  { outcome: 'joined' | 'already_member' }
>;

export type OpenJoinedTeam = () => Promise<ExactHomeArrivalOutcome | void> | ExactHomeArrivalOutcome | void;

export type TeamSetupContinuation = Readonly<{
  label: string;
  onContinue: OpenJoinedTeam;
}>;

/**
 * The one "you're in" card after accepting a Team invitation.
 *
 * A fresh join by an Account with no name of its own also asks how colleagues
 * should see it; leaving the field empty simply opens the Team. The ask is
 * decided once, when the profile is first known, so a name that syncs in while
 * the card is open never makes the field vanish under the person typing.
 */
export function TeamJoinedCard(
  props: Readonly<{
    testID: string;
    result: TeamAdmissionSuccess;
    teamName: string;
    /** The Account that was admitted, on the Home that admitted it. */
    accountScope: ServerAccountScope | null;
    onOpenTeam: OpenJoinedTeam;
    setupContinuation?: TeamSetupContinuation;
    /** Static summary for the design specimen. Live admissions bind their Team here. */
    summary?: React.ReactNode;
  }>,
): React.ReactElement {
  const isFocused = useIsFocused();
  const focused = React.useRef(isFocused);
  focused.current = isFocused;
  React.useEffect(() => {
    focused.current = isFocused;
    return () => { focused.current = false; };
  }, [isFocused]);
  const accountExecution = useMountedActionExecution(props.accountScope);
  const syncedName = useSyncedAccountName(props.accountScope);
  const offer = shouldOfferTeamJoinName({
    outcome: props.result.outcome,
    profile: syncedName,
  });
  const [asksName, setAsksName] = React.useState<boolean | null>(() =>
    syncedName ? offer : null,
  );
  React.useEffect(() => {
    if (asksName === null && syncedName) setAsksName(offer);
  }, [asksName, offer, syncedName]);

  const [name, setName] = React.useState('');
  const [nameError, setNameError] = React.useState<string | null>(null);
  const hasNameDraft = Boolean(asksName && name.trim());
  const autoFocus = useDeviceType() !== 'phone';

  // How the admitted Account is named, remembered while its profile is the one in sync so a
  // refusal after an Account change can say which Account to go back to.
  const admittedLabel = React.useRef<string | null>(null);
  if (syncedName?.label) admittedLabel.current = syncedName.label;

  // The Team's own reads decide whether there is anything to set up. Known as the page opens, setup leads;
  // known later, it follows Open <Team>, so the button under the person's finger never changes.
  const [setupOffer, setSetupOffer] = React.useState<'leads' | 'follows' | 'none'>(props.summary ? 'leads' : 'none');
  const opened = React.useRef(false);
  const onSetupOffer = React.useCallback((offered: boolean) => {
    setSetupOffer((current) => {
      if (!offered) return 'none';
      return current === 'none' ? (opened.current ? 'follows' : 'leads') : current;
    });
  }, []);
  // Runs after the summary's own layout effect, so an answer it already had counts as known on opening.
  React.useLayoutEffect(() => { opened.current = true; }, []);
  const setup = setupOffer === 'none' ? undefined : props.setupContinuation;
  const primaryDestination = setup && setupOffer === 'leads' ? 'setup' : 'team';

  const openTeamLabel = t('teams.join.openTeam', { team: props.teamName });
  const continueJoined = (destination: 'team' | 'setup') =>
    (destination === 'setup' ? props.setupContinuation?.onContinue ?? props.onOpenTeam : props.onOpenTeam)();
  const continuationDestination = React.useRef<'team' | 'setup'>(primaryDestination);
  const [opening, finishJoined] = useHappyAction(async (destination: 'team' | 'setup') => {
    continuationDestination.current = destination;
    if (((destination === 'setup' && setup) || hasNameDraft)
      && !areServerAccountScopesEqual(getActiveServerAccountScope(), props.accountScope)) {
      const message = admittedLabel.current
        ? t('teams.join.nameAccountSwitched', { account: admittedLabel.current })
        : t('teams.join.nameAccountSwitchedUnnamed');
      if (!asksName) throw new HappyError(message, false);
      setNameError(message);
      return;
    }
    if (hasNameDraft) {
      setNameError(null);
      try {
        const credentials = getCurrentAuth()?.credentials;
        if (!credentials) throw new Error('Account is unavailable');
        await setAccountName(credentials, name, accountExecution);
      } catch {
        setNameError(t('settingsAccount.nameSaveFailed'));
        return;
      }
    }
    // Native confirmation and name saving finish here before the explicit continuation.
    if (focused.current) await continueJoined(destination);
  });
  const continuePrimary = React.useCallback(() => {
    finishJoined(primaryDestination);
  }, [finishJoined, primaryDestination]);

  // The name draft belongs to the person editing it. An agent can set a name through the Account Action.
  const invokeJoined = async (destination: 'team' | 'setup') => {
    if (!focused.current || !accountExecution.isCurrent()) return false;
    const outcome = await continueJoined(destination);
    if (outcome === 'blocked') {
      return { ok: false as const, code: 'unavailable' as const, errorCode: 'current_ui_navigation_unavailable' };
    }
    return outcome !== 'retired';
  };
  useCurrentUiContextLocalCommands(isFocused && accountExecution.ready && !hasNameDraft && !opening ? [
    { key: OPEN_TEAM_ACTION_ID, title: openTeamLabel, invoke: () => invokeJoined('team') },
    ...(setup ? [
      { key: 'team-joined-setup', title: setup.label, invoke: () => invokeJoined('setup') },
    ] : []),
  ] : [], { contextKey: props.result.teamId });

  // The page heading already says "You've joined <Team>" (the family head and its title), so this body is
  // what comes next: what the Team gives, the name colleagues see, then the family's answer: one primary and, when
  // the Team shares something to set up, the other way on as the quiet second. Setup is offered, never required:
  // Home keeps the offer.
  const { theme } = useUnistyles();
  const pending = opening ? continuationDestination.current : null;
  return (
    <View testID={props.testID} style={styles.body}>
      {props.summary ?? (props.setupContinuation && props.accountScope ? (
        <TeamJoinedSummaryForTeam
          testID="team-join-joined-summary"
          scope={props.accountScope}
          teamId={props.result.teamId}
          onSetupOffer={onSetupOffer}
        />
      ) : null)}
      {asksName ? (
        <AccountNameField
          testID={`${props.testID}-name-field`}
          value={name}
          onChangeText={(next) => {
            setNameError(null);
            setName(next);
          }}
          supportingText={t('teams.join.nameStepReason')}
          error={nameError}
          autoFocus={autoFocus}
          editable={!opening}
          returnKeyType="go"
          onSubmitEditing={continuePrimary}
        />
      ) : null}
      {props.setupContinuation ? (
        // What the Team gives ends here; the way on starts below the hairline (lab L1 Joined).
        <HappierDivider color={theme.colors.border.default} decorative testID={`${props.testID}-divider`} />
      ) : null}
      <FlowSurfaceActions
        placement="column"
        primary={{
          testID: `${props.testID}-action`,
          label: setup && primaryDestination === 'setup' ? setup.label : openTeamLabel,
          onPress: continuePrimary,
          disabled: opening,
          loading: pending === primaryDestination,
        }}
        secondary={!setup ? undefined : primaryDestination === 'setup' ? {
          testID: `${props.testID}-open-team`,
          label: openTeamLabel,
          onPress: () => finishJoined('team'),
          disabled: opening,
          loading: pending === 'team',
        } : {
          testID: `${props.testID}-setup`,
          label: setup.label,
          onPress: () => finishJoined('setup'),
          disabled: opening,
          loading: pending === 'setup',
        }}
      />
    </View>
  );
}

const OPEN_TEAM_ACTION_ID = 'team-joined-open';

const styles = StyleSheet.create((theme) => ({
  body: {
    gap: theme.space.s20,
  },
}));
