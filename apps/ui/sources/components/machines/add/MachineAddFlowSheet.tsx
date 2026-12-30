import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HappierField,
  HappierRadioChoiceList,
  HAPPIER_CHOICE_ROW_METRICS,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';

import { HomePairingPanel } from '@/components/auth/pairing/HomePairingPanel';
import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { ONE_OFF_FLOW_STEP_COUNT } from '@/components/settings/machines/managed/ManagedOneOffMachineFlow';
import { RemoteSshChecklistPromptCard } from '@/components/onboarding/checklists/remoteSsh/RemoteSshChecklistPromptCard';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { SshCredentialsFields } from '@/components/ssh/SshCredentialsFields';
import { useSshHostKeyTrustSheet } from '@/components/ssh/SshHostKeyTrustSheet';
import type { RemoteSshBootstrapPrompt } from '@/components/systemTasks/remoteSshBootstrap/useRemoteSshBootstrapTask';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  OsCommandBlock,
  type CommandOs,
} from '@/components/ui/code/blocks/OsCommandBlock';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Text } from '@/components/ui/text/Text';
import {
  ModalCardFooterActions,
  type ModalCardFlowBack,
} from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useServerScopedMachineLabel } from '@/sync/store/hooks';
import { t } from '@/text';

import {
  updateMachineAddFlowDraft,
  useMachineAddFlowDraftSelector,
} from './machineAddFlowStore';
import type { MachineAddPathId } from './machineAddPaths';
import {
  MachineAddApprovalNotice,
  MachineAddFailureNotice,
  MachineAddStepList,
  MachineArrivedCard,
  MachineCertificateFilesNote,
  MachineNotSeeingNotice,
  MachineWatchLine,
} from './MachineAddPanes';
import type { useMachineAddFlow } from './useMachineAddFlow';

type Flow = ReturnType<typeof useMachineAddFlow>;
type Way = MachineAddPathId | 'create';
type Step = 'which' | 'connect';
/** Which machine joins, then how it connects (its command, its setup or the machine that joined). */
export const MACHINE_ADD_FLOW_STEPS: readonly Step[] = ['which', 'connect'];
export type MachineAddSheetPurpose = 'session' | 'machine';
type UseMachine = (
  machine: Readonly<{ machineId: string; serverId: string }>,
) => void;

const WAY_ICON: Readonly<Record<Way, IconName>> = {
  thisComputer: 'laptop',
  ssh: 'hard-drives',
  anotherComputer: 'desktop',
  create: 'cloud',
};

const OS_LABEL_KEY = {
  macos: 'setupOnboarding.handoffPlatformMacosLabel',
  linux: 'setupOnboarding.handoffPlatformLinuxLabel',
  windows: 'setupOnboarding.handoffPlatformWindowsLabel',
} as const satisfies Readonly<Record<CommandOs, string>>;

function setCreating(next: boolean): void {
  updateMachineAddFlowDraft((draft) =>
    draft.creating === next ? draft : { ...draft, creating: next },
  );
}

/** The one quiet fact under the ways: what it costs and which systems can join that way. */
function wayNote(way: Way | null): string | null {
  if (way === 'ssh') return `${t('addFlows.free')} · ${t('addFlows.osUnix')}`;
  if (way === 'anotherComputer')
    return `${t('addFlows.free')} · ${t('addFlows.osAny')}`;
  return null;
}

/**
 * Add a machine as a flow sheet (lab machine-pick-1204 `n-1`…`n-3`, the grammar of Deploy's "Connect a server"):
 * "Which machine should join?" with each way a choice row, the chosen one opening its fields in place; then the
 * way's own step: the command and its watch, the setup it runs, and the machine that joined, with Use and Add
 * another in the footer. Everything comes from the one Add a machine owner (`useMachineAddFlow`); this draws the
 * sheet's head, rows and footer around it. A wide Add a machine page hosts the same flow (`MachineAddFlowPage`).
 */
