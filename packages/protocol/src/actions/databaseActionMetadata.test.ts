import { describe, expect, it } from 'vitest';

import {
  DATABASE_ACTION_IDS_V1, DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_DESCRIBE_ACTION_ID_V1,
  DATABASE_EDITS_APPLY_ACTION_ID_V1, DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1, DATABASE_STATS_ENABLE_ACTION_ID_V1,
  DATABASE_TARGETS_CONNECT_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1, TELEMETRY_FUNNEL_SET_ACTION_ID_V1,
  TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1,
} from './actionIdsDatabaseV1.js';
import { describeApprovalRequestFields, projectTargetActionApprovalInput, resolveTargetActionConfirmationPresentation } from './actionApprovalPresentation.js';
import { databaseActionMetadata, readDatabaseActionMachineAdmissionV1 } from './databaseActionMetadata.js';
import { rankToolCatalogSearchV1 } from '../tools/toolCatalogSearchV1.js';
import {
  pluginActionConfirmationDependsOnInput, pluginActionDeclarationRequiresConfirmationForInput,
  pluginActionRequiresPresentUserIntent,
} from '../plugins/actions/invocation.js';

it('reviews the connection name without exposing its Saved Secret reference', () => {
  expect(databaseActionMetadata[DATABASE_TARGETS_CONNECT_ACTION_ID_V1].confirmation?.inputFields)
    .toMatchObject([{ path: 'label', title: { fallback: 'Connection name' } }]);
});

it.each(['did this release make it worse', 'did the last deploy make signups worse', 'compare errors before and after a release'])(
  'lets an Agent find the release comparison by asking "%s"', query => {
    const candidates = [
      // Every release Action of a forge matches "release" in its id and title.
      { id: 'forge/actions/releases/draft-edit', title: 'Save changes to this release draft', description: 'Edit this release before it is published.' },
      ...DATABASE_ACTION_IDS_V1.map(id => {
        const { title, description } = databaseActionMetadata[id];
        return { id, title: typeof title === 'string' ? title : title.fallback, description: typeof description === 'string' ? description : '' };
      }),
    ];
    const [first] = rankToolCatalogSearchV1(candidates, query, ({ id, title, description }) => ({ id, title, searchText: `${title} ${description}` }));
    expect(first?.id).toBe(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1);
  });

describe('the question before a database change', () => {
  const readFacts = (actionId: typeof DATABASE_EDITS_APPLY_ACTION_ID_V1 | typeof DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: unknown) => {
    const { confirmation, secretInputPaths, approvalInputCustody } = databaseActionMetadata[actionId];
    return describeApprovalRequestFields({ kind: 'plugin_target_action', input, secretInputPaths: [...secretInputPaths ?? []],
      ...(confirmation?.inputFields ? { inputFields: [...confirmation.inputFields] } : {}), ...(approvalInputCustody ? { approvalInputCustody } : {}),
    }).rows.flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.valueFormat ?? row.value]] : []);
  };
  const cell = (column: string, value: string) => ({ column, value: { type: 'text', value } });
  const write = (column: string, value: string) => ({ column, value: { kind: 'value', cell: { type: 'text', value } } });

  it('leads with the table, the kind of change and its columns, and names each hidden value once', () => {
    const facts = readFacts(DATABASE_EDITS_APPLY_ACTION_ID_V1, {
      operation: 'edits.apply', target: { kind: 'worktree' }, relation: { schema: 'public', name: 'orders' },
      changes: [
        { kind: 'update', key: [cell('id', 'private-1')], original: [cell('status', 'private-paid')], values: [write('status', 'private-shipped')] },
        { kind: 'delete', key: [cell('id', 'private-2')] },
      ],
    });
    expect(facts).toEqual([
      ['Table', 'orders'], ['Schema', 'public'], ['Change', 'Change a row, Delete a row'], ['Columns', 'status'],
      ['Row keys', 'confidential'], ['Current values', 'confidential'], ['New values', 'confidential'],
    ]);
    expect(JSON.stringify(facts)).not.toContain('private-');
  });

  it('keeps an operand that only repeats the Action under Technical details and reads a login by its Saved Secret', () => {
    const savedSecretRef = 'happier:shared-secret:v1:readonly-login';
    const visible = (request: Parameters<typeof describeApprovalRequestFields>[0]) => describeApprovalRequestFields(request).rows
      .flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.reference ?? row.value]] : []);
    const [pluginId, localId] = DATABASE_STATS_ENABLE_ACTION_ID_V1.split('/actions/') as [string, string];
    const input = { operation: 'stats.enable', savedSecretRef };
    const secret = [['Saved secret ref', { kind: 'savedSecret', id: savedSecretRef }]];
    expect(visible({ kind: 'plugin_target_action', qualifiedActionId: DATABASE_STATS_ENABLE_ACTION_ID_V1, input, secretInputPaths: [] })).toEqual(secret);
    // The same operands before a person's own press, whose receiver could not read the declaration.
    expect(visible({ actionId: 'action.invoke', actionArgs: { action: { pluginId, localId }, input } })).toEqual(secret);
  });

  it.each([
    ['Run this query?', DATABASE_STATEMENT_RUN_ACTION_ID_V1, { operation: 'statement.run', mode: 'read' }],
    ['Explain this query?', DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, { operation: 'statement.explain', mode: 'plan', accessMode: 'read' }],
  ] as const)('asks "%s" with the exact SQL and never speaks of changes when nothing is written', (question, actionId, operands) => {
    const { confirmation, secretInputPaths, approvalInputCustody } = databaseActionMetadata[actionId];
    const input = { ...operands, target: { kind: 'connection', ownerAccountId: 'person', connectionId: 'connection' },
      statement: { sql: 'SELECT total FROM orders WHERE id = $1', parameters: [{ type: 'text', value: 'private-1' }] } };
    const shown = resolveTargetActionConfirmationPresentation(confirmation, projectTargetActionApprovalInput(input, secretInputPaths ?? []));
    expect(shown).toMatchObject({ title: { fallback: question } });
    expect(shown?.body).toBeUndefined();
    const visible = describeApprovalRequestFields({ kind: 'plugin_target_action', qualifiedActionId: actionId, input,
      secretInputPaths: [...secretInputPaths ?? []], inputFields: [...shown?.inputFields ?? []], ...(approvalInputCustody ? { approvalInputCustody } : {}) })
      .rows.flatMap(row => row.kind === 'value' && !row.technical ? [[row.title, row.valueFormat ?? row.value]] : []);
    expect(visible).toEqual([['SQL', 'SELECT total FROM orders WHERE id = $1'], ['Parameters', 'confidential']]);
  });

  it('leads with the exact SQL of a write', () => {
    expect(readFacts(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
      operation: 'statement.run', mode: 'write', executionMode: 'transaction', target: { kind: 'worktree' },
      statements: [{ sql: 'UPDATE orders SET status = $1', parameters: [{ type: 'text', value: 'private-shipped' }] }],
    })).toEqual([['SQL', 'UPDATE orders SET status = $1'], ['Parameters', 'confidential']]);
  });
});

