import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { ActionOperationSnapshotV1Schema } from '@happier-dev/protocol/actions/operations/v1';
import { MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machine/agentIsolationActionIdsV1';

import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { AgentsRunAsReviewDialog } from '@/components/machines/security/useMachineAgentsRunAs';
import { Text } from '@/components/ui/text/Text';
import { useMachineGuestExecution } from '@/hooks/machine/useMachineGuestExecution';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

const OPERATION = 'separate-users-specimen';
const MACHINE = 'specimen-devbox';

const PROBLEMS = ['preview-programs', 'preview-folder', 'review-folder', 'apply-programs', 'apply-folder', 'activity-programs', 'activity-folder'] as const;
type SeparateUsersProblem = (typeof PROBLEMS)[number];
export const isSeparateUsersProblem = (state: unknown): state is SeparateUsersProblem => PROBLEMS.some((problem) => problem === state);

const MISSING = { outcome: 'not_applied', reasonCode: 'native_effect_failed', failure: { kind: 'native_effect_failed',
  reason: 'required_fact_unavailable', requiredFact: 'commandExecutable', missingPrograms: ['getfacl', 'setfacl', 'git'],
  remedy: 'Install the acl package on this Machine, then try again.' } } as const;
const NOT_READY = { status: { kind: 'unavailable', code: 'workspace_not_ready' }, workspacePath: '/home/ana/shop' } as const;
const FAILED = { kind: 'failed', operationId: OPERATION, code: 'unavailable', setup: MISSING } as const;
const ACCEPTED = { kind: 'accepted', operationId: OPERATION, metadataVersion: 9, ...NOT_READY } as const;

/** What the Machine answers in one example; the Action, the dialog and the words are the real ones. */
function executeProblem(state: SeparateUsersProblem) {
  const review = { kind: 'ready', policy: { enabled: true, memberProvisioning: 'linuxUsersV1' }, metadataVersion: 8, plan: { roots: [{ rootId: 'shop', path: '/home/ana/shop', changes: ['group', 'gitShared'] }],
    ancestorAcls: [{ path: '/home/ana', add: 'x' }], sessionsToReplace: 0, requiresAdmin: true, planDigest: 'separate-users-specimen' } } as const;
  const preview = state === 'preview-programs' ? { kind: 'unavailable', status: { kind: 'unavailable', code: 'provisioning_unavailable' }, setup: MISSING }
    : state === 'preview-folder' ? { ...review, plan: { ...review.plan, requiresAdmin: false }, ...NOT_READY }
      : state === 'review-folder' ? { ...review, ...NOT_READY }
        : { ...review, status: { kind: 'enable_required', reason: 'existing_machine_workspace_migration' } };
  return createFrontDoorActionExecute({ execute: async () => ({ ok: true, result: preview }),
    executeConfirmed: async () => ({ ok: true, result: state === 'apply-programs' ? FAILED : ACCEPTED }) });
}

function SeparateUsersProblemDialog(props: CustomModalInjectedProps & Readonly<{ state: SeparateUsersProblem }>) {
  const execute = React.useMemo(() => executeProblem(props.state), [props.state]);
  const guestExecution = useMachineGuestExecution({ machineId: MACHINE, scope: { serverId: 'dev-specimen', accountId: 'specimen-account' }, canManage: true, execute });
  return <AgentsRunAsReviewDialog {...props} machineName="devbox" testID="machine-security-separate-users" guestExecution={guestExecution} target="member" />;
}

/** Dev-only: setting up separate users where a program is missing or a folder can't be used, in the review and in Activity. */
export function SeparateUsersProblemSpecimen({ state }: Readonly<{ state: SeparateUsersProblem }>) {
  React.useEffect(() => {
    if (state === 'activity-programs' || state === 'activity-folder') {
      const now = Date.now();
      const snapshot = ActionOperationSnapshotV1Schema.parse({ version: 1, operationId: `${OPERATION}-${state}`, revision: 1, actionId: MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1,
        scope: { accountId: 'specimen-account', machineId: MACHINE }, title: 'Change Agent isolation',
        createdAt: now - 95_000, startedAt: now - 94_000, settledAt: now - 60_000, cancellation: 'unsupported',
        ...(state === 'activity-programs' ? { state: 'failed', result: FAILED, error: { errorCode: 'native_effect_failed', error: 'native_effect_failed',
          details: { kind: 'machineSetup', failure: MISSING.failure } } } : { state: 'succeeded', result: ACCEPTED }) });
      openActionOperationDetail({ serverId: 'dev-specimen:separate-users', snapshot });
      return undefined;
    }
    const modalId = Modal.show({ component: SeparateUsersProblemDialog, props: { state } });
    return () => { if (modalId) Modal.hide(modalId); };
  }, [state]);
  return <View style={styles.page}><Text>Separate users specimen: {state}</Text></View>;
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.space.s20 },
}));
