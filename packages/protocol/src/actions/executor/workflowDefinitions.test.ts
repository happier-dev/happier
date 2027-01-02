import { workflowDefinitionPreviewStepsV1 } from '../../workflows/workflowStepLabel.js';
import { describe, expect, it, vi } from 'vitest';

import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { MENTION_KIND_V1, buildMentionRefForKindV1 } from '../../runtime/input/mentionRefV1.js';
import { formatInlineReferenceTokenV1 } from '../../runtime/input/inlineReferenceTokenV1.js';
import { ArtifactBlobReferenceV1Schema, type ArtifactRevisionProvenanceV1 } from '../../artifacts/artifactBinaryV1.js';
import { retargetWorkflowDefinitionArtifactHeaderV1 } from '../../workflows/workflowDefinitionV1.js';
import { prepareArtifactHeaderForBodyV1 } from '../../artifacts/artifactHeaderRestorationV1.js';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './workflowDefinitions.js';
import { createWorkflowActionExecutor, normalizeWorkflowActionThrownError } from './workflowAccountActions.js';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';
import { WorkflowDefinitionGetResultV1Schema, WorkflowDefinitionListRequestV1Schema, WorkflowDefinitionListResultV1Schema, WorkflowRunListRequestV1Schema, WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1 } from '../../workflows/actionsV1.js';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from '../externalActionLimits.js';
import { resolveInputOptions } from '../../inputs/inputOptions.js';
import { ActionDefinitionSummaryV1Schema } from '../actionDefinitionV1.js';
import { ActionExecuteFailureSchema } from '../actionExecutionResult.js';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1, WORKFLOW_STORE_ACTION_IDS_V1 } from '../actionIds.js';
import { getActionSpec } from '../actionSpecs.js';
import { projectSessionAllowedOutcome } from './sessionAllowedOutcome.js';
import type { ActionExecutorDeps } from './types.js';
import { createWorkflowTriggerActions } from './workflowTriggerActions.js';
import { workflowDefinitionAgentCaller } from '../../workflows/workflowDefinition.testkit.js';

