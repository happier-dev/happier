import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowBlock } from '@happier-dev/protocol/workflows/workflowV1';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key: string) => key }));

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

// The Run's Action client is the network boundary, as in the Run screen's tests.
const detailActions = vi.hoisted(() => ({ pauseCurrentRun: vi.fn(), resumeRun: vi.fn(), cancelRun: vi.fn() }));
vi.mock('@/sync/domains/workflows/workflowRunDetailActions', () => ({ createWorkflowRunDetailActions: () => detailActions }));

const { renderScreen } = await import('@/dev/testkit/render/renderScreen');
const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
const { WorkflowTestRunBar } = await import('./WorkflowTestRunBar');
const { storage } = await import('@/sync/domains/state/storageStore');

const lifetime = { scope: { serverId: 'server-1', accountId: 'account-1' }, isCurrent: () => true,
  onRetire: () => ({ dispose() {} }) } as unknown as ServerAccountScopeLifetime;
const NONE = { cancel: false, pause: false, resumeBoundary: false } as const;
const code = (id: string): WorkflowBlock => ({ kind: 'code', id, code: 'return null;', input: [] });
const definition = createWorkflowDefinitionFixture({ blocks: [
  { ...code('check'), onFailure: { then: 'continue', steps: [code('tell')] } } as WorkflowBlock,
  code('after'),
] });
const run = (overrides: Partial<WorkflowRunSummaryV1>, can: Partial<Record<keyof typeof NONE, boolean>> = {}) => {
  const base = createWorkflowRunSummaryFixture({ id: 'test-run', revision: 4, stepProgress: { completed: 2, total: 12 }, ...overrides });
  return { ...base, availability: { ...base.availability, ...NONE, ...can } };
};

describe('the test Run over its workflow', () => {
  const onOpenRun = vi.fn();
  const render = (value: WorkflowRunSummaryV1, canEdit = true) => renderScreen(
    <WorkflowTestRunBar testID="bar" run={value} canEdit={canEdit} accountLifetime={lifetime} floats definition={definition} onOpenRun={onOpenRun} />);
  beforeEach(() => { for (const mock of [onOpenRun, ...Object.values(detailActions)]) mock.mockReset(); });

  it('pauses and stops a running test, says why it could not, and leaves both out for a person who cannot change it', async () => {
    const running = run({ state: 'running' }, { pause: true, cancel: true });
    detailActions.pauseCurrentRun.mockRejectedValue(new WorkflowActionError({ message: 'forbidden', rawCode: 'forbidden' }));
    detailActions.cancelRun.mockReturnValue(new Promise(() => {}));
    const screen = await render(running);
    expect(screen.getTextContent()).toContain('workflows.list.stepsProgress');
    expect(screen.findByTestId('bar-open')).toBeNull();
    const before = screen.getTextContent();
    await screen.pressByTestIdAsync('bar-pause');
    expect(detailActions.pauseCurrentRun).toHaveBeenCalledWith({ runId: 'test-run', expectedRevision: 4 }, expect.any(Function));
    expect(screen.getTextContent()).not.toBe(before);
    await screen.pressByTestIdAsync('bar-stop');
    expect(detailActions.cancelRun).toHaveBeenCalledWith({ runId: 'test-run', expectedRevision: 4 });
    await screen.unmount();
    const reader = await render(running, false);
    expect(reader.findByTestId('bar-pause')).toBeNull();
    expect(reader.findByTestId('bar-stop')).toBeNull();
    await reader.unmount();
  });

  it('says that a failed step ran its error branch and the Run went on, and counts what waits for the person', async () => {
    const screen = await render(run({ id: 'test-run', state: 'waiting_for_review', attentionRequired: true, heldCount: 2 }));
    expect(screen.findByTestId('bar-failed')).toBeNull();
    expect(screen.getTextContent()).toContain('workflows.run.needsYou · 2');
    await act(async () => storage.getState().upsertWorkflowRunInvocations({ runId: 'test-run', scope: lifetime.scope, parentRevision: 4, invocations: [
      createWorkflowInvocationIndexFixture({ id: 'root', runId: 'test-run', lifecycle: 'running' }),
      createWorkflowInvocationIndexFixture({ id: 'check-1', runId: 'test-run', parentRecordId: 'root', memberOrdinal: '0', sequence: '1', lifecycle: 'failed' }),
    ] }));
    expect(screen.findByTestId('bar-failed')).not.toBeNull();
    await screen.unmount();
  });

  it('leads a waiting test to its question, resumes a paused one and opens an ended one', async () => {
    const waiting = await render(run({ state: 'waiting_for_review', attentionRequired: true, invocationAttentionRequired: true }, { cancel: true }));
    await waiting.pressByTestIdAsync('bar-needs-you');
    expect(onOpenRun).toHaveBeenCalledOnce();
    await waiting.unmount();
    detailActions.resumeRun.mockReturnValue(new Promise(() => {}));
    const paused = await render(run({ state: 'paused' }, { resumeBoundary: true, cancel: true }));
    expect(paused.getTextContent()).toContain('workflows.run.paused');
    await paused.pressByTestIdAsync('bar-resume');
    expect(detailActions.resumeRun).toHaveBeenCalledWith({ runId: 'test-run', expectedRevision: 4, mode: 'boundary' });
    await paused.unmount();
    const ended = await render(run({ state: 'failed', finishedAt: '2026-12-30T10:00:00.000Z', attentionRequired: true }));
    expect(ended.findByTestId('bar-needs-you')).toBeNull();
    expect(ended.findByTestId('bar-stop')).toBeNull();
    await act(async () => ended.pressByTestIdAsync('bar-open'));
    expect(onOpenRun).toHaveBeenCalledTimes(2);
    await ended.unmount();
  });
});
