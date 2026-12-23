import { describe, expect, it } from 'vitest';

import { projectPortableWorkflowDefinitionV1 } from '../registries/registryWorkflowPublicationV1.js';
import { readWorkflowPublicationDisclosureV1 } from './workflowEnvironmentNamesV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';

const step = (id: string, name: string) => ({
  kind: 'step', id, document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' },
  execution: { environmentVariables: { [name]: `${name}-value` } },
});
const definition = WorkflowDefinitionV1Schema.parse({
  version: 1, inputs: [], defaults: { environmentVariables: { REGION: 'eu' } },
  blocks: [
    { ...step('draft', 'DEPLOY_TOKEN'), onFailure: { then: 'stop', steps: [step('recover', 'RECOVERY_TOKEN')] } },
    { kind: 'parallel', id: 'checks', failurePolicy: 'collect_outcomes', branches: [{ id: 'a', blocks: [step('a-step', 'DEPLOY_TOKEN')] },
      { id: 'b', blocks: [step('b-step', 'BRANCH_TOKEN')] }] },
  ],
  alwaysAtEnd: [step('cleanup', 'CLEANUP_TOKEN')],
});

describe('what a shared Workflow carries of its author', () => {
  it('names every environment value in the body once, wherever the step sits', () => {
    expect(readWorkflowPublicationDisclosureV1(definition).environmentNames.sort())
      .toEqual(['BRANCH_TOKEN', 'CLEANUP_TOKEN', 'DEPLOY_TOKEN', 'RECOVERY_TOKEN', 'REGION']);
  });

  it('leaves none of them in the copy another person takes', () => {
    const portable = projectPortableWorkflowDefinitionV1(definition);
    expect(readWorkflowPublicationDisclosureV1(portable).environmentNames).toEqual([]);
    expect(JSON.stringify(portable)).not.toContain('-value');
    expect(portable.blocks.map(block => block.id)).toEqual(['draft', 'checks']);
  });
});