export function MachineAddFlowSheet(
  props: Readonly<{
    testID: string;
    flow: Flow;
    /** `session`: opened from a picker, so the machine is for the Session being written. */
    purpose: MachineAddSheetPurpose;
    /** This Home's Account allows Create one. */
    canCreate: boolean;
    setChrome: NonNullable<CustomModalInjectedProps['setChrome']>;
    /** The first step's Back closes the sheet; absent (a page, whose header keeps Discard), that step has no Back. */
    onClose?: () => void;
    /** A machine joined and the person chose to use it. */
    onUseMachine: UseMachine;
    /** Create one continues in the one-off machine flow. */
    onCreate?: () => void;
    /** A link named the way: a way that joins by its command opens on that command (SSH keeps its fields first). */
    startOnWay?: boolean;
  }>,
) {
  const { flow, setChrome, onClose, testID } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const gutter = useFlowSheetGutterPx();
  const creating = useMachineAddFlowDraftSelector((draft) => draft.creating);
  const offerCreate = props.canCreate && props.onCreate !== undefined;
  const chosen: Way | null = creating && offerCreate ? 'create' : flow.path;
  const [chosenStep, setStep] = React.useState<Step>(() =>
    flow.run || flow.arrived || (chosen !== 'create' && flow.watch.status === 'watching')
      ? 'connect'
      : 'which',
  );
  // The linked way settles after the flow resolves its paths, so it is applied once, when it first resolves.
  const linkedWaySettled = React.useRef(props.startOnWay !== true);
  React.useEffect(() => {
    if (linkedWaySettled.current || chosen === null) return;
    linkedWaySettled.current = true;
    if (chosen !== 'create' && chosen !== 'ssh' && flow.paths.find((path) => path.id === chosen)?.runs === 'command') {
      setStep('connect');
    }
  }, [chosen, flow.paths]);
  // A running setup or a machine that joined is always the second step's.
  const step: Step = flow.arrived || flow.run?.running ? 'connect' : chosenStep;
  const host = flow.ssh.draft.host.trim();
  const thisComputer =
    flow.paths.find((path) => path.id === 'thisComputer') ?? null;
  const connectedName = useServerScopedMachineLabel(
    flow.serverId,
    thisComputer?.connectedMachineId ?? null,
  );

  const { choosePath } = flow;
  const choose = React.useCallback(
    (way: Way) => {
      if (way === 'create') {
        setCreating(true);
        return;
      }
      setCreating(false);
      choosePath(way);
    },
    [choosePath],
  );

  const glyphSize = HAPPIER_CHOICE_ROW_METRICS.leadingMarkPx;
  const glyph = (way: Way) => (
    <Icon
      name={WAY_ICON[way]}
      size={glyphSize}
      color={theme.colors.text.primary}
    />
  );
  const options: HappierRadioChoiceOption<Way>[] = flow.paths.map(
    (path): HappierRadioChoiceOption<Way> => {
      switch (path.id) {
        case 'thisComputer':
          return {
            id: path.id,
            title: t('addFlows.pathThisComputerTitle'),
            // Already a machine of this Home: nothing to connect, so the row stays for reference only.
            description: path.connectedMachineId
              ? t('addFlows.thisMachineConnected', {
                  machine: connectedName ?? t('addFlows.subjectThisComputer'),
                })
              : path.runs === 'task'
                ? t('addFlows.pathThisComputerTask')
                : t('addFlows.pathThisComputerCommand'),
            disabled: Boolean(path.connectedMachineId),
            leading: glyph(path.id),
          };
        case 'ssh':
          return {
            id: path.id,
            title: t('addFlows.pathSshTitle'),
            description: t('addFlows.pathSshSubtitle'),
            leading: glyph(path.id),
            detail:
              chosen === 'ssh' ? (
                <View style={styles.detail}>
                  <SshCredentialsFields
                    testIDPrefix={`${testID}.ssh`}
                    layoutVariant="flow"
                    value={flow.ssh.draft}
                    onChange={flow.ssh.setDraft}
                    supportedAuthModes={flow.ssh.supportedAuthModes}
                    privateKeyMaterial={flow.ssh.privateKeyMaterial}
                    onChangePrivateKeyMaterial={flow.ssh.setPrivateKeyMaterial}
                  />
                  {flow.ssh.hostError ? (
                    <Text
                      accessibilityRole="alert"
                      variant="meta"
                      style={{
                        color: theme.colors.state.danger.textForeground,
                      }}
                    >
                      {flow.ssh.hostError}
                    </Text>
                  ) : null}
                </View>
              ) : undefined,
          };
        case 'anotherComputer':
          return {
            id: path.id,
            title: t('addFlows.pathAnotherTitle'),
            description: t('addFlows.pathAnotherSubtitle'),
            leading: glyph(path.id),
          };
      }
    },
  );
  if (offerCreate) {
    options.push({
      id: 'create',
      title: t('managedMachines.add.createPath'),
      description: t('managedMachines.add.createPathSubtitle'),
      leading: glyph('create'),
    });
  }

  // What the first step's primary does for the chosen way: connect over SSH, run a setup, or show its command.
  const chosenPath =
    chosen && chosen !== 'create'
      ? (flow.paths.find((path) => path.id === chosen) ?? null)
      : null;
  const { startSsh, startThisComputer } = flow;
  const sshReady = chosenPath?.runs === 'task' ? flow.ssh.ready : flow.ssh.draftReady;
  const { onCreate } = props;
  const primary = React.useMemo((): Readonly<{
    label: string;
    disabled: boolean;
    onPress: () => void;
  }> | null => {
    if (chosen === 'create')
      return {
        label: t('common.continue'),
        disabled: false,
        onPress: () => onCreate?.(),
      };
    if (!chosenPath || chosenPath.connectedMachineId) return null;
    if (chosenPath.id === 'ssh') {
      return {
        label: host
          ? t('addFlows.connectHost', { host })
          : t('common.continue'),
        disabled: !sshReady || flow.approval.approvalPending,
        onPress: () => {
          if (chosenPath.runs === 'task') startSsh();
          setStep('connect');
        },
      };
    }
    if (chosenPath.id === 'thisComputer' && chosenPath.runs === 'task') {
      return {
        label: t('addFlows.setUpThisComputer'),
        disabled: flow.thisComputer.kind !== 'ready',
        onPress: () => {
          startThisComputer();
          setStep('connect');
        },
      };
    }
    return {
      label: t('common.continue'),
      disabled: false,
      onPress: () => setStep('connect'),
    };
  }, [
    chosen,
    chosenPath,
    flow.approval.approvalPending,
    flow.thisComputer.kind,
    host,
    onCreate,
    sshReady,
    startSsh,
    startThisComputer,
  ]);

  // Another machine can join by a Home link instead of its command; the pairing panel is that carrier, in place.
  const [useLink, setUseLink] = React.useState(false);
  const backToWhich = React.useCallback(() => {
    setUseLink(false);
    setStep('which');
  }, []);
  const arrived = flow.arrived;
  const run = flow.run;
  const approvalPending = flow.approval.approvalPending;
  const { onUseMachine, purpose } = props;
  const { addAnother, cancel, retry } = flow;
  const primaryRef = React.useRef(primary);
  primaryRef.current = primary;

  const whichTitle = t('addFlows.whichMachineTitle');
  const connectTitle =
    chosen === 'ssh'
      ? run
        ? t('addFlows.sshRunningTitle', { host })
        : t('addFlows.connectHost', { host })
      : chosen === 'thisComputer'
        ? t('addFlows.connectThisMachineTitle')
        : t('addFlows.connectAnotherTitle');
  // A lead that says "run this" belongs only above a command there is to run (null clears the merged chrome's).
  const commandShown =
    Boolean(flow.commands?.[flow.os]) &&
    !flow.remoteHomeUnavailable &&
    !(chosen === 'anotherComputer' && useLink);
  const connectSubtitle =
    approvalPending || (!run && chosenPath?.runs === 'command' && !commandShown)
      ? null
      : chosen === 'ssh'
      ? run
        ? t('addFlows.sshRunningLead')
        : t('addFlows.sshLeadCommand', { home: flow.homeName })
      : chosen === 'thisComputer'
        ? chosenPath?.runs === 'task'
          ? t('addFlows.thisComputerTaskLead', {
              machine: t('addFlows.pathThisComputerTitle'),
              home: flow.homeName,
            })
          : t('addFlows.thisComputerCommandLead', { home: flow.homeName })
        : t('addFlows.anotherLead', { home: flow.homeName });
  const title = step === 'which' ? whichTitle : connectTitle;
  const subtitle =
    step === 'which'
      ? purpose === 'session'
        ? t('addFlows.whichMachineSubtitleSession', { home: flow.homeName })
        : t('addFlows.whichMachineSubtitle', { home: flow.homeName })
      : connectSubtitle;

  const primaryLabel = primary?.label ?? null;
  const primaryDisabled = primary?.disabled === true;
  const running = run?.running === true;
  const failed = run?.failure != null;
  const footer = React.useMemo(() => {
    if (step === 'which') {
      return (
        <ModalCardFooterActions note={wayNote(chosen)}>
          {primaryLabel !== null ? (
            <RoundButton
              testID={`${testID}.primary`}
              title={primaryLabel}
              disabled={primaryDisabled}
              onPress={() => {
                primaryRef.current?.onPress();
              }}
            />
          ) : null}
        </ModalCardFooterActions>
      );
    }
    if (arrived) {
      return (
        <ModalCardFooterActions>
          <RoundButton
            testID={`${testID}.addAnother`}
            display="secondary"
            title={t('addFlows.machineAddAnother')}
            onPress={() => {
              void addAnother().then(() => setStep('which'));
            }}
          />
          <RoundButton
            testID={`${testID}.primary`}
            title={t('addFlows.machineUse', { machine: arrived.name })}
            onPress={() =>
              onUseMachine({
                machineId: arrived.machineId,
                serverId: flow.serverId,
              })
            }
          />
        </ModalCardFooterActions>
      );
    }
    if (run) {
      return (
        <ModalCardFooterActions>
          {running ? (
            <RoundButton
              testID={`${testID}.cancelSetup`}
              display="secondary"
              title={t('addFlows.cancelSetup')}
              onPress={() => {
                void cancel();
              }}
            />
          ) : null}
          {failed ? (
            <RoundButton
              testID={`${testID}.primary`}
              title={t('common.retry')}
              onPress={retry}
            />
          ) : null}
        </ModalCardFooterActions>
      );
    }
    return (
      <ModalCardFooterActions
        note={t('addFlows.backReturnsTo', { step: whichTitle })}
      />
    );
  }, [
    addAnother,
    arrived,
    cancel,
    chosen,
    failed,
    flow.serverId,
    onUseMachine,
    primaryLabel,
    primaryDisabled,
    retry,
    run,
    running,
    step,
    testID,
    whichTitle,
  ]);
  const flowBack = React.useMemo(
    (): ModalCardFlowBack | undefined =>
      step === 'which'
        ? onClose ? { onPress: onClose, testID: `${testID}.back` } : undefined
        : !arrived && !running
          ? { onPress: backToWhich, testID: `${testID}.stepBack` }
          : undefined,
    [arrived, backToWhich, onClose, running, step, testID],
  );

  React.useLayoutEffect(() => {
    setChrome({
      kind: 'card',
      header: 'question',
      screenKey: step,
      title,
      subtitle,
      headerTop: (
        <WizardStepDots
          kind="flow"
          currentStepIndex={MACHINE_ADD_FLOW_STEPS.indexOf(step)}
          // Create one continues into the one-off flow's two steps: from here it is a three-step flow.
          stepCount={chosen === 'create' ? 1 + ONE_OFF_FLOW_STEP_COUNT : MACHINE_ADD_FLOW_STEPS.length}
        />
      ),
      footer,
      ...(flowBack ? { back: flowBack } : {}),
    });
  }, [flowBack, footer, setChrome, step, subtitle, title, chosen]);

  if (step === 'which') {
    return (
      <View
        testID={`${testID}.which`}
        style={[styles.body, { paddingHorizontal: gutter }]}
      >
        <CorePluginUiPresentationScope>
          <HappierRadioChoiceList<Way>
            presentation="rows"
            theme={pluginTheme}
            testIDPrefix={`${testID}.choice`}
            accessibilityLabel={whichTitle}
            value={chosen}
            onChange={choose}
            options={options}
          />
        </CorePluginUiPresentationScope>
      </View>
    );
  }
  return (
    <View
      testID={`${testID}.connect`}
      style={[styles.body, styles.connect, { paddingHorizontal: gutter }]}
    >
      <CorePluginUiPresentationScope>
        {flow.certificateFilesNeeded && !arrived && (chosen === 'ssh' || chosen === 'anotherComputer') ? (
          <MachineCertificateFilesNote testID={`${testID}.certificateFiles`} />
        ) : null}
        {arrived ? (
          <MachineArrivedCard
            testID={`${testID}.arrived`}
            presentation="flow"
            machineId={arrived.machineId}
            serverId={flow.serverId}
            name={arrived.name}
            facts={[arrived.facts, t('addFlows.machineConnectedJustNow')]
              .filter(Boolean)
              .join(' · ')}
            next={arrived.next}
            remoteHostSaveFailure={arrived.remoteHostSaveFailure}
            onStartSession={() =>
              onUseMachine({
                machineId: arrived.machineId,
                serverId: flow.serverId,
              })
            }
            onAddAnother={() => {
              void addAnother();
            }}
          />
        ) : approvalPending ? (
          flow.approval.approvalId ? <MachineAddApprovalNotice testID={`${testID}.approval`} openApproval={flow.approval.openApproval} /> : null
        ) : run ? (
          <MachineAddRunBody testID={testID} flow={flow} run={run} />
        ) : (
          <MachineAddCommandBody
            testID={testID}
            flow={flow}
            way={chosen}
            purpose={purpose}
            useLink={useLink}
            onUseLink={(next) => {
              if (next && chosen !== 'anotherComputer') choose('anotherComputer');
              setUseLink(next);
            }}
          />
        )}
      </CorePluginUiPresentationScope>
    </View>
  );
}

