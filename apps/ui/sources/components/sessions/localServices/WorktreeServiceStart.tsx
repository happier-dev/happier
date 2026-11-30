import * as React from 'react';
import { Button, Stack } from '@happier-dev/plugin-ui';
import type { WorktreeServiceDatabaseTarget } from '@happier-dev/plugin-ui/hostApi';

import { useLocalServiceLauncherStateController } from '@/sync/domains/local/services/launch/useLocalServiceLauncherState';
import { t } from '@/text';
import { useLocalServiceActionRunner } from './localServiceActionOutcome';
import { useLocalServiceEntryActions } from './useLocalServiceEntryActions';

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
  const runner = useLocalServiceActionRunner();
  const service = launcher.state.targetsById.get(target.source.serviceId);
  const start = wiring.handlers.onStartLauncherTarget;
  if (!service || !service.actions.includes('start') || !start) return null;
  return (
    <Stack gap="medium" align="center">
      <Button
        variant="primary"
        title={t('common.start')}
        accessibilityLabel={t('localServices.actions.startA11y')}
        testID="database-service-start"
        onPress={() =>
          runner.run({
            id: 'start',
            failureTitle: t('localServices.actions.failureTitle.start', {
              service: service.title,
            }),
            serviceName: service.title,
            observeNativeStart: true,
            action: () => start(service),
          })
        }
      />
      {wiring.review}
    </Stack>
  );
}