const definitionId = '11111111-1111-4111-8111-111111111111';
it('classifies schema-invalid definition bodies as unreadable history in get and library reads', async () => {
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const row = { artifactId: definitionId, header: { kind: 'workflow-definition.v1', definitionId, revision, metadata: { title: 'Earlier build' } },
    body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1, blocks: [{ kind: 'obsolete' }] } }),
    headerVersion: 1, bodyVersion: 1, ownerAccountId: 'account-1', access: 'owner' as const, updatedAt: 1 };
  const unused = async (): Promise<never> => { throw new Error('unexpected_write'); };
  const actions = createWorkflowDefinitionActions({ artifactStore: { read: async () => ({ ...row, revision }),
    list: async () => ({ items: [row] }), create: unused, update: unused, delete: unused },
    encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused, readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
  await expect(actions.get({ definitionId })).rejects.toMatchObject({ code: 'history_not_readable' });
  await expect(actions.list({})).resolves.toMatchObject({ definitions: [{ contentStatus: 'unavailable', contentUnavailableReason: 'history_not_readable' }] });
});
const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
  defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
  blocks: [{ kind: 'step', id: 'review', document: { text: 'Review', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
});

describe('Workflow definition Save validation', () => {
  it('keeps an existing named-result comparison readable and requires a correction before saving it', async () => {
    const makeDefinition = (type: 'number' | 'string', comparison: number | string) => WorkflowDefinitionV1Schema.parse({
      ...definition,
      blocks: [{ ...definition.blocks[0], result: { kind: 'json', schema: { type: 'object', additionalProperties: false,
        required: ['score'], properties: { score: { type } } } } }, {
        kind: 'if', id: 'gate', when: { kind: 'compare', operator: 'eq',
          left: { kind: 'result', producer: { blockId: 'review', scope: { kind: 'current' } }, path: ['score'] },
          right: { kind: 'literal', value: comparison } },
        then: [{ kind: 'wait', id: 'matched', document: { text: 'Matched' } }],
        otherwise: [{ kind: 'wait', id: 'different', document: { text: 'Different' } }],
      }],
    });
    const previous = makeDefinition('number', 5);
    const stale = makeDefinition('string', 5);
    const corrected = makeDefinition('string', '5');
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const metadata = { title: 'Review score' };
    let stored = {
      revision,
      header: { kind: 'workflow-definition.v1', definitionId, revision, metadata },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: previous }),
    };
    const update = vi.fn<WorkflowDefinitionArtifactOperations['update']>(async request => {
      const revision = { headerVersion: 2, bodyVersion: 2 };
      stored = { revision, header: { ...stored.header, revision }, body: request.body };
      return { ok: true, revision };
    });
    const actions = createWorkflowDefinitionActions({
      artifactStore: {
        read: async () => ({ ...stored, artifactId: definitionId, ownerAccountId: 'owner', access: 'owner' }),
        list: async () => ({ items: [] }), create: async () => {}, update, delete: async () => ({ ok: true }),
      },
      encodeListCursor: () => '', assertDefinitionWriteAllowed: () => {},
    });
    const save = (candidate: typeof definition) => actions.update(
      { definitionId, expectedRevision: revision, metadata, definition: candidate }, undefined, { surface: 'ui' },
    );
    await expect(actions.get({ definitionId })).resolves.toMatchObject({ definition: previous });
    await expect.soft(save(stale)).rejects.toMatchObject({ code: 'invalid_input',
      details: { issues: [expect.objectContaining({ code: 'invalid_condition', blockId: 'gate' })] } });
    expect.soft(update).not.toHaveBeenCalled();

    stored = { revision, header: { ...stored.header, revision },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: stale }) };
    await expect(actions.get({ definitionId })).resolves.toMatchObject({ definition: stale });
    await expect(save(corrected)).resolves.toMatchObject({ revision: { headerVersion: 2, bodyVersion: 2 } });
    await expect(actions.get({ definitionId })).resolves.toMatchObject({ definition: corrected });
  });

  const producer = { kind: 'wait', id: 'check', document: { text: 'Check', references: [], attachments: [] },
    result: { kind: 'text' } } as const;
  const cleanup = { kind: 'wait', id: 'cleanup', document: { text: 'Clean up', references: [], attachments: [] } } as const;
  const fingerprint = { kind: 'result', producer: { blockId: 'check', scope: { kind: 'current' } }, path: [] } as const;
  const positional = { version: 1, defaults: {}, blocks: [producer, { ...cleanup, runWhen: 'always' }],
    observationFingerprint: fingerprint };
  const grouped = { ...positional, blocks: [{ kind: 'group', id: 'checks', body: [producer], always: [cleanup] }],
    observationFingerprint: { ...fingerprint, producer: { ...fingerprint.producer, blockId: 'checks' }, path: ['check'] } };
  const metadata = { title: 'Checks' };
  const refusal = { ok: false, errorCode: 'invalid_input', details: { issues: [{
    code: 'legacy_run_when_requires_manual_migration', path: '/blocks/1/runWhen', blockId: 'cleanup',
  }] } };

  function harness(readReadingActionDefinition?: Parameters<typeof createWorkflowDefinitionActions>[0]['readReadingActionDefinition']) {
    let row: Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>> = null;
    const unused = (): never => { throw new Error('unexpected_effect'); };
    const definitions = createWorkflowDefinitionActions({
      encodeListCursor: unused,
      readReadingActionDefinition,
      artifactStore: {
        read: async () => row,
        list: unused,
        create: async ({ artifactId, header, body }) => {
          row = { artifactId, header, body, ownerAccountId: 'account', access: 'owner',
            revision: { headerVersion: 1, bodyVersion: 1 } };
        },
        update: async ({ header, body, expectedRevision }) => {
          const revision = { headerVersion: expectedRevision.headerVersion + 1, bodyVersion: expectedRevision.bodyVersion + 1 };
          row = { ...row!, header, body, revision };
          return { ok: true, revision };
        },
        delete: unused,
      },
    });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, runs: { execute: unused } });
    return { execute, stored: () => row };
  }

  it('refuses create before writing an Artifact and saves explicit Group cleanup', async () => {
    const { execute, stored } = harness();
    const context = { surface: 'ui' } as const;
    const create = (candidate: unknown) => execute({
      actionId: 'workflow.definition.create', input: { definitionId, metadata, definition: candidate }, context,
    });
    expect(await create(positional)).toMatchObject(refusal);
    expect(stored()).toBeNull();

    expect(await create(grouped)).toMatchObject({ definitionId });
    expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
      .toMatchObject({ definition: { blocks: grouped.blocks, observationFingerprint: grouped.observationFingerprint } });
  });

  it.each(['check', 'fallback'] as const)('writes a moved failure step only when the compared value from %s stays readable', async producerId => {
    const { execute, stored } = harness();
    const context = { surface: 'ui' } as const;
    const legacy = { version: 1, defaults: {}, blocks: [producer, { ...producer, id: 'fallback', runWhen: 'failure' }],
      observationFingerprint: { ...fingerprint, optional: true, producer: { ...fingerprint.producer, blockId: producerId } } };
    const create = (candidate: unknown) => execute({
      actionId: 'workflow.definition.create', input: { definitionId, metadata, definition: candidate }, context,
    });
    const get = () => execute({ actionId: 'workflow.definition.get', input: { definitionId }, context });
    if (producerId === 'fallback') {
      const unsafe = { ok: false, errorCode: 'invalid_input', details: { issues: [{
        code: 'legacy_run_when_requires_manual_migration', path: '/blocks/1/runWhen', blockId: 'fallback' }] } };
      expect(await create(legacy)).toMatchObject(unsafe);
      expect(stored()).toBeNull();
      expect(await create({ ...legacy, blocks: [producer], observationFingerprint: fingerprint })).toMatchObject({ definitionId });
      const before = stored();
      expect(await execute({ actionId: 'workflow.definition.update', context, input: { definitionId, metadata, definition: legacy,
        expectedRevision: { headerVersion: 1, bodyVersion: 1 } } })).toMatchObject(unsafe);
      expect(stored()).toBe(before);
      expect(await get()).toMatchObject({ definition: { blocks: [producer], observationFingerprint: fingerprint } });
      return;
    }
    expect(await create(legacy)).toMatchObject({ definitionId });
    expect(await get()).toMatchObject({ definition: { observationFingerprint: legacy.observationFingerprint,
      blocks: [{ id: 'check', onFailure: { steps: [{ id: 'fallback' }] } }] } });
  });

  it('stores authored Review options without the retired DeepSec answer', async () => {
    const { execute, stored } = harness();
    const context = { surface: 'ui' } as const;
    const literal = (value: unknown) => ({ kind: 'literal', value });
    const reviewer = { kind: 'engine', engineId: 'agent:happier.review.deepsec/deepsec' };
    const candidate = {
      version: 1, defaults: {}, blocks: [{ kind: 'action', id: 'review', actionId: 'review.start', input: {
        scope: literal('repository'),
        instructions: literal('Review the repository.'),
        costConsent: literal(false),
        reviewers: { kind: 'list', items: [literal({ ...reviewer, options: { confirmedCostWarning: false, concurrency: 3 } })] },
        steps: literal([{ kind: 'review', instructions: 'Find defects.', reviewers: [{ ...reviewer, options: { confirmedCostWarning: true, limit: 12 } }] }]),
      } }],
    };
    expect(await execute({ actionId: 'workflow.definition.create',
      input: { definitionId, metadata, definition: candidate }, context })).toMatchObject({ definitionId });
    const body = stored()?.body;
    expect(body).toEqual(expect.any(String));
    expect(body).not.toContain('confirmedCostWarning');
    expect(body).not.toContain('costConsent');
    expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
      .toMatchObject({ definition: { blocks: [{ input: {
        reviewers: { items: [literal({ ...reviewer, options: { concurrency: 3 } })] },
        steps: literal([{ kind: 'review', instructions: 'Find defects.', reviewers: [{ ...reviewer, options: { limit: 12 } }] }]),
      } }] } });
  });

  it('refuses Save after switching an Agent result with a required downstream Action field to Text', async () => {
    const { execute, stored } = harness();
    const context = { surface: 'ui' } as const;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const agent = {
      kind: 'step', id: 'check', document: { text: 'Write a summary', references: [], attachments: [] },
      result: { kind: 'json', schema: { type: 'object', properties: { summary: { type: 'string' } },
        required: ['summary'], additionalProperties: false } },
    } as const;
    const reference = { kind: 'result', producer: { blockId: agent.id, scope: { kind: 'current' } }, path: ['summary'] } as const;
    const notify = { kind: 'action', id: 'notify', actionId: 'notifications.notify_me', input: { message: reference } } as const;
    const candidate = { ...definition, blocks: [agent, notify] };
    expect(await execute({ actionId: 'workflow.definition.create',
      input: { definitionId, metadata, definition: candidate }, context })).toMatchObject({ definitionId, revision });

    const textAgent = { ...agent, result: { kind: 'text' } } as const;
    const stale = { ...candidate, blocks: [textAgent, notify] };
    expect(await execute({ actionId: 'workflow.definition.update',
      input: { definitionId, metadata, definition: stale, expectedRevision: revision }, context })).toMatchObject({
      ok: false, errorCode: 'invalid_input', details: { issues: [
        { code: 'missing_reference', path: '/blocks/1/input/message/path/0', blockId: 'notify', severity: 'error' },
      ] },
    });
    expect(stored()?.revision).toEqual(revision);

    const picture = { ...producer, id: 'picture' };
    const imageInput = {
      kind: 'result', producer: { blockId: picture.id, scope: { kind: 'current' } }, path: [], optional: true,
    } as const;
    const validResults = [
      { block: textAgent, binding: { ...reference, optional: true } },
      { block: textAgent, binding: { ...reference, path: [] } },
      { block: { ...textAgent, decisionMode: { kind: 'yesno' } }, binding: { ...reference, path: ['value'] } },
      { block: { ...textAgent, imageInputs: [imageInput] }, binding: { ...reference, path: ['value'] } },
      { block: { kind: 'code', id: agent.id, code: 'return { summary: "Ready" };', input: [] }, binding: reference },
    ];
    for (const { block, binding } of validResults) {
      expect(await execute({ actionId: 'workflow.definition.update', context, input: {
        definitionId, metadata, expectedRevision: stored()!.revision,
        definition: { ...candidate, blocks: [picture, block, { ...notify, input: { message: binding } }] },
      } })).toMatchObject({ definitionId });
    }
  });

  it('refuses private reading literals on create and update while saving a runtime binding', async () => {
    const definition = ActionDefinitionSummaryV1Schema.parse({
      id: 'example.dispatch-board/actions/read-series', title: 'Read depot series',
      description: null, safety: 'safe', placements: [], slash: null, bindings: null, examples: null,
      surfaces: { ui: true }, inputHints: null, secretInputPaths: ['connection.password'],
    });
    let installed = true;
    const { execute, stored } = harness(async id => installed && id === definition.id ? definition : undefined);
    const context = { surface: 'ui' } as const;
    const syntheticCredential = 'synthetic-workflow-private-reading-operand';
    const action = { pluginId: 'example.dispatch-board', localId: 'read-series' };
    const source = { action, measure: 'dispatched', unit: 'parcels', subject: 'east', granularity: 'day', rangeInput: 'window',
      inputs: { connection: { password: syntheticCredential } } };
    const literal = (value: unknown) => ({ kind: 'literal', value });
    const field = { kind: 'input', name: 'reading' };
    const backtest = { kind: 'action', id: 'preview', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
      input: { source: field, previewTo: literal(7_000_000_000), kind: literal('threshold'),
        seasonality: literal('none'), direction: literal('above'), threshold: literal(25) } };
    const candidate = (binding: unknown, defaultReading?: unknown) => ({ version: 1, defaults: {},
      inputs: [{ name: 'reading', valueType: 'json', required: true,
        ...(defaultReading === undefined ? {} : { default: defaultReading }) }],
      blocks: [{ ...backtest, input: { ...backtest.input, source: binding } }] });
    const create = (binding: unknown) => execute({ actionId: 'workflow.definition.create',
      input: { definitionId, metadata, definition: candidate(binding) }, context });
    const refusal = { ok: false, errorCode: 'invalid_input',
      details: { issues: [{ code: 'invalid_input', blockId: 'preview' }] } };
    const refusedCreate = await create(literal(source));
    expect(refusedCreate).toMatchObject(refusal);
    const refusedDefault = await execute({ actionId: 'workflow.definition.create', context,
      input: { definitionId, metadata, definition: candidate(field, source) },
    });
    expect(refusedDefault).toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(JSON.stringify(refusedDefault)).not.toContain(syntheticCredential);
    expect(JSON.stringify(refusedCreate)).not.toContain(syntheticCredential);
    expect(stored()).toBeNull();

    const publicSource = { ...source, inputs: { depot: 'east', connection: { connectionId: 'connection-1' } } };
    installed = false;
    expect(await create(literal(publicSource))).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
    expect(stored()).toBeNull();
    installed = true;

    const revision = { headerVersion: 1, bodyVersion: 1 };
    expect(await create(literal(publicSource))).toMatchObject({ definitionId, revision });

    const mixedSource = { kind: 'object', fields: { ...Object.fromEntries(
      Object.entries(source).map(([key, value]) => [key, literal(value)])), subject: field } };
    const refusedUpdate = await execute({ actionId: 'workflow.definition.update', context, input: {
      definitionId, metadata, expectedRevision: revision, definition: candidate(mixedSource),
    } });
    expect(refusedUpdate).toMatchObject(refusal);
    expect(JSON.stringify(refusedUpdate)).not.toContain(syntheticCredential);
    expect(stored()?.revision).toEqual(revision);
    expect(stored()?.body).not.toContain(syntheticCredential);
    expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
      .toMatchObject({ revision, definition: { blocks: [{ ...backtest, input: { ...backtest.input, source: literal(publicSource) } }] } });
    installed = false;
    expect(await execute({ actionId: 'workflow.definition.update', context, input: {
      definitionId, metadata, expectedRevision: revision, definition: candidate(field),
    } })).toMatchObject({ definition: { blocks: [backtest] } });
  });

  it.each(['nested object', 'mixed list', 'JSON text with a private literal', 'JSON text with a private operand',
    'JSON text with public input', 'JSON text with only runtime input', 'JSON text with a private runtime field',
    'JSON text with a shadowed private literal'] as const)('checks a selected reading written as %s on Save', async (variant) => {
    const identity = { pluginId: 'example.dispatch-board', localId: 'read-series' };
    const action = ActionDefinitionSummaryV1Schema.parse({
      id: 'example.dispatch-board/actions/read-series', title: 'Read depot series',
      description: null, safety: 'safe', placements: [], slash: null, bindings: null, examples: null,
      surfaces: { ui: true }, inputHints: null, secretInputPaths: ['connection.password'],
    });
    const { execute, stored } = harness(async id => id === action.id ? action : undefined);
    const runtimeInput = { kind: 'input', name: 'reading' };
    const literal = (value: unknown) => ({ kind: 'literal', value });
    const secret = 'synthetic-private-reading-text-operand';
    const privateInputs = { connection: { password: secret } };
    const publicInputs = { depot: 'east', connection: { connectionId: 'connection-1' } };
    const source = { action: identity, measure: 'dispatched', unit: 'parcels', subject: 'east', granularity: 'day', rangeInput: 'window',
      inputs: privateInputs };
    const ref = buildMentionRefForKindV1(MENTION_KIND_V1.workflowInput, '0');
    const token = formatInlineReferenceTokenV1({ label: 'reading', ref });
    const textBinding = (text: string, input: unknown) => ({
      kind: 'text', document: { text, references: [{ kind: MENTION_KIND_V1.workflowInput, ref, label: 'reading', token }] }, input: [input],
    });
    const binding = {
      'nested object': { kind: 'object', fields: { ...Object.fromEntries(Object.entries(source).map(([key, value]) => [key, literal(value)])),
        inputs: { kind: 'object', fields: { connection: { kind: 'object', fields: { password: literal(secret) } } } } } },
      'mixed list': { kind: 'list', items: [literal(source), runtimeInput] },
      'JSON text with a private literal': textBinding(JSON.stringify({ ...source, subject: token }).replace(JSON.stringify(token), token), runtimeInput),
      'JSON text with a private operand': textBinding(JSON.stringify({ ...source, inputs: token }).replace(JSON.stringify(token), token), literal(privateInputs)),
      'JSON text with public input': textBinding(JSON.stringify({ ...source, inputs: publicInputs, subject: token })
        .replace(JSON.stringify(token), token), runtimeInput),
      'JSON text with only runtime input': textBinding(JSON.stringify({ ...source, inputs: token }).replace(JSON.stringify(token), token), runtimeInput),
      'JSON text with a private runtime field': textBinding(JSON.stringify({ ...source, inputs: { connection: { password: token } } })
        .replace(JSON.stringify(token), token), runtimeInput),
      'JSON text with a shadowed private literal': textBinding(JSON.stringify(source)
        .replace(JSON.stringify(secret), `${JSON.stringify(secret)},"password":${token}`), runtimeInput),
    }[variant];
    const definition = { version: 1, defaults: {}, inputs: [{ name: 'reading', valueType: 'json', required: true }],
      blocks: [{ kind: 'action', id: 'preview', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
        input: { source: binding, previewTo: literal(7_000_000_000), kind: literal('threshold'),
          seasonality: literal('none'), direction: literal('above'), threshold: literal(25) } }] };
    const result = await execute({ actionId: 'workflow.definition.create',
      input: { definitionId, metadata, definition }, context: { surface: 'ui' } });
    if (variant === 'JSON text with public input' || variant === 'JSON text with only runtime input'
      || variant === 'JSON text with a private runtime field' || variant === 'JSON text with a shadowed private literal') {
      expect(result).toMatchObject({ definitionId });
      const opened = await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context: { surface: 'ui' } });
      expect(opened).toMatchObject({ definition: { blocks: [{ input: { source: { kind: 'text', input: [runtimeInput] } } }] } });
      const body = stored()?.body;
      expect(body).toEqual(expect.any(String));
      expect(body).not.toContain(secret);
      if (variant === 'JSON text with public input') expect(body).toContain('connection-1');
      return;
    }
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(stored()).toBeNull();
  });

  it.each(['rename', 'update unrelated inputs', 'change reading operands'] as const)(
    'handles %s with the saved reading source unavailable on the current Machine', async mode => {
      const reading = ActionDefinitionSummaryV1Schema.parse({
        id: 'example.dispatch-board/actions/read-series', title: 'Read depot series',
        description: null, safety: 'safe', placements: [], slash: null, bindings: null, examples: null,
        surfaces: { ui: true }, inputHints: null, secretInputPaths: ['connection.password'],
      });
      let fallbackMachine = 'ready-machine';
      const { execute, stored } = harness(async id =>
        id === reading.id && fallbackMachine === 'ready-machine' ? reading : undefined);
      const context = { surface: 'ui' } as const;
      const literal = (value: unknown) => ({ kind: 'literal', value });
      const source = { action: { pluginId: 'example.dispatch-board', localId: 'read-series' },
        inputs: { depot: 'east' }, measure: 'dispatched', unit: 'parcels', subject: 'east', granularity: 'day', rangeInput: 'window' };
      const runtime = { kind: 'input', name: 'reading' };
      const candidate = (binding: unknown, threshold = 25) => ({ version: 1, defaults: {},
        inputs: [{ name: 'reading', valueType: 'json', required: true }],
        blocks: [{ kind: 'action', id: 'preview', actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
          input: { source: binding, previewTo: literal(7_000_000_000), threshold: literal(threshold), kind: literal('threshold'),
            seasonality: literal('none'), direction: literal('above') } }] });
      const update = (binding: unknown, threshold = 25, expectedRevision = stored()!.revision) =>
        execute({ actionId: 'workflow.definition.update', context,
          input: { definitionId, metadata, definition: candidate(binding, threshold), expectedRevision } });

      const initialRevision = { headerVersion: 1, bodyVersion: 1 };
      expect(await execute({ actionId: 'workflow.definition.create', context,
        input: { definitionId, metadata, definition: candidate(literal(source)) } }))
        .toMatchObject({ definitionId, revision: initialRevision });
      fallbackMachine = 'different-machine';
      const reopened = await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context });
      expect(reopened).toMatchObject({ definitionId, revision: initialRevision });

      if (mode === 'rename') {
        expect(await execute({ actionId: 'workflow.definition.edit', context,
          input: { definitionId, expectedRevision: initialRevision, ops: [{ kind: 'rename', name: 'East dispatch' }] } }))
          .toMatchObject({ metadata: { title: 'East dispatch' } });
        expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
          .toMatchObject({ metadata: { title: 'East dispatch' }, definition: candidate(literal(source)) });
      } else if (mode === 'update unrelated inputs') {
        expect(await update(literal({ ...source, subject: 'east depot' }), 30)).toMatchObject({ definitionId });
        expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
          .toMatchObject({ definition: candidate(literal({ ...source, subject: 'east depot' }), 30) });
      } else {
        const changed = literal({ ...source, inputs: { depot: 'west' } });
        expect(await update(changed, 25, { headerVersion: 2, bodyVersion: 2 }))
          .toMatchObject({ ok: false, errorCode: 'currentness_conflict' });
        expect(await update(changed)).toMatchObject({ ok: false, errorCode: 'target_unavailable',
          details: { issues: [{ code: 'target_unavailable', blockId: 'preview', path: '/input/source/inputs' }] } });
        expect(stored()?.revision).toEqual(initialRevision);
        expect(stored()?.body).not.toContain('west');
        expect(await update(runtime)).toMatchObject({ definitionId });
        expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
          .toMatchObject({ definition: { blocks: [{ input: { source: runtime } }] } });
      }
    },
  );

  it('refuses update without overwriting the openable revision', async () => {
    const { execute, stored } = harness();
    const context = { surface: 'ui' } as const;
    const revision = { headerVersion: 1, bodyVersion: 1 };
    expect(await execute({ actionId: 'workflow.definition.create',
      input: { definitionId, metadata, definition: grouped }, context })).toMatchObject({ definitionId, revision });
    expect(await execute({ actionId: 'workflow.definition.update',
      input: { definitionId, metadata, definition: positional, expectedRevision: revision }, context })).toMatchObject(refusal);
    expect(stored()?.revision).toEqual(revision);
    expect(await execute({ actionId: 'workflow.definition.get', input: { definitionId }, context }))
      .toMatchObject({ revision, definition: { blocks: grouped.blocks, observationFingerprint: grouped.observationFingerprint } });
  });
});

