import * as React from 'react';

import { SurfaceStateCard, type SurfaceStateSize } from '@/components/ui/surfaces/SurfaceStateCard';
import { describeManagedLifecycleState } from '@/components/settings/machines/managed/managedLifecyclePresentation';
import type { ManagedMachinePowerFailure } from '@/components/settings/machines/managed/useManagedMachineStart';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { ManagedWorkspaceStartScope, useWorkspaceStartPresentation } from './ManagedWorkspaceStartScope';

const StartOfferedBeside = React.createContext(false);
type WorkspaceRecoveryAction = Readonly<{ label: string; onPress: () => void }>;

export type ManagedWorkspaceStoppedOutcome = Readonly<{
  kind: 'stopped';
  message: string | null;
  openUrl?: string;
}>;

/**
 * Declares that this subtree sits beside a page that already says its workspace is stopped, with Start (the Code page
 * beside its Git pane): the line here names the state and Starting, and leaves the one Start to that page.
 */
export function ManagedWorkspaceStartOfferedBeside(props: Readonly<{ offered?: boolean; children: React.ReactNode }>) {
  return <StartOfferedBeside.Provider value={props.offered !== false}>{props.children}</StartOfferedBeside.Provider>;
}

/**
 * A stopped attached workspace, wherever its contents were asked for (Files, Git): it names the workspace and
 * its one next step (lab project-stoppedCold). Stopped → Starting → `onStarted` reads again; Start shows only
 * when the managed owner lets this person start it.
 */
export function ManagedWorkspaceStoppedState(
  props: Readonly<{
    workspaceName: string | null;
    /** What starting it gives back, in the surface's words ("Start it to see its files."). */
    reason: string;
    workspaceScope: WorkspaceScopeBase | null;
    onStarted?: () => void;
    /** A provider recovery link when the workspace has no admitted scope yet. */
    recoveryAction?: WorkspaceRecoveryAction;
    /** `line` over rows a surface kept (lab project-stopped): omit the surface's generic reason. */
    size?: SurfaceStateSize;
    testID: string;
  }>,
) {
  return props.workspaceScope ? (
    <ManagedWorkspaceStartScope scope={props.workspaceScope}>
      <StartableWorkspaceStoppedState {...props} />
    </ManagedWorkspaceStartScope>
  ) : (
    <WorkspaceStoppedState {...props} action={props.recoveryAction ?? null} />
  );
}

/** Presents recovery from the enclosing workspace Start scope. */
export function StartableWorkspaceStoppedState(
  props: Readonly<{
    workspaceName: string | null;
    reason: string;
    onStarted?: () => void;
    recoveryAction?: WorkspaceRecoveryAction;
    size?: SurfaceStateSize;
    testID: string;
  }>,
) {
  const power = useWorkspaceStartPresentation();
  const start = power?.start;
  const offeredBeside = React.useContext(StartOfferedBeside);
  const pending = power?.starting === true;
  const review = power?.reviewApproval;
  const failure = power?.failure ?? null;
  const startBlock = power?.startBlock;
  const blockedReason = startBlock
    ? describeManagedLifecycleState({ kind: 'stoppedStorage', wake: { kind: startBlock } }).line : undefined;
  const wasPending = React.useRef(pending);
  const onStarted = React.useRef(props.onStarted);
  onStarted.current = props.onStarted;
  React.useEffect(() => {
    // Re-read after a completed wake. A refusal stays in this stopped row.
    if (wasPending.current && !pending && !failure) onStarted.current?.();
    wasPending.current = pending;
  }, [pending, failure]);
  if (pending && !review && props.workspaceName) {
    return (
      <SurfaceStateCard
        testID={props.testID}
        kind="loading"
        size={props.size}
        title={t('files.pane.managedStartingTitle', {
          workspace: props.workspaceName,
        })}
      />
    );
  }
  return (
    <WorkspaceStoppedState
      workspaceName={props.workspaceName}
      reason={power?.denied ? t('errors.permissionDenied') : props.reason}
      blockedReason={blockedReason}
      failure={failure}
      startRefusal={power?.startRefusal}
      size={props.size}
      testID={props.testID}
      action={
        offeredBeside
          ? null
          : review
            ? { label: t('approvals.details'), onPress: review }
            : start && !pending
              ? { label: t(failure ? 'common.retry' : 'managedMachines.actions.start'), onPress: start.start }
              : props.recoveryAction ?? null
      }
    />
  );
}

/** Keeps passive read owners unmounted while managed power is known to be off or starting. */
export function ManagedWorkspaceFilesBoundary(props: React.PropsWithChildren<Readonly<{
  scope: WorkspaceScopeBase | null;
  workspaceName: string | null;
}>>) {
  return (
    <ManagedWorkspaceStartScope scope={props.scope}>
      <ManagedWorkspaceFilesAvailability workspaceName={props.workspaceName}>{props.children}</ManagedWorkspaceFilesAvailability>
    </ManagedWorkspaceStartScope>
  );
}

function ManagedWorkspaceFilesAvailability(props: React.PropsWithChildren<{ workspaceName: string | null }>) {
  const power = useWorkspaceStartPresentation();
  if (power?.stopped) {
    return <StartableWorkspaceStoppedState workspaceName={props.workspaceName} reason={t('files.pane.managedStoppedReason')}
      testID="repository-tree-root-error" />;
  }
  return props.children;
}

function WorkspaceStoppedState(
  props: Readonly<{
    workspaceName: string | null;
    reason: string;
    size?: SurfaceStateSize;
    testID: string;
    action: WorkspaceRecoveryAction | null;
    blockedReason?: string;
    failure?: ManagedMachinePowerFailure | null;
    startRefusal?: string;
  }>,
) {
  const { failure, startRefusal } = props;
  const failureReason = failure
    ? resolveActionExecutionFailureMessage({ ...failure, ok: false, errorCode: failure.code }, t('common.requestFailed'))
    : startRefusal ? describeManagedAcquisitionRefusal(startRefusal) : null;
  return (
    <SurfaceStateCard
      testID={props.testID}
      kind="unavailable"
      iconName="stop-circle"
      title={
        props.workspaceName
          ? t('files.pane.managedStoppedTitle', {
              workspace: props.workspaceName,
            })
          : t('files.pane.rootErrorTitleUnnamed')
      }
      reason={props.blockedReason ?? failureReason ?? (props.size === 'line' ? undefined : props.reason)}
      diagnosticCode={failure?.code}
      size={props.size}
      action={props.action ?? undefined}
    />
  );
}