/** The command a machine runs to join, the OS it was detected on, and the live watch for it (lab n-2). */
function MachineAddCommandBody(
  props: Readonly<{
    testID: string;
    flow: Flow;
    way: Way | null;
    purpose: MachineAddSheetPurpose;
    /** Another machine joins by a Home link instead of its command. */
    useLink: boolean;
    onUseLink: (useLink: boolean) => void;
  }>,
) {
  const { flow, testID, useLink, onUseLink: setUseLink } = props;
  const { theme } = useUnistyles();
  const pluginTheme = usePluginUiTheme(theme);
  const linkOffered = props.way === 'anotherComputer';
  const { startWatching } = flow;
  const pairingShown = linkOffered && useLink;
  const watchReady = pairingShown || Boolean(flow.commands?.[flow.os]);
  React.useEffect(() => {
    if (watchReady && flow.watch.status === 'idle') startWatching();
  }, [watchReady, flow.watch.status, startWatching]);
  const subject =
    props.way === 'thisComputer'
      ? t('addFlows.subjectThisComputer')
      : props.way === 'ssh'
        ? flow.ssh.draft.host.trim() || t('addFlows.subjectAnotherComputer')
        : t('addFlows.subjectAnotherComputer');
  const systems =
    props.way === 'ssh' ? t('addFlows.osUnix') : t('addFlows.osAny');
  const watchDetail =
    props.purpose === 'session'
      ? `${systems} · ${t('addFlows.messageStaysInComposer')}`
      : systems;
  const unavailable = flow.commandUnavailableMessage ? (
    <AttentionBanner
      testID={`${testID}.homeUnavailable`}
      tone="warning"
      placement="inline"
      title={flow.commandUnavailableMessage}
      details={flow.commandUnavailableDetails}
      // Only the Home's install archive is out of reach: the Home link the message names still joins.
      action={
        flow.commandUnavailableLinkJoins
          ? {
              label: t('addFlows.useHomeLinkInstead'),
              testID: `${testID}.homeUnavailable.useLink`,
              onPress: () => setUseLink(true),
            }
          : null
      }
    />
  ) : null;
  const hint = (
    <View style={styles.hint}>
      {flow.detectedOs ? (
        <Text variant="meta" style={{ color: theme.colors.text.tertiary }}>
          {t('addFlows.detectedOsNamed', {
            os: t(OS_LABEL_KEY[flow.detectedOs]),
          })}
          {linkOffered ? ' · ' : ''}
        </Text>
      ) : null}
      {linkOffered ? (
        <TextLinkButton
          testID={`${testID}.useLink`}
          size="meta"
          label={t('addFlows.useHomeLinkInstead')}
          onPress={() => setUseLink(true)}
        />
      ) : null}
      {/* Last, on its own line: the system and the link keep their place when the chosen system changes it. */}
      {flow.commandInstallsFromHome ? (
        <Text
          testID={`${testID}.commandInstallsFromHome`}
          variant="meta"
          style={styles.commandSource}
        >
          {t('addFlows.commandInstallsFromHome')}
        </Text>
      ) : null}
    </View>
  );
  if (pairingShown) {
    return (
      <>
        <HomePairingPanel
          purpose="computer"
          layout="section"
          testIDPrefix={`${testID}.pairing`}
          targetProfileId={flow.serverId}
        />
        {flow.commands && !flow.remoteHomeUnavailable ? (
          <View style={styles.hint}>
            <TextLinkButton
              testID={`${testID}.useCommand`}
              size="meta"
              label={t('addFlows.useCommandInstead')}
              onPress={() => setUseLink(false)}
            />
          </View>
        ) : null}
      </>
    );
  }
  return (
    <>
      {flow.remoteHomeUnavailable || !flow.commands ? (
        unavailable
      ) : (
        <HappierField label={t('addFlows.commandLabel')} theme={pluginTheme}>
          <OsCommandBlock
            testID={`${testID}.command`}
            presentation="field"
            commands={flow.commands}
            unavailableContent={unavailable}
            os={flow.os}
            onOsChange={flow.setOs}
            detectedOs={flow.detectedOs}
          />
          {hint}
        </HappierField>
      )}
      {flow.watch.status === 'watching' ? (
        <>
          <MachineWatchLine
            testID={`${testID}.watch`}
            subject={subject}
            homeName={flow.homeName}
            startedAtMs={flow.watch.startedAtMs}
            detail={watchDetail}
          />
          {flow.watch.notSeeing ? (
            <MachineNotSeeingNotice
              testID={`${testID}.notSeeing`}
              subject={subject}
              homeName={flow.homeName}
            />
          ) : null}
        </>
      ) : null}
    </>
  );
}

