import * as React from 'react';
import { WORKFLOW_RUN_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRunUpdateRequestV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowDefinitionV1Schema, type WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { WorkflowRunStepsEditor } from '@/components/workflows/screens/WorkflowRunStepsEditor';
import { createWorkflowRunStepsFixture } from '@/dev/testkit/fixtures/workflowRunStepsFixture';
import type { WorkflowActionExecute } from '@/sync/domains/workflows/callWorkflowAction';
import { projectWorkflowRunStepEdits } from '@/sync/domains/workflows/workflowRunStepEdits';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';

const SCENES = ['open', 'other', 'newStart', 'newer', 'away', 'view', 'ended'] as const;
export type WorkflowRunStepsScene = typeof SCENES[number];
export const isWorkflowRunStepsScene = (scene: string | undefined): scene is WorkflowRunStepsScene => SCENES.some(known => known === scene);

const RUN_ID = 'run-spring-catalogue';
const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } };
const retry = { maxAttempts: 2, allowSideEffects: true };
const catalogue = (check: string) => WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { agentTarget: claude }, blocks: [
    { kind: 'step', id: 'collect', name: 'Collect the products', retry, document: { text: 'List every product in the spring folder with its price and its photo.' } },
    { kind: 'step', id: 'describe', name: 'Write each description', retry, timeoutMs: 600_000, document: { text: 'Write two friendly sentences about the product. Say what it is made of and who it is for.' } },
    { kind: 'step', id: 'check', name: 'Check the prices', retry, document: { text: check } },
    { kind: 'wait', id: 'approve', name: 'Nora looks it over', document: { text: 'Is the catalogue ready to go to the printer?' } },
    { kind: 'loop', id: 'proof', name: 'Correct the print file', body: [
        { kind: 'step', id: 'correct', name: 'Look for mistakes', retry, document: { text: 'Read the print file page by page and correct every mistake you find.' } },
    ], repetition: { kind: 'until', maxIterations: 5, maxElapsedMs: 1_800_000,
        stopWhen: { kind: 'exists', value: { kind: 'result', producer: { blockId: 'correct', scope: { kind: 'current' } }, path: [] } } } },
    { kind: 'loop', id: 'shops', name: 'Tell every shop', body: [
        { kind: 'step', id: 'tell', name: 'Write to the shop', retry, document: { text: 'Write a short note that the spring catalogue is on its way.' } },
    ], repetition: { kind: 'items', items: { kind: 'literal', value: ['Berlin', 'Paris', 'Lyon'] }, execution: 'sequential', failurePolicy: 'collect_outcomes' } },
] });

/** Dev-only: the steps of a Run that is going on. Edit a step and save to see the scene's answer; no RPC is issued. */
export function WorkflowRunStepsSpecimen(props: Readonly<{ scene: WorkflowRunStepsScene }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const accountId = lifetime?.scope.accountId;
    const execute = React.useMemo((): WorkflowActionExecute => {
        let revision = 4;
        let definition: WorkflowDefinitionV1 = catalogue('Compare each price with the price list and mark what differs.');
        let history = [{ revision: 3, blockIds: ['check'], attribution: { editorAccountId: accountId ?? 'nora', editedAtMs: Date.now() - 720_000 } }];
        const dispatch: WorkflowActionExecute['confirmed'] = async (actionId, input) => {
            if (actionId !== WORKFLOW_RUN_UPDATE_ACTION_ID_V1) return { ok: true, result: createWorkflowRunStepsFixture({ runId: RUN_ID, title: 'Spring catalogue', revision, definition, history,
                remaining: { collect: 0, describe: 14, check: null, correct: null, tell: 3 },
                ownerAccountId: props.scene === 'other' ? 'nora' : accountId, ...(props.scene === 'other' ? { held: { describe: [{}, { roleId: 'reviewer' }] } } : {}),
                ...(props.scene === 'view' ? { unavailable: 'run_access_denied' } : props.scene === 'ended' ? { unavailable: 'ineligible_state' } : {}) }) };
            const request = WorkflowRunUpdateRequestV1Schema.parse(input);
            if (props.scene === 'newStart') return { ok: true, result: { kind: 'needs_new_start' } };
            if (props.scene === 'away') return { ok: true, result: { kind: 'coordinator_unavailable' } };
            const stale = props.scene === 'newer' && request.expectedRevision === 4;
            revision += 1;
            const { blockIds } = projectWorkflowRunStepEdits(definition, request.definition);
            definition = stale ? catalogue('Compare each price with the price list and with last year’s catalogue.') : request.definition;
            history = [...history, { revision, blockIds: stale ? ['check'] : [...blockIds], attribution: { editorAccountId: accountId ?? 'nora', editedAtMs: Date.now() } }];
            return { ok: true, result: { kind: stale ? 'stale_revision' : 'accepted', revision } };
        };
        return createFrontDoorActionExecute({ execute: dispatch, executeConfirmed: dispatch });
    }, [accountId, props.scene]);
    return lifetime === null ? null : <WorkflowRunStepsEditor runId={RUN_ID} lifetime={lifetime} onBackToRun={() => {}} execute={execute} />;
}
