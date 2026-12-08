import { describe, expect, it } from 'vitest';
import { serializeActionSpec } from '@happier-dev/protocol/actions/actionCatalog';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';

import { listWorkflowStepActionSpecs } from '../presentation/workflowActionCatalog';
import { buildActionWorkflowTriggerStartOptions } from './workflowTriggerStarts';


describe('Action page Link When choices', () => {
    it('uses the admitted Action phases and ordinary defaults without inventing a resource subject or completion filter', () => {
        const deployment = serializeActionSpec(getActionSpec('deployments.deploy'), { includeOutputSchema: false });
        const archive = serializeActionSpec(getActionSpec('session.archive'), { includeOutputSchema: false });
        const actions = listWorkflowStepActionSpecs(null, null, undefined, [deployment, archive], 'automation');
        const options = buildActionWorkflowTriggerStartOptions({ actionId: deployment.id, actions });
        expect(options.map(option => option.relation)).toEqual(['before', 'after']);
        expect(options[0]?.trigger).toEqual({ kind: 'action', phase: 'before', actionIds: [deployment.id],
            mode: 'wait', enabled: true });
        // PROGRAM R25: a completion Action is one After row; outcome filters are deliberate edits.
        expect(options[1]?.trigger).toEqual({ kind: 'action', phase: 'after', actionIds: [deployment.id], enabled: true });
        expect(options.every(option => option.label === actions.find(action => action.id === deployment.id)?.title)).toBe(true);
        expect(options.every(option => !('subject' in option))).toBe(true);

        const afterOnly = listWorkflowStepActionSpecs(null, null, undefined,
            [{ ...deployment, automation: { ...deployment.automation!, before: false, after: true } }], 'automation');
        expect(buildActionWorkflowTriggerStartOptions({ actionId: deployment.id, actions: afterOnly })
            .map(option => option.relation)).toEqual(['after']);
        expect(buildActionWorkflowTriggerStartOptions({ actionId: deployment.id, actions: [] })).toEqual([]);
    });
});
