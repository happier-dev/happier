import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierFlowResultLine,
  HappierRadioChoiceList,
  HAPPIER_CHOICE_ROW_METRICS,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';

import { SavedSshHostNotice } from '@/components/onboarding/checklists/remoteSsh/SavedSshHostNotice';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { resolveHomeDeviceOnlyAddress, resolveHomeNameOrHost, useHomeDisplayName } from '@/components/settings/server/homeDisplayName';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CopyValueField } from '@/components/ui/copy/CopyValueField';
import { FactStrip } from '@/components/ui/lists/FactStrip';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { ModalCardFooterActions, type ModalCardFlowBack } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useIsBottomSheet } from '@/modal/components/card/sheetDragDismiss';
import type { CustomModalInjectedProps } from '@/modal/types';
import { toServerUrlDisplay } from '@/sync/domains/server/url/serverUrlDisplay';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import {
  JourneyPanePresentationContext,
  PaneConfirmed,
  type JourneyPanePrimary,
} from '../journeys/alreadyUse/journeyPaneKit';
import {
  ADD_HOME_FLOW_STEPS,
  resolveAddHomeFlowChoices,
  resolveAddHomeFlowStep,
  type AddHomeFlowChoice,
  type AddHomePath,
  type AddHomePathAvailability,
  type ServerHomePlace,
} from './addHomeFlowModel';
import { ConnectedHomeActionFailure, useConnectedHomeActions } from './ConnectedHomePane';
import type { useAddHomeFlow } from './useAddHomeFlow';

type AddHomeFlow = ReturnType<typeof useAddHomeFlow>;
type SetupHeading = Readonly<{ title: string; subtitle: string }>;
type SetupBack = Readonly<{ hidden?: boolean; onPress?: () => void }>;
export type AddHomePathPresentation = Readonly<{
  glyph: React.ReactNode;
  title: string;
  subtitle: string;
}>;

/** What the sheet's panes hand up to it: their primary, an SSH set-up's heading and Back, and the chosen place. */
export function useAddHomeSheetSlots() {
  const [primary, setPrimary] = React.useState<JourneyPanePrimary | null>(null);
  const [setupHeading, setSetupHeading] = React.useState<SetupHeading | null>(
    null,
  );
  const [setupBack, setSetupBack] = React.useState<SetupBack | null>(null);
  const [place, setPlace] = React.useState<ServerHomePlace>('thisComputer');
  // The way the person signed in to the Home just added, for the result's facts.
  const [signedInWith, setSignedInWith] = React.useState<string | null>(null);
  // What an SSH set-up could not do to its saved host, for the result: the set-up's own pane is gone by then.
  const [savedHostNotice, setSavedHostNotice] = React.useState<string | null>(null);
  return {
    savedHostNotice,
    setSavedHostNotice,
    signedInWith,
    setSignedInWith,
    primary,
    setPrimary,
    setupHeading,
    setSetupHeading,
    setupBack,
    setSetupBack,
    place,
    setPlace,
  };
}
export type AddHomeSheetSlots = ReturnType<typeof useAddHomeSheetSlots>;

function choiceOfPath(
  path: AddHomePath,
  place: ServerHomePlace,
): AddHomeFlowChoice {
  return path === 'server_home' ? `server_home.${place}` : path;
}

/**
 * Add a Home as a flow sheet (FLOW-GRAMMAR-DECISIONS-1203; lab coherence-map-r2-1203 `home-*`): Where (every path
 * a choice row, the chosen one holding its pane), Set up (an SSH set-up past its first form), Sign in (a Home's own
 * ways in), and the result for a Home this device did not switch to. The panes stay the Add a Home form's; this
 * draws the sheet's head, rows and footer around them.
 */
