import * as React from 'react';

import {
  SeparateUsersChangeStep,
  useSeparateUsersChange,
} from '@/components/sharing/machines/MachineSeparateUsersOffer';
import {
  useMachineGuestExecution,
  type MachineAgentRunAs,
} from '@/hooks/machine/useMachineGuestExecution';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

import type { useMachineAuthority } from './useMachineAuthority';

const execute = createFrontDoorActionExecute();

/** The three ways agents can run: both working policies named plainly, beside Happier's own user (owner ruling 2026-11-07). */
export function agentsRunAsChoices(): Array<Readonly<{ id: MachineAgentRunAs; label: string }>> {
  return [
    { id: 'daemon', label: t('machineDetailPage.security.admin.agentsRunAsDaemon') },
    { id: 'sharedAgent', label: t('machineDetailPage.security.admin.agentsRunAsShared') },
    { id: 'member', label: t('machineDetailPage.security.admin.agentsRunAsMember') },
  ];
}

/** How agents run on a machine, as a control: the policy shown (the choice under review while one is), and its review. */
export type MachineAgentsRunAsControl = Readonly<{
  value: MachineAgentRunAs | null;
  busy: boolean;
  onChoose: (next: MachineAgentRunAs) => void;
  /** Separate users are set but not running: the same review, for the policy already chosen. */
  onRepair: (() => void) | null;
  /** The review after a choice (checking, effects with Cancel and the named confirm, approval, result); null while only offered. */
  step: React.ReactNode;
}>;

/**
 * The one owner of changing how agents run on a machine (Security's Administrator power and Settings' Agents run as):
 * a choice opens its review, Cancel or Close returns the control to the machine's own policy, and the review's
 * confirm is the only write (`useSeparateUsersChange`).
 */
export function useMachineAgentsRunAs(
  input: Readonly<{
    serverId: string;
    machineId: string;
    machineName: string;
    canManage: boolean;
    authority: ReturnType<typeof useMachineAuthority>;
    testID: string;
    onOpenApproval?: (artifactId: string) => void;
  }>,
): MachineAgentsRunAsControl {
  const { binding } = useServerCredentialAccountScopeBinding(input.serverId);
  const guest = useMachineGuestExecution({
    machineId: input.machineId,
    scope: binding?.isCurrent() ? binding.scope : null,
    execute,
    canManage: input.canManage,
    authority: input.authority,
  });
  // The choice under review; the Machine's own policy otherwise.
  const [draftRunAs, setDraftRunAs] = React.useState<MachineAgentRunAs | null>(
    null,
  );
  const change = useSeparateUsersChange({
    machine: input.machineName,
    guestExecution: guest,
    target: draftRunAs ?? guest.runAs ?? 'member',
  });
  const reviewRef = React.useRef(change.review);
  reviewRef.current = change.review;
  React.useEffect(() => {
    if (draftRunAs !== null) void reviewRef.current();
  }, [draftRunAs]);
  // Cancel or Close returns the control to the Machine's own policy.
  const phaseKind = change.phase.kind;
  const lastPhaseKind = React.useRef(phaseKind);
  React.useEffect(() => {
    if (phaseKind === 'offer' && lastPhaseKind.current !== 'offer')
      setDraftRunAs(null);
    lastPhaseKind.current = phaseKind;
  }, [phaseKind]);
  const { reset: resetChange } = change;
  const runAs = guest.runAs;
  const onChoose = React.useCallback(
    (next: MachineAgentRunAs) => {
      if (next === runAs) {
        resetChange();
        setDraftRunAs(null);
      } else setDraftRunAs(next);
    },
    [resetChange, runAs],
  );
  return {
    value: runAs === null ? null : (draftRunAs ?? runAs),
    busy:
      phaseKind === 'previewing' ||
      phaseKind === 'applying' ||
      phaseKind === 'approval',
    onRepair:
      guest.availability.kind === 'repairable' &&
      runAs !== null &&
      phaseKind === 'offer'
        ? () => setDraftRunAs(runAs)
        : null,
    onChoose,
    step: (
      <SeparateUsersChangeStep
        change={change}
        machine={input.machineName}
        testID={input.testID}
        openApproval={input.onOpenApproval}
      />
    ),
  };
}