it('preserves Store copy lineage and inert Automation recipes across ordinary Workflow edits', async () => {
  const storeCopy = {
    lineage: {
      source: { sourceId: 'community', itemId: 'release-review', version: '2' },
      baseContentHash: 'a'.repeat(64),
      memberKey: '2e6b5368-15d2-48bc-b2f4-bee5f67bd03f',
    },
    automations: [{ name: 'Release rehearsal', triggers: [{ kind: 'schedule' as const,
      schedule: { kind: 'once' as const, scheduledAt: 1800000000000 } }] }],
  };
  let row: Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>> = null;
  const actions = createWorkflowDefinitionActions({
    artifactStore: {
      read: async () => row, list: async () => ({ items: [] }),
      create: async ({ artifactId, header, body }) => { row = { artifactId, header, body, ownerAccountId: 'recipient',
        access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } }; },
      update: async ({ header, body }) => {
        const revision = { headerVersion: row!.revision.headerVersion + 1, bodyVersion: row!.revision.bodyVersion + 1 };
        row = { ...row!, header, body, revision };
        return { ok: true, revision };
      },
      delete: async () => { throw new Error('unexpected_delete'); },
    },
    encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {},
  });
  const publishedAs = { indexUrl: 'https://community.happier.dev', listingId: 'release-review' };
  const created = await actions.create({ definitionId, definition, metadata: { title: 'Review', storeCopy, publishedAs } }, undefined, { surface: 'ui' });
  // The answer names what was stored, the Store fields the caller left out included.
  await expect(actions.update({ definitionId, definition, expectedRevision: created.revision,
    metadata: { title: 'My review' } }, undefined, { surface: 'ui' })).resolves.toMatchObject({ metadata: { title: 'My review', storeCopy, publishedAs } });
  await expect(actions.get({ definitionId })).resolves.toMatchObject({ metadata: { title: 'My review', storeCopy, publishedAs } });
  const upgradedCopy = { ...storeCopy, lineage: { ...storeCopy.lineage, source: { ...storeCopy.lineage.source, version: '3' } } };
  await actions.update({ definitionId, definition, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
    metadata: { title: 'My review', storeCopy: upgradedCopy } }, undefined, { surface: 'ui' });
  await expect(actions.get({ definitionId })).resolves.toMatchObject({ metadata: { title: 'My review', storeCopy: upgradedCopy, publishedAs } });
});

function readEmptyTriggerSummaries() {
  const unused = (): never => { throw new Error('unexpected_trigger_operation'); };
  // Automation persistence is a boundary; the canonical census projection remains real.
  return createWorkflowTriggerActions({ automations: {
    list: async () => ({ automations: [], nextCursor: null }), listDetails: unused, get: unused, create: unused, reconcile: unused, delete: unused,
  }, openContext: unused, sealContext: unused, newId: unused, resolveWorkflow: unused }).readWorkflowSummaries([]);
}

it('accepts plural exact Workflow list inputs alongside the existing singular requests', () => {
  const ids = ['retained-workflow', definitionId, 'retained-workflow'];
  expect(WorkflowDefinitionListRequestV1Schema.parse({ definitionIds: ids })).toEqual({ definitionIds: ids });
  expect(WorkflowDefinitionListRequestV1Schema.parse({ definitionId })).toEqual({ definitionId });
  expect(WorkflowDefinitionListRequestV1Schema.safeParse({ definitionIds: ids, definitionId }).success).toBe(false);
  expect(WorkflowDefinitionListRequestV1Schema.safeParse({ definitionIds: [null] }).success).toBe(false);
  expect(WorkflowRunListRequestV1Schema.parse({ sourceArtifactIds: ids, projection: 'membership' }))
    .toEqual({ sourceArtifactIds: ids, projection: 'membership' });
  expect(WorkflowRunListRequestV1Schema.parse({ sourceArtifactId: definitionId })).toEqual({ sourceArtifactId: definitionId });
  expect(WorkflowRunListRequestV1Schema.safeParse({ sourceArtifactIds: [null] }).success).toBe(false);
});

