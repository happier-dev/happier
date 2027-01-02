import { randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowDefinitionEditResultV1Schema,
  WorkflowRunListResultV1Schema, WorkflowRunGetResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { fetchSessionV2 } from '../../src/testkit/sessions';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents } from '../../src/testkit/fakeClaude';
import { waitFor } from '../../src/testkit/timing';
import { startSessionMcpAgent } from '../../src/testkit/sessionMcpAgent';

describe('AE.P02.F8 shared child consent (BUILT-H1)', () => {
  let fixture: TeamSetupFFixture | undefined;
  afterEach(async () => { await fixture?.stop(); fixture = undefined; }, 0);

  it('keeps consent after a shared child rename and asks again after a prompt edit at the same root revision', async () => {
    const testDir = await mkdtemp(join(tmpdir(), 'ae-p02-shared-child-'));
    const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'actor-agent'),
      captureEnvironmentKeys: [], logFullStdin: true });
    const agentLogPath = agent.logPath;
    fixture = await startTeamSetupFFixture({ testDir,
      serverEnv: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    const active = fixture;
    const author = await active.createAccount('author');
    const actor = await active.createAccount('actor');
    const actorId = readAccountIdFromToken(actor.credentials.token);
    expect((await active.claimHomeOwner(author)).result.status).toBe('claimed');
    // Team membership supplies direct-share eligibility; the Artifacts themselves
    // remain granted only to the actor Account.
    const createdTeam = await author.executeAsPerson('teams.create', { v: 1, name: 'Shared child reviewers',
      requestKey: randomUUID(), initialOwnerAccountId: readAccountIdFromToken(author.credentials.token) });
    expect(createdTeam.ok, JSON.stringify(createdTeam)).toBe(true);
    if (!createdTeam.ok) throw new Error(createdTeam.errorCode);
    const teamId = TeamCreationResultV1Schema.parse(createdTeam.result).id;
    const addedMember = await author.executeAsPerson('teams.members.add', { v: 1, teamId,
      accountId: actorId, role: 'member', historyAccess: 'from_membership' });
    expect(addedMember, JSON.stringify(addedMember)).toMatchObject({ ok: true });
    const authorMachine = await active.enrollDaemon(author,
      { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1' } });
    const actorMachine = await active.enrollDaemon(actor, { env: {
      HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1', HAPPIER_CLAUDE_PATH: agent.executablePath,
    } });
    const session = await startSessionMcpAgent({ testDir: join(testDir, 'session-mcp'),
      directory: actorMachine.workspaceDir, daemonState: actorMachine.daemon.state,
      executeAsPerson: (actionId, input) => actor.executeAsPerson(actionId, input) });
    const createdProfile = await author.executeAsPerson('actions.policy.set', { profileChange: { kind: 'create',
      profile: { name: 'Shared child review', actions: {} } } });
    expect(createdProfile.ok, JSON.stringify(createdProfile)).toBe(true);
    if (!createdProfile.ok) throw new Error(createdProfile.errorCode);
    const profile = ActionPolicyOutputSchemas['actions.policy.set'].parse(createdProfile.result);
    if (!('profileChange' in profile) || profile.profileChange.kind !== 'create') throw new Error('Missing profile');
    const profileId = profile.profileChange.id;
    const grantedProfile = await author.executeAsPerson('artifact.access.grants.set', { artifactId: profileId,
      principal: { kind: 'account', accountId: actorId }, accessLevel: 'view' });
    expect(grantedProfile, JSON.stringify(grantedProfile)).toMatchObject({ ok: true });
    const sessionRow = await fetchSessionV2(active.server.baseUrl, actor.credentials.token, session.sessionId);
    expect(await actor.executeAsPerson('session.approval_profile.set', { sessionId: session.sessionId,
      serverId: active.serverId, expectedMetadataRevision: sessionRow.metadataVersion, approvalProfileId: profileId }))
      .toMatchObject({ ok: true });

    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
    const childCreated = await author.executeAsPerson('workflow.definition.create', { definitionId: randomUUID(),
      metadata: { title: 'Shared child' }, definition: { version: 1, defaults: { agentTarget },
        blocks: [{ kind: 'step', id: 'review', document: {
          text: 'Review the request and finish successfully.', references: [], attachments: [],
        } }] } });
    expect(childCreated.ok, JSON.stringify(childCreated)).toBe(true);
    if (!childCreated.ok) throw new Error(childCreated.errorCode);
    const child = WorkflowDefinitionCreateResultV1Schema.parse(childCreated.result);
    const rootCreated = await author.executeAsPerson('workflow.definition.create', { definitionId: randomUUID(),
      metadata: { title: 'Shared root' }, definition: { version: 1, defaults: { agentTarget },
        blocks: [{ kind: 'workflow', id: 'child', workflowRef: child.definitionId }] } });
    expect(rootCreated.ok, JSON.stringify(rootCreated)).toBe(true);
    if (!rootCreated.ok) throw new Error(rootCreated.errorCode);
    const root = WorkflowDefinitionCreateResultV1Schema.parse(rootCreated.result);
    for (const artifactId of [root.definitionId, child.definitionId]) {
      const granted = await author.executeAsPerson('artifact.access.grants.set', { artifactId,
        principal: { kind: 'account', accountId: actorId }, accessLevel: 'view' });
      expect(granted, JSON.stringify(granted)).toMatchObject({ ok: true });
    }
    const linked = await author.executeAsPerson('workflow.trigger.add', { workflow: root.definitionId,
      project: { machineId: authorMachine.target.machineId, directory: authorMachine.workspaceDir },
      trigger: { kind: 'action', phase: 'before', mode: 'wait', enabled: true,
        actionIds: ['machines.command.run'],
        subject: { kind: 'approvalProfile', serverId: active.serverId, profileId } } });
    expect(linked.ok, JSON.stringify(linked)).toBe(true);
    if (!linked.ok) throw new Error(linked.errorCode);
    const shared = WorkflowTriggerWriteResultV1Schema.parse(linked.result);
    if (!shared.triggerId) throw new Error('Missing shared trigger');
    const readApproval = async (artifactId: string) => {
      const result = await actor.execute('approval.request.get', { artifactId });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      return ApprovalRequestGetResultV1Schema.parse(result.result).request;
    };
    const runs = async () => {
      const result = await actor.execute('workflow.run.list', { sourceArtifactId: root.definitionId, starter: 'current_account' });
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      return WorkflowRunListResultV1Schema.parse(result.result).runs;
    };
    const invoke = () => session.execute('machines.command.run', {
      command: process.platform === 'win32' ? 'echo shared-child-control' : 'printf shared-child-control',
    });
    const approveCommand = async (artifactId: string) => {
      const result = await actor.executeAsPerson('approval.request.decide', { artifactId, decision: 'approve' });
      if (!result.ok) throw new Error(`Command approval refused: ${result.errorCode}`);
    };
    const first = await invoke();
    expect(first.ok, JSON.stringify(first)).toBe(true);
    if (!first.ok) throw new Error(first.errorCode);
    const pending = ActionApprovalRequestCreatedResultSchema.parse(first.result);
    expect(await readApproval(pending.artifactId)).toMatchObject({ automaticChecks: { phase: 'consent' } });
    expect(await actor.executeAsPerson('approval.request.decide', { artifactId: pending.artifactId, decision: 'approve',
      triggerConsent: { automationId: shared.set.automationId, triggerId: shared.triggerId, decision: 'allow' } }))
      .toMatchObject({ ok: true });
    const afterAllow = await readApproval(pending.artifactId);
    expect(afterAllow).toMatchObject({ status: 'open', automaticChecks: { phase: 'consent',
      humanApprovalRequired: true, consents: [expect.objectContaining({ decision: 'allow' })], runs: [] } });
    expect('automaticChecks' in afterAllow && afterAllow.automaticChecks?.humanDecision).toBeUndefined();
    await approveCommand(pending.artifactId);
    console.log('R36 shared-child command approved after Allow');
    await waitFor(async () => (await readApproval(pending.artifactId)).status === 'executed',
      { context: 'Allowed child check and original Action settle', failFast: true });
    const renamed = await author.executeAsPerson('workflow.definition.edit', { definitionId: child.definitionId,
      expectedRevision: child.revision, ops: [{ kind: 'set_block_name', blockId: 'review', name: 'Renamed review' }] });
    expect(renamed.ok, JSON.stringify(renamed)).toBe(true);
    if (!renamed.ok) throw new Error(renamed.errorCode);
    const renamedRevision = WorkflowDefinitionEditResultV1Schema.parse(renamed.result).revision;
    expect(renamedRevision).not.toEqual(child.revision);
    expect(await author.execute('workflow.definition.get', { definitionId: root.definitionId }))
      .toMatchObject({ ok: true, result: { revision: root.revision } });

    const unchanged = await invoke();
    expect(unchanged.ok, JSON.stringify(unchanged)).toBe(true);
    if (!unchanged.ok) throw new Error(unchanged.errorCode);
    const checking = ActionApprovalRequestCreatedResultSchema.safeParse(unchanged.result);
    if (checking.success) {
      const afterRename = await readApproval(checking.data.artifactId);
      if ('automaticChecks' in afterRename) {
        expect(afterRename.automaticChecks?.consents.some(consent => consent.decision === 'pending')).not.toBe(true);
      }
      if (afterRename.status === 'open' && 'automaticChecks' in afterRename
        && afterRename.automaticChecks?.humanApprovalRequired && !afterRename.automaticChecks.humanDecision) {
        await approveCommand(checking.data.artifactId);
      }
      await waitFor(async () => (await readApproval(checking.data.artifactId)).status === 'executed',
        { context: 'Renamed shared child reuses consent', failFast: true });
    } else expect(unchanged).toMatchObject({ result: { exitCode: 0 } });
    const originalRuns = await runs();
    expect(originalRuns).toHaveLength(2);
    const run = await actor.execute('workflow.run.get', { runId: originalRuns[0]!.id });
    expect(run.ok, JSON.stringify(run)).toBe(true);
    if (!run.ok) throw new Error(run.errorCode);
    expect(WorkflowRunGetResultV1Schema.parse(run.result).acceptedContext.machineId).toBe(actorMachine.target.machineId);

    const editedPrompt = `Review the changed request. SHARED_CHILD_EDIT_${randomUUID()}`;
    const edited = await author.executeAsPerson('workflow.definition.edit', { definitionId: child.definitionId,
      expectedRevision: renamedRevision, ops: [{ kind: 'set_step_prompt', blockId: 'review', text: editedPrompt }] });
    expect(edited.ok, JSON.stringify(edited)).toBe(true);
    if (!edited.ok) throw new Error(edited.errorCode);
    expect(WorkflowDefinitionEditResultV1Schema.parse(edited.result).revision).not.toEqual(renamedRevision);
    expect(await author.execute('workflow.definition.get', { definitionId: root.definitionId }))
      .toMatchObject({ ok: true, result: { revision: root.revision } });
    const next = await invoke();
    expect(next.ok, JSON.stringify(next)).toBe(true);
    if (!next.ok) throw new Error(next.errorCode);
    const reask = ActionApprovalRequestCreatedResultSchema.parse(next.result);
    expect(await readApproval(reask.artifactId)).toMatchObject({ automaticChecks: { phase: 'consent', consents: [
      expect.objectContaining({ decision: 'pending', review: { reason: 'steps', changedSteps: [
        expect.objectContaining({ sourceKey: child.definitionId, blockId: 'review' }),
      ] } }),
    ] } });
    expect((await runs()).map(item => item.id)).toEqual(originalRuns.map(item => item.id));
    expect((await readFakeClaudeLogEvents(agentLogPath)).filter(event => event.type === 'sdk_stdin'
      && typeof event.userText === 'string' && event.userText.includes(editedPrompt))).toEqual([]);
    expect(await actor.executeAsPerson('approval.request.decide', { artifactId: reask.artifactId, decision: 'reject' }))
      .toMatchObject({ ok: true });
  });
});
