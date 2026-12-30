import * as React from 'react';
import { View } from 'react-native';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { WizardStepDots } from '@/components/onboarding/ui/WizardStepDots';
import { presentMachineAddSheet } from '@/components/machines/add/presentMachineAddSheet';
import type { ManagedMachineConfigurationRequest } from '@/components/sessions/new/components/machineSelection/ManagedMachineSelectionOffers';
import type { ManagedMachineUse } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import {
  MachineProvisionerPicker,
  type ManagedProvisionerSelection,
} from './MachineProvisionerPicker';
import { ManagedMachineConfigurationView, managedFlowIsForSession } from './ManagedMachineConfigurationView';
import type { ManagedControllerDraftSelection } from './useManagedControllerScope';

/** The one-off flow's two steps (lab machine-pick-1204 o-1 / o-2): where it runs, then only what has no default. */
const ONE_OFF_STEPS = ['where', 'start'] as const;
/** How many steps the flow adds to a host flow that continues into it (Connect a machine's "Create one"). */
export const ONE_OFF_FLOW_STEP_COUNT = ONE_OFF_STEPS.length;

/** Settings creates immediately; a composer instead consumes the reviewed draft on Send. */
export type ManagedMachineFlowRequest = Omit<ManagedMachineConfigurationRequest, 'onUse'> & {
  onUse?: ManagedMachineUse;
  createOnUse?: boolean;
  draftControllerSelection?: ManagedControllerDraftSelection;
};

/**
 * Opens the one-off flow as its own sheet, top-placed like every flow sheet (FLOW-GRAMMAR 2026-12-04: y≈40 at 1440×900),
 * so its head stays put between steps.
 */
export function presentManagedOneOffMachineFlow(request: ManagedMachineFlowRequest): void {
  Modal.show({ component: ManagedOneOffMachineFlowModal, props: request, webPlacement: 'top' });
}

/** The one-off machine flow as its own modal: New Session's "One-off machine…" and a preset's review. */
export function ManagedOneOffMachineFlowModal(
  props: CustomModalInjectedProps & ManagedMachineFlowRequest,
) {
  return <ManagedOneOffMachineFlow {...props} />;
}

function configurationIdentity(selection: ManagedProvisionerSelection): string {
  return JSON.stringify([selection.serverId, selection.provisioner,
    selection.controller?.machineId, selection.controller?.installationId]);
}

/**
 * The one "New machine" flow body: its own modal for New Session, or presented in place by a host sheet (the handoff
 * sheet, which owns its own chrome). `onClose` leaves it (the modal closes, the host returns to its own body).
 * Step one chooses where it runs (the provider catalog as choice tiles); step two starts that kind, in the same sheet.
 * A preset already says where, so it opens on step two alone.
 */