it('serves a saved-definition selection through one exact Artifact batch, skipping missing items', async () => {
  const ids = [definitionId, 'retained-saved-workflow'];
  let scope = { accountId: 'owner', homeId: 'home' };
  const revision = { headerVersion: 1, bodyVersion: 1 };
  const readMany = vi.fn(async (requested: readonly string[]) => requested.map(artifactId => ({
    status: 'fulfilled' as const,
    value: ids.includes(artifactId) || scope.accountId !== 'owner' || scope.homeId !== 'home' ? {
      artifactId, revision, ownerAccountId: 'owner', access: 'owner' as const, updatedAt: 1,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision, metadata: { title: artifactId } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
    } : null,
  })));
  const unused = (): never => { throw new Error('unexpected Artifact operation'); };
  const artifactStore = {
    read: unused, readMany, list: unused, create: unused, update: unused, delete: unused, readListScope: () => scope,
  };
  const definitions = createWorkflowDefinitionActions({
    artifactStore,
    encodeListCursor: unused, assertDefinitionWriteAllowed: unused,
    readPluginWorkflows: unused, readWorkflowTriggerSummaries: readEmptyTriggerSummaries,
  });
  const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions, runs: { execute: unused } });
  const input = { definitionIds: ['missing', ids[0], ids[1], ids[0]] };
  const list = (request: unknown) => execute({
    actionId: 'workflow.definition.list', input: request, context: { surface: 'ui' },
  });
  const page = WorkflowDefinitionListResultV1Schema.parse(await list(input));
  expect(page.definitions.map(row => [row.definitionId, row.stepCount])).toEqual(ids.map(id => [id, 1]));
  expect(page.nextCursor).toBeUndefined();
  expect(readMany.mock.calls.map(([requested]) => requested)).toEqual([['missing', ...ids]]);

  const first = WorkflowDefinitionListResultV1Schema.parse(await list({ ...input, limit: 1 }));
  expect(first.definitions.map(row => row.definitionId)).toEqual([ids[0]]);
  expect(first.nextCursor).toEqual(expect.any(String));
  const tail = WorkflowDefinitionListResultV1Schema.parse(await list({ ...input, cursor: first.nextCursor }));
  expect(tail.definitions.map(row => row.definitionId)).toEqual([ids[1]]);
  expect(tail.nextCursor).toBeUndefined();
  expect(readMany.mock.lastCall).toEqual([[ids[1]], undefined]);
  expect(await list({ definitionIds: ids, cursor: first.nextCursor })).toMatchObject({ ok: false, errorCode: 'invalid_input' });
  expect(await list({ definitionIds: [] })).toEqual({ definitions: [] });

  for (const foreignScope of [{ accountId: 'other', homeId: 'home' }, { accountId: 'owner', homeId: 'other-home' }]) {
    scope = foreignScope;
    const fresh = WorkflowDefinitionListResultV1Schema.parse(await list({ ...input, limit: 1 }));
    expect(fresh.definitions.map(row => row.definitionId)).toEqual(['missing']);
    readMany.mockClear();
    expect(await list({ ...input, cursor: first.nextCursor })).toMatchObject({ ok: false, errorCode: 'invalid_input' });
    expect(readMany).not.toHaveBeenCalled();
  }
});

