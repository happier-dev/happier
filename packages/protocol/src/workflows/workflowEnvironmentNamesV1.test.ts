import { describe, expect, it } from 'vitest';

import { loadActionSpecsModuleFromNodeSync } from '../actions/lazyActionSpecValue.js';
import { projectPortableWorkflowDefinitionV1 } from '../registries/registryWorkflowPublicationV1.js';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '../runtime/input/mentionRefV1.js';
import { formatInlineReferenceTokenV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { readWorkflowPublicationDisclosureV1 } from './workflowEnvironmentNamesV1.js';
import { WorkflowDefinitionV1Schema } from './workflowV1.js';

// From source, the first Action lookup compiles the whole catalog. A built package only loads it, so do it before the cases.
loadActionSpecsModuleFromNodeSync();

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

  it('leaves the values typed for a command out of the copy, names the step and keeps what the recipient fills in', () => {
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
    const token = formatInlineReferenceTokenV1({ label: 'Token', ref });
    const reference = { kind: 'input', name: 'token', path: [] };
    const command = (id: string, env: unknown) => ({ kind: 'action', id, name: id, actionId: 'projects.compute.exec',
      input: { executable: { kind: 'literal', value: 'pnpm' }, env } });
    const authored = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {},
      inputs: [{ name: 'token', required: true, valueType: 'string' }],
      blocks: [
        command('Literal', { kind: 'literal', value: { NPM_TOKEN: 'publisher-literal' } }),
        command('Object', { kind: 'object', fields: { NPM_TOKEN: { kind: 'literal', value: 'publisher-object' }, GH_TOKEN: reference } }),
        command('Json', { kind: 'text', input: [reference], document: { text: `{"NPM_TOKEN":"publisher-json","GH_TOKEN":${token}}`,
          references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label: 'Token', token }] } }),
        command('Recipient', { kind: 'object', fields: { GH_TOKEN: reference } }),
      ] });
    expect(readWorkflowPublicationDisclosureV1(authored).fixedValueSteps).toEqual(['Literal', 'Object', 'Json']);
    const portable = projectPortableWorkflowDefinitionV1(authored);
    expect(JSON.stringify(portable)).not.toMatch(/publisher-|NPM_TOKEN/u);
    const environments = portable.blocks.map(block => block.kind === 'action' ? block.input.env : undefined);
    expect(environments[0]).toBeUndefined();
    expect(environments[1]).toEqual({ kind: 'object', fields: { GH_TOKEN: reference } });
    expect(environments[2]).toMatchObject({ kind: 'text', input: [reference], document: { text: `{"GH_TOKEN":${token}}` } });
    expect(environments[3]).toEqual({ kind: 'object', fields: { GH_TOKEN: reference } });
    expect(readWorkflowPublicationDisclosureV1(portable).fixedValueSteps).toEqual([]);
  });
});