/** A setup this device runs (over SSH, or on this computer): its steps, its questions and a failure, in place. */
function MachineAddRunBody(
  props: Readonly<{
    testID: string;
    flow: Flow;
    run: NonNullable<Flow['run']>;
  }>,
) {
  const { flow, run, testID } = props;
  const sshPrompt =
    run.kind === 'ssh' ? (run.prompt as RemoteSshBootstrapPrompt | null) : null;
  const hostKeyPrompt =
    sshPrompt &&
    (sshPrompt.kind === 'ssh.trustHost' ||
      sshPrompt.kind === 'ssh.replaceHostKey')
      ? sshPrompt
      : null;
  // A server's host key is asked in the trust sheet, as the page asks it; the answer goes back through the flow.
  useSshHostKeyTrustSheet(
    hostKeyPrompt
      ? {
          host: hostKeyPrompt.host,
          keyType: hostKeyPrompt.keyType,
          fingerprint: hostKeyPrompt.fingerprint,
          existingFingerprint: hostKeyPrompt.existingFingerprint,
        }
      : null,
    (trusted) => {
      if (trusted) flow.continueSshPrompt();
      else flow.declineSshPrompt();
    },
  );
  const host = flow.ssh.draft.host.trim();
  const username = flow.ssh.draft.username.trim();
  return (
    <>
      {run.failure ? (
        <MachineAddFailureNotice
          testID={`${testID}.failure`}
          failure={run.failure}
        />
      ) : null}
      {sshPrompt && !hostKeyPrompt ? (
        <View style={styles.detail}>
          <RemoteSshChecklistPromptCard
            testID={`${testID}.prompt`}
            prompt={sshPrompt}
            password={flow.ssh.draft.password}
            isStarting={run.running}
            onChangePassword={(password) =>
              flow.ssh.setDraft({ ...flow.ssh.draft, password })
            }
          />
          <View style={styles.hint}>
            <RoundButton
              testID={`${testID}.prompt.continue`}
              size="small"
              title={t('common.continue')}
              onPress={flow.continueSshPrompt}
            />
            <RoundButton
              testID={`${testID}.prompt.decline`}
              size="small"
              display="inverted"
              title={t('common.cancel')}
              onPress={flow.declineSshPrompt}
            />
          </View>
        </View>
      ) : null}
      <MachineAddStepList
        testID={`${testID}.steps`}
        steps={run.steps}
        identity={
          run.kind === 'ssh'
            ? {
                title: username ? `${username}@${host}` : host,
                subtitle: t('addFlows.machineJoinsHome', {
                  home: flow.homeName,
                }),
              }
            : undefined
        }
      />
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  // One block per step: the rows, or the step's fields; a step that draws nothing adds no space.
  body: {
    minWidth: 0,
  },
  // The step's fields stack on one left edge, a field apart (lab `.form3`).
  connect: {
    gap: theme.space.s16,
  },
  detail: {
    gap: theme.space.s16,
  },
  hint: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'baseline',
  },
  commandSource: {
    width: '100%',
    color: theme.colors.text.tertiary,
  },
}));
