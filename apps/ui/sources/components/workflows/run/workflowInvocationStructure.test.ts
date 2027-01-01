import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { describe, expect, it, vi } from 'vitest';

import { BackendTargetKeyV2Schema } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { summarizeWorkflowInvocationCoverage } from '@/components/workflows/presentation/workflowLifecyclePresentation';

import { formatWorkflowOccurrenceLabel, projectWorkflowInvocationStructure, projectWorkflowFlowRunStates, resolveWorkflowInvocationBlock, resolveWorkflowInvocationBlockContext } from './workflowInvocationStructure';
import { projectWorkflowFlow } from '../flow/workflowFlowProjection';
import { projectReviewRoundReviewers } from '@/components/reviews/reviewRoundReviewers';
import { projectWorkflowReviewerStatuses } from './workflowRunReviewResult';
import { projectWorkflowRecordedStatuses } from './workflowSuiteResult';

/**
 * The public invocation index deliberately withholds authored block ids
 * (FLOW §5.2). This owner recovers navigable identity from what the authorized
 * client already holds — the frozen definition plus the paged parent/ordinal
 * index — so Flow and Activity can name and select an occurrence that has never
 * been opened, without widening the approved server disclosure.
 */

function step(id: string) {
    return { kind: 'step', id, document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' } };
}

function definitionOf(blocks: readonly unknown[]) {
    return WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks });
}

const root = createWorkflowInvocationIndexFixture({ id: 'root', parentRecordId: null, memberOrdinal: '0', sequence: '0' });

function child(overrides: Readonly<{ id: string; parentRecordId: string; memberOrdinal: string; attempt?: string; sequence: string }>) {
    return createWorkflowInvocationIndexFixture({
        id: overrides.id,
        parentRecordId: overrides.parentRecordId,
        memberOrdinal: overrides.memberOrdinal,
        attempt: overrides.attempt ?? '0',
        sequence: overrides.sequence,
    });
}

