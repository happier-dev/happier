import { describe, expect, it } from 'vitest';

// Evaluate the source Action catalog through Vitest for the synchronous consumer.
import '../actions/actionSpecs.js';
import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { buildMentionRefForKindV1, MENTION_KIND_V1 } from '../runtime/input/mentionRefV1.js';
import { formatInlineReferenceTokenV1 } from '../runtime/input/inlineReferenceTokenV1.js';
import { renderWorkflowActionTextV1 } from '../workflows/workflowActionTextV1.js';
import type { WorkflowDefinitionV1 } from '../workflows/workflowV1.js';
import { RegistryItemPayloadV1Schema } from './registryItemsV1.js';
import { freezeRegistryWorkflowV1, materializeRegistryWorkflowV1, RegistryWorkflowFreezeInputV1Schema,
  StoreWorkflowAutomationRecipeV1Schema } from './registryWorkflowPublicationV1.js';

const portable = {
  kind: 'workflow',
  version: '1.0.0',
  format: 'store-workflow.v1',
  definition: {
    version: 1,
    defaults: { permissionMode: 'read-only' },
    inputs: [],
    blocks: [{ kind: 'step', id: 'write', document: { text: 'Write a summary', references: [], attachments: [] },
      input: [], result: { kind: 'text' } }],
  } satisfies WorkflowDefinitionV1,
  automations: [{ name: 'Run weekly', triggers: [{ kind: 'schedule', schedule: { kind: 'once', scheduledAt: 1800000000000 } }] }],
};

