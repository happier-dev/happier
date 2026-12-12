import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  readWorkflowPinnedOutputs,
  unpinWorkflowOutput,
} from '@/sync/domains/workflows/workflowPinnedOutputs';

import { WorkflowOutputPinControl } from './WorkflowOutputPinControl';

const scope = { serverId: 'server-1', accountId: 'account-1' };
const otherAccount = { serverId: 'server-1', accountId: 'account-2' };
const extractPath = { blockId: 'extract', scope: [] };
const loopPath = {
  blockId: 'post',
  scope: [{ kind: 'iteration' as const, blockId: 'each-card', index: 1 }],
};

afterEach(() => {
  unpinWorkflowOutput(scope, 'wf-1', extractPath);
  unpinWorkflowOutput(scope, 'wf-1', loopPath);
  standardCleanup();
});

describe('WorkflowOutputPinControl (Plan D OD-D1)', () => {
  it('pins the shown output on this device, badges it, and one click unpins it', async () => {
    const screen = await renderScreen(
      <WorkflowOutputPinControl
        scope={scope}
        workflowId="wf-1"
        occurrencePath={extractPath}
        output={{ cards: 3 }}
        testIDPrefix="out"
      />,
    );
    expect(screen.findByTestId('out-pinned')).toBeNull();

    await screen.pressByTestIdAsync('out-pin');
    expect(screen.findByTestId('out-pinned')).not.toBeNull();
    expect(readWorkflowPinnedOutputs(scope, 'wf-1')).toEqual([
      { occurrencePath: extractPath, output: { cards: 3 } },
    ]);
    // Another Account on the same device never sees this pin.
    expect(readWorkflowPinnedOutputs(otherAccount, 'wf-1')).toEqual([]);

    await screen.pressByTestIdAsync('out-unpin');
    expect(screen.findByTestId('out-pinned')).toBeNull();
    expect(screen.findByTestId('out-pin')).not.toBeNull();
    expect(readWorkflowPinnedOutputs(scope, 'wf-1')).toEqual([]);
    await screen.unmount();
  });

  it('keeps a loop occurrence’s pin to that exact occurrence', async () => {
    const screen = await renderScreen(
      <>
        <WorkflowOutputPinControl
          scope={scope}
          workflowId="wf-1"
          occurrencePath={loopPath}
          output="second card"
          testIDPrefix="one"
        />
        <WorkflowOutputPinControl
          scope={scope}
          workflowId="wf-1"
          occurrencePath={{
            ...loopPath,
            scope: [{ kind: 'iteration', blockId: 'each-card', index: 0 }],
          }}
          output="first card"
          testIDPrefix="zero"
        />
      </>,
    );
    await screen.pressByTestIdAsync('one-pin');
    expect(screen.findByTestId('one-pinned')).not.toBeNull();
    expect(screen.findByTestId('zero-pinned')).toBeNull();
    expect(readWorkflowPinnedOutputs(scope, 'wf-1')).toEqual([
      { occurrencePath: loopPath, output: 'second card' },
    ]);
    await screen.unmount();
  });

  it('offers nothing to pin before the occurrence has an output', async () => {
    const screen = await renderScreen(
      <WorkflowOutputPinControl
        scope={scope}
        workflowId="wf-1"
        occurrencePath={extractPath}
        output={undefined}
        testIDPrefix="out"
      />,
    );
    expect(screen.findByTestId('out-pin')).toBeNull();
    await screen.unmount();
  });

  it('pins and unpins through current UI commands and retires the previous occurrence address', async () => {
    const { CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, CURRENT_UI_CONTEXT_READ_ACTION_ID } =
      await import('@happier-dev/protocol/actions/actionIds');
    const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
    const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
      await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
    const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
    const { createPlainArtifactHomeFixture } = await import('@/dev/testkit/harness/artifactStoreBoundary');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
    const { t } = await import('@/text');
    const home = await createPlainArtifactHomeFixture('https://workflow-output-pin.test');
    const lifetime = captureActiveServerAccountScopeLifetime();
    const workflowId = 'local-test-workflow';
    try {
      if (!lifetime) throw new Error('Expected the mounted Account');
      function Publication() {
        const commands = useCurrentUiContextComposedCommands();
        const enrichment = React.useMemo(() => ({ commands }), [commands]);
        usePublishCurrentUiContext(enrichment);
        return null;
      }
      const surface = (occurrencePath: typeof extractPath | typeof loopPath) => (
        <CurrentUiContextCommandsProvider authority={lifetime}>
          <Publication />
          <WorkflowOutputPinControl scope={lifetime.scope} workflowId={workflowId}
            occurrencePath={occurrencePath} output="Local output" testIDPrefix="test-output" />
        </CurrentUiContextCommandsProvider>
      );
      const screen = await renderMountedCurrentUiContext(surface(extractPath));
      const executor = createDefaultActionExecutor();
      const caller = { surface: 'agent' as const };
      const command = async (title: string) => {
        const read = await executor.execute(CURRENT_UI_CONTEXT_READ_ACTION_ID, {}, caller);
        if (!read.ok) throw new Error('Expected Workflow editor commands');
        const match = CurrentUiContextSnapshotV1Schema.parse(read.result).commands.find(row => row.title === title);
        expect(match).toBeDefined();
        return match!.id;
      };
      const invoke = async (commandId: string) =>
        executor.execute(CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, { commandId }, caller);

      const oldPin = await command(t('workflows.run.pinnedOutput.pin'));
      await screen.update(surface(loopPath));
      await act(async () => { expect(await invoke(oldPin)).toMatchObject({ ok: false }); });
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([]);

      const pin = await command(t('workflows.run.pinnedOutput.pin'));
      await act(async () => { expect(await invoke(pin)).toMatchObject({ ok: true }); });
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([{ occurrencePath: loopPath, output: 'Local output' }]);
      expect(screen.findByTestId('test-output-pinned')).not.toBeNull();

      const unpin = await command(t('workflows.run.pinnedOutput.unpin'));
      await act(async () => { expect(await invoke(unpin)).toMatchObject({ ok: true }); });
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([]);
      expect(screen.findByTestId('test-output-pin')).not.toBeNull();
      await screen.unmount();
    } finally {
      if (lifetime) {
        unpinWorkflowOutput(lifetime.scope, workflowId, extractPath);
        unpinWorkflowOutput(lifetime.scope, workflowId, loopPath);
      }
      await home.dispose();
    }
  });
});
