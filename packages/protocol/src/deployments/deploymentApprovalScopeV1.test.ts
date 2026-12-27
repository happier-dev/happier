import { describe, expect, it } from 'vitest';
import { createDeploymentApprovalScopeResolverV1, readDeploymentEnvironmentApprovalScopeV1, resolveInitialDeploymentApprovalV1,
  withMachineLocalDatabaseAgentLevelV1 } from './deploymentApprovalScopeV1.js';
import { DeploymentEnvironmentHeaderV1Schema } from './deploymentActionsV1.js';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '../actions/actionSettings.js';
import { resolveActionApprovalRouting } from '../actions/actionApprovalPolicy.js';
import { getActionSpec } from '../actions/actionSpecs.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from '../actions/actionIds.js';
import { DATABASE_CAPTURE_CLEAR_ACTION_ID_V1, DATABASE_EDITS_APPLY_ACTION_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '../actions/actionIdsDatabaseV1.js';
import { ExternalActionExecutionAuthorizationV1Schema } from '../actions/externalActionApi.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';
import { projectDeploymentReadAdmissionV1 } from './deploymentReadAdmissionV1.js';

function environment(id: string, preview = false) {
  return DeploymentEnvironmentHeaderV1Schema.parse({
    v: 1, id, serverId: 'home', projectSourceId: 'source', revision: 3,
    owner: { kind: 'account', accountId: 'owner' }, protection: 'nonProduction',
    purpose: preview ? 'preview' : 'standard', deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read',
    controllerMachineId: 'controller', runtimeTargetLinkId: `${id}-runtime`,
    ...(preview ? { previewTemplateEnvironmentId: 'template', previewRepositoryId: 'source',
      previewPullRequestId: id, previewTargetLinkId: 'template-runtime' } : {}),
    contentArtifactId: `${id}-content`, contentHeaderVersion: 1, contentBodyVersion: 1,
    capabilities: { editData: false, role: 'manager', read: true, deploy: true, manage: true,
      manageBindings: true, manageTargets: true, delete: true },
    createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1,
  });
}

describe('initial deployment approval', () => {
  it('takes the person\'s yes to setting it up as the yes to its deploys, and leaves an unasked agent on Ask', () => {
    const actionId = 'workflow.trigger.add' as const;
    expect(resolveInitialDeploymentApprovalV1({ surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      runtimeAccountId: 'owner' }, actionId)).toBe('automatic');
    const agent = { surface: 'agent' as const, authority: 'account_automation' as const, runtimeAccountId: 'owner' };
    const approval = { artifactId: 'asked', actionId, requestId: 'request', inputDigest: 'digest', decidingAccountId: 'owner' };
    expect(resolveInitialDeploymentApprovalV1({ ...agent, approvedActionReplay: { artifactId: 'asked' }, presentUserApproval: approval }, actionId)).toBe('automatic');
    for (const context of [
      agent,
      { ...agent, approvedActionReplay: { artifactId: 'asked' } },
      { ...agent, approvedActionReplay: { artifactId: 'other' }, presentUserApproval: approval },
      { ...agent, approvedActionReplay: { artifactId: 'asked' }, presentUserApproval: { ...approval, actionId: 'account.apiTokens.create' as const } },
      { surface: 'cli' as const, authority: 'present_user' as const, runtimeAccountId: 'owner',
        actionCaller: { kind: 'session' as const, sessionId: 'agent-session', starterDepth: 0, turnDepth: 0 } },
      { surface: 'ui' as const, authority: 'present_user' as const },
    ]) expect(resolveInitialDeploymentApprovalV1(context, actionId)).toBe('ask');
    // Only creating it says what it does; an update has to name Automatic.
    for (const update of ['workflow.trigger.update', 'account.apiTokens.update'] as const) {
      expect(resolveInitialDeploymentApprovalV1({ ...agent, approvedActionReplay: { artifactId: 'asked' },
        presentUserApproval: { ...approval, actionId: update } }, update)).toBe('ask');
    }
  });
});

describe('preview template approval scope', () => {
  it('uses the projected main template for a named companion while preserving its own stricter approval', async () => {
    // The canonical header reader supplies this derived template relationship, not a stored companion preview row.
    const companion = { ...environment('companion'), previewCompanionOfEnvironmentId: 'main-preview',
      previewTemplateEnvironmentId: 'template' };
    const admitted = readDeploymentEnvironmentApprovalScopeV1(companion);
    expect(admitted).toEqual({ scope: { kind: 'environment', environmentId: companion.id, inheritedEnvironmentId: 'template' } });
    // Home approval metadata is the boundary; its strict parser and resolver stay real.
    const resolve = createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Expected the metadata read'); },
      async () => ({ ok: true, environment: { id: companion.id, projectSourceId: companion.projectSourceId,
        purpose: companion.purpose, previewCompanionOfEnvironmentId: companion.previewCompanionOfEnvironmentId,
        previewTemplateEnvironmentId: companion.previewTemplateEnvironmentId } }));
    expect(await resolve({ actionId: 'deployments.deploy', input: { serverId: 'home', environmentId: companion.id },
      context: {}, phase: 'prepare' })).toEqual(admitted);
    if ('ok' in admitted || !admitted.scope) throw new Error('Expected companion template scope');
    const settings = setScopedActionApprovalPreference({ settings: ActionsSettingsV1Schema.parse({ v: 1 }),
      actionId: 'deployments.deploy', scope: { kind: 'environment', environmentId: 'template' }, surface: 'agent', mode: 'waived' });
    expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'),
      input: {}, context: { surface: 'agent' }, settings, approvalScope: admitted.scope }).required).toBe(false);
    const stricter = setScopedActionApprovalPreference({ settings, actionId: 'deployments.deploy',
      scope: { kind: 'environment', environmentId: companion.id }, surface: 'agent', mode: 'required' });
    expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'),
      input: {}, context: { surface: 'agent' }, settings: stricter, approvalScope: admitted.scope }).required).toBe(true);
  });
  it('reads the Environment of a Prepare in the Home of its checkout, not under the computer\'s own name for that Home', async () => {
    // The computer's metadata read is the boundary: it knows its Home only by the portable id.
    const resolve = createDeploymentApprovalScopeResolverV1(async (_action, input) => (input as { serverId: string }).serverId === 'home'
      ? { ok: true, environment: environment('production'), targetLinks: [] }
      : { ok: false, errorCode: 'server_scope_mismatch', error: 'server_scope_mismatch' });
    expect(await resolve({ actionId: 'deployments.prepare', context: { serverId: 'local-profile', serverIdentityId: 'home' }, phase: 'prepare',
      input: { projectSourceId: 'source', environmentId: 'production', workspace: { kind: 'workspace-ref', serverId: 'home', id: 'checkout' } } }))
      .toEqual({ scope: { kind: 'environment', environmentId: 'production' } });
  });
  it('retains the typed Environment validation refusal during Link admission', async () => {
    const refusal = { ok: false as const, error: 'deployment_invalid' as const,
      diagnostic: { step: 'target_link.environment_read' as const, field: 'serverId', rule: 'invalid_type' as const } };
    // The Home metadata response is the boundary; the scope resolver stays real.
    const resolve = createDeploymentApprovalScopeResolverV1(async () => refusal);
    expect(await resolve({ actionId: 'deployments.targets.link',
      input: { serverId: 'home', environmentId: 'staging' }, context: {}, phase: 'dispatch' }))
      .toEqual({ ok: false, errorCode: 'deployment_invalid', error: 'deployment_invalid', details: refusal });
  });

  it('uses one live template preference for two children without child preference rows', async () => {
    const template = environment('template');
    const children = [environment('pr-one', true), environment('pr-two', true)];
    const rows = new Map([template, ...children].map(row => [row.id, row]));
    // The metadata transport is the boundary; resolver and preference routing stay real.
    const resolve = createDeploymentApprovalScopeResolverV1(async (_action, input) => {
      const id = (input as { environmentId: string }).environmentId;
      const row = rows.get(id);
      return row ? { ok: true, environment: row, targetLinks: [] }
        : { ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' };
    });
    const scope = { kind: 'environment', environmentId: template.id } as const;
    let settings = setScopedActionApprovalPreference({ settings: ActionsSettingsV1Schema.parse({ v: 1 }),
      actionId: 'deployments.deploy', scope, surface: 'agent', mode: 'waived' });
    for (const child of children) {
      const admitted = await resolve({ actionId: 'deployments.deploy',
        input: { serverId: 'home', environmentId: child.id }, context: {}, phase: 'prepare' });
      expect(admitted).toEqual({ scope: { kind: 'environment', environmentId: child.id,
        inheritedEnvironmentId: template.id } });
      if ('ok' in admitted || !admitted.scope) throw new Error('Expected admitted template scope');
      expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'),
        input: {}, context: { surface: 'agent' }, settings, approvalScope: admitted.scope }).required).toBe(false);
      const stricter = setScopedActionApprovalPreference({ settings, actionId: 'deployments.deploy',
        scope: { kind: 'environment', environmentId: child.id }, surface: 'agent', mode: 'required' });
      expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'),
        input: {}, context: { surface: 'agent' }, settings: stricter, approvalScope: admitted.scope }).required).toBe(true);
    }
    settings = setScopedActionApprovalPreference({ settings, actionId: 'deployments.deploy', scope,
      surface: 'agent', mode: 'required' });
    for (const child of children) {
      const admitted = await resolve({ actionId: 'deployments.deploy',
        input: { serverId: 'home', environmentId: child.id }, context: {}, phase: 'dispatch' });
      if ('ok' in admitted || !admitted.scope) throw new Error('Expected admitted template scope');
      expect(resolveActionApprovalRouting({ actionId: 'deployments.deploy', spec: getActionSpec('deployments.deploy'),
        input: {}, context: { surface: 'agent' }, settings, approvalScope: admitted.scope }).required).toBe(true);
    }
    const unrelated = environment('unrelated');
    rows.set(unrelated.id, unrelated);
    expect(await resolve({ actionId: 'deployments.deploy', input: { serverId: 'home', environmentId: unrelated.id },
      context: {}, phase: 'prepare' })).toEqual({ scope: { kind: 'environment', environmentId: unrelated.id } });
  });
});

