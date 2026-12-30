import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machine/agentIsolationActionIdsV1';
import { MachineAgentIsolationPreviewResultV1Schema, MachineAgentIsolationReadyPreviewV1Schema } from '@happier-dev/protocol/machines/agentIsolationV1';

import { AgentIsolationRecovery, AgentIsolationReview } from '@/components/inbox/actionOperations/AgentIsolationReview';
import { projectActionOperationDetail } from '@/components/inbox/actionOperations/actionOperationDetailPresentation';
import { Text } from '@/components/ui/text/Text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

const OPERATION = 'isolation-recovery-specimen';
const MACHINE = 'specimen-devbox';

const applyFixtureReview = createFrontDoorActionExecute({
  execute: async () => ({
    ok: true,
    result: {
      kind: 'accepted',
      operationId: OPERATION,
      metadataVersion: 8,
      status: { kind: 'applying', phase: 'account' },
    },
  }),
});

const plan = (digest: string, roots: readonly string[]) => ({
  roots: roots.map((path, index) => ({ rootId: `root-${index}`, path, changes: ['group', 'gitShared'] as const })),
  ancestorAcls: roots.length > 0 ? [{ path: '/srv', add: 'x' as const }] : [],
  sessionsToReplace: roots.length > 0 ? 2 : 0,
  requiresAdmin: roots.length > 0,
  planDigest: digest,
});

/** The CHECK answers S0-FX-RECOVER registered: admitted roots stay listed as inventory, only the status differs. */
const ADMITTED_ROOTS = { roots: [{ rootId: 'checkout', path: '/srv/happier/checkout', changes: [] as const }],
  ancestorAcls: [{ path: '/srv/happier', add: 'x' as const }], sessionsToReplace: 0, requiresAdmin: false, planDigest: 'native-check-digest' };

function recoveryFor(state: string) {
  if (state === 'unavailable') return null;
  if (state === 'pending') {
    return { enabled: true, preview: MachineAgentIsolationPreviewResultV1Schema.parse({ kind: 'ready', policy: { enabled: true }, metadataVersion: 5,
      status: { kind: 'unavailable', code: 'provisioning_unavailable' }, plan: ADMITTED_ROOTS }) };
  }
  if (state === 'effective') {
    return { enabled: true, preview: MachineAgentIsolationPreviewResultV1Schema.parse({ kind: 'ready', policy: { enabled: true }, metadataVersion: 5,
      status: { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' }, plan: ADMITTED_ROOTS }) };
  }
  if (state === 'needs') {
    return { enabled: true, preview: MachineAgentIsolationPreviewResultV1Schema.parse({ kind: 'ready', policy: { enabled: false }, metadataVersion: 7,
      status: { kind: 'enable_required', reason: 'existing_machine_workspace_migration' }, plan: plan('digest-needs', ['/srv/shop', '/srv/site']) }) };
  }
  if (state === 'applying') {
    return { enabled: true, preview: MachineAgentIsolationPreviewResultV1Schema.parse({ kind: 'ready', policy: { enabled: true }, metadataVersion: 8,
      status: { kind: 'applying', phase: 'runtime_replacement' }, plan: plan('digest-applying', []) }) };
  }
  const enabled = state !== 'off';
  return { enabled, preview: MachineAgentIsolationPreviewResultV1Schema.parse({ kind: 'ready', policy: { enabled }, metadataVersion: 8,
    status: enabled ? { kind: 'effective', platform: 'linux', agentUser: 'happier-agent' } : { kind: 'disabled' }, plan: plan('digest-done', []) }) };
}

function IsolationRecoveryDetail(props: CustomModalInjectedProps & Readonly<{ operation: QualifiedActionOperation }>) {
  const { operation } = props;
  const { agentIsolationReview } = projectActionOperationDetail(operation.snapshot, 'available');
  return agentIsolationReview ? (
    <AgentIsolationReview operation={operation} detail={agentIsolationReview} execute={() => applyFixtureReview} />
  ) : (
    <>
      <Text testID="action-operation-isolation-receipt">{t('inbox.actionOperations.isolationRecovery.receiptChecked')}</Text>
      <AgentIsolationRecovery
        operation={operation}
        check={{ state: 'unavailable', recheck: async () => Boolean(operation.agentIsolationRecovery) }}
        execute={() => applyFixtureReview}
      />
    </>
  );
}

/** Dev-only: a held isolation approval or the recovery CHECK's answer, with fixture-local decisions. */
export function IsolationRecoverySpecimen(props: Readonly<{ state: string }>) {
  React.useEffect(() => {
    const now = Date.now();
    const held = props.state === 'held';
    const recovery = held ? null : recoveryFor(props.state);
    const operation: QualifiedActionOperation = {
      serverId: 'dev-specimen:isolation-recovery',
      snapshot: {
        version: 1, operationId: OPERATION, requestId: 'request-original',
        revision: 2, actionId: MACHINE_AGENT_ISOLATION_SET_ACTION_ID_V1, state: 'running',
        scope: { accountId: 'specimen-account', machineId: MACHINE },
        title: 'Change Agent isolation', createdAt: now - 95_000, startedAt: now - 94_000,
        cancellation: 'unsupported',
        observation: held
          ? { kind: 'review_required', code: 'agent_isolation_effect_changed', machineId: MACHINE, enabled: true,
            current: MachineAgentIsolationReadyPreviewV1Schema.parse({ kind: 'ready', policy: { enabled: false }, metadataVersion: 7,
              status: { kind: 'enable_required', reason: 'existing_machine_workspace_migration' }, plan: plan('digest-held', ['/srv/shop', '/srv/site', '/srv/infra']) }) }
          : { kind: 'outcome_uncertain', code: 'action_outcome_unknown' },
      },
      ...(recovery ? { agentIsolationRecovery: recovery } : {}),
    };
    const modalId = Modal.show({
      component: IsolationRecoveryDetail,
      props: { operation },
      closeOnBackdrop: true,
      accessibilityLabel: t('inbox.actionOperations.detailAccessibilityLabel'),
      chrome: {
        kind: 'card',
        title: operation.snapshot.title,
        testID: 'action-operation-detail',
        titleTestID: 'action-operation-detail-heading',
        scrollHost: 'bounded',
        bodyScroll: 'auto',
        dimensions: { size: 'dialog' },
      },
    });
    return () => { if (modalId) Modal.hide(modalId); };
  }, [props.state]);
  return <View style={styles.page}><Text>Agent isolation recovery specimen: {props.state}</Text></View>;
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, padding: theme.space.s20 },
}));
