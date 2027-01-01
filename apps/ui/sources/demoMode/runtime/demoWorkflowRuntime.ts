import {
    projectWorkflowRunMembershipV1, WorkflowDefinitionGetRequestV1Schema, WorkflowDefinitionListRequestV1Schema,
    WorkflowInvocationListRequestV1Schema, WorkflowRunGetRequestV1Schema, WorkflowRunListRequestV1Schema,
    WorkflowRunStartRequestV1Schema, WorkflowActivityListRequestV1Schema, workflowActivityDisplayRunIdsV1,
    type WorkflowActivityListResultV1, type WorkflowRunAcceptedContextV1, type WorkflowRunGetResultV1,
    type WorkflowRunListRequestV1, type WorkflowRunListResultV1,
} from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListRequestV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { storage } from '@/sync/domains/state/storage';
import { demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';
import type { createTurnPlayer, DemoClock } from './turnPlayer';

const ok = <T>(result: T) => ({ ok: true as const, result });
type Step = DemoStory['workflow']['runSteps'][number];

function page<T>(rows: readonly T[], cursor?: string, limit = rows.length) {
    const offset = cursor && /^\d+$/.test(cursor) ? Number(cursor) : 0;
    const next = offset + limit;
    return { rows: rows.slice(offset, next), ...(next < rows.length ? { nextCursor: String(next) } : {}) };
}

export function registerDemoWorkflow(backend: DemoBackend, demo: DemoStory, clock: DemoClock, player: ReturnType<typeof createTurnPlayer>) {
    const { workflow: story, checkout, serverId, plugins: { machineId } } = demo;
    const { id: definitionId, definition } = story;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const metadata = { title: story.title, description: story.description };
    const access = 'view' as const;
    const initial = story.runSteps.at(-1)!;
    const source = { kind: 'saved', definitionId, revision, savedBy: null } as const;
    const accepted = {
        startedBy: 'user', source, metadata, inputs: {}, machineId,
        executionTarget: { kind: 'session' }, materializedLeaves: [], frozenChildren: {},
        workspaceTarget: { project: { machineId, directory: checkout.root, checkoutRootPath: checkout.root } },
        origin: { kind: 'direct' },
    } satisfies WorkflowRunAcceptedContextV1;
    const runs = new Map<string, { step: Step; accepted: WorkflowRunAcceptedContextV1 }>([[initial.run.id, { step: initial, accepted }]]);

    backend.registerAction('workflow.trigger.list', (input, context) => {
        const query = WorkflowTriggerListRequestV1Schema.parse(input);
        if (context?.expectedAccountId && context.expectedAccountId !== demo.profile.id) return demoUnavailableResult();
        if ('scope' in query && query.scope !== 'account_source_unavailable') return ok({ sets: [] });
        if (!('subject' in query) || query.subject.serverId !== serverId) return demoUnavailableResult();
        const { subject } = query;
        const state = storage.getState();
        const belongs = (() => {
            switch (subject.kind) {
                case 'project': return state.projectAccountRows?.workspaceRefs.some(ref => ref.projectKey === subject.projectKey);
                case 'app': return demo.projects.sources.some(source => source.id === subject.projectSourceId);
                case 'environment': return subject.environmentId === demo.deployment.environment.environment.id;
                case 'machine': return demo.machines.some(machine => machine.id === subject.machineId);
                case 'session': return Boolean(state.sessions[subject.sessionId]);
                default: return false;
            }
        })();
        return belongs ? ok({ sets: [], attached: [], skippedNotSharedCount: 0 }) : demoUnavailableResult();
    });
    backend.registerAction('workflow.definition.list', input => {
        const args = WorkflowDefinitionListRequestV1Schema.parse(input ?? {});
        const ref = parseWorkflowDefinitionRefV1(args.workflow);
        const matches = !args.cursor && (args.definitionId === undefined || args.definitionId === definitionId)
            && (args.definitionIds === undefined || args.definitionIds.includes(definitionId))
            && (args.workflow === undefined || (ref?.kind === 'artifact' && ref.artifactId === definitionId));
        return ok({ definitions: matches ? [{
            kind: 'workflow-definition.v1', definitionId, revision, metadata, access, ownerAccountId: initial.run.ownerAccountId,
            contentStatus: 'available', stepCount: definition.blocks.length, triggers: [], nextRunAt: null,
        }] : [], pluginWorkflows: [] });
    });
    backend.registerAction('workflow.definition.get', input => WorkflowDefinitionGetRequestV1Schema.parse(input).definitionId === definitionId
        ? ok({ definitionId, revision, metadata, definition, access }) : demoUnavailableResult());

    backend.registerAction('workflow.run.start', input => {
        const args = WorkflowRunStartRequestV1Schema.parse(input);
        const requested = args.source;
        const admittedSource = requested.kind === 'saved' && requested.definitionId === definitionId
            && requested.revision.headerVersion === revision.headerVersion && requested.revision.bodyVersion === revision.bodyVersion
            && requested.visibleTeamId === undefined ? source
            : requested.kind === 'inline' && requested.sourceArtifactId === definitionId && requested.replay === undefined
                && requested.visibleTeamId === undefined ? { kind: 'inline' as const, sourceArtifactId: definitionId }
                : null;
        if (!admittedSource) return demoUnavailableResult();
        const existing = runs.get(args.runId);
        if (existing) return ok({ run: existing.step.run, admission: 'existing' });
        const context: WorkflowRunAcceptedContextV1 = { ...accepted, source: admittedSource,
            inputs: args.inputs ?? accepted.inputs, executionTarget: args.executionTarget ?? accepted.executionTarget };
        const steps = story.createRunSteps(args.runId, clock.now());
        player.play(`workflow:${args.runId}`, steps.map(step => ({ atMs: step.atMs, apply() {
            runs.set(args.runId, { step, accepted: context });
            publishHomeAccountChange(serverId, [`workflow-run:${args.runId}`], { changeKinds: ['account'] });
        } })));
        return ok({ run: runs.get(args.runId)!.step.run, admission: 'created' });
    });
    function listRuns(args: WorkflowRunListRequestV1, includeRunDisplay = false): WorkflowRunListResultV1 {
        const candidates = [...runs.values()].map(({ step }) => step.run).filter(run =>
            (!args.runId || args.runId === run.id) && (!args.runIds || args.runIds.includes(run.id))
            && (!args.sourceArtifactId || args.sourceArtifactId === run.sourceArtifactId)
            && (args.sourceArtifactIds === undefined || (run.sourceArtifactId !== null && args.sourceArtifactIds.includes(run.sourceArtifactId)))
            && (!args.machineId || args.machineId === run.machineId) && (!args.states || args.states.includes(run.state))
            && (!args.origin || args.origin === run.origin.kind) && (!args.attention || run.attentionRequired)
            && !args.originSessionId && !args.workSessionId && !args.originDiscussionId && !args.targetSessionId && !args.underSessionId
            && !args.automationId && !args.triggerId).reverse();
        const { rows, ...cursor } = page(candidates, args.cursor, args.limit);
        if (args.projection === 'machine_control') return { projection: args.projection, runs: [],
            machineRuns: rows.map(({ id, ownerAccountId, createdAt, state }) => ({ id, ownerAccountId, createdAt, state })),
            metadataByRunId: {}, ...cursor };
        const membership = args.projection === 'membership' || args.projection === 'activity';
        const displayIds = includeRunDisplay ? workflowActivityDisplayRunIdsV1(rows) : null;
        return { runs: membership ? rows.map(projectWorkflowRunMembershipV1) : rows,
            ...(args.projection ? { projection: args.projection } : {}),
            metadataByRunId: Object.fromEntries(rows.filter(run => !membership || displayIds?.has(run.id))
                .map(run => [run.id, { kind: 'available', value: metadata }])),
            ...cursor };
    }
    backend.registerAction('workflow.run.list', input => ok(listRuns(WorkflowRunListRequestV1Schema.parse(input ?? {}))));
    backend.registerAction('workflow.activity.list', input => {
        const { includeRunDisplay, ...args } = WorkflowActivityListRequestV1Schema.parse(input ?? {});
        return ok({
            retained: listRuns({ ...args, projection: includeRunDisplay ? 'activity' : 'membership' }, includeRunDisplay),
            live: { kind: 'unavailable', reason: 'ui_local_only' },
        } satisfies WorkflowActivityListResultV1);
    });
    backend.registerAction('workflow.run.get', input => {
        const { runId } = WorkflowRunGetRequestV1Schema.parse(input);
        const record = runs.get(runId);
        if (!record) return demoUnavailableResult();
        return ok({ run: record.step.run, callerAccess: { canEdit: false }, definition, authoredDefinition: definition,
            acceptedContext: record.accepted, checkpoint: null } satisfies WorkflowRunGetResultV1);
    });
    backend.registerAction('workflow.run.invocations.list', input => {
        const args = WorkflowInvocationListRequestV1Schema.parse(input);
        const record = runs.get(args.runId);
        if (!record) return demoUnavailableResult();
        const { invocations, parentRevision } = record.step.invocations;
        const candidates = invocations.filter(index =>
            (!args.invocationId || args.invocationId === index.id)
            && (!args.invocationIds || args.invocationIds.includes(index.id))
            && (args.parentRecordId === undefined || args.parentRecordId === index.parentRecordId)
            && (!args.parentRecordIds || index.parentRecordId !== null && args.parentRecordIds.includes(index.parentRecordId))
            && (!args.memberOrdinal || args.memberOrdinal === index.memberOrdinal)
            && (!args.lifecycles || args.lifecycles.includes(index.lifecycle))
            && args.knownContentRevisions?.[index.id] !== index.contentRevision);
        const { rows, ...cursor } = page(candidates, args.cursor, args.limit);
        return ok({ invocations: rows, parentRevision, ...cursor,
            ...(args.includeContent ? { invocationDetails: rows.flatMap(index => {
                const block = index.parentRecordId === null ? undefined : definition.blocks[Number(index.memberOrdinal)];
                return block && args.knownProgressRevisions?.[index.id] !== index.contentRevision ? [{ index, parentRevision,
                    progress: { kind: 'happier.workflow-progress.v1', blockKind: block.kind,
                        invocationPath: { blockId: block.id, scope: [] }, attempt: index.attempt, logicalInvocationRecordId: index.id },
                }] : [];
            }) } : {}),
        });
    });
}
