import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';

import {
  DATABASE_DESCRIBE_ACTION_ID_V1, DATABASE_EDITS_APPLY_ACTION_ID_V1, DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1,
  databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import { DatabaseEditsApplyInputV1Schema, DatabaseOperationResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import type { startDatabaseWorkbenchInsightsFixture } from './databaseWorkbench';
import { provisionDatabaseWorkbenchEnvironment } from './databaseWorkbenchEnvironment';
import type { trackDatabaseWorkbenchDeployments } from './databaseWorkbenchDeployments';
import type { startSessionMcpAgent } from './sessionMcpAgent';

export async function exerciseShipDeployment(
  fixture: Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>,
  deployments: ReturnType<typeof trackDatabaseWorkbenchDeployments>,
  agent: Awaited<ReturnType<typeof startSessionMcpAgent>>,
) {
  const { owner, machine } = fixture;
  const deployed = await provisionDatabaseWorkbenchEnvironment(fixture, owner, machine, deployments, 'Ship journey');
  const { admin, asPerson, reviewed, update, bind, password, writeRole, target } = deployed;
  await admin("CREATE TABLE ship_orders (id integer PRIMARY KEY, note text); INSERT INTO ship_orders VALUES (1, 'before')");
  await bind([{ purpose: 'dataRole', service: target.serviceId, role: 'readOnlyPassword', source: await password('Ship read') }]);
  await bind([{ ...writeRole, source: await password('Ship write') }]);

  const editor = await fixture.createAccount('ship-editor');
  const nonEditor = await fixture.createAccount('ship-non-editor');
  const ownerId = readAccountIdFromToken(owner.credentials.token);
  const editorId = readAccountIdFromToken(editor.credentials.token);
  const nonEditorId = readAccountIdFromToken(nonEditor.credentials.token);
  if (!ownerId || !editorId || !nonEditorId) throw new Error('Ship Account identity unavailable');
  const team = TeamCreationResultV1Schema.parse(await reviewed('teams.create', {
    v: 1, name: 'Ship journey Team', initialOwnerAccountId: ownerId, requestKey: randomUUID(),
  }));
  const teamPrincipal = { kind: 'team' as const, teamId: team.id };
  for (const accountId of [editorId, nonEditorId]) {
    await reviewed('teams.members.add', { v: 1, teamId: team.id, accountId, role: 'member', historyAccess: 'all_existing' });
  }
  await owner.withPersonActionClient(async execute => {
    const grant = await execute('machines.access.grant.set', { ...machine.target, principal: teamPrincipal, level: 'view' });
    if (!grant.ok) throw new Error(`Ship Machine grant refused (${grant.errorCode})`);
    expect(grant.result).toMatchObject({ kind: 'saved' });
    const keys = await execute('machines.access.prepareKeys', machine.target);
    if (!keys.ok) throw new Error(`Ship Machine access preparation refused (${keys.errorCode})`);
  });
  const read = await owner.execute('machines.access.grants.list', machine.target);
  if (!read.ok) throw new Error(`Ship Machine grant readback refused (${read.errorCode})`);
  expect(MachineAccessGrantsListResponseV1Schema.parse(read.result).grants).toEqual(expect.arrayContaining([
    expect.objectContaining({ machineId: machine.target.machineId, principal: teamPrincipal, level: 'view' }),
  ]));
  const address = { serverId: fixture.serverId, sourceId: deployed.initial.projectSourceId };
  const source = ProjectSourcesReadOutputV1Schema.parse(await asPerson('projects.sources.read', address));
  if (!source.ok) throw new Error(`Ship deployed Source read refused (${source.error})`);
  const audience = await owner.execute('projects.sources.update', {
    ...address, expectedRevision: source.source.revision, patch: { audience: [{ principal: teamPrincipal, level: 'view' }] },
  }, { presentUserConfirmation: { actionId: 'projects.sources.update' } });
  expect(audience).toMatchObject({ ok: true, result: { ok: true } });
  await update({ dataAgentAccess: 'read', dataEditorMode: 'chosen', dataEditors: [{ kind: 'account', accountId: editorId }] });

  const agentRead = await agent.execute(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
    operation: 'statement.run', target, mode: 'read', statement: { sql: 'SELECT note FROM ship_orders WHERE id = 1', parameters: [] },
  });
  if (!agentRead.ok) throw new Error(`Ship Session deployed read refused (${agentRead.errorCode})`);
  expect(DatabaseOperationResultV1Schema.parse(agentRead.result)).toMatchObject({
    ok: true, results: [{ rows: [{ cells: [{ type: 'text', value: 'before' }] }] }],
  });
  expect(await agent.execute(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
    operation: 'statement.run', target, mode: 'write', executionMode: 'transaction',
    statements: [{ sql: "UPDATE ship_orders SET note = 'agent'", parameters: [] }],
  })).toMatchObject({ ok: false, errorCode: 'database_agent_access_read_only' });

  const placement = { externalActionTarget: { kind: 'machine' as const, machineId: machine.target.machineId } };
  const describe = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_DESCRIBE_ACTION_ID_V1) };
  const visible = await editor.executeAsPerson('action.invoke', { action: describe, input: { operation: 'describe', target } },
    placement, { action: describe, machineId: machine.target.machineId });
  if (!visible.ok) throw new Error(`Ship chosen editor Workbench describe refused (${visible.errorCode})`);
  const descriptor = DatabaseOperationResultV1Schema.parse(visible.result);
  if (!descriptor.ok || descriptor.operation !== 'describe') throw new Error('Ship deployment did not describe the selected Workbench');
  const apply = { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_EDITS_APPLY_ACTION_ID_V1) };
  const edit = (actor: typeof editor, before: string, value: string) => actor.executeAsPerson('action.invoke', {
    action: apply, input: DatabaseEditsApplyInputV1Schema.parse({
      operation: 'edits.apply', target, relation: { schema: 'public', name: 'ship_orders' }, changes: [{
        kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
        original: [{ column: 'note', value: { type: 'text', value: before } }],
        values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value } } }],
      }],
    }),
  }, placement, { action: apply, machineId: machine.target.machineId });
  const written = await edit(editor, 'before', 'chosen editor');
  if (!written.ok) throw new Error(`Ship chosen editor Apply refused (${written.errorCode})`);
  expect(DatabaseOperationResultV1Schema.parse(written.result)).toMatchObject({ ok: true, status: 'committed', updated: '1' });
  expect(await edit(nonEditor, 'chosen editor', 'wrong editor')).toMatchObject({
    ok: false, errorCode: 'database_not_an_editor',
  });
  expect((await admin('SELECT note FROM ship_orders WHERE id = 1')).stdout.trim()).toBe('chosen editor');
  return descriptor.descriptor;
}
