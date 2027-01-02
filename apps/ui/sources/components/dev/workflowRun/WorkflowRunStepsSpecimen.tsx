import * as React from 'react';
import { WORKFLOW_RUN_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowInvocationListResultV1Schema, WorkflowRunUpdateRequestV1Schema, type WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { withoutWorkflowRunSteps } from '@/sync/domains/workflows/workflowRunStepEdits';
import { walkWorkflowBlocks, WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { WorkflowRunStepsEditor } from '@/components/workflows/screens/WorkflowRunStepsEditor';
import { createWorkflowInvocationIndexFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import type { WorkflowActionExecute } from '@/sync/domains/workflows/callWorkflowAction';
import { projectWorkflowRunStepEdits, readWorkflowRunMovedSteps } from '@/sync/domains/workflows/workflowRunStepEdits';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';

const SCENES = ['open', 'other', 'newStart', 'newer', 'away', 'view', 'ended', 'leftOut', 'leftOutSaved', 'stillUses', 'agent', 'added', 'addedRefused', 'addedFault', 'moved', 'movedRefused', 'waiting', 'paused'] as const;
export type WorkflowRunStepsScene = typeof SCENES[number];
export const isWorkflowRunStepsScene = (scene: string | undefined): scene is WorkflowRunStepsScene => SCENES.some(known => known === scene);

const RUN_ID = 'run-spring-catalogue';
const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const retry = { maxAttempts: 2, allowSideEffects: true };
const result = (blockId: string) => ({ kind: 'result', producer: { blockId, scope: { kind: 'current' } }, path: [] });
const catalogue = (check: string, readsDescriptions = false) => WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { agentTarget: claude }, blocks: [
    { kind: 'step', id: 'collect', name: 'Collect the products', retry, document: { text: 'List every product in the spring folder with its price and its photo.' } },
    { kind: 'step', id: 'describe', name: 'Write each description', retry, timeoutMs: 600_000, document: { text: 'Write two friendly sentences about the product. Say what it is made of and who it is for.' } },
    { kind: 'step', id: 'check', name: 'Check the prices', retry, document: { text: check }, ...(readsDescriptions ? { input: [result('describe')] } : {}) },
    { kind: 'wait', id: 'approve', name: 'Nora looks it over', document: { text: 'Is the catalogue ready to go to the printer?' } },
    { kind: 'loop', id: 'proof', name: 'Correct the print file', body: [
        { kind: 'step', id: 'correct', name: 'Look for mistakes', retry, document: { text: 'Read the print file page by page and correct every mistake you find.' } },
    ], repetition: { kind: 'until', maxIterations: 5, maxElapsedMs: 1_800_000,
        stopWhen: { kind: 'exists', value: result('correct') } } },
    { kind: 'loop', id: 'shops', name: 'Tell every shop', body: [
        { kind: 'step', id: 'tell', name: 'Write to the shop', retry, document: { text: 'Write a short note that the spring catalogue is on its way.' } },
        { kind: 'step', id: 'order', name: 'Ask what they need', retry, document: { text: 'Ask the shop how many catalogues it needs, and note the answer.' } },
    ], repetition: { kind: 'items', items: { kind: 'literal', value: ['Berlin', 'Paris', 'Lyon'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' } },
] });

/** Dev-only: the steps of a Run that is going on. Edit a step, or leave one out, and save to see the scene's answer; no RPC is issued. `stillUses` refuses to leave out the descriptions; `agent` is a Run an Agent began, `added` has a step somebody added, and `addedRefused`/`addedFault` refuse a new step. `moved` has a step somebody moved, and `movedRefused` refuses the prices in front of the descriptions they read. `waiting` asks a question and keeps the change for its answer; `paused` takes none until it goes on. */
export function WorkflowRunStepsSpecimen(props: Readonly<{ scene: WorkflowRunStepsScene }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const accountId = lifetime?.scope.accountId;
    const execute = React.useMemo((): WorkflowActionExecute => {
        let revision = 4;
        const authored = catalogue('Compare each price with the price list and mark what differs.', props.scene === 'stillUses' || props.scene === 'movedRefused');
        const without = (from: WorkflowDefinitionV1, blockIds: readonly string[]) => withoutWorkflowRunSteps(from, new Set(blockIds));
        const idsOf = (from: WorkflowDefinitionV1) => walkWorkflowBlocks(from.blocks).map(({ id }) => id);
        const remaining: Record<string, number | null> = { collect: 0, describe: 14, check: null, approve: 1, correct: null, tell: 3, order: 3 };
        let leftOut = props.scene === 'leftOutSaved' ? ['describe', 'approve'] : [];
        const check = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'step', id: 'spelling', name: 'Read it once more', retry,
            document: { text: 'Read the note once more and correct the spelling.' } }] }).blocks;
        let added = props.scene === 'added' ? ['spelling'] : [];
        if (added.length > 0) remaining.spelling = 3;
        let definition: WorkflowDefinitionV1 = added.length === 0 ? without(authored, leftOut)
            : { ...authored, blocks: authored.blocks.map(block => block.kind === 'loop' && block.id === 'shops'
                ? { ...block, body: block.body.flatMap(step => step.id === 'tell' ? [step, ...check] : [step]) } : block) };
        if (props.scene === 'moved') definition = { ...definition, blocks: definition.blocks.flatMap(block =>
            block.id === 'check' ? [] : block.id === 'approve' ? [block, ...definition.blocks.filter(({ id }) => id === 'check')] : [block]) };
        const attribution = (ago: number) => ({ editorAccountId: accountId ?? 'nora', editedAtMs: Date.now() - ago });
        let history: NonNullable<WorkflowRunGetResultV1['definitionRevisionHistory']> = [{ revision: 3, blockIds: ['check'], attribution: attribution(720_000) },
            ...(props.scene === 'moved' ? [{ revision: 4, blockIds: ['check'], movedBlockIds: ['check'], attribution: attribution(240_000) }] : []),
            ...(added.length === 0 ? [] : [{ revision: 4, blockIds: added, attribution: attribution(240_000) }]),
            ...(leftOut.length === 0 ? [] : [{ revision: 4, blockIds: leftOut, omittedBlockIds: leftOut, attribution: attribution(240_000) }])];
        const dispatch: WorkflowActionExecute['confirmed'] = async (actionId, input) => {
            if (actionId === 'workflow.run.invocations.list') {
                const index = createWorkflowInvocationIndexFixture({ id: 'nora-looks', runId: RUN_ID, lifecycle: 'waiting_for_review' });
                const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: index.attempt, logicalInvocationRecordId: index.id,
                    invocationPath: { blockId: 'approve', scope: [] }, blockKind: 'wait' });
                return { ok: true, result: WorkflowInvocationListResultV1Schema.parse({ invocations: [index], parentRevision: 4, invocationDetails: [{ index, parentRevision: 4, progress }] }) };
            }
            if (actionId !== WORKFLOW_RUN_UPDATE_ACTION_ID_V1) {
                const opened = createWorkflowRunStepsFixture({ runId: RUN_ID, title: 'Spring catalogue', revision, definition, history, remaining,
                ...(props.scene === 'agent' ? { startedBy: 'agent' as const } : {}),
                ...(leftOut.length === 0 && added.length === 0 && props.scene !== 'moved' ? {} : { authored, omitted: leftOut.map(blockId => ({ blockId, remainingPieces: remaining[blockId] ?? null })) }),
                ownerAccountId: props.scene === 'other' ? 'nora' : accountId, ...(props.scene === 'other' ? { held: { describe: [{}, { roleId: 'reviewer' }] } } : {}),
                ...(props.scene === 'view' ? { unavailable: 'run_access_denied' } : props.scene === 'ended' ? { unavailable: 'ineligible_state' } : {}) });
                return { ok: true, result: props.scene === 'waiting' ? { ...opened, run: { ...opened.run, state: 'waiting_for_review' } }
                    : props.scene === 'paused' ? { ...opened, run: { ...opened.run, state: 'paused' } } : opened };
            }
            const request = WorkflowRunUpdateRequestV1Schema.parse(input);
            if (props.scene === 'newStart') return { ok: true, result: { kind: 'needs_new_start' } };
            if (props.scene === 'away' || props.scene === 'waiting' || props.scene === 'paused') return { ok: true, result: { kind: 'coordinator_unavailable' } };
            const newIds = idsOf(request.definition).filter(id => !idsOf(definition).includes(id));
            if (props.scene === 'addedRefused' && newIds[0] !== undefined) return { ok: true, result: { kind: 'needs_new_start', blockId: newIds[0] } };
            const faulty = request.definition.blocks.findIndex(({ id }) => id === newIds[0]);
            if (props.scene === 'addedFault' && faulty !== -1) return { ok: false, errorCode: 'invalid_input', error: 'invalid_input', details: { issues: [
                { code: 'target_unavailable', path: `/blocks/${faulty}/execution/agentTarget`, message: 'The Agent is not available here.', blockId: newIds[0], severity: 'error' }] } };
            const reader = request.definition.blocks.findIndex(({ id }) => id === 'check');
            if (props.scene === 'stillUses' && reader !== -1 && !idsOf(request.definition).includes('describe')) return { ok: false, errorCode: 'invalid_input', error: 'invalid_input', details: { issues: [
                { code: 'missing_reference', path: `/blocks/${reader}/input/0/producer/blockId`, message: 'No block named "describe" is available here.', blockId: 'check', severity: 'error' }] } };
            if (props.scene === 'movedRefused' && reader !== -1 && reader < request.definition.blocks.findIndex(({ id }) => id === 'describe')) return { ok: false, errorCode: 'invalid_input', error: 'invalid_input', details: { issues: [
                { code: 'missing_reference', path: `/blocks/${reader}/input/0/producer/blockId`, message: 'No block named "describe" is available here.', blockId: 'check', severity: 'error' }] } };
            const stale = props.scene === 'newer' && request.expectedRevision === 4;
            revision += 1;
            const omittedBlockIds = stale ? [] : idsOf(definition).filter(id => !idsOf(request.definition).includes(id));
            const movedBlockIds = stale ? [] : [...readWorkflowRunMovedSteps(definition, request.definition, new Set())];
            const { blockIds } = projectWorkflowRunStepEdits(definition, request.definition, definition, undefined, movedBlockIds);
            leftOut = [...leftOut, ...omittedBlockIds];
            added = [...added, ...newIds];
            for (const id of newIds) remaining[id] = 3;
            definition = stale ? catalogue('Compare each price with the price list and with last year’s catalogue.') : request.definition;
            history = [...history, { revision, blockIds: stale ? ['check'] : [...blockIds, ...omittedBlockIds],
                ...(movedBlockIds.length === 0 ? {} : { movedBlockIds }),
                ...(omittedBlockIds.length === 0 ? {} : { omittedBlockIds }), attribution: attribution(0) }];
            return { ok: true, result: { kind: stale ? 'stale_revision' : 'accepted', revision } };
        };
        return createFrontDoorActionExecute({ execute: dispatch, executeConfirmed: dispatch });
    }, [accountId, props.scene]);
    return lifetime === null ? null : <WorkflowRunStepsEditor runId={RUN_ID} lifetime={lifetime} onBackToRun={() => {}} execute={execute} />;
}
