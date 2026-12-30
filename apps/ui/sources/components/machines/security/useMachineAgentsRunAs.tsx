import * as React from 'react';

import {
  REVIEW_TITLE_KEYS,
  SeparateUsersChangeStep,
  useSeparateUsersChange,
} from '@/components/sharing/machines/MachineSeparateUsersOffer';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import {
  useMachineGuestExecution,
  type MachineAgentRunAs,
} from '@/hooks/machine/useMachineGuestExecution';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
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

/** How agents run on a machine, as a control: the machine's policy and how to change it. */
export type MachineAgentsRunAsControl = Readonly<{
  value: MachineAgentRunAs | null;
  /** A different choice opens its review dialog; the control keeps the machine's own policy until it is applied. */
  onChoose: (next: MachineAgentRunAs) => void;
  /** The chosen policy is not running: the same review, for the policy already chosen. */
  onRepair: (() => void) | null;
}>;

type RunAsInput = Readonly<{
  serverId: string;
  machineId: string;
  machineName: string;
  canManage: boolean;
  authority: ReturnType<typeof useMachineAuthority>;
  testID: string;
  onOpenApproval?: (artifactId: string) => void;
}>;

/**
 * The one owner of changing how agents run on a machine (Settings' Agents run as, which Security links to): a choice
 * opens its review as a dialog (checking, the effects with Cancel and the named confirm, approval, result), Cancel or
 * Close dismisses it, and the review's confirm is the only write (`useSeparateUsersChange`).
 */
export function useMachineAgentsRunAs(input: RunAsInput): MachineAgentsRunAsControl {
  const guest = useRunAsGuestExecution(input);
  const runAs = guest.runAs;
  const inputRef = React.useRef({ input, guest });
  inputRef.current = { input, guest };
  // The dialog reviews through this page's guest execution (its bound Account scope), not a second one.
  const openReview = React.useCallback((target: MachineAgentRunAs) => {
    const { input: current, guest: guestExecution } = inputRef.current;
    Modal.show({ component: AgentsRunAsReviewDialog, props: { machineName: current.machineName, testID: current.testID,
      ...(current.onOpenApproval ? { onOpenApproval: current.onOpenApproval } : {}), guestExecution, target } });
  }, []);
  const onChoose = React.useCallback((next: MachineAgentRunAs) => {
    if (next !== runAs) openReview(next);
  }, [openReview, runAs]);
  return {
    value: runAs,
    onRepair: runAs !== null && (guest.availability.kind === 'repairable'
      || runAs === 'sharedAgent' && guest.isolation?.kind === 'unavailable') ? () => openReview(runAs) : null,
    onChoose,
  };
}

function useRunAsGuestExecution(input: RunAsInput) {
  const { binding } = useServerCredentialAccountScopeBinding(input.serverId);
  return useMachineGuestExecution({
    machineId: input.machineId,
    scope: binding?.isCurrent() ? binding.scope : null,
    lifetime: binding,
    execute,
    canManage: input.canManage,
    authority: input.authority,
  });
}

/** The review of one run-as choice, as a dialog: it reads the change on open and closes when it returns to the offer. */
export function AgentsRunAsReviewDialog(props: Readonly<{
  machineName: string;
  testID: string;
  onOpenApproval?: (artifactId: string) => void;
  guestExecution: ReturnType<typeof useMachineGuestExecution>;
  target: MachineAgentRunAs;
}> & CustomModalInjectedProps) {
  const change = useSeparateUsersChange({ machine: props.machineName, guestExecution: props.guestExecution, target: props.target });
  const reviewRef = React.useRef(change.review);
  reviewRef.current = change.review;
  React.useEffect(() => { void reviewRef.current(); }, []);
  const phaseKind = change.phase.kind;
  const left = React.useRef(false);
  const { onClose } = props;
  // A confirm dialog (lab b5c): the choice as its title, the effects, Cancel and the named confirm.
  const chrome = React.useMemo(() => ({
    kind: 'card' as const,
    title: t(REVIEW_TITLE_KEYS[props.target], { machine: props.machineName }),
    phonePresentation: 'sheet' as const,
    dimensions: { size: 'dialog' as const },
  }), [props.machineName, props.target]);
  useModalCardChrome(props.setChrome, chrome);
  React.useEffect(() => {
    if (phaseKind !== 'offer') left.current = true;
    else if (left.current) onClose();
  }, [onClose, phaseKind]);
  return (
    <ItemList presentation="grouped" keyboardShouldPersistTaps="handled">
      <SeparateUsersChangeStep
        change={change}
        machine={props.machineName}
        testID={props.testID}
        titled={false}
        {...(props.onOpenApproval ? { openApproval: (artifactId: string) => { onClose(); props.onOpenApproval?.(artifactId); } } : {})}
      />
    </ItemList>
  );
}
