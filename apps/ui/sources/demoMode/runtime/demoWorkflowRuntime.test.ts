import { expect, it } from 'vitest';
import { createDemoStory } from '@happier-dev/protocol/demo/story';
import { ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { WorkflowActivityListResultV1Schema, WorkflowRunGetResultV1Schema, WorkflowRunStartResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { createDemoBackend } from './demoBackend';
import { registerDemoWorkflow } from './demoWorkflowRuntime';
import { createTurnPlayer } from './turnPlayer';

it('runs the saved demo Workflow through the editor’s inline Run now request', async () => {
    const story = createDemoStory(0);
    const backend = createDemoBackend('https://demo.invalid');
    const clock = { now: () => 0, setTimeout, clearTimeout };
    const player = createTurnPlayer(clock, true);
    registerDemoWorkflow(backend, story, clock, player);
    const runId = '99999999-9999-4999-8999-999999999999';
    const source = { kind: 'inline', sourceArtifactId: story.workflow.id, definition: story.workflow.definition };
    const execute = async (id: 'workflow.run.start' | 'workflow.run.get', input: unknown) =>
        ActionExecuteResultSchema.parse(await backend.dispatchAction(id, input, undefined, undefined));
    const start = await execute('workflow.run.start', { runId, source, executionTarget: { kind: 'session' } });
    expect(start).toMatchObject({ ok: true });
    if (!start.ok) throw new Error(start.errorCode ?? start.error);
    expect(WorkflowRunStartResultV1Schema.parse(start.result)).toMatchObject({
        admission: 'created', run: { id: runId, state: 'succeeded' },
    });
    const detail = await execute('workflow.run.get', { runId });
    if (!detail.ok) throw new Error(detail.errorCode ?? detail.error);
    expect(WorkflowRunGetResultV1Schema.parse(detail.result)).toMatchObject({
        acceptedContext: { source: { kind: 'inline', sourceArtifactId: story.workflow.id } },
    });
    const activity = ActionExecuteResultSchema.parse(await backend.dispatchAction(
        'workflow.activity.list', { runId, includeRunDisplay: true }, undefined, undefined));
    if (!activity.ok) throw new Error(activity.errorCode ?? activity.error);
    expect(WorkflowActivityListResultV1Schema.parse(activity.result)).toMatchObject({
        retained: {
            projection: 'activity', runs: [{ id: runId, state: 'succeeded' }],
            metadataByRunId: { [runId]: { kind: 'available', value: { title: story.workflow.title } } },
        },
    });
});
