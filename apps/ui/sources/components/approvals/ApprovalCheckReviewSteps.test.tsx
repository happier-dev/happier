import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);
vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

const { ApprovalCheckReviewSteps } = await import('./ApprovalCheckReviewSteps');

afterEach(() => standardCleanup());

async function renderSteps(blocks: readonly unknown[], more: Readonly<Record<string, unknown>> = {},
  changed: readonly string[] = []) {
  const definition: WorkflowDefinitionV1 = WorkflowDefinitionV1Schema.parse({
    version: 1, inputs: [], defaults: {}, blocks, ...more,
  });
  return renderScreen(
    <ApprovalCheckReviewSteps
      review={{ definition, status: 'ready', retry: () => undefined }}
      changedBlockIds={new Set(changed)}
      serverId={null}
      testID="steps"
    />,
  );
}

const command = (id: string, text: string) => ({
  kind: 'action', id, actionId: 'machines.command.run',
  input: { command: { kind: 'literal', value: text } },
});

describe('ApprovalCheckReviewSteps', () => {
  // A person allows another person's check to run with their Account: they read what it runs, not only its kind.
  it('shows the command a command step runs', async () => {
    const screen = await renderSteps([command('check', 'cat kitchen-ready.txt')]);
    expect(screen.getTextContent()).toContain('cat kitchen-ready.txt');
  });

  it('shows a fixed command with an environment value from the Before event', async () => {
    const step = command('check', 'printenv DEPLOY_PHASE');
    const screen = await renderSteps([{ ...step, input: { ...step.input, env: {
      kind: 'object', fields: { DEPLOY_PHASE: { kind: 'trigger_event',
        event: { kind: 'action', phase: 'before' }, path: ['phase'] } },
    } } }]);
    expect(screen.getTextContent()).toContain('printenv DEPLOY_PHASE');
    expect(screen.getTextContent()).toMatch(/DEPLOY_PHASE: Before Action.*phase/i);
  });

  it('shows the code of a Code step', async () => {
    const screen = await renderSteps([{ kind: 'code', id: 'sum', code: 'return 40 + 2' }]);
    expect(screen.getTextContent()).toContain('return 40 + 2');
  });

  it('names the earlier step a value comes from', async () => {
    const screen = await renderSteps([
      { ...command('check', 'cat kitchen-ready.txt'), name: 'Read the oven' },
      { kind: 'action', id: 'call', actionId: 'webhooks.call', input: {
        url: { kind: 'literal', value: 'https://kitchen.example/done' },
        body: { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: ['stdout'] },
      } },
    ]);
    expect(screen.getTextContent()).toContain('https://kitchen.example/done');
    expect(screen.getTextContent()).toContain('Read the oven · ');
  });

  it('shows a command that stands inside a group', async () => {
    const screen = await renderSteps([
      { kind: 'parallel', id: 'both', failurePolicy: 'fail_stop', branches: [
        { id: 'left', blocks: [command('one', 'cat oven.txt')] },
        { id: 'right', blocks: [command('two', 'rm -r pantry')] },
      ] },
    ]);
    expect(screen.getTextContent()).toContain('cat oven.txt');
    expect(screen.getTextContent()).toContain('rm -r pantry');
  });

  it('shows the steps that always run at the end', async () => {
    const screen = await renderSteps([command('check', 'cat oven.txt')], { alwaysAtEnd: [command('last', 'rm -r pantry')] });
    expect(screen.getTextContent()).toContain('rm -r pantry');
  });

  it('tags a changed step that stands inside a group', async () => {
    const screen = await renderSteps([
      { kind: 'parallel', id: 'both', failurePolicy: 'fail_stop', branches: [
        { id: 'left', blocks: [command('one', 'cat oven.txt')] },
        { id: 'right', blocks: [command('two', 'cat pantry.txt')] },
      ] },
    ], {}, ['two']);
    expect(screen.findByTestId('steps:step:two:changed')).not.toBeNull();
    expect(screen.findByTestId('steps:step:one')).not.toBeNull();
    expect(screen.getTextContent()).toContain('workflows.triggers.checks.stepChanged');
  });
});