export function HomeAddFlowSheet(
  props: Readonly<{
    testID: string;
    flow: AddHomeFlow;
    slots: AddHomeSheetSlots;
    /** The server Home's places this computer admits (`useServerHomePlaces`). */
    places: readonly ServerHomePlace[];
    presentPath: (
      path: AddHomePathAvailability['id'],
      glyphSize: number,
    ) => AddHomePathPresentation;
    /** The chosen path's pane (in the sheet's presentation), and a notice above it. */
    pane: React.ReactNode;
    notice: React.ReactNode;
    setChrome: NonNullable<CustomModalInjectedProps['setChrome']>;
    onClose: () => void;
    onFocusedHome?: () => void;
    onShowAllHomes?: () => void;
  }>,
) {
  const { flow, slots, setChrome, onClose } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const connected =
    flow.completion?.kind === 'connected' ? flow.completion.profile : null;
  const settingUp = slots.setupHeading !== null;
  const step = resolveAddHomeFlowStep({
    pane: flow.pane.pane,
    connected: connected !== null,
    settingUp,
  });
  const chosen = choiceOfPath(
    flow.pane.pane === 'home_sign_in' ? 'direct' : flow.pane.pane,
    slots.place,
  );
  const choices = React.useMemo(
    () => resolveAddHomeFlowChoices(flow.paths, props.places),
    [flow.paths, props.places],
  );

  const { choosePath } = flow;
  const { setPlace } = slots;
  const choose = React.useCallback(
    (choice: AddHomeFlowChoice) => {
      if (
        choice === 'server_home.thisComputer' ||
        choice === 'server_home.ssh'
      ) {
        setPlace(choice === 'server_home.ssh' ? 'ssh' : 'thisComputer');
        choosePath('server_home');
        return;
      }
      choosePath(choice);
    },
    [choosePath, setPlace],
  );

  // Setting up on this computer has no fields: its row says what it does and the footer starts it. Its pane only
  // publishes that primary (and a policy notice when one applies), so it stands under the rows, not in an empty detail.
  const paneUnderRows = chosen === 'server_home.thisComputer';
  const glyphSize = HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx;
  const { presentPath } = props;
  const options = choices.map(
    (choice): HappierRadioChoiceOption<AddHomeFlowChoice> => {
      const detail =
        choice === chosen && !paneUnderRows ? (
          <JourneyPanePresentationContext.Provider value="sheet">
            {props.notice}
            {props.pane}
          </JourneyPanePresentationContext.Provider>
        ) : undefined;
      if (
        choice === 'server_home.thisComputer' ||
        choice === 'server_home.ssh'
      ) {
        const ssh = choice === 'server_home.ssh';
        return {
          id: choice,
          title: t(
            ssh ? 'addFlows.homeOverSsh' : 'addFlows.homeOnThisComputer',
          ),
          description: t(
            ssh
              ? 'addFlows.homeOverSshSubtitle'
              : 'addFlows.homeOnThisComputerSubtitle',
          ),
          leading: (
            <Icon
              name={ssh ? 'hard-drives' : 'laptop'}
              size={glyphSize}
              color={theme.colors.text.primary}
            />
          ),
          detail,
        };
      }
      const presentation = presentPath(choice, glyphSize);
      return {
        id: choice,
        title: presentation.title,
        description: presentation.subtitle,
        leading: presentation.glyph,
        detail,
      };
    },
  );

  // The footer reads the latest press handler; it changes only when what it shows changes.
  const primaryRef = React.useRef(slots.primary);
  primaryRef.current = slots.primary;
  const primaryLabel = slots.primary?.label ?? null;
  const primaryDisabled = slots.primary?.disabled === true;
  const primaryLoading = slots.primary?.loading === true;
  const sshChosen = step === 'where' && chosen === 'server_home.ssh';
  // A Home just set up had no address page before its sign-in, so there is none to go back to.
  const signInHasPrevious =
    flow.pane.pane === 'home_sign_in' && flow.pane.address !== undefined;
  const hasBack =
    (step === 'sign_in' && signInHasPrevious) ||
    (step === 'set_up' &&
      slots.setupBack !== null &&
      !slots.setupBack.hidden &&
      slots.setupBack.onPress !== undefined);
  // The footer's quiet line: what the step's primary does or keeps (the pane's own, else the chosen place's).
  const footerNote =
    slots.primary?.note ??
    (sshChosen
      ? t('addFlows.homeSshNote')
      : step === 'where' && chosen === 'server_home.thisComputer'
        ? t('addFlows.homeThisComputerNote')
        : null);
  const testID = props.testID;
  // A phone sheet draws no Cancel (its close and drag dismiss it): with nothing else to show it has no footer.
  const phoneSheet = useIsBottomSheet();
  const emptyOnPhone = phoneSheet && primaryLabel === null && footerNote === null;
  const flowFooter = React.useMemo(
    () =>
      step === 'result' || emptyOnPhone ? null : (
        <ModalCardFooterActions
          note={footerNote}
          // A step with Back pairs it with the primary (the head's close still dismisses); the first step's way out is Cancel.
          cancel={
            hasBack ? undefined : { onPress: onClose, testID: `${testID}.cancel` }
          }
        >
          {primaryLabel !== null ? (
            <RoundButton
              testID={`${testID}.primary`}
              title={primaryLabel}
              disabled={primaryDisabled}
              loading={primaryLoading}
              onPress={() => {
                void primaryRef.current?.onPress();
              }}
            />
          ) : null}
        </ModalCardFooterActions>
      ),
    [
      emptyOnPhone,
      footerNote,
      hasBack,
      onClose,
      primaryDisabled,
      primaryLabel,
      primaryLoading,
      step,
      testID,
    ],
  );

  const { back } = flow;
  const setupBackPress =
    slots.setupBack && !slots.setupBack.hidden
      ? (slots.setupBack.onPress ?? null)
      : null;
  const flowBack = React.useMemo(
    (): ModalCardFlowBack | undefined =>
      // Back holds still while the step's primary is running (a sign-in in flight).
      step === 'sign_in' && signInHasPrevious
        ? { onPress: back, testID: `${testID}.back`, disabled: primaryLoading }
        : step === 'set_up' && setupBackPress
          ? { onPress: setupBackPress, testID: `${testID}.back`, disabled: primaryLoading }
          : undefined,
    [back, primaryLoading, setupBackPress, signInHasPrevious, step, testID],
  );

  // The Home by its name, which its answer can still bring; an unnamed Home by its host.
  const signInProfile =
    flow.pane.pane === 'home_sign_in' ? flow.pane.profile : null;
  const signInHomeName = useHomeDisplayName(signInProfile);
  const title =
    step === 'where'
      ? t('addFlows.whereHomeTitle')
      : step === 'set_up'
        ? (slots.setupHeading?.title ?? '')
        : step === 'sign_in'
          ? t('addFlows.homeSignInTitle', {
              home: signInHomeName ?? resolveHomeNameOrHost(signInProfile),
            })
          : '';
  const subtitle =
    step === 'where'
      ? t('addFlows.whereHomeSubtitle')
      : step === 'set_up'
        ? (slots.setupHeading?.subtitle ?? '')
        : step === 'sign_in'
          ? t('addFlows.homeSignInSubtitle')
          : '';

  React.useLayoutEffect(() => {
    if (step === 'result') return;
    setChrome({
      kind: 'card',
      header: 'question',
      screenKey: step,
      title,
      subtitle,
      headerTop: (
        <WizardStepDots
          kind="flow"
          currentStepIndex={ADD_HOME_FLOW_STEPS.indexOf(step)}
          stepCount={ADD_HOME_FLOW_STEPS.length}
        />
      ),
      footer: flowFooter,
      ...(flowBack ? { back: flowBack } : {}),
    });
  }, [flowBack, flowFooter, setChrome, step, subtitle, title]);

  if (connected) {
    return (
      <AddHomeSheetResult
        testID={testID}
        profile={connected}
        flow={flow}
        setChrome={setChrome}
        onClose={onClose}
        onFocusedHome={props.onFocusedHome}
        onShowAllHomes={props.onShowAllHomes}
        signedInWith={slots.signedInWith}
        savedHostNotice={slots.savedHostNotice}
        gutter={gutter}
      />
    );
  }
  if (step === 'sign_in') {
    return (
      <View
        testID={`${testID}.${flow.pane.pane}`}
        style={[styles.body, { paddingHorizontal: gutter }]}
      >
        {/* A step's choice rows and fields (Sign in's ways) are the shared parts, in core's presentation scope. */}
        <CorePluginUiPresentationScope>
          <JourneyPanePresentationContext.Provider value="sheet">
            {props.notice}
            {props.pane}
          </JourneyPanePresentationContext.Provider>
        </CorePluginUiPresentationScope>
      </View>
    );
  }
  return (
    <View
      testID={`${testID}.${flow.pane.pane}`}
      style={[styles.body, { paddingHorizontal: gutter }]}
    >
      {/* The rows and fields are the shared parts: they take core's type and inks from its presentation scope. */}
      <CorePluginUiPresentationScope>
        <HappierRadioChoiceList<AddHomeFlowChoice>
          presentation="rows"
          theme={pluginTheme}
          testIDPrefix={`${testID}.choice`}
          accessibilityLabel={t('addFlows.whereHomeTitle')}
          value={chosen}
          onChange={choose}
          options={options}
          // An SSH set-up goes on in the same pane: the rows around it go, its form and its run stay.
          detailOnly={step === 'set_up'}
        />
      </CorePluginUiPresentationScope>
      {paneUnderRows ? (
        <JourneyPanePresentationContext.Provider value="sheet">{props.pane}</JourneyPanePresentationContext.Provider>
      ) : null}
    </View>
  );
}

