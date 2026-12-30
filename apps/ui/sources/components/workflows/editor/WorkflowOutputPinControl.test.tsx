import { Modal } from '@/modal';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import {
  pinWorkflowOutput,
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
  it('follows device-local pin changes for the shown output and Account', async () => {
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

    await act(async () => {
      pinWorkflowOutput(scope, 'wf-1', { occurrencePath: extractPath, output: { cards: 3 } });
    });
    expect(screen.findByTestId('out-pinned')).not.toBeNull();
    expect(readWorkflowPinnedOutputs(scope, 'wf-1')).toEqual([
      { occurrencePath: extractPath, output: { cards: 3 } },
    ]);
    // Another Account on the same device never sees this pin.
    expect(readWorkflowPinnedOutputs(otherAccount, 'wf-1')).toEqual([]);

    await act(async () => { unpinWorkflowOutput(scope, 'wf-1', extractPath); });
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
    await act(async () => {
      pinWorkflowOutput(scope, 'wf-1', { occurrencePath: loopPath, output: 'second card' });
    });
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

  it.each(['Workflow editor', 'Quick Sentence'] as const)(
    '%s uses mounted Action policy for Pin and Unpin and retires the previous occurrence address',
    async surfaceName => {
    const { CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID, CURRENT_UI_CONTEXT_READ_ACTION_ID } =
      await import('@happier-dev/protocol/actions/actionIds');
    const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
    const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands, useCurrentUiContextLocalCommands } =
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
    let mounted: Awaited<ReturnType<typeof renderMountedCurrentUiContext>> | undefined;
    try {
      if (!lifetime) throw new Error('Expected the mounted Account');
      function Publication() {
        const commands = useCurrentUiContextComposedCommands();
        const enrichment = React.useMemo(() => ({ commands }), [commands]);
        usePublishCurrentUiContext(enrichment);
        return null;
      }
      function QuickSentenceCommand() {
        useCurrentUiContextLocalCommands([{
          key: 'open-in-editor',
          title: t('workflows.sentence.builder.openInEditor'),
          invoke: () => true,
        }], { foregroundOverlay: true, contextKey: workflowId });
        return null;
      }
      const surface = (occurrencePath: typeof extractPath | typeof loopPath) => (
        <CurrentUiContextCommandsProvider authority={lifetime}>
          <Publication />
          {surfaceName === 'Quick Sentence' ? <QuickSentenceCommand /> : null}
          <WorkflowOutputPinControl scope={lifetime.scope} workflowId={workflowId}
            occurrencePath={occurrencePath} output="Local output" testIDPrefix="test-output" />
        </CurrentUiContextCommandsProvider>
      );
      const screen = await renderMountedCurrentUiContext(surface(extractPath));
      mounted = screen;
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

      const { storage } = await import('@/sync/domains/state/storage');
      const { normalizeActionsSettingsV1 } = await import('@happier-dev/protocol/actions/actionSettings');
      const originalPolicy = storage.getState().settings.actionsSettingsV1;
      const setUiPolicy = async (enabled: boolean) => {
        const id = CURRENT_UI_CONTEXT_COMMAND_INVOKE_ACTION_ID;
        await act(async () => {
          storage.getState().applySettingsLocal({ actionsSettingsV1: normalizeActionsSettingsV1({
            ...originalPolicy,
            actions: { ...originalPolicy.actions, [id]: {
              ...originalPolicy.actions[id], disabledSurfaces: enabled ? [] : ['ui'],
            } },
          }) });
        });
      };

      const agentPin = await command(t('workflows.run.pinnedOutput.pin'));
      await act(async () => { expect(await invoke(agentPin)).toMatchObject({ ok: true }); });
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([{ occurrencePath: loopPath, output: 'Local output' }]);
      const agentUnpin = await command(t('workflows.run.pinnedOutput.unpin'));
      await act(async () => { expect(await invoke(agentUnpin)).toMatchObject({ ok: true }); });
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([]);

      await command(t('workflows.run.pinnedOutput.pin'));
      await setUiPolicy(false);
      await screen.pressByTestIdAsync('test-output-pin');
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([]);

      await setUiPolicy(true);
      await screen.pressByTestIdAsync('test-output-pin');
      await vi.waitFor(() => expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId))
        .toEqual([{ occurrencePath: loopPath, output: 'Local output' }]));
      expect(readWorkflowPinnedOutputs({ ...lifetime.scope, accountId: 'other-account' }, workflowId)).toEqual([]);
      expect(screen.findByTestId('test-output-pinned')).not.toBeNull();
      await screen.update(surface(extractPath));
      expect(screen.findByTestId('test-output-pinned')).toBeNull();
      await screen.update(surface(loopPath));
      expect(screen.findByTestId('test-output-pinned')).not.toBeNull();

      await command(t('workflows.run.pinnedOutput.unpin'));
      const refusal = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
      await setUiPolicy(false);
      await screen.pressByTestIdAsync('test-output-unpin');
      // A refused press shows the typed refusal instead of failing silently.
      await vi.waitFor(() => expect(refusal).toHaveBeenCalledTimes(1));
      expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toHaveLength(1);
      await setUiPolicy(true);
      await screen.pressByTestIdAsync('test-output-unpin');
      await vi.waitFor(() => expect(readWorkflowPinnedOutputs(lifetime.scope, workflowId)).toEqual([]));
      expect(screen.findByTestId('test-output-pin')).not.toBeNull();
      expect(refusal).toHaveBeenCalledTimes(1);
      refusal.mockRestore();
    } finally {
      await mounted?.unmount();
      if (lifetime) {
        unpinWorkflowOutput(lifetime.scope, workflowId, extractPath);
        unpinWorkflowOutput(lifetime.scope, workflowId, loopPath);
      }
      await home.dispose();
    }
  });
});
