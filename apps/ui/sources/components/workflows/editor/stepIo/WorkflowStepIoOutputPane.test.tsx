import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { createWorkflowEditorReadable } from '../workflowEditorDraftStore';
import type { WorkflowRunInvocationHistoryRead } from '@/components/workflows/run/useWorkflowRunInvocationHistory';

const mockFactRef = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('react-native', async () =>
  (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock({
    translate: (key: string, params?: Record<string, unknown>) =>
      params ? `${key}:${JSON.stringify(params)}` : key,
  }),
);
vi.mock('../useWorkflowTestRunPresentation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../useWorkflowTestRunPresentation')>();
  return {
    ...actual,
    useWorkflowRunStepOutput: (input: { runId: string | null; history: WorkflowRunInvocationHistoryRead }) =>
      actual.projectWorkflowRunStepOutput({
        runId: input.runId,
        fact: mockFactRef.current as Parameters<typeof actual.projectWorkflowRunStepOutput>[0]['fact'],
        pending: input.history.pending,
        failure: input.history.failure,
        retry: input.history.retry,
      }),
  };
});

const { WorkflowStepIoOutputPane } = await import('./WorkflowStepIoOutputPane');

function StatefulOutputPane(props: Omit<React.ComponentProps<typeof WorkflowStepIoOutputPane>, 'format' | 'onSelectFormat'>) {
  const [format, onSelectFormat] = React.useState<React.ComponentProps<typeof WorkflowStepIoOutputPane>['format']>('preview');
  return <WorkflowStepIoOutputPane {...props} format={format} onSelectFormat={onSelectFormat} />;
}

const sampleDefinition: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [],
  blocks: [
    {
      kind: 'step',
      id: 'analyze',
      name: 'Analyze files',
      document: { text: 'Analyze', references: [], attachments: [] },
      input: [],
      result: {
        kind: 'json',
        schema: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              file: { type: 'string' },
              status: { type: 'string' },
            },
          },
        },
      },
    },
  ],
};

const sampleDraft = buildWorkflowEditorDraftFromDefinition({ draftId: 'draft-1', name: 'Test', definition: sampleDefinition });

const emptyHistory: WorkflowRunInvocationHistoryRead = {
  pending: false,
  failure: null,
  attempt: 1,
  retry: vi.fn(),
  reportFailure: vi.fn(),
};

