import { describe, expect, it } from 'vitest';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1, readSavedExperimentCommandsV1 } from '@happier-dev/protocol/workflows/builtins/improveThroughExperiments';
import { WorkflowTriggerAddRequestV1Schema, WorkflowTriggerSetV1Schema, type WorkflowTriggerAddRequestV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { z } from 'zod';

import { readExperimentStart, writeExperimentStartInputs } from '@/components/experiments/experimentStartInputs';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

import { restoreWorkflowTriggerSnapshot, saveWorkflowTriggerDraft } from '../triggers/workflowTriggerDraft';
import { prepareExperimentScheduleEditorEntry } from './experimentSchedule';

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'owner' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};

const definition = IMPROVE_THROUGH_EXPERIMENTS_WORKFLOW_V1;
const project = { machineId: 'selected-machine', directory: '/src/checkout' };
const roleOverrides = [{ roleId: 'builder', engine: { agentTargetKey: 'agent:happier.agent.codex/codex' } }];

function reviewInputs() {
    const condition = { kind: 'measure', id: 'speed', name: 'Product page', mustStay: false, proof: 'self',
        measure: 'load', subject: 'product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1 };
    const original = { objective: 'Get the product page under 2 seconds', conditions: [condition], goodEnough: condition,
        aimFor: '2 times as good as today', measurement: './bench', mode: 'keep_trying', repeats: 5, maxTries: 12, maxElapsedMs: 28_800_000 };
    const start = readExperimentStart(original);
    if (!start) throw new Error('Expected the experiment proposal');
    return z.record(z.string(), StrictJsonValueSchema).parse(writeExperimentStartInputs(start.subject,
        { ...start.draft, goodEnough: '1.5', maxTries: '4', hours: 2 }, original));
}

describe('scheduling a reviewed experiment', () => {
    it('reopens the agreed experiment recipe and saves its own target and bounds as a disabled schedule', async () => {
        const inputs = reviewInputs();
        expect(inputs).toMatchObject({ goodEnough: { target: '1.5' }, repeats: 5, maxTries: 4, maxElapsedMs: 7_200_000 });
        const route = prepareExperimentScheduleEditorEntry({ name: 'Improve checkout speed', definition, project, inputs, roleOverrides }, lifetime);
        if (!route) throw new Error('Expected a Workflow editor route');
        const seed = readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, lifetime.scope);
        expect(seed?.initialView).toBe('sentence');
        expect(seed?.definition && readSavedExperimentCommandsV1(seed.definition)).toEqual({ measurement: './bench' });
        expect(seed?.triggers).toBeDefined();
        if (!seed?.triggers) throw new Error('Expected a trigger draft');

        const draft = restoreWorkflowTriggerSnapshot(null, seed.triggers);
        const writes: WorkflowTriggerAddRequestV1[] = [];
        const workflow = '11111111-1111-4111-8111-111111111111';
        const saved = await saveWorkflowTriggerDraft({ workflow, project: { machineId: 'default-machine', directory: '/src/default' }, set: null, draft, writer: {
            add: async (request) => {
                writes.push(WorkflowTriggerAddRequestV1Schema.parse(request));
                return { set: WorkflowTriggerSetV1Schema.parse({ automationId: 'automation-1', revision: 1, enabled: true,
                    health: 'available', project, triggers: [] }) };
            },
            remove: async () => { throw new Error('Unexpected trigger removal'); },
            update: async () => { throw new Error('Unexpected trigger update'); },
        } });
        if (saved.kind === 'failed') throw saved.error;
        expect(saved.kind).toBe('saved');
        const { measurement, ...triggerInputs } = inputs;
        expect(measurement).toBe('./bench');
        expect(writes).toEqual([expect.objectContaining({ workflow, project, inputs: triggerInputs, roleOverrides,
            trigger: expect.objectContaining({ kind: 'schedule', enabled: false }) })]);
    });
});
