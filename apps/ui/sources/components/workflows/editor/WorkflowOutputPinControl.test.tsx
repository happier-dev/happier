import * as React from 'react';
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
});
