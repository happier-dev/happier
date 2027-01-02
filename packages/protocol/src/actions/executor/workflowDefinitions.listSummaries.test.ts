import { REPOSITORY_REVIEW_WORKFLOW_V1 } from '../../workflows/builtins/repositoryReview.js';
import { describe, expect, it } from 'vitest';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';
import { createWorkflowDefinitionActions, type WorkflowDefinitionArtifactOperations } from './workflowDefinitions.js';
import { WorkflowDefinitionListRequestV1Schema, WorkflowDefinitionListResultV1Schema } from '../../workflows/actionsV1.js';
import { listArtifactHeadersV1 } from '../../artifacts/artifactListSelectionV1.js';
import { createWorkflowTriggerActions } from './workflowTriggerActions.js';
import { AutomationDefinitionListRequestSchema, type AutomationDefinitionListItem } from '../../automations/automationApiV3.js';
import { AutomationTriggerDetailSchema } from '../../automations/automationTriggerProjectionV1.js';

import { captureWorkflowReviewV1 } from '../../workflows/workflowReviewCaptureV1.js';
import { ReviewTryItReportV1Schema } from '../../reviews/reviewTryItV1.js';

describe('workflow definition library summary read', () => {
  it('saves static repository Review scopes in headers and lists them without opening definitions', async () => {
    // Artifact persistence is the boundary; normalization, save and list projections remain real.
    const rows = new Map<string, NonNullable<Awaited<ReturnType<WorkflowDefinitionArtifactOperations['read']>>>>();
    let reads = 0;
    const unused = (): never => { throw new Error('unexpected_operation'); };
    const reader = () => createWorkflowDefinitionActions({ artifactStore: {
      read: async id => { reads++; return rows.get(id) ?? null; },
      list: async options => {
        expect(options.includeBody).toBe(false);
        return { items: [...rows.values()].map(({ body: _body, ...row }) => ({ ...row,
          headerVersion: row.revision.headerVersion, bodyVersion: row.revision.bodyVersion, updatedAt: 1 })) };
      },
      create: async input => { rows.set(input.artifactId, { artifactId: input.artifactId,
        header: JSON.parse(JSON.stringify(input.header)), body: input.body,
        revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'owner', access: 'owner' }); },
      update: async input => {
        const revision = { headerVersion: input.expectedRevision.headerVersion + 1, bodyVersion: input.expectedRevision.bodyVersion + 1 };
        rows.set(input.artifactId, { ...rows.get(input.artifactId)!, header: JSON.parse(JSON.stringify(input.header)), body: input.body, revision });
        return { ok: true, revision };
      }, delete: unused,
    }, encodeListCursor: row => row.artifactId, readWorkflowTriggerSummaries: async () => new Map() });
    const owner = reader();
    const scenario = { scenarioId: 'ledger', targetId: 'desktop', attempt: 1 };
    const captured = captureWorkflowReviewV1({ kind: 'review', reviewId: 'review', reviewerId: 'tester', roundOrdinal: 1,
      scenarios: [scenario] }, ReviewTryItReportV1Schema.parse({
      v: 1, targets: [{ targetId: 'desktop', kind: 'browser' }], scenarios: [{ scenarioId: 'ledger', title: 'Ledger' }],
      recordings: [], notCovered: [],
      steps: [{ ...scenario, stepId: 'check', occurrence: 1, title: 'Check ledger', verdict: 'passed', verification: 'checked',
        moments: [], actions: [{ actionId: 'browser.automation.check', requestId: 'recorded-check', status: 'succeeded',
          input: { v: 1, automationRequestId: 'recorded-check', browserSessionId: 'recorded-session', viewId: 'recorded-view',
            navigationGeneration: 1, requestedBy: 'system', requesterRef: { kind: 'workflow', id: 'review' },
            actionKind: 'check', payload: { locator: 'text=Ready', expect: { kind: 'visible' } } } }] }],
    })).drafts[0]!.definition!;
    const capturedId = '11111111-1111-4111-8111-000000000005';
    await owner.create({ definitionId: capturedId, metadata: { title: 'Ledger' }, definition: captured }, undefined, { surface: 'ui' });
    const rowAfter = async () => WorkflowDefinitionListResultV1Schema.parse(await reader().list({})).definitions
      .find(row => row.definitionId === capturedId);
    expect(await rowAfter()).toMatchObject({ metadata: { title: 'Ledger' },
      savedFrom: { reviewId: 'review', expectationId: expect.stringMatching(/^[a-f0-9]{64}$/) } });
    const { savedFrom: _origin, ...editedCapture } = captured as typeof captured & { savedFrom?: unknown };
    await owner.update({ definitionId: capturedId, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'Edited ledger' }, definition: editedCapture }, undefined, { surface: 'ui' });
    expect(await rowAfter()).toMatchObject({ metadata: { title: 'Edited ledger' },
      savedFrom: Reflect.get(captured, 'savedFrom') });
    expect((await reader().get({ definitionId: capturedId })).definition).toMatchObject({
      savedFrom: Reflect.get(captured, 'savedFrom'),
    });
    rows.delete(capturedId);
    const review = (scope: unknown) => WorkflowDefinitionV1Schema.parse({ version: 1,
      inputs: [{ name: 'scope', valueType: 'string', required: true },
        { name: 'reviewers', valueType: 'json', required: true }, { name: 'instructions', valueType: 'string', required: true }], blocks: [
        { kind: 'action', id: 'review', actionId: 'review.start', input: { scope,
          reviewers: { kind: 'input', name: 'reviewers' }, instructions: { kind: 'input', name: 'instructions' } } },
      ] });
    const changes = review({ kind: 'literal', value: 'changes' });
    const ids = [1, 2, 3, 4].map(index => `11111111-1111-4111-8111-${String(index).padStart(12, '0')}`);
    const definitions = [WorkflowDefinitionV1Schema.parse({ ...REPOSITORY_REVIEW_WORKFLOW_V1, purpose: 'suite' }),
      WorkflowDefinitionV1Schema.parse({ ...changes, purpose: 'test' }),
      WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [
        { kind: 'wait', id: 'plain', document: { text: 'Hunt the repository', references: [], attachments: [] } },
      ] }), review({ kind: 'input', name: 'scope' })];
    for (const [index, definition] of definitions.entries()) {
      await owner.create({ definitionId: ids[index]!, metadata: { title: 'Repository Hunt' }, definition }, undefined, { surface: 'ui' });
    }
    reads = 0;
    const listed = WorkflowDefinitionListResultV1Schema.parse(await owner.list({}));
    expect(listed.definitions.map(row => Reflect.get(row, 'purpose'))).toEqual(['suite', 'test', undefined, undefined]);
    expect(listed.definitions).toMatchObject([
      { definitionId: ids[0], previewReviewScopes: ['repository'] },
      { definitionId: ids[1], previewReviewScopes: ['changes'] },
      { definitionId: ids[2], previewReviewScopes: [] },
      { definitionId: ids[3], previewReviewScopes: [] },
    ]);
    expect(reads).toBe(0);
    const updated = await owner.update({ definitionId: ids[0]!, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
      metadata: { title: 'Still a Hunt title' }, definition: changes }, undefined, { surface: 'ui' });
    await owner.edit({ definitionId: ids[0]!, expectedRevision: updated.revision,
      ops: [{ kind: 'rename', name: 'Renamed' }] }, undefined, { surface: 'ui' });
    reads = 0;
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({})).definitions[0])
      .toMatchObject({ previewReviewScopes: ['changes'], metadata: { title: 'Renamed' } });
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({})).definitions[0]).not.toHaveProperty('purpose');
    expect(reads).toBe(0);
    // Headers from before this optional fact remain readable without a body-read backfill.
    const legacy = rows.get(ids[0]!)!;
    const { previewReviewScopes: _scope, ...header } = legacy.header;
    rows.set(ids[0]!, { ...legacy, header });
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({})).definitions[0])
      .not.toHaveProperty('previewReviewScopes');
    expect(reads).toBe(0);
  });
  it('lists saved workflows from their headers, reading no bodies, and still opens a full definition through get', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Review the change', references: [], attachments: [] } },
      { kind: 'wait', id: 'ship', document: { text: 'Ship it', references: [], attachments: [] } },
    ] });
    const body = JSON.stringify({ kind: 'workflow-definition.v1', definition });
    const ids = Array.from({ length: 5 }, (_, index) => `5555555${index}-5555-4555-8555-555555555555`);
    const rows = ids.map((artifactId, index) => ({ artifactId, headerVersion: 1, bodyVersion: 1, updatedAt: index,
      ownerAccountId: 'owner', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 },
        metadata: { title: artifactId }, previewSteps: ['Review the change', 'Ship it'] } }));
    let bodiesListed = 0;
    let bodyBytes = 0;
    const reads: string[] = [];
    const unused = (): never => { throw new Error('unexpected_operation'); };
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      // The persisted page is the boundary: a body request is counted and its bytes served.
      list: async options => {
        if (options.includeBody) { bodiesListed += rows.length; bodyBytes += rows.length * body.length; }
        return { items: options.includeBody ? rows.map(row => ({ ...row, body })) : rows };
      },
      read: async artifactId => {
        reads.push(artifactId);
        bodyBytes += body.length;
        const row = rows.find(entry => entry.artifactId === artifactId)!;
        return { artifactId, header: row.header, body, ownerAccountId: 'owner', access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 } };
      },
      create: unused, update: unused, delete: unused,
    }, encodeListCursor: row => row.artifactId, readWorkflowTriggerSummaries: async () => new Map() });
    const page = WorkflowDefinitionListResultV1Schema.parse(await owner.list({}));
    expect(page.definitions.map(row => row.contentStatus === 'available' ? row.stepCount : null)).toEqual([2, 2, 2, 2, 2]);
    expect({ bodiesListed, reads: reads.length, bodyBytes }).toEqual({ bodiesListed: 0, reads: 0, bodyBytes: 0 });
    // An agent (or the editor) still reads one full definition through the get Action.
    const opened = await owner.get({ definitionId: ids[0]! });
    expect(opened.definition.blocks).toHaveLength(2);
    expect(reads).toEqual([ids[0]]);
  });
  it('preserves the admitted Team audience on available and unreadable library rows', async () => {
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const unused = (): never => { throw new Error('unexpected_operation'); };
    let bodyVersion = 1;
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async () => ({ items: [{ artifactId: definitionId, headerVersion: 1, bodyVersion, updatedAt: 1,
        ownerAccountId: 'owner', access: 'edit' as const, sharedTeamIds: ['team-a', 'team-b'],
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Release review' },
          previewSteps: ['Review'] },
      }] }), read: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: row => row.artifactId });
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({})).definitions[0])
      .toMatchObject({ contentStatus: 'available', stepCount: 1, sharedTeamIds: ['team-a', 'team-b'] });
    bodyVersion = 2;
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({})).definitions[0])
      .toMatchObject({ contentStatus: 'unavailable', contentUnavailableReason: 'revision_mismatch', sharedTeamIds: ['team-a', 'team-b'] });
  });
  it.each([{ workflow: '11111111-1111-4111-8111-111111111111' }, { cursor: 'saved-page' }, { limit: 1 }])(
    'rejects ambiguous exact saved selection beside %j', otherSelection => {
      expect(WorkflowDefinitionListRequestV1Schema.safeParse({ definitionId: 'retained-saved-definition', ...otherSelection }).success).toBe(false);
    });
  it.each([
    { workflow: '11111111-1111-4111-8111-111111111111' },
    { definitionId: '11111111-1111-4111-8111-111111111111' },
    { definitionId: 'retained-saved-definition' },
  ])('projects exact saved selection %j without reading its inventory or plugin catalog', async selector => {
    const definitionId = selector.workflow ?? selector.definitionId;
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
    ] });
    let reads = 0;
    let present = true;
    const unused = (): never => { throw new Error('unexpected_inventory_or_plugin_read'); };
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      read: async artifactId => {
        expect(artifactId).toBe(definitionId);
        reads++;
        return present ? { artifactId, ownerAccountId: 'account', access: 'owner', updatedAt: 2, sharedTeamIds: ['team-a'],
          revision: { headerVersion: 2, bodyVersion: 2 },
          header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 2, bodyVersion: 2 }, metadata: { title: 'Changed' } },
          body: JSON.stringify({ kind: 'workflow-definition.v1', definition }) } : null;
      }, list: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: unused, readPluginWorkflows: unused });
    const input = WorkflowDefinitionListRequestV1Schema.parse(selector);
    const result = WorkflowDefinitionListResultV1Schema.parse(await owner.list(input));
    expect(result.definitions).toMatchObject([{ definitionId, metadata: { title: 'Changed' }, updatedAt: 2, sharedTeamIds: ['team-a'], contentStatus: 'available', stepCount: 1 }]);
    expect(result.nextCursor).toBeUndefined();
    expect(reads).toBe(1);
    present = false;
    expect((await owner.list(input)).definitions).toEqual([]);
    expect(reads).toBe(2);
  });
  it.each(['refused', 'unbound', 'cancelled'] as const)('keeps summary failure distinct from cancellation (%s)', async failure => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
    ] });
    const definitionId = '11111111-1111-4111-8111-111111111111';
    let requests = 0;
    const unused = (): never => { throw new Error('unexpected_operation'); };
    const triggers = createWorkflowTriggerActions({ automations: {
      list: async input => {
        expect(AutomationDefinitionListRequestSchema.parse(input).workflowDefinitionIds).toEqual([definitionId]);
        requests++;
        throw Object.assign(new Error('query_refused'), { code: failure === 'cancelled' ? 'cancelled' : 'storage_unavailable' });
      }, listDetails: unused, get: unused, create: unused, reconcile: unused, delete: unused,
    }, openContext: unused, sealContext: unused, newId: unused, resolveWorkflow: unused });
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async () => ({ items: [{ artifactId: definitionId, headerVersion: 1, bodyVersion: 1, updatedAt: 1,
        ownerAccountId: 'account', access: 'owner' as const,
        header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' }, previewSteps: ['Review'] },
        body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
      }] }), read: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: row => row.artifactId, assertDefinitionWriteAllowed: unused,
      ...(failure === 'unbound' ? {} : { readWorkflowTriggerSummaries: ids => triggers.readWorkflowSummaries(ids) }) });
    if (failure === 'cancelled') {
      await expect(owner.list({})).rejects.toMatchObject({ code: 'cancelled' });
      expect(requests).toBe(1);
      return;
    }
    const result = WorkflowDefinitionListResultV1Schema.parse(await owner.list({}));
    expect(result.definitions).toMatchObject([{ definitionId, contentStatus: 'available', stepCount: 1,
      triggerSummaryErrorCode: failure === 'unbound' ? 'target_unavailable' : 'storage_unavailable' }]);
    // The failed selected read settles; it never retries through an Account-wide census.
    expect(requests).toBe(failure === 'unbound' ? 0 : 1);
  });
  it('reads trigger summaries only for the demanded definition page amid unrelated Automations', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: {}, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
    ] });
    const ids = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'];
    const artifacts = ['malformed-workflow-id', ...ids].map(artifactId => ({ artifactId, headerVersion: 1, bodyVersion: 1, updatedAt: 1,
      ownerAccountId: 'account', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' }, previewSteps: ['Review'] },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }),
    }));
    const row = (id: string, workflowDefinitionId: string): AutomationDefinitionListItem => ({
      id, workflowDefinitionId, scopeSessionId: null, name: 'Triggers', description: null,
      enabled: true, targetType: null, existingSessionId: null, templateVersion: 1,
      lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], triggers: [],
    });
    const unrelated = Array.from({ length: 2500 }, (_, index) => row(`unrelated-${index}`, 'builtin:unrelated'));
    const schedule = AutomationTriggerDetailSchema.parse({ kind: 'schedule', id: '33333333-3333-4333-8333-333333333333',
      revision: 0, enabled: true, createdAt: 1, updatedAt: 1, nextRunAt: 100, triggerDefinitionEnvelope: null,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 60_000, timezone: null } });
    const selectedRows = ids.map((id, index) => ({ ...row(`selected-${index}`, id),
      triggers: [{ ...schedule, nextRunAt: 100 * (index + 1) }] }));
    const rows = [...unrelated, ...selectedRows,
      { ...selectedRows[0]!, id: 'session-scoped', scopeSessionId: 'session-one', triggers: [{ ...schedule, nextRunAt: 1 }] },
      { ...selectedRows[0]!, id: 'disabled-set', enabled: false, triggers: [{ ...schedule, nextRunAt: 0 }] }];
    let pages = 0, unrelatedRows = 0, unreturnedRows = 0;
    const unused = (): never => { throw new Error('unexpected_operation'); };
    const triggers = createWorkflowTriggerActions({ automations: {
      // The persisted Automation list is the boundary. Keep definition-page
      // demand, trigger aggregation, and their composition real.
      list: async input => {
        const selected = AutomationDefinitionListRequestSchema.parse(input).workflowDefinitionIds;
        const filtered = rows.filter(value => input.workflowDefinitionId !== undefined
          ? value.workflowDefinitionId === input.workflowDefinitionId
          : Array.isArray(selected) ? selected.includes(value.workflowDefinitionId) : true);
        const start = input.cursor ? Number(input.cursor) : 0;
        const page = filtered.slice(start, start + 100);
        pages += 1;
        unrelatedRows += page.filter(value => value.workflowDefinitionId === 'builtin:unrelated').length;
        unreturnedRows += page.filter(value => value.workflowDefinitionId === ids[1]).length;
        return { automations: page, nextCursor: start + page.length < filtered.length ? String(start + page.length) : null };
      }, listDetails: unused, get: unused, create: unused, reconcile: unused, delete: unused,
    }, openContext: unused, sealContext: unused, newId: unused, resolveWorkflow: unused });
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async () => ({ items: artifacts }), read: unused, create: unused, update: unused, delete: unused,
    }, encodeListCursor: value => value.artifactId, assertDefinitionWriteAllowed: unused,
      readWorkflowTriggerSummaries: (...args) => triggers.readWorkflowSummaries(...args) });
    expect(WorkflowDefinitionListResultV1Schema.parse(await owner.list({ limit: 2 })).definitions)
      .toMatchObject([{ definitionId: 'malformed-workflow-id', nextRunAt: null },
        { definitionId: ids[0], nextRunAt: 100 }]);
    expect({ pages, unrelatedRows, unreturnedRows }).toEqual({ pages: 1, unrelatedRows: 0, unreturnedRows: 0 });
  });
  it('reads no bodies when the Account contains unrelated Artifacts', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, inputs: [], defaults: {}, blocks: [
      { kind: 'wait', id: 'review', document: { text: 'Review', references: [], attachments: [] } },
    ] });
    const workflowId = '11111111-1111-4111-8111-111111111111';
    const rows = Array.from({ length: 2001 }, (_, index) => ({
      artifactId: index === 2000 ? workflowId : `unrelated-${index}`,
      header: index === 2000 ? { kind: 'workflow-definition.v1', definitionId: workflowId,
        revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Review' }, previewSteps: ['Review'] } : { kind: 'role.v1' },
      headerVersion: 1, bodyVersion: 1, createdAt: 3000 - index, updatedAt: 3000 - index,
      ownerAccountId: 'account', access: 'owner' as const,
    }));
    let bodiesRead = 0;
    const body = JSON.stringify({ kind: 'workflow-definition.v1', definition });
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      // Persistence/transport is the boundary. Selection, body demand and the
      // Workflow Action are the real producers consumed in UI and daemon.
      list: options => listArtifactHeadersV1({ options,
        readPage: async request => {
          const start = request?.cursor ? Number(request.cursor) : 0;
          const selectedKinds = request?.indexedKinds ?? request?.kinds;
          const selected = selectedKinds ? rows.filter(row => selectedKinds.includes(row.header.kind)) : rows;
          const page = selected.slice(start, start + (request?.limit ?? 500));
          if (request?.includeBody) bodiesRead += page.length;
          return { items: request?.includeBody ? page.map(row => ({ ...row, body })) : page,
            kindCoverage: { status: 'complete' as const, unclassifiedCount: 0 as const },
            ...(start + page.length < selected.length ? { nextCursor: String(start + page.length) } : {}) };
        },
        readBodies: async selected => { bodiesRead += selected.length; return selected.map(row => ({ ...row, body })); },
        encodeCursor: row => String(rows.findIndex(value => value.artifactId === row.artifactId) + 1),
      }),
      read: async () => { throw new Error('No singleton body reads'); }, create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    }, encodeListCursor: row => String(rows.findIndex(value => value.artifactId === row.artifactId) + 1),
      assertDefinitionWriteAllowed: () => {}, readWorkflowTriggerSummaries: async () => new Map() });
    const result = await owner.list({});
    expect(WorkflowDefinitionListResultV1Schema.parse(result).definitions).toMatchObject([
      { definitionId: workflowId, contentStatus: 'available', stepCount: 1 },
    ]);
    expect(bodiesRead).toBe(0);
  });

  it.each(['denied', 'list_failed', 'artifact_account_mode_mismatch'])('keeps %s request-wide', async code => {
    const error = Object.assign(new Error(code), { code });
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async () => { throw error; }, read: async () => null, create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    }, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {} });
    await expect(owner.list({})).rejects.toBe(error);
  });
  it('opens a legacy header\'s body, isolating missing and malformed bodies while retaining identity, paging and scheduler facts', async () => {
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'step', id: 'work', document: { text: 'Work', references: [], attachments: [] }, input: [], result: { kind: 'text' } }],
    });
    const rows = ['good', 'missing', 'malformed', 'last'].map((artifactId, index) => ({
      artifactId, headerVersion: 1, updatedAt: index, ownerAccountId: 'account', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: artifactId } },
      ...(artifactId === 'missing' ? {} : { bodyVersion: 1,
        body: artifactId === 'malformed' ? '{' : JSON.stringify({ kind: 'workflow-definition.v1', definition }) }),
    }));
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async ({ cursor }) => ({ items: cursor ? rows.slice(Number(cursor)) : rows }),
      // Headers written before `previewSteps` carry no step labels; only those rows open their body.
      read: async artifactId => {
        const row = rows.find(item => item.artifactId === artifactId)!;
        return { artifactId, header: row.header, body: 'body' in row ? row.body ?? null : null, ownerAccountId: 'account', access: 'owner' as const,
          revision: { headerVersion: 1, bodyVersion: 1 } };
      }, create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    }, encodeListCursor: row => String(rows.findIndex(item => item.artifactId === row.artifactId) + 1),
    assertDefinitionWriteAllowed: () => {}, readWorkflowTriggerSummaries: async () => new Map() });
    const first = await owner.list({ limit: 3 });
    expect(first.definitions).toMatchObject([
      { definitionId: 'good', contentStatus: 'available', stepCount: 1, nextRunAt: null },
      { definitionId: 'missing', contentStatus: 'unavailable', stepCount: null, nextRunAt: null },
      { definitionId: 'malformed', contentStatus: 'unavailable', stepCount: null },
    ]);
    expect(WorkflowDefinitionListResultV1Schema.parse(first)).toEqual(first);
    const next = await owner.list({ cursor: first.nextCursor });
    expect(next.definitions).toMatchObject([{ definitionId: 'last', contentStatus: 'available', stepCount: 1, nextRunAt: null }]);
  });
  it('counts opened authored leaves, excluding containers and repeat occurrences', async () => {
    const step = { kind: 'step', id: 'first', document: { text: 'Do the work', references: [], attachments: [] }, input: [], result: { kind: 'text' } };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }, blocks: [
      { kind: 'parallel', id: 'lanes', failurePolicy: 'fail_stop', branches: [
        { id: 'left', blocks: [step] }, { id: 'right', blocks: [{ ...step, id: 'second' }] },
      ] },
      { kind: 'loop', id: 'repeat', body: [{ ...step, id: 'third' }], repetition: { kind: 'count', count: { kind: 'literal', value: 12 } } },
    ] });
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const row = { artifactId: definitionId, headerVersion: 1, updatedAt: 1, ownerAccountId: 'account', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Work' } },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition }), bodyVersion: 1 };
    const owner = createWorkflowDefinitionActions({ artifactStore: {
      list: async () => ({ items: [row] }),
      read: async () => ({ artifactId: definitionId, header: row.header, body: row.body, ownerAccountId: 'account', access: 'owner' as const,
        revision: { headerVersion: 1, bodyVersion: 1 } }),
      create: async () => {}, update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }), delete: async () => ({ ok: true }),
    }, encodeListCursor: () => 'cursor', assertDefinitionWriteAllowed: () => {},
    readWorkflowTriggerSummaries: async () => new Map([[definitionId, { triggers: [], nextRunAt: 1_900_000_000_000 }]]) });
    const result = await owner.list({});
    expect(result.definitions[0]).toMatchObject({ stepCount: 3, triggers: [], nextRunAt: 1_900_000_000_000 });
  });

  it('starts the one batched legacy body read without waiting for trigger summaries', async () => {
    const makeDef = (count: number) => WorkflowDefinitionV1Schema.parse({
      version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: Array.from({ length: count }, (_, i) => ({
        kind: 'wait' as const,
        id: `step-${i + 1}`,
        document: { text: `Step ${i + 1}`, references: [], attachments: [] },
      })),
    });
    const legacyIds = [
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000001',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000002',
      'aaaaaaaa-aaaa-4aaa-8aaa-000000000003',
    ];
    const modernId = 'aaaaaaaa-aaaa-4aaa-8aaa-000000000004';
    const bodies = new Map<string, string>([
      [legacyIds[0]!, JSON.stringify({ kind: 'workflow-definition.v1', definition: makeDef(1) })],
      [legacyIds[1]!, JSON.stringify({ kind: 'workflow-definition.v1', definition: makeDef(2) })],
      [legacyIds[2]!, JSON.stringify({ kind: 'workflow-definition.v1', definition: makeDef(3) })],
    ]);
    const rows = [
      ...legacyIds.map((artifactId, index) => ({
        artifactId, headerVersion: 1, bodyVersion: 1, updatedAt: index + 1,
        ownerAccountId: 'account', access: 'owner' as const,
        header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: `Legacy ${index + 1}` } },
      })),
      {
        artifactId: modernId, headerVersion: 1, bodyVersion: 1, updatedAt: 4,
        ownerAccountId: 'account', access: 'owner' as const,
        header: { kind: 'workflow-definition.v1', definitionId: modernId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: 'Modern' }, previewSteps: ['Already summarized'] },
      },
    ];
    const readCalls: string[] = [];
    const readManyCalls: string[][] = [];
    const store: WorkflowDefinitionArtifactOperations = {
      list: async () => ({ items: rows }),
      read: async (artifactId: string) => {
        readCalls.push(artifactId);
        const row = rows.find(item => item.artifactId === artifactId);
        if (!row) return null;
        return { artifactId, header: row.header, body: bodies.get(artifactId) ?? null, ownerAccountId: 'account', access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 } };
      },
      readMany: async (artifactIds: readonly string[]) => {
        readManyCalls.push([...artifactIds]);
        return artifactIds.map(artifactId => {
          const row = rows.find(item => item.artifactId === artifactId);
          if (!row) return { status: 'fulfilled' as const, value: null };
          return {
            status: 'fulfilled' as const,
            value: { artifactId, header: row.header, body: bodies.get(artifactId) ?? null, ownerAccountId: 'account', access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 } },
          };
        });
      },
      create: async () => {},
      update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }),
      delete: async () => ({ ok: true }),
    };
    const summariesRequested = Promise.withResolvers<void>();
    const releaseSummaries = Promise.withResolvers<void>();
    const owner = createWorkflowDefinitionActions({
      artifactStore: store,
      encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: () => {},
      readWorkflowTriggerSummaries: async () => {
        summariesRequested.resolve();
        await releaseSummaries.promise;
        return new Map();
      },
    });
    const listing = owner.list({});
    await summariesRequested.promise;
    const batchesWhileSummariesPending = readManyCalls.length;
    releaseSummaries.resolve();
    const result = WorkflowDefinitionListResultV1Schema.parse(await listing);
    expect(result.definitions.map(row => [row.definitionId, row.contentStatus, row.stepCount])).toEqual([
      [legacyIds[0], 'available', 1],
      [legacyIds[1], 'available', 2],
      [legacyIds[2], 'available', 3],
      [modernId, 'available', 1],
    ]);
    expect(readManyCalls).toEqual([legacyIds]);
    expect(batchesWhileSummariesPending).toBe(1);
    expect(readCalls).toEqual([]);

    // Missing and malformed legacy rows returned by readMany stay isolated per row.
    bodies.set(legacyIds[1]!, '{');
    const partialOwner = createWorkflowDefinitionActions({
      artifactStore: {
        ...store,
        readMany: async artifactIds => artifactIds.map(artifactId => {
          if (artifactId === legacyIds[2]) return { status: 'fulfilled' as const, value: null };
          const row = rows.find(item => item.artifactId === artifactId)!;
          return {
            status: 'fulfilled' as const,
            value: { artifactId, header: row.header, body: bodies.get(artifactId) ?? null, ownerAccountId: 'account', access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 } },
          };
        }),
      },
      encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: () => {},
      readWorkflowTriggerSummaries: async () => new Map(),
    });
    const partial = WorkflowDefinitionListResultV1Schema.parse(await partialOwner.list({}));
    expect(partial.definitions.map(row => [row.definitionId, row.contentStatus, row.stepCount, row.contentStatus === 'unavailable' ? row.contentUnavailableReason : null])).toEqual([
      [legacyIds[0], 'available', 1, null],
      [legacyIds[1], 'unavailable', null, 'invalid_body'],
      [legacyIds[2], 'unavailable', null, 'not_found'],
      [modernId, 'available', 1, null],
    ]);
  });

  it('rethrows per-row 403 rejection from artifactStore.readMany instead of reporting not_found', async () => {
    const allowedId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000001';
    const deniedId = 'bbbbbbbb-bbbb-4bbb-8bbb-000000000002';
    const makeDef = WorkflowDefinitionV1Schema.parse({
      version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
      blocks: [{ kind: 'wait', id: 'step-1', document: { text: 'Step 1', references: [], attachments: [] } }],
    });
    const rows = [allowedId, deniedId].map((artifactId, index) => ({
      artifactId, headerVersion: 1, bodyVersion: 1, updatedAt: index + 1,
      ownerAccountId: 'account', access: 'owner' as const,
      header: { kind: 'workflow-definition.v1', definitionId: artifactId, revision: { headerVersion: 1, bodyVersion: 1 }, metadata: { title: `Legacy ${index + 1}` } },
    }));
    const accessDeniedError = Object.assign(new Error('artifact_access_forbidden'), { code: 'artifact_access_forbidden', status: 403 });
    const owner = createWorkflowDefinitionActions({
      artifactStore: {
        list: async () => ({ items: rows }),
        read: async () => { throw new Error('Should use readMany'); },
        readMany: async artifactIds => artifactIds.map(artifactId => {
          if (artifactId === deniedId) return { status: 'rejected' as const, reason: accessDeniedError };
          const row = rows.find(item => item.artifactId === artifactId)!;
          return {
            status: 'fulfilled' as const,
            value: {
              artifactId, header: row.header, body: JSON.stringify({ kind: 'workflow-definition.v1', definition: makeDef }),
              ownerAccountId: 'account', access: 'owner' as const, revision: { headerVersion: 1, bodyVersion: 1 },
            },
          };
        }),
        create: async () => {},
        update: async () => ({ ok: false, errorCode: 'unused', error: 'unused' }),
        delete: async () => ({ ok: true }),
      },
      encodeListCursor: row => row.artifactId,
      assertDefinitionWriteAllowed: () => {},
      readWorkflowTriggerSummaries: async () => new Map(),
    });
    await expect(owner.list({})).rejects.toBe(accessDeniedError);
  });
});