describe('WorkflowStepIoOutputPane (D-C2)', () => {
  afterEach(() => {
    mockFactRef.current = null;
    standardCleanup();
  });

  it('updates elapsed time without another invocation update while the step is running', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    try {
      vi.setSystemTime(new Date('2026-12-09T10:00:02.000Z'));
      mockFactRef.current = {
        id: 'inv-1', contentRevision: 1, lifecycle: 'running',
        createdAt: '2026-12-09T10:00:00.000Z',
        updatedAt: '2026-12-09T10:00:02.000Z',
        opened: { index: { contentRevision: 1 }, progress: {} },
      };
      const screen = await renderScreen(
        <StatefulOutputPane
          draftStore={createWorkflowEditorReadable(sampleDraft)}
          blockId="analyze"
          onChange={vi.fn()}
          editable={false}
          runId="run-1"
          runDefinition={sampleDefinition}
          runHistory={emptyHistory}
          runLifetime={null}
          invocationId="inv-1"
          occurrencePath={{ blockId: 'analyze', scope: [] }}
          pinScope={null}
          pins={[]}
          testIDPrefix="test"
        />,
      );
      try {
        expect(screen.getTextContent()).toContain('tools.common.elapsedSeconds:{"seconds":"2.0"}');
        await act(async () => { vi.advanceTimersByTime(2000); });
        expect(screen.getTextContent()).toContain('tools.common.elapsedSeconds:{"seconds":"4.0"}');
      } finally {
        await screen.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('switches between Preview, Table, JSON, and Schema formats and renders invocation duration, tokens, and attempts', async () => {
    mockFactRef.current = {
      id: 'inv-1',
      contentRevision: 1,
      status: 'succeeded',
      attempt: '1',
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:12.500Z',
      opened: {
        index: { contentRevision: 1 },
        progress: {
          result: [
            { file: 'src/a.ts', status: 'ok' },
            { file: 'src/b.ts', status: 'warn' },
          ],
          usage: { inputTokens: 1200, outputTokens: 340, totalTokens: 1540 },
        },
      },
    };

    const draftStore = createWorkflowEditorReadable(sampleDraft);
    const screen = await renderScreen(
      <StatefulOutputPane
        draftStore={draftStore}
        blockId="analyze"
        onChange={vi.fn()}
        editable={false}
        runId="run-1"
        runDefinition={sampleDefinition}
        runHistory={emptyHistory}
        runLifetime={null}
        invocationId="inv-1"
        occurrencePath={{ blockId: 'analyze', scope: [] }}
        pinScope={null}
        pins={[]}
        testIDPrefix="test"
      />,
    );

    // Metrics strip shows duration, token usage, and attempt count
    const metrics = screen.findByTestId('test-output-metrics');
    expect(metrics).not.toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain('12.5');
    expect(text).toContain('workflows.run.attempt:{"attempt":"2"}');

    // Format selector switches cleanly across Preview, Table, JSON, and Schema
    expect(screen.findByTestId('test-output-format:preview')).not.toBeNull();
    expect(screen.findByTestId('test-output-format:table')).not.toBeNull();
    expect(screen.findByTestId('test-output-format:json')).not.toBeNull();
    expect(screen.findByTestId('test-output-format:schema')).not.toBeNull();

    await act(async () => {
      await screen.pressByTestIdAsync('test-output-format:table');
    });
    expect(screen.findByTestId('test-output-table')).not.toBeNull();
    expect(screen.getTextContent()).toContain('src/a.ts');
    expect(screen.getTextContent()).toContain('warn');

    await act(async () => {
      await screen.pressByTestIdAsync('test-output-format:json');
    });
    expect(screen.findByTestId('test-output-json')).not.toBeNull();
    expect(screen.getTextContent()).toContain('"file": "src/a.ts"');

    await act(async () => {
      await screen.pressByTestIdAsync('test-output-format:schema');
    });
    expect(screen.findByTestId('test-output-schema')).not.toBeNull();
    expect(screen.getTextContent()).toContain('array');
  });

  it('copies the exact value shown for the selected run occurrence', async () => {
    const value = { checklist: ['linted', 'tested'] };
    mockFactRef.current = {
      id: 'inv-2', contentRevision: 1, status: 'succeeded',
      opened: { index: { contentRevision: 1 }, progress: { result: value } },
    };
    const writeText = vi.fn(async (_value: string) => {});
    vi.stubGlobal('navigator', { ...globalThis.navigator, clipboard: { writeText } });
    try {
      const screen = await renderScreen(
        <StatefulOutputPane
          draftStore={createWorkflowEditorReadable(sampleDraft)}
          blockId="analyze" onChange={vi.fn()} editable={false}
          runId="run-1" runDefinition={sampleDefinition} runHistory={emptyHistory} runLifetime={null}
          invocationId="inv-2" occurrencePath={{ blockId: 'analyze', scope: [] }}
          pinScope={null} pins={[]} testIDPrefix="test"
        />,
      );
      await screen.pressByTestIdAsync('test-output-copy');
      expect(writeText).toHaveBeenCalledExactlyOnceWith(JSON.stringify(value, null, 2));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('says that a step failed and its message once, without its recorded code, alongside metrics', async () => {
    const { describeWorkflowInvocationLifecycle } = await import('../../presentation/workflowLifecyclePresentation');
    mockFactRef.current = {
      id: 'inv-fail',
      contentRevision: 2,
      lifecycle: 'failed',
      attempt: '2',
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:04.000Z',
      opened: {
        index: { contentRevision: 2 },
        progress: {
          reason: {
            code: 'tool_denied',
            message: 'Action requires explicit approval',
          },
          usage: { inputTokens: 500, outputTokens: 80, totalTokens: 580 },
        },
      },
    };

    const draftStore = createWorkflowEditorReadable(sampleDraft);
    const screen = await renderScreen(
      <StatefulOutputPane
        draftStore={draftStore}
        blockId="analyze"
        onChange={vi.fn()}
        editable={false}
        runId="run-fail"
        runDefinition={sampleDefinition}
        runHistory={emptyHistory}
        runLifetime={null}
        invocationId="inv-fail"
        occurrencePath={{ blockId: 'analyze', scope: [] }}
        pinScope={null}
        pins={[]}
        testIDPrefix="test"
      />,
    );

    const diagnostics = screen.findByTestId('test-output-failure-diagnostics');
    expect(diagnostics).not.toBeNull();
    const text = screen.getTextContent();
    expect(text).not.toContain('tool_denied');
    // The step's head says "Failed"; the notice leads with why and keeps the state for a screen reader.
    const failed = describeWorkflowInvocationLifecycle('failed', { blockKind: 'step' }).label;
    expect(text).not.toContain(failed);
    expect(screen.findHostByTestId('test-output-lifecycle')?.props.accessibilityLabel).toBe(failed);
    expect(text.split('Action requires explicit approval').length - 1).toBe(1);
    expect(text).not.toContain('workflows.run.stepIo.noOutput');
    expect(screen.findByTestId('test-output-metrics')).not.toBeNull();
  });

  it.each([
    { code: 'approval_required', message: 'Action requires explicit approval', headline: 'Action requires explicit approval' },
    { code: 'invalid_result_contract', message: 'not_json', headline: 'workflows.recovery.stepAnswerWrongFormat' },
    { code: 'schema_mismatch', message: undefined, headline: 'workflows.recovery.stepResultWrongForm' },
  ])('shows the readable reason for $code in the step output', async ({ code, message, headline }) => {
    mockFactRef.current = {
      id: 'inv-fail',
      contentRevision: 2,
      lifecycle: 'failed',
      attempt: '2',
      createdAt: '2026-12-09T10:00:00.000Z',
      updatedAt: '2026-12-09T10:00:04.000Z',
      opened: {
        index: { contentRevision: 2 },
        progress: {
          reason: { code, message },
          usage: { inputTokens: 500, outputTokens: 80, totalTokens: 580 },
        },
      },
    };

    const draftStore = createWorkflowEditorReadable(sampleDraft);
    const screen = await renderScreen(
      <StatefulOutputPane
        draftStore={draftStore}
        blockId="analyze"
        onChange={vi.fn()}
        editable={false}
        runId="run-fail"
        runDefinition={sampleDefinition}
        runHistory={emptyHistory}
        runLifetime={null}
        invocationId="inv-fail"
        occurrencePath={{ blockId: 'analyze', scope: [] }}
        pinScope={null}
        pins={[]}
        testIDPrefix="test"
      />,
    );

    const diagnostics = screen.findByTestId('test-output-failure-diagnostics');
    expect(diagnostics).not.toBeNull();
    const text = screen.getTextContent();
    expect(text).not.toContain(code);
    expect(text).toContain(headline);
    if (message !== headline) expect(text).not.toContain(message);
    expect(screen.findByTestId('test-output-metrics')).not.toBeNull();
  });
  const renderPane = (extra: Partial<React.ComponentProps<typeof StatefulOutputPane>> = {}) => renderScreen(
    <StatefulOutputPane
      draftStore={createWorkflowEditorReadable(sampleDraft)}
      blockId="analyze"
      onChange={vi.fn()}
      editable={false}
      runId="run-stop"
      runDefinition={sampleDefinition}
      runHistory={emptyHistory}
      runLifetime={null}
      invocationId="inv-stop"
      occurrencePath={{ blockId: 'analyze', scope: [] }}
      pinScope={null}
      pins={[]}
      testIDPrefix="test"
      {...extra}
    />,
  );

  it('says a stopped step through its lifecycle, never its recorded stop code', async () => {
    const { describeWorkflowInvocationLifecycle } = await import('../../presentation/workflowLifecyclePresentation');
    mockFactRef.current = {
      id: 'inv-stop', contentRevision: 2, lifecycle: 'cancelled',
      createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:01:25.100Z',
      opened: { index: { contentRevision: 2 }, progress: { blockKind: 'step', reason: { code: 'session_input_pending_retired' } } },
    };
    const screen = await renderPane();
    const text = screen.getTextContent();
    expect(text).not.toContain('session_input_pending_retired');
    expect(text).toContain(describeWorkflowInvocationLifecycle('cancelled', { blockKind: 'step' }).label);
  });

  it.each([
    ['task_in_backlog', 'inbox.actionOperations.taskInBacklog'],
    ['blocker_not_terminal', 'inbox.actionOperations.taskWaitingForBlocker'],
  ])('shows the Task refusal for %s in the editor', async (code, headline) => {
    mockFactRef.current = {
      id: 'inv-stop', contentRevision: 2, lifecycle: 'failed',
      createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:01:25.100Z',
      opened: { index: { contentRevision: 2 }, progress: { blockKind: 'action', reason: { code, message: code } } },
    };
    const text = (await renderPane()).getTextContent();
    expect(text).toContain(headline);
    expect(text).not.toContain(code);
  });

  it('says a failure recorded only as a code through its lifecycle', async () => {
    const { describeWorkflowInvocationLifecycle } = await import('../../presentation/workflowLifecyclePresentation');
    mockFactRef.current = {
      id: 'inv-stop', contentRevision: 2, lifecycle: 'failed',
      createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:01:25.100Z',
      opened: { index: { contentRevision: 2 }, progress: { blockKind: 'step', reason: { code: 'some_new_code' } } },
    };
    const text = (await renderPane()).getTextContent();
    expect(text).not.toContain('some_new_code');
    expect(text).toContain(describeWorkflowInvocationLifecycle('failed', { blockKind: 'step' }).label);
  });

  it('says why the agent stopped, as the Run page does', async () => {
    mockFactRef.current = {
      id: 'inv-stop', contentRevision: 2, lifecycle: 'failed',
      createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:01:25.100Z',
      opened: { index: { contentRevision: 2 }, progress: { blockKind: 'step', reason: { code: 'some_new_code', runtimeIssueV1: {
        v: 1, scope: 'primary_session', status: 'failed', source: 'dependency_failure', code: 'some_new_code', occurredAt: 100,
      } } } },
    };
    const text = (await renderPane()).getTextContent();
    expect(text).toContain('errors.agentStoppedWithError');
    expect(text).not.toContain('some_new_code');
  });

  it('names the inspected Run once when the Run choice is shown', async () => {
    const { Text } = await import('@/components/ui/text/Text');
    mockFactRef.current = {
      id: 'inv-stop', contentRevision: 2, lifecycle: 'completed',
      createdAt: '2026-12-09T10:00:00.000Z', updatedAt: '2026-12-09T10:00:04.000Z',
      opened: { index: { contentRevision: 2 }, progress: { blockKind: 'step', result: 'done' } },
    };
    const screen = await renderPane({ runSelectors: <Text testID="run-choice">workflows.run.stepIo.lastRun</Text> });
    expect(screen.findByTestId('run-choice')).not.toBeNull();
    expect(screen.getTextContent().split('workflows.run.stepIo.lastRun').length - 1).toBe(1);
  });
});