export function ManagedOneOffMachineFlow(
  props: ManagedMachineFlowRequest &
    Readonly<{
      onClose: () => void;
      /** An enclosing flow's previous step, before choosing a provider: its one step counts in the dots. */
      onBack?: () => void;
      /** A flow over a page that waits for the machine: it stays there instead of opening the machine's page. */
      onCreated?: () => void;
      /** The modal's chrome; a host sheet that presents the flow in place passes none and keeps its own. */
      setChrome?: CustomModalInjectedProps['setChrome'];
    }>,
) {
  // The review holds its own Account binding (the picker that opened it may be gone): it closes once
  // the Home is bound to a different Account, and only uses a draft while the opening Account is
  // the current one. A profile refresh that rebinds the same Account leaves it open.
  const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
  const closeRef = React.useRef(props.onClose);
  closeRef.current = props.onClose;
  const otherAccount =
    binding !== null && binding.accountId !== props.accountId;
  React.useEffect(() => {
    if (otherAccount) closeRef.current();
  }, [otherAccount]);
  // Options (`{ send: true }`) pass through unchanged to the composer's one Send.
  const use: ManagedMachineUse = (draft, options) => {
    if (!binding?.isCurrent() || binding.accountId !== props.accountId) return;
    props.onClose();
    props.onUse?.(draft, options);
  };
  const workflowPreset = props.workflowPreset;
  const fundedPreset = workflowPreset?.funding !== undefined;
  const [selected, setSelected] =
    React.useState<ManagedProvisionerSelection | null>(() =>
      fundedPreset ? { serverId: props.serverId, provisioner: '' } : props.preset
        ? {
            serverId: props.serverId,
            provisioner: buildQualifiedPluginContributionKey(
              props.preset.launch.provider,
            ),
            controller: props.preset.controller,
          }
        : props.initialConfiguration?.serverId === props.serverId
          ? props.initialConfiguration
          : null,
    );
  // Each step publishes its own footer; the sheet shows the current step's.
  const [whereFooter, setWhereFooter] = React.useState<React.ReactNode | null>(null);
  const [startFooter, setStartFooter] = React.useState<React.ReactNode | null>(null);
  // Step two stays mounted, hidden, across Back: Continue with the same kind returns to the same draft (account,
  // size, More settings), not to a fresh one.
  const [startSelection, setStartSelection] = React.useState<ManagedProvisionerSelection | null>(selected);
  const choose = React.useCallback((next: ManagedProvisionerSelection) => {
    setSelected(next);
    setStartSelection(current => current && configurationIdentity(current) === configurationIdentity(next) ? current : next);
  }, []);
  const footer = selected ? startFooter : whereFooter;
  // Back from step two returns to step one with the same kind chosen. The sheet draws it: the head's chevron on a
  // phone, the footer's quiet Back beside the primary on a wide sheet. A preset is one step, so it has none.
  const [chosen, setChosen] = React.useState<string | undefined>(undefined);
  const back = React.useMemo(() => selected && !props.preset && !fundedPreset ? {
    onPress: () => { setChosen(selected.provisioner); setSelected(null); },
    testID: 'managed-config.continuation-cancel',
  } : !props.preset && props.onBack ? {
    onPress: props.onBack,
    testID: 'managed-selection.back-to-ways',
  } : undefined, [selected, props.preset, fundedPreset, props.onBack]);
  // Step two's question names the kind it starts ("Start a Vercel sandbox"); the configurator knows the kind. After a
  // refusal it names the failure and its subtitle what that left behind (lab o-fail).
  const [heading, setHeading] = React.useState<Readonly<{ title: string; subtitle?: string }> | null>(null);
  const flowHeading = React.useCallback((title: string, subtitle?: string) => setHeading(current =>
    current?.title === title && current.subtitle === subtitle ? current : { title, subtitle }), []);
  const { setChrome } = props;
  const step: (typeof ONE_OFF_STEPS)[number] = selected ? 'start' : 'where';
  // Continued from Connect a machine, its "Which machine should join?" is step one of three.
  const leadingSteps = props.onBack ? 1 : 0;
  // A preset already says where: it is the flow's only step, so it has no dots and no Back.
  const stepCount = props.preset || fundedPreset ? 1 : leadingSteps + ONE_OFF_STEPS.length;
  const forSession = managedFlowIsForSession(props);
  React.useLayoutEffect(() => {
    if (!setChrome) return;
    setChrome({
      kind: 'card',
      header: 'question',
      screenKey: step,
      title:
        step === 'where'
          ? t(forSession ? 'managedOneOff.whereTitle' : 'managedOneOff.whereTitleMachine')
          : (heading?.title ?? t('managedMachines.picker.newMachine')),
      subtitle:
        step === 'where'
          ? t(forSession ? 'managedOneOff.whereSubtitle' : 'managedOneOff.whereSubtitleMachine')
          : heading?.subtitle ?? (workflowPreset ? t('cloudComputers.eachRunMakes') : props.creationScope === 'schedule' ? undefined : props.startsSession
            ? t('managedOneOff.startSubtitleSend')
            : t(forSession ? 'managedOneOff.startSubtitle' : 'managedOneOff.startSubtitleMachine')),
      dimensions: { size: 'md' },
      phonePresentation: 'sheet',
      scrollHost: 'bounded',
      bodyScroll: 'auto',
      closeButtonTestID: 'managed-selection.back',
      headerTop:
        stepCount > 1 ? (
          <WizardStepDots
            kind="flow"
            currentStepIndex={leadingSteps + ONE_OFF_STEPS.indexOf(step)}
            stepCount={stepCount}
          />
        ) : undefined,
      footer,
      ...(back ? { back } : {}),
    });
  }, [setChrome, step, stepCount, leadingSteps, forSession, heading, workflowPreset, props.creationScope, props.startsSession, footer, back]);
  const gutter = useFlowSheetGutterPx();
  // A kind only one of your machines can run, with none connected: the step offers Connect a machine. Inside Connect a
  // machine that is its first step; elsewhere the modal stack keeps this step for Back.
  const { onBack, serverId } = props;
  const connectMachine = React.useCallback(() => {
    if (onBack) { onBack(); return; }
    presentMachineAddSheet({ serverId, purpose: 'machine', onUseMachine: () => {} });
  }, [onBack, serverId]);
  const flow = React.useMemo(
    () =>
      setChrome
        ? { setFooter: setWhereFooter, onLeave: () => closeRef.current(), chosen }
        : undefined,
    [setChrome, chosen],
  );
  const start = startSelection ? (
    // On the flow sheet's gutter, as step one; hidden (still mounted) while step one is back in view.
    <View style={[flow ? { paddingHorizontal: gutter } : undefined, selected ? undefined : HIDDEN]}>
      <ManagedMachineConfigurationView
        key={configurationIdentity(startSelection)}
        serverId={startSelection.serverId}
        provisioner={startSelection.provisioner}
        initialController={startSelection.controller}
        presetId={props.preset?.id}
        initialConnectPurpose={startSelection.connectPurpose}
        /* Edit settings reopens a failed one-off with everything it reviewed; another kind starts fresh. */
        {...(!props.preset && startSelection === props.initialConfiguration
          ? {
              initialOptionsSelectors: props.initialConfiguration?.optionsSelectors,
              initialName: props.initialConfiguration?.name,
              initialCredentials: props.initialConfiguration?.credentials,
              initialEnrollmentIdentity: props.initialConfiguration?.enrollmentIdentity,
              initialArchiveEffect: props.initialConfiguration?.archiveEffect,
            }
          : {})}
        {...(workflowPreset ? {
          presetOnly: true,
          initialName: workflowPreset.name,
          workflowPreset: { ...workflowPreset, onSaved: (saved) => {
            if (!binding?.isCurrent() || binding.accountId !== props.accountId) return;
            props.onClose();
            workflowPreset.onSaved(saved);
          } },
        } : {})}
        onUse={!workflowPreset && props.onUse ? use : undefined}
        createOnUse={props.createOnUse}
        onCreated={props.onCreated}
        onMachineOpened={props.onClose}
        startsSession={props.startsSession}
        {...(props.creationScope ? { creationScope: props.creationScope } : {})}
        allowPrewarm={props.allowPrewarm}
        {...(flow
          ? {
              sheetFooter: setStartFooter,
              flowHeading,
              onConnectMachine: connectMachine,
            }
          : {})}
      />
    </View>
  ) : null;
  return (
    <>
      {start}
      {selected ? null : (
        // In its own sheet the step stands on the flow sheet's gutter; a host sheet keeps its own.
        <View style={flow ? { paddingHorizontal: gutter } : undefined}>
          <MachineProvisionerPicker
            serverId={props.serverId}
            draftControllerSelection={props.draftControllerSelection}
            onSelectProvisioner={choose}
            flow={flow}
          />
        </View>
      )}
    </>
  );
}

const HIDDEN = { display: 'none' } as const;
