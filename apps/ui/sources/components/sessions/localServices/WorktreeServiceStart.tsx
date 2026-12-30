import * as React from 'react';
import { Text } from 'react-native';
import { Button, Stack } from '@happier-dev/plugin-ui';
import { isLocalServiceStateRunningV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import type { WorktreeServiceDatabaseTarget } from '@happier-dev/plugin-ui/hostApi';

import { useLocalServiceLauncherStateController } from '@/sync/domains/local/services/launch/useLocalServiceLauncherState';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import { isLocalServiceStarting } from '@/sync/domains/local/services/serviceRow';
import { t } from '@/text';
import { useServerScopedMachine } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { LocalServiceActionFailureNotice } from './LocalServiceActionFailureNotice';
import { useLocalServiceActionRunner } from './localServiceActionOutcome';
import type { ServiceRowStartHandler } from './ServiceRowView';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';

const selectCustodianId = (machine: Machine | null) => machine?.access?.custodian.accountId;

/**
 * Start for the stopped dev server a worktree database comes from: the Services row's own Start, through the same
 * Action admission and reviews (`localServices.launcher.start`, the Action an agent calls). The database's service id
 * is the launcher target id, so the checkout's launcher feed names the target; with no such target, nothing is offered.
 */
export function WorktreeServiceStart({
  target,
}: Readonly<{ target: WorktreeServiceDatabaseTarget }>) {
  const workspace =
    target.workspace.kind === 'managed' ? null : target.workspace;
  const launcher = useLocalServiceLauncherStateController({
    machineId: workspace?.machineId ?? null,
    serverId: workspace?.serverId ?? null,
    scope: 'workspace',
    workspaceRoot: workspace?.rootPath ?? null,
    enabled: workspace !== null,
  });
  const wiring = useLocalServiceEntryActions({
    machineId: workspace?.machineId ?? null,
    serverId: workspace?.serverId ?? null,
    scope: 'workspace',
    workspaceRoot: workspace?.rootPath ?? null,
    applyLauncherSnapshot: launcher.applySnapshot,
    onRefresh: launcher.refresh,
    testID: 'database-service-start',
  });
  const custodianId = useServerScopedMachine(workspace?.serverId, workspace?.machineId, selectCustodianId);
  const borrowed = Boolean(wiring.viewerAccountId && custodianId && wiring.viewerAccountId !== custodianId);
  const service = launcher.state.targetsById.get(target.source.serviceId);
  const start = wiring.handlers.onStartLauncherTarget;
  if (!service || !start) return null;
  return <WorktreeServiceStartControl service={service} start={start} review={wiring.review} borrowed={borrowed} />;
}

/**
 * The Start button for one launcher target, with that Start's whole visible outcome, on the Services row's contract:
 * a failure reads in place under the button, never in a dialog over the page, and a Start whose acknowledgement was
 * lost waits for the managed service to be seen running (the database page reopens then) instead of saying "Unknown".
 */
export function WorktreeServiceStartControl({
  service,
  start,
  review,
  borrowed,
}: Readonly<{
  service: LocalServiceLaunchTarget;
  start: ServiceRowStartHandler;
  review?: React.ReactNode;
  borrowed?: boolean;
}>) {
  const runner = useLocalServiceActionRunner({
    presentation: 'inline',
    observedNativeBinding:
      service.sourceClass?.kind === 'managed_service' &&
      isLocalServiceStateRunningV1(service.serviceState),
  });
  const failure = runner.failure;
  // While the dev server starts, Start stays where it was pressed and spins, as on its Services row, until the page
  // reopens on the running database; a service that neither offers Start nor is starting shows nothing here.
  const starting = isLocalServiceStarting(service) || runner.pendingId === 'start';
  if (!starting && !service.actions.includes('start')) return null;
  return (
    <Stack gap="medium" align="center">
      {failure?.awaitingNativeStart ? null : <Button
        variant="primary"
        title={t('common.start')}
        accessibilityLabel={t('localServices.actions.startA11y')}
        testID="database-service-start"
        busy={starting}
        disabled={starting}
        onPress={() =>
          runner.run({
            id: 'start',
            failureTitle: t('localServices.actions.failureTitle.start', {
              service: service.title,
            }),
            serviceName: service.title,
            observeNativeStart: true,
            action: async () => start(service),
          })
        }
      />}
      {failure ? (
        <LocalServiceActionFailureNotice
          testID="database-service-start-failure"
          failure={failure}
          onDismiss={runner.dismissFailure}
        />
      ) : null}
      {borrowed ? <Text>{t('workflows.problem.borrowedDatabaseServiceDisclosure')}</Text> : null}
      {review}
    </Stack>
  );
}
