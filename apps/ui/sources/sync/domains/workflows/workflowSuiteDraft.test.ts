import { describe, expect, it } from 'vitest';

import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { addWorkflowSuiteTest, createWorkflowSuiteDraft } from './workflowSuiteDraft';

const address: WorkflowDefinitionV1['inputs'][number] = { name: 'app_url', valueType: 'string', required: true, description: 'Address to open' };
const test = (workflowRef: string, inputs: WorkflowDefinitionV1['inputs']) => ({ workflowRef, inputs });

describe('a suite asks for what its tests need', () => {
    it('asks once for a value several tests need and leaves out what a test can do without', () => {
        const suite = createWorkflowSuiteDraft('suite', [
            test('builtin:first', [address, { name: 'operand', valueType: 'string', required: false, default: 'paid' }]),
            test('builtin:second', [address]),
        ]);
        expect(suite.inputs).toEqual([address]);
        expect(suite.blocks).toMatchObject([
            { workflowRef: 'builtin:first', input: { app_url: { kind: 'input', name: 'app_url' } } },
            { workflowRef: 'builtin:second', input: { app_url: { kind: 'input', name: 'app_url' } } },
        ]);
        expect(suite.blocks[0]).not.toHaveProperty('input.operand');
    });

    it('goes on with the other tests when one fails', () => {
        const suite = createWorkflowSuiteDraft('suite', [test('builtin:first', []), test('builtin:second', [])]);
        expect(suite.blocks).toMatchObject([{ onFailure: { then: 'continue' } }, { onFailure: { then: 'continue' } }]);
    });

    it('keeps a question of the same name that means something else', () => {
        const other = { name: 'app_url', valueType: 'json', required: true } as const;
        const suite = addWorkflowSuiteTest({ ...createWorkflowSuiteDraft('suite'), inputs: [other] }, test('builtin:first', [address])).draft;
        expect(suite.inputs).toEqual([other, { ...address, name: 'app_url_2' }]);
        expect(suite.blocks).toMatchObject([{ input: { app_url: { kind: 'input', name: 'app_url_2' } } }]);
    });
});