it.each([
  ['Run in Write mode', DATABASE_STATEMENT_RUN_ACTION_ID_V1, { mode: 'write' }],
  ['Analyze in Write mode', DATABASE_STATEMENT_EXPLAIN_ACTION_ID_V1, { mode: 'analyze', accessMode: 'write' }],
  ['Enable statistics', DATABASE_STATS_ENABLE_ACTION_ID_V1, { operation: 'stats.enable' }],
  ['Save funnel', TELEMETRY_FUNNEL_SET_ACTION_ID_V1, {}],
] as const)('takes the person’s own press on %s as the yes, and still asks for an Agent or a script', (_press, actionId, input) => {
  const action = databaseActionMetadata[actionId];
  const asks = (surface: string, authority?: 'present_user' | 'account_automation') =>
    pluginActionDeclarationRequiresConfirmationForInput(action, surface, input, authority);
  expect(asks('ui', 'present_user')).toBe(false);
  expect(asks('ui', 'account_automation')).toBe(true);
  expect(asks('agent')).toBe(true);
  expect(asks('cli', 'present_user')).toBe(true);
  expect(pluginActionRequiresPresentUserIntent(
    { ...action, approvalRequiredByActionSettings: true }, 'ui', input, 'present_user',
  )).toBe(true);
});

describe('database capture confirmations', () => {
  it('asks once before capture turns on (or retries), never when it turns off', () => {
    const configure = databaseActionMetadata[DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1];
    const project = { machineId: 'machine', projectId: 'project' };
    const asks = (input: unknown) => pluginActionDeclarationRequiresConfirmationForInput(configure, 'ui', input);
    expect(asks({ project, enabled: true })).toBe(true);
    expect(asks({ project, enabled: true, retry: true })).toBe(true);
    expect(asks({ project, enabled: false })).toBe(false);
    const input = { project, enabled: true };
    expect(pluginActionRequiresPresentUserIntent(configure, 'ui', input, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(configure, 'ui', input, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(configure, 'agent', input)).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(configure, 'cli', input, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(
      { ...configure, approvalRequiredByActionSettings: true }, 'cli', input, 'present_user',
    )).toBe(true);
  });

  it('lets a person refresh issues while an Agent’s bulk refresh and saved Ask still confirm', () => {
    const refresh = databaseActionMetadata[TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1];
    const environment = { serverId: 'home', environmentId: 'env' };
    const issue = { ...environment, issueId: 'opened-issue' };
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', issue, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', environment, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', issue, 'account_automation')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', environment, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', { ...issue, issueId: '' }, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'cli', issue, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'cli', environment, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(
      { ...refresh, approvalRequiredByActionSettings: true }, 'ui', issue, 'account_automation',
    )).toBe(true);
    expect(pluginActionConfirmationDependsOnInput(refresh, 'ui', 'account_automation')).toBe(true);
  });
});

it('resolves Action admission without scanning the Database Action catalog', () => {
  const ownEntries = Object.getOwnPropertyDescriptors(DATABASE_ACTION_IDS_V1);
  let entriesRead = 0;
  try {
    for (const [key, descriptor] of Object.entries(ownEntries)) {
      if (key === 'length') continue;
      Object.defineProperty(DATABASE_ACTION_IDS_V1, key, {
        configurable: true, get() { entriesRead++; return descriptor.value; },
      });
    }
    expect(readDatabaseActionMachineAdmissionV1('unregistered.action')).toBeUndefined();
    expect(readDatabaseActionMachineAdmissionV1(DATABASE_DESCRIBE_ACTION_ID_V1)).toBe('use');
    expect(entriesRead).toBe(0);
  } finally {
    Object.defineProperties(DATABASE_ACTION_IDS_V1, ownEntries);
  }
});