/**
 * The result (lab home-signin-1204 s7, grammar §9): every dot done, the Home's name as the title, then its address as
 * the hero (a field with Copy) and the plain facts the flow knows, and the two ways on in the footer.
 */
function AddHomeSheetResult(
  props: Readonly<{
    testID: string;
    profile: ServerProfile;
    flow: AddHomeFlow;
    setChrome: NonNullable<CustomModalInjectedProps['setChrome']>;
    onClose: () => void;
    onFocusedHome?: () => void;
    onShowAllHomes?: () => void;
    signedInWith: string | null;
    savedHostNotice: string | null;
    gutter: number;
  }>,
) {
  const { theme } = useUnistyles();
  const { profile, flow, setChrome, testID } = props;
  const { onShowAllHomes, onClose } = props;
  const actions = useConnectedHomeActions({
    profile,
    onOpen: () => flow.openConnectedHome(profile),
    onOpened: props.onFocusedHome ?? onClose,
    onShowAllHomes: async () => {
      await flow.showAllHomes();
      (onShowAllHomes ?? onClose)();
    },
  });
  const actionsRef = React.useRef(actions);
  actionsRef.current = actions;
  // Canonical on purpose, unlike the display readers (`resolveHomeDisplayAddress`): this field is
  // copied to reach the Home from other devices, so it must stay the address they can use, not the one
  // this device kept.
  const address = toServerUrlDisplay(
    profile.canonicalServerUrl ?? profile.serverUrl,
  );
  // After a Keep, this device connects somewhere else than the field says: say so once, under the field.
  const connectionAddress = resolveHomeDeviceOnlyAddress(profile);
  const { opening, failure } = actions;
  // The Home by its name; an unnamed Home is "your Home", and its address appears once, in the field.
  const name = useHomeDisplayName(profile);
  const buttonHome = name ?? t('common.homeProductName');
  React.useLayoutEffect(() => {
    setChrome({
      kind: 'card',
      header: 'question',
      screenKey: 'result',
      // The result heads with the failed command when it has a cause to show.
      title: failure?.title ?? (name ? t('addFlows.homeReady', { home: name }) : t('addFlows.homeReadyUnnamed')),
      // null, not undefined: the chrome merge keeps an undefined subtitle's earlier ready line.
      subtitle: failure ? null : name ? t('homeAdd.connectedToHome', { home: name }) : t('addFlows.homeConnectedUnnamed'),
      headerTop: (
        <HappierFlowResultLine
          stepCount={ADD_HOME_FLOW_STEPS.length}
          colors={{
            ink: theme.colors.text.primary,
            faint: theme.colors.border.strong,
          }}
        />
      ),
      footer: (
        <ModalCardFooterActions>
          <RoundButton
            testID="add-home.show-all-homes"
            display="secondary"
            title={t('homeAdd.showAllHomes')}
            disabled={opening}
            onPress={() => {
              void actionsRef.current.showAll();
            }}
          />
          <RoundButton
            testID="add-home.open-home"
            title={t('homeAdd.openHome', { home: buttonHome })}
            loading={opening}
            onPress={() => {
              void actionsRef.current.open();
            }}
          />
        </ModalCardFooterActions>
      ),
    });
  }, [buttonHome, name, failure, opening, setChrome, theme]);
  const facts = props.signedInWith
    ? [{ key: 'signedInWith', label: t('addFlows.resultSignedInWith'), value: props.signedInWith }]
    : [];
  return (
    <View style={[styles.result, { paddingHorizontal: props.gutter }]}>
      <CopyValueField
        testID="add-home.address"
        // Lab s7: the Home's connected dot before its address.
        leading={failure ? undefined : <PaneConfirmed label={t('status.connected')} dotOnly />}
        value={address}
        accessibilityLabel={connectionAddress ? t('homeAdd.sharedAddressLabel') : t('setupOnboarding.homeAddressStep.title')}
      />
      {connectionAddress ? (
        <Text testID="add-home.kept-address-note" variant="body" style={{ color: theme.colors.text.secondary }}>
          {t('homeAdd.keptAddressNote', { address: connectionAddress })}
        </Text>
      ) : null}
      {facts.length > 0 ? (
        <FactStrip testID="add-home.facts" facts={facts} layout="columns" />
      ) : null}
      <SavedSshHostNotice testID="add-home.saved-host-notice" notice={props.savedHostNotice} />
      <ConnectedHomeActionFailure failure={failure} />
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // One block per step (the rows, or a step's pane): no gap, so a pane that draws nothing adds no space.
  body: {
    minWidth: 0,
  },
  // The address on the column's edge, then its facts, a group apart.
  result: {
    minWidth: 0,
    gap: theme.space.s16,
  },
}));