describe('projectWorkflowInvocationStructure', () => {
    it('uses completed coverage even when invocation mechanics failed', () => {
        const definition = definitionOf([step('step-1-reviewer-1')]);
        const invocation = createWorkflowInvocationIndexFixture({ id: 'reviewer', parentRecordId: 'root',
            memberOrdinal: '0', sequence: '1', lifecycle: 'failed' });
        const invocations = [root, invocation];
        const reviewers = projectReviewRoundReviewers({ state: 'completed', reviewerIds: ['step-1-reviewer-1'], runs: [],
            reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'completed' }],
        }, undefined);
        const structure = projectWorkflowInvocationStructure({ definition, invocations });
        const state = projectWorkflowFlowRunStates({ invocations, structure, recordedStatuses: projectWorkflowRecordedStatuses({ definition,
            reviewers: projectWorkflowReviewerStatuses(reviewers), tests: [], invocations, structure, progressById: undefined }) }).get('step-1-reviewer-1')?.[0];
        expect(state).toMatchObject({ lifecycle: 'failed', statusPresentation: {
            variant: 'neutral', marker: { kind: 'icon', icon: 'check-circle' },
        } });
    });
    it('projects the settled typed reviewer cause instead of mechanical invocation success', async () => {
        const definition = definitionOf([step('step-1-reviewer-1')]);
        const invocation = createWorkflowInvocationIndexFixture({ id: 'reviewer', parentRecordId: 'root',
            memberOrdinal: '0', sequence: '1', lifecycle: 'completed' });
        const invocations = [root, invocation];
        const reviewers = projectReviewRoundReviewers({ state: 'partial', reviewerIds: ['step-1-reviewer-1'], runs: [],
            reviewerOutcomes: [{ reviewerId: 'step-1-reviewer-1', outcome: 'failed',
                reason: { run: 'launch_failed', errorCode: 'provider_model_not_found' } }],
        }, undefined);
        const structure = projectWorkflowInvocationStructure({ definition, invocations });
        const state = projectWorkflowFlowRunStates({ invocations, structure, recordedStatuses: projectWorkflowRecordedStatuses({ definition,
            reviewers: projectWorkflowReviewerStatuses(reviewers), tests: [], invocations, structure, progressById: undefined }) }).get('step-1-reviewer-1')?.[0];
        const { t } = await import('@/text');
        expect(state).toMatchObject({ lifecycle: 'completed', statusPresentation: {
            label: t('settingsProviders.errors.modelNotFoundTitle'),
            detail: t('settingsProviders.errors.modelNotFoundDescription'),
            variant: 'warning', marker: { kind: 'icon', icon: 'warning-circle' },
        } });
    });
    it('names the repair step of a failed code block', () => {
        const definition = definitionOf([{ kind: 'code', id: 'script', code: 'return 1;', input: [],
            onFailure: { then: 'stop', steps: [step('repair')] } }]);
        const script = child({ id: 'script-row', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const repair = child({ id: 'repair-row', parentRecordId: script.id, memberOrdinal: '0', sequence: '2' });
        const structure = projectWorkflowInvocationStructure({ definition, invocations: [root, script, repair] });
        expect(structure.get(repair.id)).toMatchObject({ nodeId: 'repair', blockId: 'repair' });
    });
    it('names a recorded Agent target on the Map through the catalog', () => {
        const agentTargetKey = 'agent:happier.agent.muse/muse';
        const definition = definitionOf([{ kind: 'loop', id: 'agents', repetition: { kind: 'items',
            items: { kind: 'literal', value: [agentTargetKey] }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [step('inspect')] }]);
        const loop = child({ id: 'loop', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const frame = child({ id: 'frame', parentRecordId: loop.id, memberOrdinal: '0', sequence: '2' });
        const leaf = child({ id: 'leaf', parentRecordId: frame.id, memberOrdinal: '0', sequence: '3' });
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'loop', attempt: '0',
            logicalInvocationRecordId: frame.id, invocationPath: { blockId: 'agents', scope: [{ kind: 'iteration', blockId: 'agents', index: 0 }] },
            frame: { ownerBlockId: 'agents', source: { kind: 'item', index: '0', displayLabel: agentTargetKey } } };
        const invocations = [root, loop, frame, leaf];
        const projection = projectWorkflowFlow(definition);
        const read = (label: string | null) => {
            const structure = projectWorkflowInvocationStructure({ definition, invocations,
                progressByInvocationId: new Map([[frame.id, progress]]),
                invocationEvidenceById: new Map([[frame.id, { progress, index: frame }]]),
                resolveAgentLabel: (key: string) => key === agentTargetKey ? label : null,
            });
            return projectWorkflowFlowRunStates({ invocations, structure, projection,
                formatOccurrence: occurrence => formatWorkflowOccurrenceLabel(occurrence, projection) }).get('inspect')?.[0];
        };
        const state = read('Muse');
        expect(state?.occurrenceLabel).toBe('Muse');
        expect(state?.repetitions?.[0]?.label).toBe('Muse');
        // An Agent this person doesn't have keeps a readable name, never its key.
        expect(read(null)?.occurrenceLabel).toBe(resolveAgentCatalogTitle(agentTargetKey));
    });

    it('names cold item participants from accepted inputs without opening invocation bodies', () => {
        const definition = definitionOf([{ kind: 'loop', id: 'panel', repetition: { kind: 'items',
            items: { kind: 'input', name: 'participants' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [{ ...step('review'), execution: { participant: { kind: 'item', field: 'value' } } }] }]);
        const loop = child({ id: 'panel-row', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const frame = child({ id: 'frame', parentRecordId: loop.id, memberOrdinal: '1', sequence: '2' });
        const leaf = child({ id: 'review-row', parentRecordId: frame.id, memberOrdinal: '0', sequence: '3' });
        const inputs = { participants: [
            { kind: 'session', session: { serverId: 'home', sessionId: 'alex' } },
            { kind: 'session', session: { serverId: 'home', sessionId: 'bea' } },
        ] };
        const project = (serverId: string) => projectWorkflowInvocationStructure({ definition,
            invocations: [root, loop, frame, leaf], inputs, serverId,
            sessionDisplayLabelsById: new Map([['alex', 'Alex'], ['bea', 'Bea']]) });
        expect(project('home').get(leaf.id)?.occurrence).toEqual([
            { kind: 'item', blockId: 'panel', index: 1, displayLabel: 'Bea' },
        ]);
        expect(project('another-home').get(leaf.id)?.occurrence).toEqual([
            { kind: 'item', blockId: 'panel', index: 1 },
        ]);
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: leaf.attempt,
            logicalInvocationRecordId: leaf.id, invocationPath: { blockId: 'review', scope: [{ kind: 'iteration', blockId: 'panel', index: 1 }] },
            execution: { kind: 'session', sessionId: 'spawned-reviewer', localInputId: 'review-input' } };
        const model = { kind: 'model', launch: { title: 'Bea', executionTarget: { serverId: 'home', machineId: 'machine' },
            directory: { kind: 'path', path: '/repo' }, agentTarget: { kind: 'agent', identity: { pluginId: 'external.agent', localId: 'reviewer' } } } };
        expect(projectWorkflowInvocationStructure({ definition, invocations: [root, loop, frame, leaf],
            inputs: { participants: [model, model] }, serverId: 'home', progressByInvocationId: new Map([[leaf.id, progress]]),
            invocationEvidenceById: new Map([[leaf.id, { index: leaf, progress }]]),
            sessionDisplayLabelsById: new Map([['spawned-reviewer', 'Generated step Session title']]),
        }).get(leaf.id)?.occurrence).toEqual([{ kind: 'item', blockId: 'panel', index: 1, displayLabel: 'Bea' }]);
    });
    it('names item-bound participants from the exact admitted Session and refuses stale or misbound names', () => {
        const definition = definitionOf([{ kind: 'loop', id: 'panel', repetition: { kind: 'items',
            items: { kind: 'input', name: 'participants' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [{ ...step('review'), execution: { participant: { kind: 'item', field: 'value' } } }] }]);
        const loop = child({ id: 'panel-row', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const frame = child({ id: 'frame', parentRecordId: loop.id, memberOrdinal: '0', sequence: '2' });
        const leaf = child({ id: 'review-row', parentRecordId: frame.id, memberOrdinal: '0', sequence: '3' });
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'step', attempt: '0',
            logicalInvocationRecordId: leaf.id, invocationPath: { blockId: 'review', scope: [{ kind: 'iteration', blockId: 'panel', index: 0 }] },
            execution: { kind: 'session', sessionId: 'external-reviewer', localInputId: 'review-input' } };
        const frameProgress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'loop', attempt: frame.attempt,
            logicalInvocationRecordId: frame.id, invocationPath: { blockId: 'panel', scope: progress.invocationPath.scope },
            frame: { ownerBlockId: 'panel', source: { kind: 'item', index: '0', displayLabel: 'session' } } };
        const project = (contentRevision = leaf.contentRevision, sessionId = 'external-reviewer', frameLabel = 'session', participantPath?: string[]) => {
            const namedFrame: WorkflowProgressEnvelopeV1 = { ...frameProgress,
                frame: { ownerBlockId: 'panel', source: { kind: 'item', index: '0', displayLabel: frameLabel } } };
            const loopBlock = definition.blocks[0];
            if (loopBlock?.kind !== 'loop') throw new Error('Expected the panel loop');
            const scopedDefinition = participantPath === undefined ? definition : definitionOf([{ ...loopBlock,
                body: [{ ...step('review'), execution: { participant: { kind: 'item', field: 'value', path: participantPath } } }] }]);
            const structure = projectWorkflowInvocationStructure({ definition: scopedDefinition, invocations: [root, loop, frame, leaf],
                progressByInvocationId: new Map([[frame.id, namedFrame], [leaf.id, progress]]),
                invocationEvidenceById: new Map([[frame.id, { index: frame, progress: namedFrame }],
                    [leaf.id, { index: { ...leaf, contentRevision }, progress }]]),
                sessionDisplayLabelsById: new Map([[sessionId, 'Release reviewer']]) });
            return projectWorkflowFlowRunStates({ invocations: [root, loop, frame, leaf], structure,
                formatOccurrence: occurrence => formatWorkflowOccurrenceLabel(occurrence, projectWorkflowFlow(definition)) }).get('review')?.[0]?.occurrenceLabel;
        };
        expect(project()).toBe('Release reviewer');
        const unnamed = formatWorkflowOccurrenceLabel([{ kind: 'item', blockId: 'panel', index: 0 }], projectWorkflowFlow(definition));
        expect(project('stale')).toBe(unnamed);
        expect(project(leaf.contentRevision, 'another-session')).toBe(unnamed);
        expect(project(leaf.contentRevision, 'unloaded-session', 'External reviewer')).toBe('External reviewer');
        expect(project(leaf.contentRevision, 'external-reviewer', 'Issue #1482', ['assignee'])).toBe('Issue #1482');
    });
    it('states which loop items an occurrence sits in, for the Map item selector', () => {
        const definition = definitionOf([{ kind: 'loop', id: 'files', repetition: { kind: 'items',
            items: { kind: 'literal', value: [] }, execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [step('inspect')] }]);
        const loop = child({ id: 'loop', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const frame = child({ id: 'frame', parentRecordId: loop.id, memberOrdinal: '1', sequence: '2' });
        const leaf = child({ id: 'leaf', parentRecordId: frame.id, memberOrdinal: '0', sequence: '3' });
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'loop', attempt: '0',
            logicalInvocationRecordId: frame.id, invocationPath: { blockId: 'files', scope: [{ kind: 'iteration', blockId: 'files', index: 1 }] },
            frame: { ownerBlockId: 'files', source: { kind: 'item', index: '1', displayLabel: '#1482' } } };
        const projection = projectWorkflowFlow(definition);
        const structure = projectWorkflowInvocationStructure({ definition, invocations: [root, loop, frame, leaf],
            progressByInvocationId: new Map([[frame.id, progress]]), invocationEvidenceById: new Map([[frame.id, { progress, index: frame }]]) });
        const runStates = projectWorkflowFlowRunStates({ invocations: [root, loop, frame, leaf], structure, projection });
        expect(runStates.get('inspect')?.[0]?.repetitions).toEqual([{ loopNodeId: 'files', index: 1, label: '#1482' }]);
    });
    it('names leaf occurrences from their exact opened item frame and drops stale frame labels', () => {
        const definition = definitionOf([{ kind: 'loop', id: 'files', repetition: { kind: 'items',
            items: { kind: 'literal', value: [] }, execution: 'parallel', failurePolicy: 'collect_outcomes' }, body: [step('inspect')] }]);
        const loop = child({ id: 'loop', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const frame = child({ id: 'frame', parentRecordId: loop.id, memberOrdinal: '0', sequence: '2' });
        const leaf = child({ id: 'leaf', parentRecordId: frame.id, memberOrdinal: '0', sequence: '3' });
        const progress: WorkflowProgressEnvelopeV1 = { kind: 'happier.workflow-progress.v1', blockKind: 'loop', attempt: '0',
            logicalInvocationRecordId: frame.id, invocationPath: { blockId: 'files', scope: [{ kind: 'iteration', blockId: 'files', index: 0 }] },
            frame: { ownerBlockId: 'files', source: { kind: 'item', index: '0', displayLabel: '#1482' } } };
        const project = (contentRevision: string) => projectWorkflowInvocationStructure({ definition, invocations: [root, loop, frame, leaf],
            progressByInvocationId: new Map([[frame.id, progress]]),
            invocationEvidenceById: new Map([[frame.id, { progress, index: { ...frame, contentRevision } }]]) });
        expect(project(frame.contentRevision).get(leaf.id)?.occurrence).toEqual([{ kind: 'item', blockId: 'files', index: 0, displayLabel: '#1482' }]);
        expect(project('999').get(leaf.id)?.occurrence).toEqual([{ kind: 'item', blockId: 'files', index: 0 }]);
        const newerFrame = { ...frame, id: 'new-frame', attempt: '1' };
        expect(projectWorkflowInvocationStructure({ definition, invocations: [root, loop, frame, newerFrame,
            { ...leaf, parentRecordId: newerFrame.id }], progressByInvocationId: new Map([[frame.id, progress]]),
            invocationEvidenceById: new Map([[frame.id, { progress, index: frame }]]) }).get(leaf.id)?.occurrence)
            .toEqual([{ kind: 'item', blockId: 'files', index: 0 }]);
    });
    it('exposes recorded occurrence timing and resolved item progress with the authored concurrency', () => {
        const definition = definitionOf([{ kind: 'loop', id: 'batch', repetition: { kind: 'items',
            items: { kind: 'literal', value: [] }, execution: 'parallel', failurePolicy: 'collect_outcomes', maxConcurrent: 6 }, body: [step('check')] }]);
        const loop = child({ id: 'loop-row', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const progress = { kind: 'happier.workflow-progress.v1' as const, blockKind: 'loop' as const,
            invocationPath: { blockId: 'batch', scope: [] }, attempt: '0', logicalInvocationRecordId: loop.id,
            timing: { startedAt: '2026-10-11T10:00:00.000Z', finishedAt: '2026-10-11T10:02:00.000Z' },
            loopProgress: { completed: 214, total: 500 } };
        const invocations = [root, loop];
        const structure = projectWorkflowInvocationStructure({ definition, invocations });
        const project = (progressByInvocationId = new Map([[loop.id, progress]])) => projectWorkflowFlowRunStates({
            invocations, structure, progressByInvocationId, projection: projectWorkflowFlow(definition),
        });
        expect(project().get('batch')?.[0]).toMatchObject({ invocationId: loop.id, timing: progress.timing,
            loopProgress: { completed: 214, total: 500, maxConcurrent: 6 } });
        expect(project(new Map()).get('batch')?.[0]).not.toHaveProperty('timing');
        expect(project(new Map([[loop.id, { ...progress, attempt: '1' }]])).get('batch')?.[0]).not.toHaveProperty('loopProgress');
        const cappedLoop = definition.blocks[0]!;
        if (cappedLoop.kind !== 'loop') throw new Error('loop_missing');
        const uncapped = definitionOf([{ ...cappedLoop, repetition: { ...cappedLoop.repetition, maxConcurrent: undefined } }]);
        expect(projectWorkflowFlowRunStates({ invocations, structure, progressByInvocationId: new Map([[loop.id, progress]]),
            projection: projectWorkflowFlow(uncapped) }).get('batch')?.[0]?.loopProgress).toEqual({ completed: 214, total: 500 });
    });
    it('joins nested, repeated child occurrences and held Wait rows to their own Flow nodes from frozen children', () => {
        const nested = (id: string, workflowRef: string) => ({ kind: 'workflow', id, workflowRef, input: {} });
        const definition = definitionOf([step('same'), nested('call', 'builtin:review')]);
        const frozenChildren = {
            'builtin:review': definitionOf([{
                kind: 'loop', id: 'same', repetition: { kind: 'items', items: { kind: 'literal', value: ['a', 'b'] },
                    execution: 'parallel', failurePolicy: 'collect_outcomes' },
                body: [nested('inner', 'builtin:plan')],
            }]),
            'builtin:plan': definitionOf([{ kind: 'wait', id: 'same', document: { text: 'Continue?', references: [], attachments: [] } }]),
        };
        const invocations = [root,
            child({ id: 'parent', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
            child({ id: 'call', parentRecordId: 'root', memberOrdinal: '1', sequence: '2' }),
            child({ id: 'loop', parentRecordId: 'call', memberOrdinal: '0', sequence: '3' }),
            ...[0, 1].flatMap((index) => [
                child({ id: `frame-${index}`, parentRecordId: 'loop', memberOrdinal: String(index), sequence: String(4 + index * 3) }),
                child({ id: `inner-${index}`, parentRecordId: `frame-${index}`, memberOrdinal: '0', sequence: String(5 + index * 3) }),
                { ...child({ id: `wait-${index}`, parentRecordId: `inner-${index}`, memberOrdinal: '0', sequence: String(6 + index * 3) }),
                    lifecycle: 'waiting_for_review' as const },
            ]),
        ];
        const openedLoop: WorkflowProgressEnvelopeV1 = {
            kind: 'happier.workflow-progress.v1', blockKind: 'loop',
            invocationPath: { blockId: 'same', scope: [{ kind: 'workflow', blockId: 'call' }] },
            attempt: '0', logicalInvocationRecordId: 'loop',
        };
        const openedWait: WorkflowProgressEnvelopeV1 = {
            kind: 'happier.workflow-progress.v1', blockKind: 'wait',
            invocationPath: { blockId: 'same', scope: [{ kind: 'workflow', blockId: 'call' },
                { kind: 'iteration', blockId: 'same', index: 1 }, { kind: 'workflow', blockId: 'inner' }] },
            frame: { ownerBlockId: 'same', source: { kind: 'item', index: '1' } },
            attempt: '0', logicalInvocationRecordId: 'wait-1',
        };
        const openedInner: WorkflowProgressEnvelopeV1 = {
            ...openedWait, blockKind: 'workflow', logicalInvocationRecordId: 'inner-1',
            invocationPath: { blockId: 'inner', scope: openedWait.invocationPath.scope.slice(0, -1) },
        };
        const projection = projectWorkflowFlow(definition, frozenChildren);
        expect(resolveWorkflowInvocationBlock({ definition, frozenChildren, invocationPath: openedWait.invocationPath }))
            .toBe(frozenChildren['builtin:plan'].blocks[0]);
        expect(resolveWorkflowInvocationBlockContext({ definition, frozenChildren, sourceRef: 'saved:parent',
            invocationPath: openedWait.invocationPath })).toEqual({ block: frozenChildren['builtin:plan'].blocks[0],
            definition: frozenChildren['builtin:plan'], sourceRef: 'builtin:plan' });
        // Opened and unopened ancestry must make the same join even with colliding ids.
        for (const progressByInvocationId of [undefined, new Map([['loop', openedLoop]]),
            new Map([['wait-1', openedWait]]), new Map([['inner-1', openedInner]])]) {
            const structure = projectWorkflowInvocationStructure({ definition, frozenChildren, invocations, progressByInvocationId });
            expect(structure.get('loop')?.nodeId).not.toBe('same');
            const wait = structure.get('wait-1')!;
            expect(wait).toMatchObject({ isFrame: false, coverageKind: 'executable', occurrence: [
                { kind: 'workflow', blockId: 'call' }, { kind: 'item', blockId: 'same', index: 1 },
                { kind: 'workflow', blockId: 'inner' },
            ] });
            expect(projection.nodesById.get(wait.nodeId!)).toMatchObject({ kind: 'wait', blockId: 'same' });
            const states = projectWorkflowFlowRunStates({ invocations, structure });
            expect(states.get(wait.nodeId!)?.map((state) => [state.invocationId, state.lifecycle])).toEqual([
                ['wait-0', 'waiting_for_review'], ['wait-1', 'waiting_for_review'],
            ]);
        }
    });

    it('names a linear step row that was never opened, from parent links and member order alone', () => {
        const definition = definitionOf([step('analyze'), step('implement')]);
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [
                root,
                child({ id: 'a', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
                child({ id: 'b', parentRecordId: 'root', memberOrdinal: '1', sequence: '2' }),
            ],
        });

        expect(structure.get('root')).toMatchObject({ blockId: '$root', nodeId: null, isFrame: true, coverageKind: 'structural' });
        expect(structure.get('a')).toMatchObject({ blockId: 'analyze', nodeId: 'analyze', isFrame: false, occurrence: [], coverageKind: 'executable' });
        expect(structure.get('b')).toMatchObject({ blockId: 'implement', nodeId: 'implement', isFrame: false });
    });

    it.each(['recorded order', 'newest first'] as const)('names the step under every root a resumed Run has (%s)', (order) => {
        const invocations = [
            root,
            child({ id: 'first', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
            createWorkflowInvocationIndexFixture({ id: 'next-root', memberOrdinal: '0', attempt: '1', sequence: '2' }),
            child({ id: 'next', parentRecordId: 'next-root', memberOrdinal: '0', attempt: '1', sequence: '3' }),
        ];
        const structure = projectWorkflowInvocationStructure({
            definition: definitionOf([step('analyze')]),
            // The Run's page lists rows that need someone before the rest of the history.
            invocations: order === 'recorded order' ? invocations : [...invocations.slice(2), ...invocations.slice(0, 2)],
        });

        for (const id of ['root', 'next-root']) expect(structure.get(id)).toMatchObject({ blockId: '$root', isFrame: true });
        for (const id of ['first', 'next']) expect(structure.get(id)).toMatchObject({ blockId: 'analyze', nodeId: 'analyze', isFrame: false });
    });

    it('resolves parallel branch frames to their branch node and carries branch scope into the body', () => {
        const definition = definitionOf([{
            kind: 'parallel',
            id: 'checks',
            failurePolicy: 'collect_outcomes',
            branches: [
                { id: 'left', blocks: [step('lint')] },
                { id: 'right', blocks: [step('types')] },
            ],
        }]);
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [
                root,
                child({ id: 'checks', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
                child({ id: 'frame-left', parentRecordId: 'checks', memberOrdinal: '0', sequence: '2' }),
                child({ id: 'frame-right', parentRecordId: 'checks', memberOrdinal: '1', sequence: '3' }),
                child({ id: 'lint-row', parentRecordId: 'frame-left', memberOrdinal: '0', sequence: '4' }),
                child({ id: 'types-row', parentRecordId: 'frame-right', memberOrdinal: '0', sequence: '5' }),
            ],
        });

        expect(structure.get('checks')).toMatchObject({ nodeId: 'checks', blockId: 'checks', isFrame: false, coverageKind: 'structural' });
        expect(structure.get('frame-left')).toMatchObject({ nodeId: 'checks#left', isFrame: true, coverageKind: 'structural' });
        expect(structure.get('lint-row')).toMatchObject({
            nodeId: 'lint',
            occurrence: [{ kind: 'branch', blockId: 'checks', branchId: 'left' }],
        });
        expect(structure.get('types-row')).toMatchObject({
            nodeId: 'types',
            occurrence: [{ kind: 'branch', blockId: 'checks', branchId: 'right' }],
        });
    });

    it('counts Agent, Action and Wait steps without counting a nested Workflow container', () => {
        const definition = definitionOf([
            step('agent'),
            { kind: 'action', id: 'action', actionId: 'session.message.send', input: {} },
            { kind: 'workflow', id: 'nested', workflowRef: 'builtin:review', input: {} },
            { kind: 'wait', id: 'wait', document: { text: 'Continue?', references: [], attachments: [] } },
        ]);
        const invocations = [root, ...definition.blocks.map((block, ordinal) => child({
            id: block.id, parentRecordId: 'root', memberOrdinal: String(ordinal), sequence: String(ordinal + 1),
        }))].map((invocation) => ({ ...invocation, lifecycle: 'completed' as const }));
        const structure = projectWorkflowInvocationStructure({ definition, invocations });

        expect(structure.get('root')?.coverageKind).toBe('structural');
        for (const block of definition.blocks) {
            expect(structure.get(block.id)).toMatchObject({ blockId: block.id, nodeId: block.id,
                coverageKind: block.kind === 'workflow' ? 'structural' : 'executable' });
        }
        expect(summarizeWorkflowInvocationCoverage(invocations, {
            kindsByInvocationId: new Map([...structure].map(([id, entry]) => [id, entry.coverageKind])),
            historyComplete: false,
        })).toEqual({ observedLeafCounts: { completed: 3, failed: 0, attention: 0 }, coverage: 'partial', knownFailure: false });
    });

    it('uses the opened child kind and scope without mistaking a same-id parent block for its Flow node', () => {
        const definition = definitionOf([
            { kind: 'workflow', id: 'nested', workflowRef: 'builtin:review', input: {} },
        ]);
        const progress: WorkflowProgressEnvelopeV1 = {
            kind: 'happier.workflow-progress.v1',
            invocationPath: { blockId: 'nested', scope: [{ kind: 'workflow', blockId: 'nested' }] },
            blockKind: 'step',
            attempt: '0',
            logicalInvocationRecordId: 'nested-row',
        };
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [root, child({ id: 'nested-row', parentRecordId: 'unloaded-frame', memberOrdinal: '0', sequence: '2' })],
            progressByInvocationId: new Map([['nested-row', progress]]),
        });

        expect(structure.get('nested-row')).toMatchObject({
            blockId: 'nested',
            nodeId: null,
            occurrence: [{ kind: 'workflow', blockId: 'nested' }],
            coverageKind: 'executable',
        });
    });

    it('distinguishes item occurrences from plain iterations using the authored repetition', () => {
        const items = definitionOf([{
            kind: 'loop',
            id: 'files',
            repetition: { kind: 'items', items: { kind: 'input', name: 'files' }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
            body: [step('inspect')],
        }]);
        const counted = definitionOf([{
            kind: 'loop',
            id: 'rounds',
            repetition: { kind: 'count', count: { kind: 'literal', value: 3 } },
            body: [step('poll')],
        }]);
        const invocations = (loopRowId: string) => [
            root,
            child({ id: loopRowId, parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
            child({ id: 'frame-1', parentRecordId: loopRowId, memberOrdinal: '1', sequence: '2' }),
            child({ id: 'body-1', parentRecordId: 'frame-1', memberOrdinal: '0', sequence: '3' }),
        ];

        expect(projectWorkflowInvocationStructure({ definition: items, invocations: invocations('files') }).get('body-1'))
            .toMatchObject({ nodeId: 'inspect', occurrence: [{ kind: 'item', blockId: 'files', index: 1 }] });
        expect(projectWorkflowInvocationStructure({ definition: counted, invocations: invocations('rounds') }).get('body-1'))
            .toMatchObject({ nodeId: 'poll', occurrence: [{ kind: 'iteration', blockId: 'rounds', index: 1 }] });
    });

    it('maps the evaluator slot that follows an evaluate loop body', () => {
        const definition = definitionOf([{
            kind: 'loop',
            id: 'judge',
            repetition: { kind: 'evaluate', maxIterations: 3, history: 'latest', evaluator: step('decide') },
            body: [step('summarize')],
        }]);
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [
                root,
                child({ id: 'judge', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
                child({ id: 'frame-0', parentRecordId: 'judge', memberOrdinal: '0', sequence: '2' }),
                child({ id: 'body', parentRecordId: 'frame-0', memberOrdinal: '0', sequence: '3' }),
                child({ id: 'evaluator', parentRecordId: 'frame-0', memberOrdinal: '1', sequence: '4' }),
            ],
        });

        expect(structure.get('body')).toMatchObject({ nodeId: 'summarize' });
        expect(structure.get('evaluator')).toMatchObject({ nodeId: 'decide' });
    });

    it('refuses to guess which conditional branch ran when both are reachable at that ordinal', () => {
        const definition = definitionOf([step('decide'), {
            kind: 'if',
            id: 'gate',
            when: { kind: 'compare', operator: 'eq', left: { kind: 'result', producer: { blockId: 'decide' }, path: [] }, right: { kind: 'literal', value: 'apply' } },
            then: [step('apply')],
            otherwise: [{ kind: 'loop', id: 'checks',
                repetition: { kind: 'items', items: { kind: 'literal', value: [] }, execution: 'parallel', failurePolicy: 'collect_outcomes' },
                body: [step('check')],
            }],
        }]);
        // The identical public slot can be an executable leaf or a structural
        // container. Even a complete index cannot supply an exact leaf total.
        const invocations = [
            root,
            child({ id: 'decide', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
            child({ id: 'gate', parentRecordId: 'root', memberOrdinal: '1', sequence: '2' }),
            child({ id: 'selected', parentRecordId: 'gate', memberOrdinal: '0', sequence: '3' }),
        ].map((invocation) => ({ ...invocation, lifecycle: 'completed' as const }));
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations,
        });

        expect(structure.get('gate')).toMatchObject({ nodeId: 'gate' });
        expect(structure.get('selected')).toMatchObject({ nodeId: null, blockId: null, coverageKind: 'unknown' });
        expect(summarizeWorkflowInvocationCoverage(invocations, {
            kindsByInvocationId: new Map([...structure].map(([id, entry]) => [id, entry.coverageKind])),
            historyComplete: true,
        })).toMatchObject({ coverage: 'partial', observedLeafCounts: { completed: 1 } });
        // Both outcomes have exactly these public rows: the zero-item loop has
        // no children. Only opened private progress tells whether a second
        // executable step completed, so counting the public rows is wrong.
        for (const [blockKind, blockId, completed] of [['step', 'apply', 2], ['loop', 'checks', 1]] as const) {
            const opened: WorkflowProgressEnvelopeV1 = {
                kind: 'happier.workflow-progress.v1', blockKind,
                invocationPath: { blockId, scope: [] }, attempt: '0', logicalInvocationRecordId: 'selected',
            };
            const resolved = projectWorkflowInvocationStructure({ definition, invocations,
                progressByInvocationId: new Map([['selected', opened]]) });
            expect(summarizeWorkflowInvocationCoverage(invocations, {
                kindsByInvocationId: new Map([...resolved].map(([id, entry]) => [id, entry.coverageKind])),
                historyComplete: true,
            })).toMatchObject({ coverage: 'complete', observedLeafCounts: { completed } });
        }
    });

    it('prefers the authoritative opened path over derivation and uses it to resolve the ambiguous branch', () => {
        const definition = definitionOf([{
            kind: 'if',
            id: 'gate',
            when: { kind: 'compare', operator: 'eq', left: { kind: 'literal', value: 1 }, right: { kind: 'literal', value: 1 } },
            then: [step('apply')],
            otherwise: [step('skipReport')],
        }]);
        const progress: WorkflowProgressEnvelopeV1 = {
            kind: 'happier.workflow-progress.v1',
            invocationPath: { blockId: 'skipReport', scope: [] },
            blockKind: 'step',
            attempt: '0',
            logicalInvocationRecordId: 'selected',
        };
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [
                root,
                child({ id: 'gate', parentRecordId: 'root', memberOrdinal: '0', sequence: '1' }),
                child({ id: 'selected', parentRecordId: 'gate', memberOrdinal: '0', sequence: '2' }),
            ],
            progressByInvocationId: new Map([['selected', progress]]),
        });

        expect(structure.get('selected')).toMatchObject({ nodeId: 'skipReport', blockId: 'skipReport' });
    });

    it('keeps every retry attempt of one member slot as its own occurrence of the same node', () => {
        const definition = definitionOf([step('analyze')]);
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [
                root,
                child({ id: 'first', parentRecordId: 'root', memberOrdinal: '0', attempt: '0', sequence: '1' }),
                child({ id: 'second', parentRecordId: 'root', memberOrdinal: '0', attempt: '1', sequence: '2' }),
            ],
        });

        expect(structure.get('first')).toMatchObject({ nodeId: 'analyze' });
        expect(structure.get('second')).toMatchObject({ nodeId: 'analyze' });
    });

    it('leaves a row whose ancestry is not loaded unresolved instead of attaching it to the wrong node', () => {
        const definition = definitionOf([step('analyze')]);
        const structure = projectWorkflowInvocationStructure({
            definition,
            invocations: [child({ id: 'orphan', parentRecordId: 'unloaded-frame', memberOrdinal: '0', sequence: '9' })],
        });

        expect(structure.get('orphan')).toBeUndefined();
    });

    it('resolves nothing at all without a frozen definition', () => {
        const structure = projectWorkflowInvocationStructure({ definition: null, invocations: [root] });
        expect(structure.size).toBe(0);
    });

    it('uses the canonical target predicate without BackendTargetKeyV2Schema.safeParse while preserving agent: and backend: labels', () => {
        const agentKey = 'agent:happier.agent.muse/muse';
        const backendKey = 'backend:claude';
        const humanLabel = 'Deploy worker 1';
        const definition = definitionOf([{
            kind: 'loop',
            id: 'targets',
            repetition: {
                kind: 'items',
                items: { kind: 'literal', value: [agentKey, backendKey, humanLabel] },
                execution: 'parallel',
                failurePolicy: 'collect_outcomes',
            },
            body: [step('inspect')],
        }]);
        const loop = child({ id: 'loop', parentRecordId: root.id, memberOrdinal: '0', sequence: '1' });
        const frames = [agentKey, backendKey, humanLabel].map((displayLabel, idx) => {
            const frame = child({ id: `frame-${idx}`, parentRecordId: loop.id, memberOrdinal: String(idx), sequence: String(2 + idx * 2) });
            const leaf = child({ id: `leaf-${idx}`, parentRecordId: frame.id, memberOrdinal: '0', sequence: String(3 + idx * 2) });
            const progress: WorkflowProgressEnvelopeV1 = {
                kind: 'happier.workflow-progress.v1',
                blockKind: 'loop',
                attempt: '0',
                logicalInvocationRecordId: frame.id,
                invocationPath: { blockId: 'targets', scope: [{ kind: 'iteration', blockId: 'targets', index: idx }] },
                frame: { ownerBlockId: 'targets', source: { kind: 'item', index: String(idx), displayLabel } },
            };
            return { frame, leaf, progress };
        });
        const invocations = [root, loop, ...frames.flatMap(f => [f.frame, f.leaf])];
        const progressByInvocationId = new Map(frames.map(f => [f.frame.id, f.progress]));
        const invocationEvidenceById = new Map(frames.map(f => [f.frame.id, { progress: f.progress, index: f.frame }]));

        const safeParseSpy = vi.spyOn(BackendTargetKeyV2Schema, 'safeParse');
        try {
            const structure = projectWorkflowInvocationStructure({
                definition,
                invocations,
                progressByInvocationId,
                invocationEvidenceById,
                resolveAgentLabel: (key) => (key === agentKey ? 'Muse' : key === backendKey ? 'Claude' : null),
            });
            expect(safeParseSpy).not.toHaveBeenCalled();
            expect(structure.get('leaf-0')?.occurrence[0]).toMatchObject({ kind: 'item', displayLabel: 'Muse' });
            expect(structure.get('leaf-1')?.occurrence[0]).toMatchObject({ kind: 'item', displayLabel: 'Claude' });
            expect(structure.get('leaf-2')?.occurrence[0]).toMatchObject({ kind: 'item', displayLabel: humanLabel });
        } finally {
            safeParseSpy.mockRestore();
        }
    });
});
