// Load the Action catalog first, as the other preparation tests do; the leaf module alone hits an import cycle.
import '../actionSettings.js';
import { describe, expect, it } from 'vitest';

import { ActionDefinitionSummaryV1Schema } from '../actionDefinitionV1.js';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from '../actionIds.js';
import { prepareApprovalRequest } from './approvalPreparation.js';
import { describeApprovalActionFields } from '../actionApprovalPresentation.js';
import { readContributedActionReviewV1 } from '../contributedActionReviewV1.js';

const definition = ActionDefinitionSummaryV1Schema.parse({
  id: 'happier.triage/actions/work-items/transition-v1',
  title: 'Change task status',
  confirmVerb: 'Change status',
  description: 'Applies the selected status transition in its source.',
  safety: 'safe',
  placements: [],
  slash: null,
  bindings: null,
  examples: null,
  surfaces: { ui: true },
  inputHints: {
    fields: [
      { path: 'itemId', title: 'Task', widget: 'text' },
      { path: 'transitionId', title: 'New status', widget: 'text' },
    ],
  },
});

describe('approval preparation for a pressed contributed Action', () => {
  it('reviews the press by the contribution’s own declaration, not the generic host Action', async () => {
    const input = {
      action: {
        pluginId: 'happier.triage',
        localId: 'work-items/transition-v1',
      },
      input: { serverId: 'srv-1', itemId: 'LIN-482', transitionId: 'done' },
    };
    const prepared = await prepareApprovalRequest({
      actionId: 'action.invoke',
      input,
      actionArgs: input,
      context: { surface: 'ui' },
      deps: { listContributedActionDefinitions: () => [definition] },
    });

    expect(
      prepared && 'preview' in prepared ? prepared.preview : null,
    ).toMatchObject({
      contributedAction: {
        title: 'Change task status',
        confirmVerb: 'Change status',
        description: 'Applies the selected status transition in its source.',
        fields: [
          { path: 'itemId', title: 'Task' },
          { path: 'transitionId', title: 'New status' },
        ],
      },
    });
  });

  it('carries nothing extra when the receiver cannot read the contribution', async () => {
    const input = {
      action: {
        pluginId: 'happier.triage',
        localId: 'work-items/transition-v1',
      },
      input: {},
    };
    const prepared = await prepareApprovalRequest({
      actionId: 'action.invoke',
      input,
      actionArgs: input,
      context: { surface: 'ui' },
      deps: {},
    });

    expect(
      prepared && 'preview' in prepared ? prepared.preview : null,
    ).not.toHaveProperty('contributedAction');
  });
  it('carries a bundled Action\'s declared confirmation body, and marks only a destructive one', async () => {
    const review = async (localId: string) => {
      const input = { action: { pluginId: 'happier.telemetry', localId }, input: {} };
      const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
        context: { surface: 'ui' }, deps: {} });
      return readContributedActionReviewV1(prepared && 'preview' in prepared ? prepared.preview : null);
    };
    expect(await review('capture/clear')).toMatchObject({
      title: 'Clear capture', destructive: true,
      confirmation: { title: 'Clear capture?', body: expect.stringContaining('Removes recorded requests') },
    });
    const ordinary = await review('capture/configure');
    expect(ordinary).toMatchObject({ confirmation: { body: expect.stringContaining('Records each request') } });
    expect(ordinary).not.toHaveProperty('destructive');
  });

  it('asks a contribution\'s own declared question, in the wording its input selects, and marks a destructive one', async () => {
    const declared = ActionDefinitionSummaryV1Schema.parse({ ...definition, sideEffectClass: 'danger', confirmation: {
      title: 'Close this task?', body: 'People who follow it are told.', inputFields: [{ path: 'itemId', title: 'Task to close' }],
      variant: { when: { op: 'truthy', path: 'silent' }, title: 'Close this task quietly?', inputFields: [] },
    } });
    const review = async (input: Record<string, unknown>) => {
      const request = { action: { pluginId: 'happier.triage', localId: 'work-items/transition-v1' }, input };
      const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input: request, actionArgs: request,
        context: { surface: 'ui' }, deps: { listContributedActionDefinitions: () => [declared] } });
      return readContributedActionReviewV1(prepared && 'preview' in prepared ? prepared.preview : null);
    };
    expect(await review({ itemId: 'LIN-482', transitionId: 'done' })).toMatchObject({ destructive: true,
      confirmation: { title: 'Close this task?', body: 'People who follow it are told.' }, fields: [{ path: 'itemId', title: 'Task to close' }] });
    expect(await review({ itemId: 'LIN-482', transitionId: 'done', silent: true })).toMatchObject({ confirmation: { title: 'Close this task quietly?' }, fields: [] });
  });

  it('keeps hidden operands from choosing a confirmation variant or its count', async () => {
    const declared = { ...definition, secretInputPaths: ['silent'], confirmation: {
      title: 'Close this task?', variant: { when: { op: 'truthy' as const, path: 'silent' }, title: 'Close this task quietly?' },
      numberedTitle: { path: 'silent', text: { key: 'number', fallback: 'Close {number} tasks?' } },
    } };
    const input = { action: { pluginId: 'happier.triage', localId: 'work-items/transition-v1' }, input: { silent: 7 } };
    const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
      context: { surface: 'ui' }, deps: { listContributedActionDefinitions: () => [declared] } });
    expect(readContributedActionReviewV1(prepared && 'preview' in prepared ? prepared.preview : null)?.confirmation?.title)
      .toBe('Close this task?');
  });

  it.each([true, false])('keeps secret hints and nested confidential fields out of the visible review (authored rows: %s)', async (authored) => {
    const declared = ActionDefinitionSummaryV1Schema.parse({
      ...definition, secretInputPaths: ['credentials'], inputHints: { fields: [
        { path: 'itemId', title: 'Task', widget: 'text' },
        { path: 'credentials.token', title: 'Access token', widget: 'text' },
        { path: 'privateCount', title: 'Private count', widget: 'secret' },
      ] }, confirmation: {
        title: 'Close this task?',
        variant: { when: { op: 'truthy', path: 'privateCount' }, title: 'Secret variant' },
        numberedTitle: { path: 'privateCount', text: { key: 'number', fallback: 'Close {number} tasks?' } },
        ...(authored ? { inputFields: [
          { path: 'itemId', title: 'Task' }, { path: 'credentials.token', title: 'Access token' },
          { path: 'privateCount', title: 'Private count' },
        ] } : {}),
      },
    });
    const input = {
      action: { pluginId: 'happier.triage', localId: 'work-items/transition-v1' },
      input: { itemId: 'LIN-482', credentials: { token: 'private-token' }, privateCount: 87 },
    };
    const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
      context: { surface: 'ui' }, deps: { listContributedActionDefinitions: () => [declared] } });
    if (!prepared || !('preview' in prepared)) throw new Error('Expected the contributed approval preview');
    const review = readContributedActionReviewV1(prepared.preview);
    const { rows } = describeApprovalActionFields({ actionId: 'action.invoke', actionArgs: prepared.actionArgs, preview: prepared.preview });
    expect({
      title: review?.confirmation?.title,
      fields: review?.fields.map(field => field.path),
      rows: rows.flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.value]] : []),
    }).toEqual({ title: 'Close this task?', fields: ['itemId'], rows: [['Task', 'LIN-482']] });
    expect(prepared.preview.summary).not.toMatch(/87|private-token|Secret variant/);
    expect(JSON.stringify(rows)).not.toMatch(/87|private-token/);
  });

  it('marks a catalog-declared irreversible contribution destructive, as the Action presentation resolver does', async () => {
    const input = { action: { pluginId: 'happier.triage', localId: 'work-items/transition-v1' }, input: {} };
    const review = async (irreversible: boolean) => {
      const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
        context: { surface: 'ui' }, deps: { listContributedActionDefinitions: () => [{ ...definition, ...(irreversible ? { irreversible: true as const } : {}) }] } });
      return readContributedActionReviewV1(prepared && 'preview' in prepared ? prepared.preview : null);
    };
    expect(await review(true)).toMatchObject({ destructive: true });
    expect(await review(false)).not.toHaveProperty('destructive');
  });

  it('names the declared input in words and keeps the ids and raw input under Technical details', async () => {
    const input = { action: { pluginId: 'happier.triage', localId: 'work-items/transition-v1' },
      input: { serverId: 'srv-1', itemId: 'LIN-482', transitionId: 'done' } };
    const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
      context: { surface: 'ui' }, deps: { listContributedActionDefinitions: () => [definition] } });
    const preview = prepared && 'preview' in prepared ? prepared.preview : null;

    const { rows } = describeApprovalActionFields({ actionId: 'action.invoke', actionArgs: input, preview });
    const shown = rows.flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.value]] : []);
    const technical = rows.flatMap(row => row.kind === 'value' && row.technical ? [row.path] : []);
    expect(shown).toEqual([['Task', 'LIN-482'], ['New status', 'done']]);
    expect(technical).toEqual(expect.arrayContaining(['action.pluginId', 'action.localId']));
  });

  it('shows the SQL a pressed database write runs, and leaves its parameter values out', async () => {
    const input = { action: { pluginId: 'happier.database', localId: 'statement/run' }, input: {
      operation: 'statement.run', target: { kind: 'connection', ownerAccountId: 'owner', connectionId: 'shop' },
      mode: 'write', executionMode: 'transaction', statements: [
        { sql: 'update customers set country = $1 where id = 5', parameters: [{ type: 'text', value: 'private country' }] }] } };
    const hinted = { ...definition, id: 'happier.database/actions/statement/run', title: 'Run SQL', inputHints: { fields: [
      { path: 'mode', title: 'Mode', widget: 'text' as const }, { path: 'executionMode', title: 'Execution mode', widget: 'text' as const },
    ] } };
    const prepared = await prepareApprovalRequest({ actionId: 'action.invoke', input, actionArgs: input,
      context: { surface: 'ui' }, deps: { listContributedActionDefinitions: () => [ActionDefinitionSummaryV1Schema.parse(hinted)] } });
    const preview = prepared && 'preview' in prepared ? prepared.preview : null;
    const { rows } = describeApprovalActionFields({ actionId: 'action.invoke', actionArgs: input, preview });
    expect(rows.flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.value]] : []))
      .toEqual([['SQL', 'update customers set country = $1 where id = 5']]);
    const technical = rows.find(row => row.kind === 'value' && row.technical && row.path === 'input');
    expect(technical?.kind === 'value' && JSON.parse(technical.value)).toMatchObject({ mode: 'write', executionMode: 'transaction' });
    expect(JSON.stringify(rows)).not.toContain('private country');
  });

  it('reads undeclared input by its own keys and identifies the Home when the contribution is unavailable', () => {
    const configPath = '/home/reviewer/.happier/workspaces/harbor-ledger/packages/deploy/environments/production/fly.toml';
    const input = { action: { pluginId: 'happier.deploy.fly', localId: 'deploy' },
      input: { serverId: 'srv-1', app: 'harbor-ledger', region: 'ams', configPath, release: { strategy: 'rolling' } } };

    const { rows } = describeApprovalActionFields({ actionId: 'action.invoke', actionArgs: input, preview: {} });
    const shown = rows.flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.value]] : []);
    const technical = rows.flatMap(row => row.kind === 'value' && row.technical ? [row.path] : []);
    expect(shown).toEqual([['Server id', 'srv-1'], ['App', 'harbor-ledger'], ['Region', 'ams'],
      ['Config path', configPath], ['Release strategy', 'rolling']]);
    expect(rows.flatMap(row => row.kind === 'value' && row.reference ? [[row.path, row.reference]] : []))
      .toEqual([['input.serverId', { kind: 'home', id: 'srv-1' }]]);
    expect(technical).toEqual(['action.pluginId', 'action.localId', 'input']);
  });
});