describe('shared workflow definition create', () => {
  it.each(['saved', 'plugin'] as const)('sizes each %s Workflow row once instead of reserializing growing page prefixes', async (kind) => {
    for (const count of [16, 64]) {
      const titles = Array.from({ length: count }, (_, index) => `FIN row measurement ${index} 🌱`);
      const markers = new Set(titles);
      const rows = titles.map((title, index) => {
        const id = `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
        return { artifactId: id, headerVersion: 1, bodyVersion: 1, updatedAt: 1,
          ownerAccountId: 'account', access: 'owner' as const,
          header: { kind: 'workflow-definition.v1', definitionId: id,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title }, previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) },
          body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
        };
      });
      const plugins = titles.map((title, index) => ({ workflow: `plugin:com.acme.workflows/review-${index}`,
        pluginId: 'com.acme.workflows', version: '1.2.3', title, definition }));
      const unused = (): never => { throw new Error('unexpected_artifact_operation'); };
      const owner = createWorkflowDefinitionActions({ artifactStore: {
        list: async () => ({ items: rows }), read: unused, create: unused, update: unused, delete: unused,
      }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused,
      readPluginWorkflows: () => plugins, readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
      // Observe native string serialization beneath the real page sizer,
      // which measures UTF-8 without allocating TextEncoder buffers.
      const counter = vi.spyOn(JSON, 'stringify');
      try {
        const page = await owner.list(kind === 'saved' ? {} : { cursor: `${WORKFLOW_DEFINITION_PLUGIN_CURSOR_PREFIX_V1}0` });
        const actual = kind === 'saved' ? page.definitions.map(row => row.metadata?.title) : page.pluginWorkflows?.map(row => row.title);
        expect(actual).toEqual(titles);
        expect(counter.mock.calls.filter(([value]) => typeof value === 'string' && markers.has(value))).toHaveLength(count);
      } finally { counter.mockRestore(); }
    }
  });
  it('selects one plugin through the strict Action without opening thousands of saved definitions', async () => {
    const plugin = { workflow: 'plugin:external.recipe/review', pluginId: 'external.recipe', version: '1.2.3',
      title: 'External review', definition };
    let listedBodies = 0;
    const unused = (): never => { throw new Error('unexpected_artifact_operation'); };
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      list: async ({ limit }) => {
        const count = Math.min(limit ?? 2000, 2000);
        listedBodies += count;
        return { items: Array.from({ length: count }, (_, index) => ({
          artifactId: `saved-${index}`, headerVersion: 1, bodyVersion: 1, updatedAt: 1,
          ownerAccountId: 'account', access: 'owner' as const,
          header: { kind: 'workflow-definition.v1', definitionId: `saved-${index}`,
            revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved' } },
          body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
        })) };
      }, read: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused,
    readPluginWorkflows: () => [plugin], readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      runs: { execute: unused } });
    const selected = await execute({ actionId: 'workflow.definition.list', input: { workflow: plugin.workflow }, context: { surface: 'ui' } });
    expect(selected).toEqual({ definitions: [], pluginWorkflows: [plugin] });
    expect(WorkflowDefinitionListResultV1Schema.parse(selected)).toEqual(selected);
    expect(listedBodies).toBe(0);
    expect(await execute({ actionId: 'workflow.definition.list', input: { workflow: 'plugin:external.recipe/missing' },
      context: { surface: 'ui' } })).toEqual({ definitions: [], pluginWorkflows: [] });
    expect(listedBodies).toBe(0);
    // Deliberately omit the selection at the same seam: this must take the
    // collection path, proving the zero-body assertion detects missing wiring.
    await execute({ actionId: 'workflow.definition.list', input: { limit: 1 }, context: { surface: 'ui' } });
    expect(listedBodies).toBeGreaterThan(0);
  });

  it('refuses a non-UUID create identity before Artifact access rather than reporting a storage outage', async () => {
    const unused = (): never => { throw new Error('unexpected_artifact_access'); };
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      read: unused, list: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: unused, assertDefinitionWriteAllowed: unused });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      runs: { execute: unused } });
    expect(await execute({ actionId: 'workflow.definition.create', input: {
      definitionId: 'live9a-wait-20261010', definition, metadata: { title: 'Wait' },
    }, context: { surface: 'cli' } })).toMatchObject({ ok: false, errorCode: 'invalid_input' });
  });
  it('projects current definition destinations without binding an unknown origin', async () => {
    const targeted = { ...definition, defaults: { ...definition.defaults,
      conversation: { kind: 'existing_session' as const, sessionId: 'destination', machineId: 'machine' } } };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const unused = (): never => { throw new Error('unexpected_operation'); };
    const actions = createWorkflowDefinitionActions({ artifactStore: {
      read: async () => ({ artifactId: definitionId, revision, ownerAccountId: 'owner', access: 'owner',
        header: { kind: 'workflow-definition.v1', definitionId, revision, metadata: { title: 'Writes' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition: targeted }) }),
      list: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: unused, assertDefinitionWriteAllowed: unused });
    expect(await actions.get({ definitionId })).toMatchObject({ destinations: {
      targetSessionIds: ['destination'], usesOriginSession: false, unresolvedWorkflowRefs: [],
    } });
  });
  it('retains reference options and readable neighbors when an unavailable header has no metadata', async () => {
    const neighborId = '22222222-2222-4222-8222-222222222222';
    const rows = [definitionId, neighborId].map(artifactId => ({
      artifactId, headerVersion: 1, bodyVersion: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: artifactId === definitionId ? 7 : 'Readable neighbor' }, previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
    }));
    const unused = (): never => { throw new Error('unexpected_operation'); };
    // Persistence is the boundary. The definition, family and options owners all remain real.
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      read: unused, list: async () => ({ items: rows }), create: unused, update: unused, delete: unused,
    }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused,
    readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
    const workflowAction = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      runs: createWorkflowAccountRunActionOwner({ definitions, storage: { execute: unused }, resolveAccountId: unused,
        resolveEncryption: unused, normalizeAbsolutePath: unused, randomBytes: unused }),
    });
    // Non-Workflow operations must not be reached while resolving this options source.
    const deps: ActionExecutorDeps = {
      workflowAction, executionRunStart: unused, executionRunList: unused, executionRunGet: unused,
      detachedExecutionRunSend: unused, executionRunStop: unused, executionRunAction: unused, executionRunWait: unused,
      sessionOpen: unused, sessionFork: unused, sessionRollback: unused, sessionSpawnNew: unused,
      resolveAgentStartContext: unused, pathsListRecent: unused, machinesList: unused, serversList: unused,
      reviewEnginesList: unused, agentsBackendsList: unused, agentsModelsList: unused,
      sessionSendMessage: unused, sessionPermissionRespond: unused, sessionUserActionAnswer: unused,
      sessionModeSet: unused, sessionModesList: unused, sessionTargetPrimarySet: unused, sessionTargetTrackedSet: unused,
      sessionList: unused, sessionActivityGet: unused, resetGlobalVoiceAgent: unused,
    };
    const result = await resolveInputOptions({ deps, ctx: { surface: 'ui' }, actionId: null,
      optionsSourceId: 'workflows.references.available', input: {},
      readFailure: value => { const parsed = ActionExecuteFailureSchema.safeParse(value); return parsed.success ? parsed.data : null; },
      resolveSessionId: unused, reviewScope: unused,
    });
    expect(result).toMatchObject({ ok: true, result: expect.arrayContaining([
      { value: definitionId, label: definitionId }, { value: neighborId, label: 'Readable neighbor' },
    ]) });
    // A saved-definition field (workflow.definition.get's definitionId) offers only saved workflows, by name
    // (FIN-DESIGN-REVIEW L4): built-in and plugin references are not definition ids.
    for (const actionId of ['workflow.definition.get', WORKFLOW_STORE_ACTION_IDS_V1.check] as const) {
      const saved = await resolveInputOptions({ deps, ctx: { surface: 'ui' }, actionId,
        optionsSourceId: 'workflows.references.available', input: {},
        readFailure: value => { const parsed = ActionExecuteFailureSchema.safeParse(value); return parsed.success ? parsed.data : null; },
        resolveSessionId: unused, reviewScope: unused,
      });
      expect(saved).toEqual({ ok: true, result: [
        { value: definitionId, label: definitionId }, { value: neighborId, label: 'Readable neighbor' },
      ] });
    }
  });
  it.each(['owner', 'edit', 'admin', 'view'] as const)('returns the Artifact-effective %s access through the definition Action', async (access) => {
    const definitions = createWorkflowDefinitionActions({ artifactStore: {
      read: async () => ({ artifactId: definitionId, ownerAccountId: 'owner', access,
        revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Shared' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
      list: async () => ({ items: [] }), create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    }, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      runs: createWorkflowAccountRunActionOwner({ definitions, storage: { execute: async () => { throw new Error('no_run_read'); } },
        resolveAccountId: async () => 'recipient', resolveEncryption: async () => ({ kind: 'available',
          witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: () => null, randomBytes: () => { throw new Error('no_keys'); } }),
    });
    const result = await execute({ actionId: 'workflow.definition.get', input: { definitionId },
      context: { surface: 'agent', runtimeAccountId: 'recipient' } });
    expect(result).toMatchObject({ definitionId, definition, access });
    expect(WorkflowDefinitionGetResultV1Schema.parse(result)).toEqual(result);
  });
  it('resumes saved rows omitted by the response boundary and rejects a single oversized header', async () => {
    const rows = [0, 1].map(index => {
      const id = `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`;
      return { artifactId: id, headerVersion: 1, bodyVersion: 1, updatedAt: 1,
        ownerAccountId: 'account', access: 'owner' as const,
        header: { kind: 'workflow-definition.v1', definitionId: id,
          revision: { headerVersion: 1, bodyVersion: 1 },
          metadata: { title: '🌱'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 8) }, previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
      };
    });
    const unused = (): never => { throw new Error('unexpected_artifact_operation'); };
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async ({ cursor }) => ({ items: cursor ? rows.slice(rows.findIndex(row => row.artifactId === cursor) + 1) : rows }),
      read: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused,
    readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
    const first = await owner.list({});
    expect(first.definitions.map(row => row.definitionId)).toEqual([rows[0]!.artifactId]);
    expect(first.nextCursor).toBe(rows[0]!.artifactId);
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(first)).toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    const last = await owner.list({ cursor: first.nextCursor });
    expect(last.definitions.map(row => row.definitionId)).toEqual([rows[1]!.artifactId]);
    expect(last.nextCursor).toBeUndefined();
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(last)).toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    rows[0]!.header.metadata.title += rows[0]!.header.metadata.title;
    await expect(owner.list({})).rejects.toMatchObject({ code: 'content_unavailable' });
  });
  it('pages plugin definitions within the existing Action response boundary without hiding saved workflows', async () => {
    const plugins = [0, 1].map((index) => ({ workflow: `plugin:com.acme.workflows/review-${index}`,
      pluginId: 'com.acme.workflows', version: '1.2.3', title: `Review ${index}`,
      definition: { ...definition, blocks: [{ ...definition.blocks[0]!,
        document: { text: 'x'.repeat(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES / 2), references: [], attachments: [] } }] },
    }));
    const saved = { artifactId: definitionId, headerVersion: 1, updatedAt: 1, ownerAccountId: 'account', access: 'owner' as const,
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }), bodyVersion: 1,
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Saved' }, previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) } };
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async ({ cursor }) => { expect(cursor).toBeUndefined(); return { items: [saved] }; },
      read: async () => { throw new Error('list_must_not_read_per_row'); }, create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    }, encodeListCursor: () => 'artifact-cursor', assertDefinitionWriteAllowed: () => {}, readPluginWorkflows: () => plugins,
    readWorkflowTriggerSummaries: async () => new Map() });
    const first = WorkflowDefinitionListResultV1Schema.parse(await owner.list({}));
    expect(first.definitions.map((entry) => entry.definitionId)).toEqual([definitionId]);
    expect(first.pluginWorkflows).toBeUndefined();
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(first)).toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    expect(first.nextCursor).toBeDefined();
    const next = WorkflowDefinitionListResultV1Schema.parse(await owner.list({ cursor: first.nextCursor }));
    expect(next.definitions).toEqual([]);
    expect(next.pluginWorkflows?.map((entry) => entry.workflow)).toEqual([plugins[0]!.workflow]);
    expect(next.nextCursor).toBeDefined();
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(next)).toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    const last = WorkflowDefinitionListResultV1Schema.parse(await owner.list({ cursor: next.nextCursor }));
    expect(last.pluginWorkflows?.map((entry) => entry.workflow)).toEqual([plugins[1]!.workflow]);
    expect(last.nextCursor).toBeUndefined();
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(last)).toBeLessThanOrEqual(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
  });
  it.each(['exact plugin', 'plugin continuation'] as const)('cancels the pending external read from an %s Action', async route => {
    const plugin = { workflow: 'plugin:com.acme.workflows/review', pluginId: 'com.acme.workflows',
      version: '1.2.3', title: 'Review from plugin', definition };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const saved = { artifactId: definitionId, ...revision, updatedAt: 1,
      ownerAccountId: 'owner', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId, revision, metadata: { title: 'Saved independently' },
        previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) };
    const unexpected = (): never => { throw new Error('unexpected_artifact_operation'); };
    let markReadStarted = () => {};
    const readStarted = new Promise<void>(resolve => { markReadStarted = resolve; });
    let finishRead = () => {};
    let readCancelled = false;
    const definitions = createWorkflowDefinitionActions({
      artifactStore: {
        list: async () => ({ items: [saved] }), read: unexpected, create: unexpected, update: unexpected, delete: unexpected,
      },
      encodeListCursor: row => row.artifactId,
      readWorkflowTriggerSummaries: readEmptyTriggerSummaries,
      readPluginWorkflows: (_workflow, signal) => new Promise<readonly (typeof plugin)[]>((resolve, reject) => {
        // This is the pending remote read. The Action must forward its cancellation to this boundary.
        const abortRead = () => {
          readCancelled = true;
          reject(signal?.reason);
        };
        finishRead = () => {
          signal?.removeEventListener('abort', abortRead);
          resolve([plugin]);
        };
        signal?.addEventListener('abort', abortRead, { once: true });
        markReadStarted();
      }),
    });
    const execute = createWorkflowActionExecutor({
      isWorkflowFeatureEnabled: () => true, definitions,
      runs: createWorkflowAccountRunActionOwner({
        definitions, storage: { execute: unexpected }, resolveAccountId: async () => 'owner',
        resolveEncryption: async () => ({ kind: 'available',
          witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: () => null, randomBytes: unexpected,
      }),
    });
    const list = (input: { workflow?: string; cursor?: string }, signal?: AbortSignal) =>
      execute({ actionId: 'workflow.definition.list', input, context: { surface: 'agent', signal } });
    const savedPage = WorkflowDefinitionListResultV1Schema.parse(await list({}));
    expect(savedPage.definitions).toMatchObject([{ definitionId, contentStatus: 'available' }]);
    expect(savedPage.nextCursor).toBeDefined();
    const controller = new AbortController();
    const pending = list(route === 'exact plugin' ? { workflow: plugin.workflow } : { cursor: savedPage.nextCursor },
      controller.signal);
    try {
      await readStarted;
      controller.abort();
      expect(readCancelled).toBe(true);
      await expect(pending).resolves.toMatchObject({ ok: false, errorCode: 'cancelled' });
      await expect(list({})).resolves.toEqual(savedPage);
    } finally {
      finishRead();
      await pending;
    }
  });
  it('lists read-only plugin workflows through the same Action without reading or writing Artifacts', async () => {
    const plugin = { workflow: 'plugin:com.acme.workflows/review', pluginId: 'com.acme.workflows',
      version: '1.2.3', title: 'Review from plugin', definition };
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => { throw new Error('no_plugin_artifact'); }, list: async () => ({ items: [] }),
      create: async () => { throw new Error('read_only'); }, update: async () => { throw new Error('read_only'); },
      delete: async () => { throw new Error('read_only'); },
    };
    const definitions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor',
      assertDefinitionWriteAllowed: () => {}, readPluginWorkflows: () => [plugin] });
    const execute = createWorkflowActionExecutor({ isWorkflowFeatureEnabled: () => true, definitions,
      runs: createWorkflowAccountRunActionOwner({ definitions, storage: { execute: async () => { throw new Error('no_run_read'); } },
        resolveAccountId: async () => 'account', resolveEncryption: async () => ({ kind: 'available',
          witness: { mode: 'plain', version: 1, contentKeyFingerprint: null } }),
        normalizeAbsolutePath: () => null, randomBytes: () => { throw new Error('no_keys'); } }),
    });
    const first = WorkflowDefinitionListResultV1Schema.parse(await execute({ actionId: 'workflow.definition.list', input: {}, context: { surface: 'agent' } }));
    expect(first.definitions).toEqual([]);
    expect(first.nextCursor).toBeDefined();
    const result = await execute({ actionId: 'workflow.definition.list', input: { cursor: first.nextCursor }, context: { surface: 'agent' } });
    expect(result).toEqual({ definitions: [], pluginWorkflows: [plugin] });
    expect(WorkflowDefinitionListResultV1Schema.parse(result)).toEqual(result);
  });
  it.each(['direct plugin', 'saved child'] as const)('returns Account rows without resolving a nested %s destination', async (source) => {
    const childId = '22222222-2222-4222-8222-222222222222';
    const neighborId = '33333333-3333-4333-8333-333333333333';
    const pluginRef = 'plugin:com.acme.workflows/review';
    const withChild = (workflowRef: string, sessionId: string) => WorkflowDefinitionV1Schema.parse({
      ...definition, defaults: { ...definition.defaults,
        conversation: { kind: 'existing_session', sessionId, machineId: 'machine' } },
      blocks: [{ kind: 'workflow', id: 'nested', workflowRef, input: {} }],
    });
    const parent = withChild(source === 'saved child' ? childId : pluginRef, 'parent-session');
    const child = withChild(pluginRef, 'child-session');
    const plugin = { workflow: pluginRef, pluginId: 'com.acme.workflows', version: '1.2.3', title: 'Plugin review',
      definition: WorkflowDefinitionV1Schema.parse({ ...definition, defaults: { ...definition.defaults,
        conversation: { kind: 'existing_session', sessionId: 'plugin-session', machineId: 'machine' } } }) };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const row = (artifactId: string, value: typeof definition) => ({
      artifactId, headerVersion: 1, bodyVersion: 1, updatedAt: 1, ownerAccountId: 'owner', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision, metadata: { title: artifactId },
        previewSteps: workflowDefinitionPreviewStepsV1(value.blocks) },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: value }),
    });
    const rows = [row(definitionId, parent), row(childId, child), row(neighborId, definition)];
    const unused = (): never => { throw new Error('unexpected_write'); };
    let pluginOffline = true;
    // Artifact persistence and remote plugin discovery are boundaries; their real
    // definition readers, recursive destination projection and list owner run here.
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async () => ({ items: [rows[0]!, rows[2]!] }),
      read: async artifactId => {
        const saved = rows.find(candidate => candidate.artifactId === artifactId);
        return saved ? { ...saved, revision } : null;
      }, create: unused, update: unused, delete: unused,
    }, encodeListCursor: saved => saved.artifactId, assertDefinitionWriteAllowed: unused,
    readWorkflowTriggerSummaries: readEmptyTriggerSummaries,
    readPluginWorkflows: async () => {
      if (pluginOffline) throw new Error('remote_plugin_catalog_offline');
      return [plugin];
    } });
    const accountPage = WorkflowDefinitionListResultV1Schema.parse(await owner.list({}));
    expect(accountPage.definitions.map(saved => saved.definitionId)).toEqual([definitionId, neighborId]);
    // The library page is summaries: it never resolves nested destinations, so an offline plugin cannot hold it.
    expect(accountPage.definitions[0]).toMatchObject({ contentStatus: 'available', stepCount: 1 });
    expect(accountPage.definitions[0]).not.toHaveProperty('destinations');
    expect(accountPage.definitions[1]).toMatchObject({ contentStatus: 'available' });
    expect(accountPage.pluginWorkflows).toBeUndefined();
    expect(accountPage.nextCursor).toBeDefined();
    await expect(owner.list({ cursor: accountPage.nextCursor })).rejects.toThrow('remote_plugin_catalog_offline');
    expect(WorkflowDefinitionGetResultV1Schema.parse(await owner.get({ definitionId })).destinations.unresolvedWorkflowRefs)
      .toEqual([pluginRef]);
    pluginOffline = false;
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({ cursor: accountPage.nextCursor })))
      .toEqual({ definitions: [], pluginWorkflows: [plugin] });
    const opened = WorkflowDefinitionGetResultV1Schema.parse(await owner.get({ definitionId }));
    expect(opened.destinations.targetSessionIds).toEqual(source === 'saved child'
      ? ['parent-session', 'child-session', 'plugin-session'] : ['parent-session', 'plugin-session']);
    expect(opened.destinations.unresolvedWorkflowRefs).toEqual([]);
  });
  it('creates, rejoins, updates and edits while plugin destinations are offline', async () => {
    const pluginRef = 'plugin:com.acme.workflows/review';
    const nested = WorkflowDefinitionV1Schema.parse({ ...definition,
      blocks: [{ kind: 'workflow', id: 'nested', workflowRef: pluginRef, input: {} }] });
    let stored: Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>> = null;
    let writes = 0;
    let catalogReads = 0;
    let abortDiscovery = false;
    const controller = new AbortController();
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => stored, list: async () => ({ items: [] }), delete: async () => ({ ok: true }),
      create: async input => { stored = { ...input, revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'owner', access: 'owner' }; },
      update: async input => {
        writes += 1;
        const revision = { headerVersion: input.expectedRevision.headerVersion + 1, bodyVersion: input.expectedRevision.bodyVersion + 1 };
        stored = { ...input, revision, ownerAccountId: 'owner', access: 'owner' };
        return { ok: true, revision };
      },
    };
    const owner = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => '',
      readPluginWorkflows: async () => {
        catalogReads += 1;
        if (abortDiscovery) { controller.abort(); controller.signal.throwIfAborted(); }
        throw new Error('remote_plugin_catalog_offline');
      } });
    const input = { definitionId, metadata: { title: 'Nested' }, definition: nested };
    const created = WorkflowDefinitionGetResultV1Schema.parse(await owner.create(input, undefined, { surface: 'ui' }));
    expect(created.destinations.unresolvedWorkflowRefs).toEqual([pluginRef]);
    expect(await owner.create(input, undefined, { surface: 'ui' })).toEqual(created);
    const updated = WorkflowDefinitionGetResultV1Schema.parse(await owner.update({ ...input,
      metadata: { title: 'Renamed' }, expectedRevision: created.revision }, undefined, { surface: 'ui' }));
    expect(updated.destinations.unresolvedWorkflowRefs).toEqual([pluginRef]);
    expect(writes).toBe(1);
    const edited = await owner.edit({ definitionId, expectedRevision: updated.revision,
      ops: [{ kind: 'rename', name: 'Edited' }] }, undefined, { surface: 'ui' });
    expect(edited.metadata.title).toBe('Edited');
    expect(writes).toBe(2);
    await owner.edit({ definitionId, expectedRevision: edited.revision,
      ops: [{ kind: 'rename', name: 'Edited' }] }, undefined, { surface: 'ui' });
    expect(writes).toBe(2);
    expect(catalogReads).toBe(0);
    expect(WorkflowDefinitionGetResultV1Schema.parse(await owner.get({ definitionId })).metadata.title).toBe('Edited');
    expect(catalogReads).toBe(1);
    abortDiscovery = true;
    await expect(owner.get({ definitionId, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
  });
  it.each(['edit', 'admin'] as const)('refuses deletion by a %s grantee before removing personal triggers', async (access) => {
    const writes: string[] = [];
    const artifactStore: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ artifactId: definitionId, access, ownerAccountId: 'owner',
        revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
      list: async () => ({ items: [] }), create: async () => undefined,
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => { writes.push('artifact'); return { ok: false, errorCode: 'artifact_access_forbidden', error: 'forbidden' }; },
    };
    const actions = createWorkflowDefinitionActions({ artifactStore, encodeListCursor: () => 'cursor',
      assertDefinitionWriteAllowed: () => {}, removeWorkflowTriggers: async () => { writes.push('triggers'); return undefined; } });
    await expect(actions.delete({ definitionId })).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
    expect(writes).toEqual([]);
  });
  it.each([true, false])('lets the Home decide who deletes a Team’s Workflow (allowed: %s)', async canDelete => {
    const writes: string[] = [];
    const row = { artifactId: definitionId, access: 'admin' as const, owner: { kind: 'team' as const, teamId: 'team' }, canManageGrants: canDelete, canDelete,
      revision: { headerVersion: 1, bodyVersion: 1 }, publicAudience: 'none' as const, encryptionMode: 'plain' as const, dataKey: null,
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) };
    const artifactStore: WorkflowDefinitionArtifactOperations = { read: async () => { throw new Error('A Team Workflow has no public copy to read'); },
      readPublicLinkResource: async () => row, list: async () => ({ items: [] }), create: async () => undefined,
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async id => { writes.push(id); return { ok: true }; } };
    const actions = createWorkflowDefinitionActions({ artifactStore, encodeListCursor: () => 'cursor',
      assertDefinitionWriteAllowed: () => {}, removeWorkflowTriggers: async () => { writes.push('triggers'); return undefined; } });
    const deleted = actions.delete({ definitionId });
    if (canDelete) await expect(deleted).resolves.toEqual({ deleted: true, definitionId });
    else await expect(deleted).rejects.toMatchObject({ code: 'artifact_access_forbidden' });
    expect(writes).toEqual(canDelete ? ['triggers', definitionId] : []);
  });
  it('displays the Team version saver on a Workflow without granting execution authorship', async () => {
    const revision = { headerVersion: 1, bodyVersion: 2 };
    const versionSaver = { kind: 'person' as const, accountId: 'team-member' };
    const artifactStore: WorkflowDefinitionArtifactOperations = {
      readListScope: () => ({ accountId: 'team-member', homeId: 'home' }),
      read: async () => ({ artifactId: definitionId, access: 'edit', owner: { kind: 'team', teamId: 'team' }, revision,
        header: { kind: 'workflow-definition.v1', definitionId, revision, metadata: { title: 'Review' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
        provenance: { savedBy: versionSaver } }),
      list: async () => ({ items: [] }), create: async () => {},
      update: async () => { throw new Error('unexpected_update'); },
      delete: async () => { throw new Error('unexpected_delete'); },
    };
    const actions = createWorkflowDefinitionActions({ artifactStore, encodeListCursor: () => 'cursor' });
    await expect(actions.get({ definitionId }, { displayTeamSaver: true })).resolves.toMatchObject({ savedBy: versionSaver });
    expect(await actions.read({ definitionId, requireAccountAuthorship: true })).not.toHaveProperty('savedBy');
  });
  it.each(['stale_revision', 'wrong_identity', 'other_kind'] as const)('allows only Workflow owner deletion of a damaged header (%s)', async damage => {
    const writes: string[] = [];
    const revision = { headerVersion: 2, bodyVersion: 2 };
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ artifactId: definitionId, access: 'owner', ownerAccountId: 'owner', revision,
        header: { kind: damage === 'other_kind' ? 'doc.v1' : 'workflow-definition.v1',
          definitionId: damage === 'wrong_identity' ? '22222222-2222-4222-8222-222222222222' : definitionId,
          revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Damaged' } }, body: null }),
      list: async () => ({ items: [] }), create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }),
      delete: async () => { writes.push('artifact'); return { ok: true }; },
    };
    const owner = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => '',
      removeWorkflowTriggers: async () => { writes.push('triggers'); return undefined; } });
    if (damage === 'other_kind') {
      await expect(owner.delete({ definitionId })).rejects.toMatchObject({ code: 'content_unavailable' });
      expect(writes).toEqual([]);
    } else {
      expect(await owner.delete({ definitionId })).toEqual({ deleted: true, definitionId });
      expect(writes).toEqual(['triggers', 'artifact']);
    }
  });
  it('lists distinct authored Agents from the saved preview without opening a Workflow body', async () => {
    const unused = (): never => { throw new Error('unexpected_artifact_operation'); };
    let stored: Parameters<WorkflowDefinitionArtifactOperations['create']>[0] | undefined;
    let listing = false;
    const claude = definition.defaults.agentTarget;
    if (claude?.kind !== 'agent') throw new Error('fixture_agent_missing');
    const codex = { kind: 'agent' as const, identity: { pluginId: 'happier.agent.codex', localId: 'codex' } };
    const step = definition.blocks[0]!;
    const authored = WorkflowDefinitionV1Schema.parse({ ...definition, blocks: [
      step,
      { ...step, id: 'revise', execution: { agentTarget: codex } },
      { ...step, id: 'verify', execution: { agentTarget: codex } },
    ] });
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      create: async input => { stored = input; }, update: unused, delete: unused,
      read: async () => {
        if (listing) return unused();
        return stored ? { ...stored, revision: { headerVersion: 1, bodyVersion: 1 }, updatedAt: 1,
          ownerAccountId: 'account', access: 'owner' } : null;
      },
      list: async ({ includeBody }) => {
        expect(includeBody).toBe(false);
        if (!stored) throw new Error('test_artifact_not_written');
        return { items: [{ artifactId: stored.artifactId, headerVersion: 1, bodyVersion: 1, header: stored.header,
          updatedAt: 1, ownerAccountId: 'account', access: 'owner' }] };
      },
    }, encodeListCursor: row => row.artifactId, readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
    await owner.create({ definitionId, metadata: { title: 'Release' }, definition: authored }, undefined, { surface: 'ui' });
    listing = true;
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({})).definitions[0]).toMatchObject({
      previewAgents: [claude.identity, codex.identity],
    });
  });
  it('stamps create and update from the host caller, preserving the actor on a same-id rejoin', async () => {
    let artifact: Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>> = null;
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => artifact,
      // Home answers a repeated id with the row it already holds and writes nothing.
      create: async ({ savedBy, ...input }) => ({ created: artifact === null, acknowledged: artifact ??= { artifactId: input.artifactId, header: input.header, body: input.body,
        ...(savedBy ? { provenance: { savedBy }, readerAccountMode: 'plain', bodyWrittenBy: savedBy.accountId } : {}),
        ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } } }),
      update: async ({ savedBy, ...input }) => {
        const revision = { headerVersion: input.expectedRevision.headerVersion + 1, bodyVersion: input.expectedRevision.bodyVersion + 1 };
        artifact = { ...input, ...(savedBy ? { provenance: { savedBy }, readerAccountMode: 'plain', bodyWrittenBy: savedBy.accountId } : {}),
          ownerAccountId: 'owner', access: 'owner', revision };
        return { ok: true, revision };
      },
      list: async () => ({ items: [] }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor',
      resolveMaterializer: async () => ({ effects: { resolveTargetAvailability: async () => true } }) });
    const captureProvenance = { discussion: { serverId: 'home', discussionId: 'source-discussion' }, messages: [{
      source: { kind: 'discussion' as const, discussion: { serverId: 'home', discussionId: 'source-discussion' }, messageId: 'question' },
      authorAccountId: 'source-author',
    }] };
    const input = { definitionId, definition, metadata: { title: 'Review', captureProvenance } };
    const person = { surface: 'ui' as const, authority: 'present_user' as const,
      actionCaller: { kind: 'host' as const }, runtimeAccountId: 'account-person' };
    const created = await actions.create(input, undefined, person);
    expect(created).toMatchObject({ savedBy: { kind: 'person', accountId: 'account-person' } });
    expect((await store.read(definitionId))?.provenance).toEqual({ savedBy: { kind: 'person', accountId: 'account-person' } });
    expect((await store.read(definitionId))?.header).toMatchObject({ previewSteps: ['Review'] });
    expect((await store.read(definitionId))?.header).not.toHaveProperty('savedBy');
    const replay = await actions.create(input, undefined, { ...workflowDefinitionAgentCaller(definition), runtimeAccountId: 'account-agent' });
    expect(replay).toMatchObject({ savedBy: { kind: 'person', accountId: 'account-person' } });
    const spec = getActionSpec(WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1);
    expect([created, replay].map(result => projectSessionAllowedOutcome(spec, {
      ok: true, allowedInSession: true, result: spec.outputSchema!.parse(result),
    }, input))).toEqual(['done', undefined]);
    // Another Workflow under the used id was not saved, so the answer may not claim it was.
    await expect(actions.create({ ...input, metadata: { title: 'Another Workflow' } }, undefined, person))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
    expect((await store.read(definitionId))?.header).toMatchObject({ metadata: { title: 'Review' } });
    const revised = { ...definition, blocks: [{ kind: 'step' as const, id: 'review',
      document: { text: 'Revised review', references: [], attachments: [] }, input: [], result: { kind: 'text' as const } }] };
    await expect(actions.update({ ...input, definition: revised, expectedRevision: created.revision }, undefined,
      { ...workflowDefinitionAgentCaller(definition), runtimeAccountId: 'account-agent' }))
      .resolves.toMatchObject({ savedBy: { kind: 'agent', accountId: 'account-agent', sessionId: 'session-agent' } });
    expect((await store.read(definitionId))?.provenance).toEqual({ savedBy: { kind: 'agent', accountId: 'account-agent', sessionId: 'session-agent' } });
    expect((await store.read(definitionId))?.header).toMatchObject({ previewSteps: ['Revised review'] });
    expect((await store.read(definitionId))?.header).not.toHaveProperty('savedBy');
    await expect(actions.update({ ...input, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, undefined,
      { ...workflowDefinitionAgentCaller(definition), defaultSessionId: undefined, runtimeAccountId: 'account-agent' }))
      .resolves.toMatchObject({ savedBy: { kind: 'agent', accountId: 'account-agent' } });
    await actions.edit({ definitionId, expectedRevision: { headerVersion: 3, bodyVersion: 3 },
      ops: [{ kind: 'rename', name: 'Reviewed' }] }, undefined,
    person);
    await expect(actions.get({ definitionId }))
      .resolves.toMatchObject({ metadata: { title: 'Reviewed', captureProvenance }, savedBy: { kind: 'person', accountId: 'account-person' } });
    expect((await actions.get({ definitionId })).definition).not.toHaveProperty('captureProvenance');
    expect((await store.read(definitionId))?.header).toMatchObject({ previewSteps: ['Review'] });
    expect((await store.read(definitionId))?.header).not.toHaveProperty('savedBy');
  });

  it.each([
    { access: 'owner' as const, provenance: { savedBy: { kind: 'agent' as const, accountId: 'private-editor', sessionId: 'private-session' } } },
    { access: 'view' as const, provenance: { savedBy: { kind: 'agent' as const, accountId: 'private-editor', sessionId: 'private-session' } } },
    { access: 'owner' as const, provenance: undefined },
  ] satisfies ReadonlyArray<{ access: 'owner' | 'view'; provenance: ArtifactRevisionProvenanceV1 | undefined }>)
  ('uses only opened private provenance for $access get and list attribution', async ({ access, provenance }) => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const header = { kind: 'workflow-definition.v1', definitionId, revision, metadata: { title: 'Shared' }, previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) };
    const row = { artifactId: definitionId, header, ownerAccountId: 'owner', access,
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }), bodyVersion: 1,
      headerVersion: 1, updatedAt: 1, ...(provenance ? { provenance } : {}) };
    const store: WorkflowDefinitionArtifactOperations = {
      readListScope: () => ({ accountId: 'owner', homeId: 'home' }),
      read: async () => ({ ...row, revision }), list: async () => ({ items: [row] }),
      create: async () => {}, update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor',
      assertDefinitionWriteAllowed: () => {}, readWorkflowTriggerSummaries: async () => new Map() });
    const opened = WorkflowDefinitionGetResultV1Schema.parse(await actions.get({ definitionId }));
    const listed = WorkflowDefinitionListResultV1Schema.parse(await actions.list({})).definitions[0]!;
    for (const result of [opened, listed]) {
      if (provenance) expect(result.savedBy).toEqual(provenance.savedBy);
      else expect(result).not.toHaveProperty('savedBy');
    }
  });

  it.each([
    ['a plain Workflow only they wrote', { readerAccountMode: 'plain', bodyWrittenBy: 'owner' }, true],
    ['an encrypted one that opens with their own key', { readerAccountMode: 'e2ee', authoredBy: 'account', bodyWrittenBy: 'owner' }, true],
    ['one an editor may have changed', { readerAccountMode: 'plain' }, false],
    ['an encrypted one an editor may have changed', { readerAccountMode: 'e2ee', authoredBy: 'account' }, false],
    ['an encrypted one under a key somebody else sealed', { readerAccountMode: 'e2ee', bodyWrittenBy: 'owner' }, false],
    ['an unencrypted one an encrypted Account has only the Home\'s word for', { encryptionMode: 'plain', readerAccountMode: 'e2ee', bodyWrittenBy: 'owner' }, false],
    ['one read while the Account\'s mode is unknown', { encryptionMode: 'plain', readerAccountMode: 'unknown', bodyWrittenBy: 'owner' }, false],
    ['one that comes without the Account\'s mode', { encryptionMode: 'plain', bodyWrittenBy: 'owner' }, false],
    ['one the Home saw another Account write', { readerAccountMode: 'plain', bodyWrittenBy: 'editor' }, false],
  ] as const)('takes a note that names the reader for their own save: %s', async (_name, facts, named) => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const savedBy = { kind: 'person' as const, accountId: 'owner' };
    const store: WorkflowDefinitionArtifactOperations = {
      readListScope: () => ({ accountId: 'owner', homeId: 'home' }),
      read: async artifactId => ({ artifactId, header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision,
        metadata: { title: 'Shared' }, previewSteps: ['Review'] }, body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
      ownerAccountId: 'owner', access: 'owner', revision, provenance: { savedBy }, ...facts }),
      list: async () => ({ items: [] }), create: async () => {}, delete: async () => ({ ok: true }),
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }),
    };
    const opened = await createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor' }).read({ definitionId });
    expect(opened.savedBy).toEqual(named ? savedBy : undefined);
  });

  it('discards unknown stored header fields when restoring a Workflow revision', () => {
    expect(retargetWorkflowDefinitionArtifactHeaderV1({ artifactId: definitionId,
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: '  Preserve stored title  ' }, previewSteps: ['Review'],
        savedBy: { kind: 'agent', accountId: 'historical-public-editor', sessionId: 'historical-public-session' } },
      expectedRevision: { headerVersion: 1, bodyVersion: 1 }, nextRevision: { headerVersion: 2, bodyVersion: 2 } }))
      .toEqual({ kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 2, bodyVersion: 2 },
        metadata: { title: 'Preserve stored title' }, previewSteps: ['Review'] });
  });

  it('keeps extension metadata without trusting legacy authorship on a generic Workflow Artifact write', () => {
    const clientMetadata = { newerEditor: true };
    const header = { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 2, bodyVersion: 3 },
      metadata: { title: '  Preserve stored title  ' }, clientMetadata,
      savedBy: { kind: 'person', accountId: 'untrusted-header-actor' } };
    const rebuilt = prepareArtifactHeaderForBodyV1(header, JSON.stringify({ kind: 'workflow-definition.v1', definition }));
    expect(rebuilt).toMatchObject({ metadata: { title: 'Preserve stored title' }, clientMetadata });
    expect(rebuilt).not.toHaveProperty('savedBy');
  });

  it.each([
    { name: 'missing required metadata', patch: { metadata: undefined }, metadata: null },
    { name: 'malformed display metadata', patch: { metadata: { title: 7 } }, metadata: null },
    { name: 'malformed revision', patch: { revision: { headerVersion: 'two', bodyVersion: 2 } }, metadata: { title: 'Shared' } },
    { name: 'unknown stored display fields beside an invalid revision', patch: { revision: { headerVersion: 'two', bodyVersion: 2 }, metadata: { title: 'Shared', extra: true } }, metadata: { title: 'Shared' } },
  ])('isolates an unsupported header ($name) as unavailable in get and list without losing a valid neighbor', async ({ patch, metadata }) => {
    const revision = { headerVersion: 2, bodyVersion: 2 };
    const header = { kind: 'workflow-definition.v1', definitionId, revision, metadata: { title: 'Shared' },
      previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) };
    const row = { artifactId: definitionId, header: { ...header, ...patch },
      ownerAccountId: 'owner', access: 'view' as const, body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
      headerVersion: 2, bodyVersion: 2, updatedAt: 1 };
    const neighborId = '22222222-2222-4222-8222-222222222222';
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ ...row, revision }),
      list: async () => ({ items: [row, { ...row, artifactId: neighborId, header: { ...header, definitionId: neighborId } }] }),
      create: async () => {}, update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: () => {}, readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
    const failure = await actions.get({ definitionId }).catch(normalizeWorkflowActionThrownError);
    const result = WorkflowDefinitionListResultV1Schema.parse(await actions.list({}));
    expect(result.definitions).toMatchObject([
      { definitionId, metadata, revision, contentStatus: 'unavailable', contentUnavailableReason: 'invalid_header', stepCount: null },
      { definitionId: neighborId, contentStatus: 'available', stepCount: 1 },
    ]);
    expect(result.definitions[0]).not.toHaveProperty('savedBy');
    expect(failure).toMatchObject({ ok: false, errorCode: 'content_unavailable', details: { reason: 'invalid_header' } });
  });

  it('keeps unknown stored fields while saving a result field order change', async () => {
    const first = { type: 'string' as const };
    const second = { type: 'number' as const };
    const schema = { type: 'object' as const, allOf: [{ type: 'object' as const, properties: { first, second } }] };
    const orderedStep = { ...definition.blocks[0], result: { kind: 'json' as const,
      schema } };
    const authored = WorkflowDefinitionV1Schema.parse({ ...definition,
      roles: [{ roleId: 'reviewer', name: 'Reviewer', instructions: [{ kind: 'inline', id: 'inline', scope: 'session', text: 'Review carefully' }], runsAs: { kind: 'session' } }],
      inputs: [{ name: 'repository', valueType: 'string', required: false,
        inputType: { pluginId: 'com.acme.inputs', localId: 'repository' } }],
      blocks: [orderedStep],
    });
    let revision = { headerVersion: 2, bodyVersion: 2 };
    let header: Readonly<Record<string, unknown>> = { kind: 'workflow-definition.v1', definitionId,
      revision: { ...revision, extra: true }, metadata: { title: 'Shared', extra: true },
      savedBy: { kind: 'person', accountId: 'untrusted-header-actor' }, clientMetadata: true };
    let body = JSON.stringify({ kind: 'workflow-definition.v1', extra: true, definition: {
      ...authored, extra: true, defaults: { ...authored.defaults, extra: true,
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude', extra: true } } },
      roles: authored.roles?.map(role => ({ ...role, extra: true })),
      inputs: authored.inputs?.map(input => ({ ...input, inputType: { ...input.inputType, extra: true } })),
      blocks: [{ ...orderedStep, extra: true, document: { text: 'Review', references: [], attachments: [], extra: true } }],
    } });
    const row = () => ({ artifactId: definitionId, header, body, headerVersion: revision.headerVersion,
      bodyVersion: revision.bodyVersion, updatedAt: 1, ownerAccountId: 'owner', access: 'owner' as const });
    let writes = 0;
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ ...row(), revision }), list: async () => ({ items: [row()] }),
      create: async () => {}, delete: async () => ({ ok: true }),
      update: async input => {
        writes += 1;
        header = input.header; body = input.body;
        revision = { headerVersion: revision.headerVersion + 1, bodyVersion: revision.bodyVersion + 1 };
        return { ok: true, revision };
      },
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: () => {}, readWorkflowTriggerSummaries: readEmptyTriggerSummaries });
    const opened = WorkflowDefinitionGetResultV1Schema.parse(await actions.get({ definitionId }));
    expect(opened.definition).toEqual(authored);
    expect(opened.metadata).toEqual({ title: 'Shared' });
    expect(opened).not.toHaveProperty('savedBy');
    const listed = WorkflowDefinitionListResultV1Schema.parse(await actions.list({})).definitions[0]!;
    expect(listed).toMatchObject({ definitionId, contentStatus: 'available', stepCount: 1 });
    expect(listed).not.toHaveProperty('savedBy');
    expect(listed).not.toHaveProperty('clientMetadata');
    await actions.update({ definitionId, expectedRevision: revision, metadata: opened.metadata, definition: opened.definition }, undefined, { surface: 'ui' });
    expect(writes).toBe(0);
    expect(revision).toEqual({ headerVersion: 2, bodyVersion: 2 });
    const reordered = { ...opened.definition, blocks: [{ ...orderedStep, result: { ...orderedStep.result,
      schema: { ...schema, allOf: [{ ...schema.allOf[0]!, properties: { second, first } }] } } }] };
    await actions.update({ definitionId, expectedRevision: revision, metadata: opened.metadata, definition: reordered }, undefined, { surface: 'ui' });
    expect(writes).toBe(1);
    const reopened = await actions.get({ definitionId });
    const savedStep = reopened.definition.blocks[0];
    if (savedStep?.kind !== 'step' || savedStep.result?.kind !== 'json') throw new Error('Expected the saved step JSON result');
    expect(Object.keys(savedStep.result.schema.allOf?.[0]?.properties ?? {})).toEqual(['second', 'first']);
    expect(JSON.parse(body)).toMatchObject({ extra: true, definition: { extra: true,
      inputs: [{ inputType: { extra: true } }], blocks: [{ extra: true, document: { extra: true } }] } });
  });

  it('lists grant-reachable workflows with their owner/access and filters other opened kinds', async () => {
    const row = { artifactId: definitionId, headerVersion: 1, updatedAt: 1, ownerAccountId: 'other-owner', access: 'edit' as const,
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }), bodyVersion: 1,
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Shared' }, previewSteps: workflowDefinitionPreviewStepsV1(definition.blocks) } };
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => { throw new Error('list_must_not_read_per_row'); }, list: async () => ({ items: [row, { ...row, artifactId: 'role', header: { kind: 'role.v1' } }] }),
      create: async () => undefined, update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }), delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {},
      readWorkflowTriggerSummaries: async () => new Map() });
    const listed = await actions.list({});
    expect(listed).toMatchObject({ definitions: [{ ...row.header, ownerAccountId: 'other-owner', access: 'edit', contentStatus: 'available', stepCount: 1, triggers: [], nextRunAt: null }] });
    // A library row is a summary; its destinations are read when the definition is opened.
    expect(listed.definitions[0]).not.toHaveProperty('destinations');
  });
  it.each(['existing', 'conflict', 'response_loss'] as const)('rejoins same semantic content after %s', async (scenario) => {
    let saved = scenario === 'existing';
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => saved ? { artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 },
          metadata: { title: 'Review', description: 'Same document' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) } : null,
      create: async () => { saved = true; throw Object.assign(new Error(scenario), { code: scenario === 'conflict' ? 'conflict' : 'network_error' }); },
      list: async () => ({ items: [] }),
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    await expect(actions.create({ definitionId, definition, metadata: { description: 'Same document', title: 'Review' } }, undefined, { surface: 'ui' }))
      .resolves.toMatchObject({ definitionId, metadata: { title: 'Review', description: 'Same document' } });
  });

  it.each(['conflict', 'response_loss'] as const)('refuses different same-id content after %s', async (scenario) => {
    let saved = false;
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => saved ? { artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Other' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) } : null,
      create: async () => { saved = true; throw Object.assign(new Error(scenario), { code: scenario === 'conflict' ? 'conflict' : 'network_error' }); },
      list: async () => ({ items: [] }),
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    await expect(actions.create({ definitionId, definition, metadata: { title: 'Review' } }, undefined, { surface: 'ui' }))
      .rejects.toMatchObject({ code: 'currentness_conflict' });
  });

  it('creates a Workflow for the named Team and never settles for a personal one', async () => {
    const owner = { kind: 'team' as const, teamId: 'release' };
    const input = { definitionId, owner, definition, metadata: { title: 'Review' } };
    const created: unknown[] = [];
    const lost = Object.assign(new Error('artifact_owner_mismatch'), { code: 'artifact_owner_mismatch' });
    let stored: 'accepts' | 'ignores_owner' = 'accepts';
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
      create: async ({ savedBy: _savedBy, ...row }) => {
        created.push(row.owner);
        if (stored === 'ignores_owner') throw lost;
        return { acknowledged: { ...row, access: 'admin', revision: { headerVersion: 1, bodyVersion: 1 } } };
      },
      list: async () => ({ items: [] }),
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    await expect(actions.create(input, undefined, { surface: 'ui' })).resolves.toMatchObject({ definitionId, access: 'admin' });
    stored = 'ignores_owner';
    await expect(actions.create(input, undefined, { surface: 'ui' })).rejects.toBe(lost);
    expect(created).toEqual([owner, owner]);
  });

  it('reports an uncertain write when the create reply and the same-id Artifact are missing', async () => {
    const failure = Object.assign(new Error('Artifact create acknowledgement is unavailable'), { code: 'outcome_unknown' });
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => null,
      create: async () => { throw failure; },
      list: async () => ({ items: [] }),
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    await expect(actions.create({ definitionId, definition, metadata: { title: 'Review' } }, undefined, { surface: 'ui' }))
      .rejects.toMatchObject({ code: 'workflow_outcome_unresolved', effectAttempted: true, cause: failure });
  });

  it.each(['semantically invalid definition', 'blob reference'])('rejects a stored %s before returning private Workflow content', async (kind) => {
    const invalidDefinition = { ...definition, finalOutput: { kind: 'result', producer: { blockId: 'missing', scope: { kind: 'current' } }, path: [] } };
    const body = kind === 'blob reference' ? ArtifactBlobReferenceV1Schema.parse({
      blobId: '22222222-2222-4222-8222-222222222222', mime: 'application/json',
      sizeBytes: 0, sha256: '0'.repeat(64),
    }) : JSON.stringify({ kind: 'workflow-definition.v1', definition: invalidDefinition });
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => ({ artifactId: definitionId, ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' } },
        body }),
      create: async () => undefined,
      list: async () => ({ items: [] }),
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    await expect(actions.get({ definitionId })).rejects.toMatchObject({ code: kind === 'blob reference' ? 'content_unavailable' : 'history_not_readable' });
  });

  it('NDP-07f: returns created definition receipt directly without a post-create self-re-read', async () => {
    let artifact: Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>> = null;
    let reads = 0;
    const store: WorkflowDefinitionArtifactOperations = {
      read: async () => { reads += 1; return artifact; },
      create: async ({ savedBy, ...input }) => {
        artifact = {
          ...input, ...(savedBy ? { provenance: { savedBy } } : {}),
          ownerAccountId: 'owner', access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 },
        };
        return { acknowledged: artifact };
      },
      update: async () => ({ ok: false, errorCode: 'not_found', error: 'not_found' }),
      list: async () => ({ items: [] }),
      delete: async () => ({ ok: true }),
    };
    const actions = createWorkflowDefinitionActions({ artifactStore: store, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    const created = await actions.create({ definitionId, definition, metadata: { title: 'Fast create' } }, undefined, { surface: 'ui' });
    expect(created).toMatchObject({ definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Fast create' } });
    // A successful create needs neither an existence probe nor a self-read.
    expect(reads).toBe(0);
  });
});
