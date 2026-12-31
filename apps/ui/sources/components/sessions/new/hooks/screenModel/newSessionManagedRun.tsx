import { presentMachineSignInFailure } from '@/components/inbox/cards/MachineSignInConfirm';
import * as React from 'react';
import { resolveManagedConfigurationCost } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';

import type { ManagedRunPresentation } from '@/components/sessions/pending/ManagedRunTranscriptSurface';
import { presentManagedCreationRun } from '@/components/settings/machines/managed/managedCreationProgressPresentation';
import { HomeSignInAddressSetup } from '@/components/settings/home/governance/HomeSignInAddressSetup';
import { readManagedHomeCreationProgress, selectManagedMachineCreationRetryAction } from '@/components/settings/machines/managed/managedMachineCreation';
import {
  isManagedCreationInterrupted,
  managedCreationStages,
} from '@/components/settings/machines/managed/managedCreationPresentation';
import type { MachineAddDevice } from '@/components/machines/add/machineAddPaths';
import { readMachineAddDevice } from '@/components/machines/add/useMachineAddPaths';
import { ManagedPresetMark } from '@/components/settings/machines/managed/useManagedProvisionerPresentation';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import {
  readManagedMachineSelectionFunding,
  readManagedMachineSelectionName,
  readManagedMachineSelectionReceipt,
} from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { t } from '@/text';

import type { NewSessionManagedMachineDraftModel } from '../newSessionScreenModelTypes';

const DEVICE_GLYPH = {
  phone: 'device-mobile',
  browser: 'globe',
  mobileBrowser: 'globe',
  desktop: 'laptop',
} as const satisfies Record<MachineAddDevice, string>;

/** The Home a created machine joins, by the name the user knows it by. */
function managedCreationHomeName(homeId: string): string {
  return resolveHomeDisplayLabel(
    listServerProfiles().find(
      (candidate) => candidate.serverIdentityId === homeId,
    ),
    homeId,
  );
}

/** Create and Install as the retained row records them (58B-U1); joining the Home is the end of Install. */
function rowStages(machine: ManagedMachineV1 | undefined, running: boolean) {
  const [create, install, join] = managedCreationStages(machine, running);
  return {
    create: create!.state,
    install:
      install!.state === 'done' && join!.state === 'done'
        ? ('done' as const)
        : install!.state === 'running' || join!.state === 'running'
          ? ('running' as const)
          : ('upcoming' as const),
  };
}

function retryOf(retry: NewSessionManagedMachineDraftModel['retryCreation']) {
  return retry === 'send' ? { retrySends: true as const } : { onRetry: retry };
}

/** Whether the made computer costs money while it runs. */
function mayBill(
  machine: ManagedMachineV1,
  receipt: ReturnType<typeof readManagedMachineSelectionReceipt>,
): boolean {
  return (
    resolveManagedConfigurationCost({
      ...(receipt ?? machine.reviewedFacts),
      provider: null,
    }).kind !== 'local'
  );
}

/**
 * The one-off creation a New Session draft holds, as the run surface directly above its composer (owner ruling
 * 2026-12-05, machine-pick-1204 G visuals). No Session exists until the machine is ready, so the draft keeps its text;
 * a failure offers Retry, Change machine, Edit settings and Cancel (which removes what the creation allocated), plus
 * Continue without setup when only an optional setup stage failed. Ready stays as its one line until the Session opens.
 */