describe('database Action approval scope (P3 U3)', () => {
  it('asks an Agent before Environment capture Clear by default and leaves Worktree Clear local', async () => {
    const actionId = DATABASE_CAPTURE_CLEAR_ACTION_ID_V1;
    const input = { source: { kind: 'environment', serverId: 'home', environmentId: 'staging' } };
    const context = { surface: 'agent', authority: 'account_automation' } as const;
    const resolve = createDeploymentApprovalScopeResolverV1(async () => ({ ok: true,
      environment: { ...environment('staging'), dataAgentAccess: 'readWriteNoApproval' }, targetLinks: [] }));
    const admitted = await resolve({ actionId, input, context, phase: 'prepare' });
    if ('ok' in admitted) throw new Error(admitted.errorCode);
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const route = (preferences: typeof settings) => resolveActionApprovalRouting({
      actionId: ACTION_INVOKE_ACTION_ID_V1, profileActionId: actionId, spec: getActionSpec(ACTION_INVOKE_ACTION_ID_V1),
      input, settings: preferences, context, defaultConfirmation: true,
      approvalScope: admitted.scope ?? undefined, targetApproval: admitted.targetApproval,
    });
    expect(route(settings).required).toBe(true);
    const scope = { kind: 'environment', environmentId: 'staging' } as const;
    expect(admitted.scope).toEqual(scope);
    const allow = setScopedActionApprovalPreference({ settings, actionId, scope, surface: 'agent', mode: 'waived' });
    expect(route(allow).required).toBe(false);
    expect(await resolve({ actionId, input: { source: { kind: 'worktree', serverId: 'home',
      machineId: 'machine', projectId: 'project', workspaceId: 'workspace' } }, context, phase: 'prepare' }))
      .toEqual({ scope: null });
  });

  const editsApply = 'happier.database/actions/edits/apply';
  const deploymentTarget = { kind: 'deployment_service', environment: { serverId: 'home', environmentId: 'staging',
    projectSourceId: 'source' }, deploymentId: 'deployment', targetLinkId: 'staging-runtime', serviceId: 'db', database: 'app' };
  const connectionTarget = { kind: 'connection', ownerAccountId: 'owner', connectionId: 'saved' } as const;

  it('carries the exact Home database write refusal before preparing Agent review', async () => {
    const actionId = DATABASE_EDITS_APPLY_ACTION_ID_V1;
    const action = parseQualifiedPluginActionId(actionId);
    const input = { operation: 'edits.apply', target: deploymentTarget, relation: { schema: 'public', name: 'ship_edits' },
      changes: [{ kind: 'update', key: [{ column: 'id', value: { type: 'integer', value: '1' } }],
        original: [{ column: 'note', value: { type: 'text', value: 'before' } }],
        values: [{ column: 'note', value: { kind: 'value', cell: { type: 'text', value: 'from-agent' } } }] }] };
    const deploymentReadAdmission = projectDeploymentReadAdmissionV1(ACTION_INVOKE_ACTION_ID_V1, { action, input });
    expect(deploymentReadAdmission).toMatchObject({ access: 'write', databaseTarget: deploymentTarget });
    const externalActionExecutionAuthorization = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1, token: 'admitted-by-home', binding: { serverIdentityId: 'home', accountId: 'owner',
        authentication: { kind: 'account', tokenEpoch: 0 }, machineId: 'controller', installationId: 'installed',
        custodianAccountId: 'owner', actionId: ACTION_INVOKE_ACTION_ID_V1, requestId: 'read-agent-apply',
        requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'controller' }, deploymentReadAdmission,
        deploymentDatabaseAccess: { agentLevel: 'read', policyEnvironmentId: 'staging', policyRevision: 3,
          summary: { canRead: true, canWrite: false, reason: 'database_agent_access_read_only' } } },
    });
    const resolve = createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Home already decided database access'); });
    expect(await resolve({ actionId, input, phase: 'prepare', context: {
      surface: 'agent', authority: 'account_automation', externalActionExecutionAuthorization,
    } })).toMatchObject({ ok: false, errorCode: 'database_agent_access_read_only' });
  });

  it('reads the Environment named by a deployment database target and carries its agent level', async () => {
    const reads: unknown[] = [];
    // The Environment read is the Home boundary; the resolver stays real.
    const resolve = createDeploymentApprovalScopeResolverV1(async (_action, input) => {
      reads.push(input);
      return { ok: true, environment: { ...environment('staging'), dataEditorMode: 'managers', dataAgentAccess: 'none' }, targetLinks: [] };
    });
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: deploymentTarget },
      context: {}, phase: 'prepare' })).toEqual({ scope: { kind: 'environment', environmentId: 'staging' },
      targetApproval: { databaseAgentLevel: 'none' } });
    expect(reads).toEqual([{ serverId: 'home', environmentId: 'staging' }]);
  });

  it('admits a Machine-local database target as global-only without an Environment read', async () => {
    let reads = 0;
    const resolve = createDeploymentApprovalScopeResolverV1(async () => { reads++; throw new Error('No Environment read expected'); });
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: connectionTarget },
      context: {}, phase: 'prepare' })).toEqual({ scope: null });
    expect(reads).toBe(0);
  });

  it('routes delegated SQL reads independently of the Environment write-approval setting', async () => {
    const actionId = DATABASE_STATEMENT_RUN_ACTION_ID_V1;
    const context = { surface: 'cli', authority: 'account_automation' } as const;
    const scope = { kind: 'environment', environmentId: 'staging' } as const;
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const resolve = createDeploymentApprovalScopeResolverV1(async () => ({ ok: true,
      environment: { ...environment('staging'), dataEditorMode: 'managers', dataAgentAccess: 'readWriteAsk' }, targetLinks: [] }));
    const requiresApproval = async (input: unknown, preferences = settings) => {
      const admitted = await resolve({ actionId, input, context, phase: 'prepare' });
      if ('ok' in admitted) throw new Error(admitted.errorCode);
      return resolveActionApprovalRouting({ actionId: 'action.invoke', profileActionId: actionId,
        spec: getActionSpec('action.invoke'), input, settings: preferences, context,
        approvalScope: admitted.scope ?? undefined, targetApproval: admitted.targetApproval }).required;
    };
    const read = { operation: 'statement.run', mode: 'read', target: deploymentTarget,
      statement: { sql: 'SELECT 1' } };
    const write = { operation: 'statement.run', mode: 'write', target: deploymentTarget,
      executionMode: 'transaction', statements: [{ sql: 'UPDATE widgets SET count = 1' }] };
    const explicitAsk = setScopedActionApprovalPreference({ settings, actionId, scope, surface: 'cli', mode: 'required' });
    expect({
      read: await requiresApproval(read),
      write: await requiresApproval(write),
      readWithExplicitAsk: await requiresApproval(read, explicitAsk),
    }).toEqual({ read: false, write: true, readWithExplicitAsk: true });
  });

  it('routes a bounded saved-query read to the daemon without an Environment', async () => {
    const noEnvironment = createDeploymentApprovalScopeResolverV1(async () => { throw new Error('No Environment read expected'); });
    const resolve = withMachineLocalDatabaseAgentLevelV1(noEnvironment, async () => { throw new Error('No agent write-level read expected'); });
    const input = {
      operation: 'statement.run', mode: 'read', savedQuery: { ownerAccountId: 'owner', rowId: 'analysis', revision: 1 }, parameters: [],
    };
    expect(await resolve({ actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input,
      context: { surface: 'cli', authority: 'account_automation' }, phase: 'prepare' })).toEqual({ scope: null });
    expect(await resolve({ actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: { ...input, mode: 'write' },
      context: {}, phase: 'prepare' })).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
  });

  it('refuses a deployment database target that names another Project', async () => {
    const resolve = createDeploymentApprovalScopeResolverV1(async () => ({ ok: true,
      environment: { ...environment('staging'), projectSourceId: 'other' }, targetLinks: [] }));
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: deploymentTarget },
      context: {}, phase: 'prepare' })).toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
  });
});

