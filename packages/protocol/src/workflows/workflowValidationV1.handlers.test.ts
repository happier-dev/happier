import { describe, expect, it } from 'vitest';
import { parseWorkflowDocumentYamlIngressV1, serializeWorkflowDocumentYamlV1 } from './workflowDocumentV1.js';
import { validateWorkflowDefinition } from './workflowValidationV1.js';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '../actions/sessionSpawnNewActionIdV1.js';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1 } from '../actions/actionIdsBrowser.js';
import type { WorkflowDefinitionV1, WorkflowStep } from './workflowV1.js';

const step = (id: string): WorkflowStep => ({ kind: 'step', id,
  document: { text: id, references: [], attachments: [] }, input: [], result: { kind: 'text' } });
const result = (id: string) => ({ kind: 'result' as const,
  producer: { blockId: id, scope: { kind: 'current' as const } }, path: [] });

describe('Workflow Create Session validation', () => {
  it.each([null, 'build', undefined])('accepts a Workflow Agent mode of %s', acpSessionModeId => {
    const checked = validateWorkflowDefinition({
      version: 1,
      defaults: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
        ...(acpSessionModeId === undefined ? {} : { acpSessionModeId }),
      },
      blocks: [{
        kind: 'action', id: 'start', actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, input: {
          executionTarget: { kind: 'literal', value: { serverId: 'home', machineId: 'machine' } },
          directory: { kind: 'literal', value: { kind: 'path', path: '/repo' } },
        },
      }],
    });
    expect(checked.issues).toEqual([]);
    expect(checked.valid).toBe(true);
  });
});

describe('Workflow early result validation', () => {
  it('names the step that shows its result early and also waits for a review', () => {
    const checked = validateWorkflowDefinition({ version: 1, defaults: {}, blocks: [{ ...step('ideas'), showProvisionalResult: true, pauseForReview: true }] });
    expect(checked.issues).toEqual([expect.objectContaining({ code: 'provisional_result_with_review', path: '/blocks/0/showProvisionalResult', severity: 'error' })]);
  });
});

describe('Workflow handler exists validation', () => {
  it('round-trips an authored test and its setup Group through the repository document', async () => {
    const yaml = `kind: happier.workflow
version: 1
definition:
  purpose: test
  blocks:
    - kind: group
      id: setup
      purpose: setup
      body:
        - kind: finish
          id: done
          outcome: no_work
`;
    const parsed = await parseWorkflowDocumentYamlIngressV1(yaml);
    expect(parsed).toMatchObject({ ok: true, document: { definition: {
      purpose: 'test', blocks: [{ kind: 'group', id: 'setup', purpose: 'setup' }],
    } } });
    if (parsed.ok) {
      const saved = await serializeWorkflowDocumentYamlV1(parsed.document);
      await expect(parseWorkflowDocumentYamlIngressV1(saved)).resolves.toEqual(parsed);
    }
  });

  it('refuses to save a suite with an authored outside-service recording', () => {
    const service = { id: 'quotes', name: 'Quotes', origins: ['https://quotes.test'], mode: 'passThrough' };
    const validate = (outsideService: typeof service & { record?: { file: string; expectedHash: 'absent' } }) =>
      validateWorkflowDefinition({ version: 1, purpose: 'suite', blocks: [
        { kind: 'group', purpose: 'setup', id: 'setup', body: [{
          kind: 'action', id: 'prepare', actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set, input: {
            browserSessionId: { kind: 'literal', value: 'suite-browser' },
            rules: { kind: 'literal', value: { v: 1, services: [outsideService] } },
          },
        }] },
        { kind: 'finish', id: 'done', outcome: 'no_work' },
      ] }).issues.filter(issue => issue.blockId === 'prepare');
    expect(validate(service)).toEqual([]);
    expect(validate({ ...service, record: { file: 'fixtures/quotes.har', expectedHash: 'absent' } }))
      .toEqual([expect.objectContaining({ code: 'invalid_input', path: '/blocks/0/body/0/input/rules' })]);
  });

  it('accepts exists guards for an unrun producer without hiding unrelated handler warnings', () => {
    const workflow: WorkflowDefinitionV1 = { version: 1, inputs: [],
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [step('first'), step('other')], alwaysAtEnd: [{ kind: 'if', id: 'guard',
        when: { kind: 'exists', value: result('first') }, then: [step('guarded-noop')], otherwise: [] }] };
    expect(validateWorkflowDefinition(workflow).issues).toEqual([]);
    const guarded = workflow.alwaysAtEnd![0]!;
    if (guarded.kind !== 'if') throw new Error('Expected the handler guard');
    const readOther = { ...step('cleanup'), input: [{ ...result('other'),
      producer: { blockId: 'other', scope: { kind: 'outer' as const, levels: 1 } } }] };
    const issues = validateWorkflowDefinition({ ...workflow,
      alwaysAtEnd: [{ ...guarded, then: [readOther] }] }).issues;
    expect(issues).toEqual([expect.objectContaining({ code: 'referenced_step_did_not_run', severity: 'warning', blockId: 'cleanup' })]);
  });
});