describe('approval preparation for a Workflow anomaly backtest', () => {
  const criteria = { previewTo: 7_000_000_000, kind: 'threshold', seasonality: 'none', direction: 'above', threshold: 25 };
  const action = { pluginId: 'example.dispatch-board', localId: 'read-series' };
  const source = { action, measure: 'dispatched', unit: 'parcels', subject: 'east', granularity: 'day', rangeInput: 'window' };
  const syntheticCredential = 'synthetic-approval-private-reading-operand';

  it('keeps selected reading operands out of the Approval request and the host review builder', async () => {
    const input = { ...criteria, source: { ...source, inputs: { connection: { password: syntheticCredential } } } };
    const customInputs: unknown[] = [];
    const prepared = await prepareApprovalRequest({
      actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
      input, actionArgs: input, context: { surface: 'cli' },
      deps: { buildApprovalPreview: async ({ input, defaultPreview }) => {
        customInputs.push(input);
        return defaultPreview;
      } },
    });

    expect(prepared).toMatchObject({ actionArgs: { ...criteria, source }, preview: { actionArgs: { ...criteria, source } } });
    expect(JSON.stringify({ prepared, customInputs })).not.toContain(syntheticCredential);
  });

  it('preserves the Analytics source in replayable approval arguments', async () => {
    const input = { ...criteria, viewRef: { viewId: 'shipments' }, granularity: 'day' };
    const prepared = await prepareApprovalRequest({
      actionId: WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1,
      input, actionArgs: input, context: { surface: 'cli' }, deps: {},
    });
    expect(prepared).toMatchObject({ actionArgs: input, preview: { actionArgs: input } });
  });
});