describe('Machine-local database agent level at the approval scope (F10, D13)', () => {
  const editsApply = 'happier.database/actions/edits/apply';
  const workspace = { serverId: 'home', machineId: 'machine', workspaceId: 'workspace', rootPath: '/project' };
  const worktreeTarget = { kind: 'worktree', accountId: 'owner', installationId: 'installation', projectKey: 'project', workspace,
    source: { kind: 'service', serviceId: 'db', variable: 'DATABASE_URL' } };
  const deploymentTarget = { kind: 'deployment_service', environment: { serverId: 'home', environmentId: 'staging',
    projectSourceId: 'source' }, deploymentId: 'deployment', targetLinkId: 'staging-runtime', serviceId: 'db', database: 'app' };
  const agent = { surface: 'agent' as const, authority: 'account_automation' as const };
  const allow = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'action.invoke': ['agent'] } });

  it('keeps Worktree capture Clear available without a deployment host', async () => {
    const resolve = withMachineLocalDatabaseAgentLevelV1(
      async () => ({ ok: false, errorCode: 'deployment_unavailable', error: 'deployment_unavailable' }),
      async () => { throw new Error('Worktree capture has no selected database'); },
    );
    expect(await resolve({ actionId: DATABASE_CAPTURE_CLEAR_ACTION_ID_V1,
      input: { source: { kind: 'worktree', serverId: 'home', machineId: 'machine', projectId: 'project', workspaceId: 'workspace' } },
      context: agent, phase: 'prepare' })).toEqual({ scope: null });
  });

  it('carries the stored worktree level to the applier without an Environment read, so asks-first is a floor', async () => {
    const levels: unknown[] = [];
    let hostReads = 0;
    // The level read crosses into the Machine's database plugin; the composition stays real.
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { hostReads++; throw new Error('No Environment read expected'); },
      async target => { levels.push(target); return { agentAccess: 'readWriteAsk', access: { canRead: true, canWrite: true } }; });
    const admitted = await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget }, context: agent, phase: 'prepare' });
    expect(admitted).toEqual({ scope: null, targetApproval: { databaseAgentLevel: 'readWriteAsk' } });
    expect(levels).toEqual([worktreeTarget]);
    expect(hostReads).toBe(0);
    if ('ok' in admitted) throw new Error('expected an admission');
    // Known-good control: the person's Allow alone removes the Ask for this agent.
    expect(resolveActionApprovalRouting({ actionId: 'action.invoke', spec: getActionSpec('action.invoke'), settings: allow, context: agent }))
      .toMatchObject({ required: false });
    expect(resolveActionApprovalRouting({ actionId: 'action.invoke', spec: getActionSpec('action.invoke'), settings: allow, context: agent,
      targetApproval: admitted.targetApproval })).toMatchObject({ required: true });
  });

  it('leaves the starting level to the person\'s own Action approval: their Allow counts, and without one an Agent asks', async () => {
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { throw new Error('No Environment read expected'); },
      async () => ({ agentAccess: 'readWriteAsk', agentAccessIsDefault: true, access: { canRead: true, canWrite: true } }));
    const admitted = await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget }, context: agent, phase: 'prepare' });
    if ('ok' in admitted) throw new Error('expected an admission');
    // Routed as the daemon routes a plugin Action: its own declared question is the default.
    const route = (settings: typeof allow) => resolveActionApprovalRouting({ actionId: 'action.invoke', profileActionId: editsApply,
      spec: getActionSpec('action.invoke'), defaultConfirmation: true, contributedActionWrites: true,
      settings, context: agent, targetApproval: admitted.targetApproval });
    expect(route(ActionsSettingsV1Schema.parse({ v: 1 }))).toMatchObject({ required: true });
    expect(route(ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [editsApply]: ['agent'] } }))).toMatchObject({ required: false });
  });

  it('waives the Ask when the Machine explicitly allows a delegated write without approval', async () => {
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { throw new Error('No Environment read expected'); },
      async () => ({ agentAccess: 'readWriteNoApproval', access: { canRead: true, canWrite: true } }));
    const admitted = await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget }, context: agent, phase: 'prepare' });
    if ('ok' in admitted) throw new Error('expected an admission');
    expect(admitted.targetApproval?.databaseAgentLevel).toBe('readWriteNoApproval');
    expect(resolveActionApprovalRouting({ actionId: 'action.invoke', spec: getActionSpec('action.invoke'), settings: allow, context: agent,
      targetApproval: admitted.targetApproval })).toMatchObject({ required: false });
  });

  it('refuses a delegated write when the Machine cannot read the level and leaves deployment targets to the Environment owner', async () => {
    let hostReads = 0;
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { hostReads++; return { scope: null }; }, async () => undefined);
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget }, context: agent, phase: 'prepare' }))
      .toMatchObject({ ok: false, errorCode: 'database_target_unavailable' });
    expect(hostReads).toBe(0);
    await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: deploymentTarget }, context: agent, phase: 'prepare' });
    await resolve({ actionId: 'deployments.deploy', input: { serverId: 'home', environmentId: 'staging' }, context: agent, phase: 'prepare' });
    expect(hostReads).toBe(2);
  });

  it('refuses a delegated write the Machine already ruled out, in words, before anyone is asked', async () => {
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { throw new Error('No Environment read expected'); },
      async () => ({ agentAccess: 'read', access: { canRead: true, canWrite: false, reason: 'database_agent_access_read_only' } }));
    const refused = await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget }, context: agent, phase: 'prepare' });
    expect(refused).toMatchObject({ ok: false, errorCode: 'database_agent_access_read_only' });
    expect('error' in refused && refused.error).not.toBe('database_agent_access_read_only');
  });

  it('preserves the Machine denial for a delegated write at None', async () => {
    const denied = { ok: false, errorCode: 'database_agent_access_none', error: 'database_agent_access_none' } as const;
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { throw new Error('No Environment read expected'); },
      async () => denied);
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget }, context: agent, phase: 'prepare' }))
      .toEqual(denied);
  });

  it('does not read the agent write level for a Person Apply or a delegated read', async () => {
    const resolve = withMachineLocalDatabaseAgentLevelV1(async () => { throw new Error('No Environment read expected'); },
      async () => { throw new Error('The level is irrelevant for this invocation'); });
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget },
      context: { surface: 'ui', authority: 'present_user' }, phase: 'prepare' })).toEqual({ scope: null });
    expect(await resolve({ actionId: editsApply, input: { operation: 'edits.apply', target: worktreeTarget },
      context: {}, phase: 'prepare' })).toEqual({ scope: null });
    expect(await resolve({ actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, input: { mode: 'read', target: worktreeTarget },
      context: agent, phase: 'prepare' })).toEqual({ scope: null });
  });
});
