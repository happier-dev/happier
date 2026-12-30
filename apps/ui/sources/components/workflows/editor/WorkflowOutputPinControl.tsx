import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowInvocationPathV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { ToolbarButton } from '@/components/ui/buttons/ToolbarButton';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { StatusPill } from '@/components/ui/status/StatusPill';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
  findWorkflowPinnedOutput,
  pinWorkflowOutput,
  readWorkflowPinnedOutputs,
  subscribeWorkflowPinnedOutputs,
  unpinWorkflowOutput,
  type WorkflowPinnedOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';
import { t } from '@/text';

/** This device's pins for one workflow; the list keeps its identity until a pin changes. */
export function useWorkflowPinnedOutputs(
  scope: ServerAccountScope | null,
  workflowId: string | null,
): readonly WorkflowPinnedOutput[] {
  const read = React.useCallback(
    () =>
      scope === null || workflowId === null
        ? NO_PINS
        : readWorkflowPinnedOutputs(scope, workflowId),
    [scope, workflowId],
  );
  return React.useSyncExternalStore(subscribeWorkflowPinnedOutputs, read, read);
}
const NO_PINS: readonly WorkflowPinnedOutput[] = Object.freeze([]);

/**
 * The Output pane's **Pin output** / **Unpin** (Plan D `OD-D1`). Pinning keeps the occurrence's shown output on
 * this device; a pinned occurrence shows the **Pinned mock** badge and its one-click Unpin. Nothing here writes the
 * definition or the Account: the pin reaches a server only inside a test run's start request.
 */
export function WorkflowOutputPinControl(
  props: Readonly<{
    scope: ServerAccountScope;
    workflowId: string;
    occurrencePath: WorkflowInvocationPathV1;
    /** The output now shown for the occurrence (its last run's), or absent when there is nothing to pin. */
    output: JsonValue | undefined;
    testIDPrefix: string;
    runId?: string | null;
    invocationId?: string | undefined;
  }>,
): React.ReactElement | null {
  const { theme } = useUnistyles();
  const pins = useWorkflowPinnedOutputs(props.scope, props.workflowId);
  const pinned = findWorkflowPinnedOutput(pins, props.occurrencePath) !== null;
  const available = pinned || props.output !== undefined;
  const key = pinned ? 'workflow-output-unpin' : 'workflow-output-pin';
  const label = t(pinned ? 'workflows.run.pinnedOutput.unpin' : 'workflows.run.pinnedOutput.pin');
  const updatePin = () => {
    if (pinned) {
      unpinWorkflowOutput(props.scope, props.workflowId, props.occurrencePath);
    } else if (props.output !== undefined) {
      pinWorkflowOutput(props.scope, props.workflowId, {
        occurrencePath: props.occurrencePath,
        output: props.output,
      });
    }
  };
  const commands = useCurrentUiContextLocalCommands(
    available ? [{ key, title: label, invoke: updatePin }] : [],
    { foregroundOverlay: true, presentFailure: true, contextKey: JSON.stringify([props.scope.serverId, props.scope.accountId, props.workflowId, props.occurrencePath, props.runId, props.invocationId]) },
  );
  if (!available) return null;
  const button = (
    <ToolbarButton
      testID={`${props.testIDPrefix}-${pinned ? 'unpin' : 'pin'}`}
      label={label}
      {...(pinned ? {} : { icon: <Icon name="push-pin" size={ICON_SIZE.xs} color={theme.colors.text.primary} /> })}
      onPress={() => { void commands.invoke(key); }}
    />
  );
  if (!pinned) return button;
  return (
    <View style={styles.row}>
      <StatusPill
        testID={`${props.testIDPrefix}-pinned`}
        variant="info"
        label={t('workflows.run.pinnedOutput.badge')}
      />
      {button}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s8,
  },
}));