describe('portable Store Workflow payloads', () => {
  it('removes Account Role bindings and remaps bundle references while keeping schedules as recipes', () => {
    const sourceRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const key = '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f';
    const recipientId = 'c0d8c275-675c-438a-86b4-3439c23ae0d7';
    const input = RegistryWorkflowFreezeInputV1Schema.parse({
      version: portable.version,
      definition: { ...portable.definition, defaults: { roleId: 'publisher-role' },
        blocks: [{ kind: 'workflow', id: 'child', workflowRef: sourceRef }] },
      members: [{ key, sourceRef, title: 'Child', definition: portable.definition }],
      automations: [{ ...portable.automations[0], memberKey: key }],
    });
    const frozen = freezeRegistryWorkflowV1(input);
    expect(frozen).toBeTruthy();
    expect(JSON.stringify(frozen)).not.toContain(sourceRef);
    expect(JSON.stringify(frozen)).not.toContain('publisher-role');
    expect(materializeRegistryWorkflowV1(frozen!, new Map([[key, recipientId]]))).toMatchObject({
      definition: { blocks: [{ workflowRef: recipientId }] },
      automations: [{ memberKey: key, triggers: portable.automations[0]!.triggers }],
    });
  });

  it('leaves the publisher’s Review origin out of a Store publication and its bundled tests', () => {
    const savedTest = { ...portable.definition, purpose: 'test',
      savedFrom: { reviewId: 'publisher-review', expectationId: 'a'.repeat(64) } } as const;
    const sourceRef = '2a14018c-10cc-4bc6-8cec-cf5f7c25e831';
    const input = RegistryWorkflowFreezeInputV1Schema.parse({
      version: portable.version,
      definition: { ...savedTest, blocks: [{ kind: 'workflow', id: 'child', workflowRef: sourceRef }] },
      members: [{ key: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f', sourceRef, title: 'Child', definition: savedTest }],
    });
    const frozen = freezeRegistryWorkflowV1(input);
    expect(frozen).toMatchObject({ definition: { purpose: 'test' }, members: [{ definition: { purpose: 'test' } }] });
    expect(frozen?.definition).not.toHaveProperty('savedFrom');
    expect(frozen?.members?.[0]?.definition).not.toHaveProperty('savedFrom');
  });

  it('keeps a built-in Role, which everyone has', () => {
    const frozen = freezeRegistryWorkflowV1(RegistryWorkflowFreezeInputV1Schema.parse({ version: portable.version,
      definition: { ...portable.definition, blocks: portable.definition.blocks.map(block => ({ ...block, execution: { roleId: 'builder' } })) },
      members: [], automations: [] }));
    expect(frozen?.definition.blocks).toMatchObject([{ execution: { roleId: 'builder' } }]);
  });

  it('accepts a portable Workflow with a schedule recipe and preserves legacy catalog reads', () => {
    const { format: _format, automations: _automations, ...legacy } = portable;
    expect(RegistryItemPayloadV1Schema.parse(legacy)).toEqual(legacy);
    expect(RegistryItemPayloadV1Schema.parse(portable)).toEqual(portable);
  });

  it('publishes the text and recipient references without the publisher’s fixed Action operands', () => {
    const frozen = freezeRegistryWorkflowV1({
      version: portable.version,
      definition: { ...portable.definition, onRunFailure: [{
        kind: 'action', id: 'recover', actionId: 'projects.compute.exec',
        input: {
          cwd: { kind: 'literal', value: '/publisher/private' },
          machineId: { kind: 'input', name: 'recipientMachine' },
          title: { kind: 'literal', value: 'Rebuild the index' },
        },
      }] },
    });
    expect(frozen?.definition.onRunFailure?.[0]).toMatchObject({
      input: {
        machineId: { kind: 'input', name: 'recipientMachine' },
        title: { kind: 'literal', value: 'Rebuild the index' },
      },
    });
    expect(frozen?.definition.onRunFailure?.[0]).not.toHaveProperty('input.cwd');
  });

  it('keeps portable values in structured Action fields when a sibling is local', () => {
    const engine = { kind: 'engine', engineId: 'acme-reviewer', modelId: 'chosen-model' };
    const person = { kind: 'person', principal: { kind: 'account', accountId: 'publisher-account' }, required: true };
    const label = 'Model';
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
    const token = formatInlineReferenceTokenV1({ label, ref });
    const header = { kind: 'markdown', title: 'Release notes', metadata: { path: '/guide/overview' } };
    const input = RegistryWorkflowFreezeInputV1Schema.parse({ version: portable.version, definition: {
      ...portable.definition,
      blocks: [
        { kind: 'action', id: 'fixed', actionId: 'review.start', input: { reviewers: { kind: 'literal', value: [engine, person] } } },
        { kind: 'action', id: 'dynamic', actionId: 'review.start', input: { reviewers: { kind: 'text',
          document: { text: JSON.stringify([engine, person]).replace('"chosen-model"', () => token),
            references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label, token }] }, input: [{ kind: 'input', name: 'reviewerModel' }],
        } } },
        { kind: 'action', id: 'document', actionId: 'artifact.create', input: { header: { kind: 'literal', value: header } } },
        { kind: 'action', id: 'oauth', actionId: 'mcp.servers.signIn.start', input: { client: { kind: 'literal',
          value: { clientId: 'portable-client', clientSecret: 'publisher-secret' } },
        } },
        { kind: 'action', id: 'session', actionId: 'session.open', input: { sessionId: { kind: 'literal', value: { selector: 'self' } } } },
        { kind: 'action', id: 'other-session', actionId: 'session.open', input: {
          sessionId: { kind: 'literal', value: { selector: 'self', of: 'publisher-session' } },
        } },
        { kind: 'action', id: 'export', actionId: 'artifact.export', input: { path: { kind: 'literal', value: 'docs/report.pdf' } } },
        { kind: 'action', id: 'publish', actionId: 'artifact.publish_from_file', input: {
          path: { kind: 'literal', value: 'docs/report.pdf' },
          workspace: { kind: 'literal', value: { machineId: 'publisher-machine', rootPath: '/publisher/folder' } },
        } },
        { kind: 'action', id: 'shadowed', actionId: 'review.start', input: { reviewers: { kind: 'text',
          document: { text: JSON.stringify([engine, person]).replace('"publisher-account"', () => `"publisher-account","accountId":${token}`),
            references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label, token }] }, input: [{ kind: 'input', name: 'reviewerAccount' }],
        } } },
      ],
    } });
    const blocks = freezeRegistryWorkflowV1(input)?.definition.blocks;
    const fixed = blocks?.[0];
    const dynamic = blocks?.[1];
    const unboundPerson = { ...person, principal: { kind: 'account' } };
    expect(fixed).toMatchObject({ input: { reviewers: { kind: 'literal', value: [engine, unboundPerson] } } });
    expect(blocks?.[2]).toMatchObject({ input: { header: { kind: 'literal', value: header } } });
    expect(blocks?.[3]).toMatchObject({ input: { client: { kind: 'literal', value: { clientId: 'portable-client' } } } });
    expect(blocks?.[4]).toMatchObject({ input: { sessionId: { kind: 'literal', value: { selector: 'self' } } } });
    expect(blocks?.[6]).toMatchObject({ input: { path: { kind: 'literal', value: 'docs/report.pdf' } } });
    expect(blocks?.[7]).toMatchObject({ input: { path: { kind: 'literal', value: 'docs/report.pdf' } } });
    expect(JSON.stringify(blocks)).not.toMatch(/publisher-(account|secret|session|machine)|\/publisher\/folder/u);
    const reviewers = dynamic?.kind === 'action' ? dynamic.input.reviewers : undefined;
    expect(reviewers?.kind).toBe('text');
    if (reviewers?.kind !== 'text') throw new Error('Expected the model reference to survive');
    expect(reviewers.input).toMatchObject([{ kind: 'input', name: 'reviewerModel' }]);
    expect(renderWorkflowActionTextV1(reviewers.document, 'json', () => 'recipient-model'))
      .toMatchObject({ ok: true, value: [{ ...engine, modelId: 'recipient-model' }, unboundPerson] });
    const shadowed = blocks?.[8];
    const explicit = shadowed?.kind === 'action' ? shadowed.input.reviewers : undefined;
    if (explicit?.kind !== 'text') throw new Error('Expected the Account reference to survive');
    expect(renderWorkflowActionTextV1(explicit.document, 'json', () => 'recipient-account'))
      .toMatchObject({ ok: true, value: [engine, { ...person, principal: { kind: 'account', accountId: 'recipient-account' } }] });
  });

  it('leaves out an Agent the publisher set up for themselves, wherever a step names it', () => {
    const own = { kind: 'agent', identity: { pluginId: 'happier.agent.custom-acp', localId: 'custom-acp' }, definitionId: 'publisher-agent' };
    const ownBackend = { kind: 'backend', backendId: 'custom-acp', configuredBackendId: 'publisher-backend' };
    const ownBackendWithSource = { ...ownBackend, sourceKind: 'built_in', configuredBackendId: 'publisher-backend-with-source' };
    const shared = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const literal = (value: unknown) => ({ kind: 'literal', value });
    const input = RegistryWorkflowFreezeInputV1Schema.parse({ version: portable.version, definition: { ...portable.definition,
      defaults: { agentTarget: own }, blocks: [
        { kind: 'action', id: 'start', actionId: 'session.spawn_new', input: { agentTarget: literal(own), initialMessage: literal('Go') } },
        { kind: 'action', id: 'start-backend', actionId: 'session.spawn_new',
          input: { agentTarget: literal(ownBackend), initialMessage: literal('Use a recipient Agent') } },
        { kind: 'action', id: 'start-backend-with-source', actionId: 'session.spawn_new',
          input: { agentTarget: literal(ownBackendWithSource), initialMessage: literal('Use a recipient Agent') } },
        { kind: 'action', id: 'start-shared', actionId: 'session.spawn_new', input: { agentTarget: literal(shared) } },
        { kind: 'action', id: 'delegate', actionId: 'subagents.delegate.start', input: { instructions: literal('Go'),
          backendTargetKeys: literal(['agent:codex', 'acpBackend:publisher-agent']) } },
        { kind: 'loop', id: 'each', repetition: { kind: 'items', items: literal([{ name: 'mine', agentTarget: own }, { name: 'codex', agentTarget: shared }]),
          execution: 'sequential', failurePolicy: 'fail_stop' }, body: portable.definition.blocks },
      ] } });
    const frozen = freezeRegistryWorkflowV1(input);
    expect(JSON.stringify(frozen)).not.toContain('publisher-agent');
    expect(frozen).toBeTruthy();
    const imported = materializeRegistryWorkflowV1(frozen!, new Map());
    expect(imported?.definition.blocks.slice(1, 3)).toEqual([
      { kind: 'action', id: 'start-backend', actionId: 'session.spawn_new',
        input: { initialMessage: literal('Use a recipient Agent') } },
      { kind: 'action', id: 'start-backend-with-source', actionId: 'session.spawn_new',
        input: { initialMessage: literal('Use a recipient Agent') } },
    ]);
    expect(imported?.definition.blocks).toMatchObject([
      { input: { initialMessage: literal('Go') } },
      { id: 'start-backend' },
      { id: 'start-backend-with-source' },
      { input: { agentTarget: literal(shared) } },
      { input: { instructions: literal('Go') } },
      { repetition: { items: literal([{ name: 'mine' }, { name: 'codex', agentTarget: shared }]) } },
    ]);
  });

  it('refuses launch operands in failure handlers and active trigger fields in a public payload', () => {
    expect(RegistryItemPayloadV1Schema.safeParse(portable).success).toBe(true);
    const step = portable.definition.blocks[0]!;
    const unsafe = { ...portable, definition: { ...portable.definition, onRunFailure: [{
      ...step, id: 'recover', execution: { environmentVariables: { TOKEN: 'private-value' } },
    }] } };
    expect(RegistryItemPayloadV1Schema.safeParse(unsafe).success).toBe(false);
    const automation = portable.automations[0]!;
    expect(RegistryItemPayloadV1Schema.safeParse({
      ...portable, automations: [{ ...automation, triggers: [{ ...automation.triggers[0], enabled: true }] }],
    }).success).toBe(false);
  });

  it('refuses an Account approval profile in an otherwise portable schedule', () => {
    const automation = portable.automations[0]!;
    expect(RegistryItemPayloadV1Schema.safeParse({
      ...portable, automations: [{ ...automation, triggers: [{
        ...automation.triggers[0], defaultApprovalProfileId: 'publisher-private-profile',
      }] }],
    }).success).toBe(false);
  });

  it('keeps already-stored schedule recipes readable while dropping old launch controls', () => {
    const automation = portable.automations[0]!;
    const stored = { ...automation, triggers: [{
      ...automation.triggers[0], defaultApprovalProfileId: 'publisher-private-profile', overlapPolicy: 'queue_all',
    }] };
    expect(createStoredReadSchema(StoreWorkflowAutomationRecipeV1Schema).parse(stored)).toEqual(automation);
  });
});