export function presentNewSessionManagedRun(
  draft: NewSessionManagedMachineDraftModel | undefined,
): ManagedRunPresentation | null {
  const selection = draft?.selection;
  if (!draft || !selection) return null;
  const { progress } = draft;
  const removalFailed = progress.kind === 'failed' && progress.removalFailed === true;
  const made = draft.retainedMachine?.machine;
  const deleting = made?.desired === 'delete';
  // A Home refusal remains the result of Send while the Home removes the computer.
  // So does this app's own refusal of the computer the Home returned.
  const refused = deleting && readManagedHomeCreationProgress(made)?.kind === 'failed' || progress.kind === 'failed' && progress.removed === true;
  if (deleting && !refused && (progress.kind === 'idle' || progress.kind === 'failed' && !removalFailed)) return null;
  const receipt = readManagedMachineSelectionReceipt(selection);
  const machineName =
    readManagedMachineSelectionName(selection) ?? t('common.machine');
  const funding = readManagedMachineSelectionFunding(selection);
  const mark = React.createElement(ManagedPresetMark, {
    serverId: selection.selection.homeId,
    preset: { controller: receipt?.controller, launch: receipt?.launch, funding },
    size: 16,
  });
  // No controller: the app that pressed Send creates, installs and joins it, so this device must stay open (58d U5).
  const device = receipt && !receipt.controller ? readMachineAddDevice() : null;
  // A failed or interrupted creation's Cancel removes what it allocated; the draft keeps its text either way.
  const editSettings = draft.editSettings;
  const forward = {
    onChooseAnother: draft.changeMachine,
    onEditSettings: editSettings ? () => editSettings(draft.creationScope) : undefined,
    onCancel: refused ? undefined : draft.cancel,
    // Nothing runs anymore, so what the button does is delete the computer that is left.
    ...((made ? made.allocation === 'bound' || made.allocation === 'may-exist' : progress.kind === 'failed' && progress.managedId)
      ? { cancelLabel: t('common.delete') } : {}),
  };
  if (progress.kind === 'idle') {
    if (draft.preparingPreset) return { kind: 'line', label: t('common.loading'), startedAtMs: null, busy: false, onCancel: draft.cancel };
    // A creation retained with nothing running for it (the app that did the work was closed, 58b L4).
    const retained = draft.retainedMachine;
    if (!retained || !isManagedCreationInterrupted(retained.machine))
      return null;
    const run = presentManagedCreationRun(
      machineName,
      { kind: 'acquiring' },
      { localStages: rowStages(retained.machine, false) },
    );
    if (!run) return null;
    return {
      kind: 'run',
      title: t('managedMachines.creation.interruptedTitle'),
      mark,
      steps: run.steps,
      activeStepStartedAtMs: null,
      busy: false,
      failure: {
        cause: [
          t('managedMachines.creation.interruptedLead', {
            name: machineName,
            home: managedCreationHomeName(selection.selection.homeId),
          }),
          ...(funding?.kind !== 'home' && mayBill(retained.machine, receipt)
            ? [t('managedMachines.creation.interruptedMayBill')]
            : [t('managedMachines.creation.stoppedCause'), t('managedMachines.creation.interruptedWaiting')]),
        ].join(' '),
      },
      ...retryOf(draft.retryInstallation ?? draft.retryCreation),
      ...forward,
    };
  }
  // A sandbox Session's start is its own flow, already a Session (`buildSessionIsolationProgressBadge`).
  if (progress.kind === 'session_starting') return null;
  const localRecipe =
    device !== null && progress.kind === 'acquiring' && !progress.operation;
  const run = presentManagedCreationRun(
    machineName,
    progress,
    localRecipe || made && progress.kind === 'acquiring' && !progress.operation
      ? { localStages: rowStages(draft.retainedMachine?.machine, true) }
      : undefined,
  );
  if (!run) return null;
  if (progress.kind === 'acquiring' && progress.signInOpen && progress.managedId && !progress.stopping && !progress.removing) {
    // Its installation waits for the person's sign-in, which they give on the computer's page.
    const refusal = progress.signInOpen.failure && presentMachineSignInFailure(progress.signInOpen.failure);
    return {
      kind: 'run', title: t('machineSignIn.inboxTitle'), mark, busy: false, activeStepStartedAtMs: null,
      steps: run.steps.map(step => step.state === 'running' ? { ...step, state: 'pending' } : step),
      failure: { cause: refusal ? [t('machineSignIn.notConfirmed'), refusal.reason].filter(Boolean).join(' ') : t('inbox.work.rows.approvalNeeded'),
        ...(progress.signInOpen.failure ? { details: progress.signInOpen.failure.errorCode } : {}) },
      opensMachine: { serverId: selection.selection.homeId, managedId: progress.managedId },
      onCancel: draft.cancel, cancelLabel: t('managedMachines.creation.cancelAndDelete'),
    };
  }
  const stopping = progress.kind === 'acquiring' && progress.stopping === true;
  // One that joined is asked about first; before the approval nothing is made.
  const joined = Boolean(made?.enrolledMachineId) || progress.kind === 'setup_pending' || progress.kind === 'enrollment_pending' && progress.joined === true;
  // A stop says what comes next. A Start goes out as it was first sent, so the person sees that their edits are not in it.
  const removing = progress.kind === 'acquiring' && progress.removing === true;
  const note = removing || stopping && !joined ? {} : stopping ? { note: { text: t('managedMachines.creation.stopping'), icon: 'clock' as const } }
    : (progress.kind === 'acquiring' || progress.kind === 'failed') && progress.keepsEdits
    ? { note: { text: t('managedMachines.creation.sendsOriginal'), icon: 'pencil-simple' as const } } : {};
  if (run.failure) {
    const retryAction = selectManagedMachineCreationRetryAction(progress);
    const retry =
      retryAction === 'setup'
        ? draft.retrySetup
        : retryAction === 'installation'
          ? draft.retryInstallation ?? draft.retryCreation
          : draft.retryCreation;
    // Only the producer's mark that an optional setup stage failed on a joined machine offers going on without it;
    // a bootstrap or reachability failure leaves nothing usable.
    const skipSetup =
      progress.kind === 'failed' && progress.continueWithoutSetupAvailable === true
        ? draft.continueWithoutSetup
        : undefined;
    // The owner's diagnostic, or the code alone: said once, under Technical details.
    const details = (progress.kind === 'failed' ? progress.diagnosticDetail : undefined) ?? run.failure.details;
    // What a failed start left behind: a stop already says it, so only its cost is new there.
    const left = progress.kind !== 'failed' || progress.stateUnread || made?.allocation !== 'bound' ? null
      : funding?.kind !== 'home' && mayBill(made, receipt) ? t('managedMachines.creation.interruptedMayBill') : t('managedMachines.creation.stoppedCause');
    const stoppedByPerson = progress.kind === 'failed' && progress.stoppedByPerson === true;
    const needsAnotherMachine = progress.kind === 'failed' && (progress.code === 'insufficient_credits'
      || progress.code === 'request_conflict' && selection.selection.kind === 'preset' && !progress.managedId && !made);
    const addressMissing = run.failureCode === 'home_sign_in_address_missing';
    const primaryCause = addressMissing ? t('managedMachines.creation.homeSignInAddressMissing') : run.failure.cause;
    const cause = left ? [...new Set([...(stoppedByPerson || !primaryCause ? [] : [primaryCause]), left])].join(' ') : primaryCause;
    return {
      kind: 'run',
      title: run.title,
      mark,
      steps: run.steps,
      activeStepStartedAtMs: null,
      failure: { cause, ...(details ? { details } : {}),
        ...(addressMissing ? { recovery: <HomeSignInAddressSetup scope={draft.targetScope} /> } : {}),
      },
      ...note,
      busy: false,
      // What failed is the Delete, so that is what Retry repeats.
      ...(removalFailed ? { onRetry: draft.cancel, onChooseAnother: draft.changeMachine } : {
        ...(needsAnotherMachine || skipSetup && retryAction !== 'setup' ? {} : retryOf(retry)),
        ...(run.retryLabel ? { retryLabel: run.retryLabel } : {}),
        ...(skipSetup ? { onContinueWithoutSetup: skipSetup } : {}),
        ...forward,
      }),
    };
  }
  // Every stage is done and the Session has not opened yet: the run collapses to its one-line result (lab t-ready).
  if (run.steps.every((step) => step.state === 'succeeded'))
    return { kind: 'ready', text: t('managedMachines.creation.ready', { name: machineName }) };
  return {
    kind: 'run',
    title: run.title,
    mark,
    steps: run.steps,
    activeStepStartedAtMs: run.activeStepStartedAtMs,
    failure: null,
    busy: stopping,
    onCancel: draft.cancel,
    ...(joined || progress.kind === 'approval' ? {} : { cancelLabel: t('managedMachines.creation.cancelAndDelete') }),
    ...note,
    // One that the Home makes goes on with this device closed.
    ...(localRecipe && device && !stopping && !selection.presetOrigin?.homeCreates
      ? {
          note: {
            text: t('managedMachines.creation.keepOpen', { name: machineName }),
            icon: DEVICE_GLYPH[device],
          },
        }
      : {}),
  };
}
