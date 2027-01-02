import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chromium, expect as uiExpect, type Browser } from '@playwright/test';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { buildPluginAppPageRoutePath } from '../../../../apps/ui/sources/components/plugins/pages/pluginAppPageRoutePath';

import { SessionMessageSendResultV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { TeamInvitationAcceptResultV1Schema, TeamInvitationCreateResultV1Schema } from '@happier-dev/protocol/teams/invitation';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';
import { DEPLOYMENT_DEPLOY_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { WorkflowDefinitionCreateResultV1Schema, WorkflowRunGetResultV1Schema,
  WorkflowRunListResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { WorkflowTriggerListResultV1Schema, WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { WorkflowEventsListOutputV1Schema } from '@happier-dev/protocol/actions/specs/workflowEvents';
import { AutomationEligibleEventCatalogEntryV1Schema } from '@happier-dev/protocol/daemon/automationEligibleEvents';
import { PluginEventAutomationSetupResultV1Schema } from '@happier-dev/protocol/automations/automationEventSetupResultV1';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1, HEALTH_CHECK_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { savedEnvironmentHealthResultsSchema } from '../../../plugins/machine-services/src/healthResultProjection';
import { AutomationV3RunListResponseSchema, buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import { HomeGovernancePolicyProjectionV1Schema, HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { createOwnServerDockerBoundary } from '../../../../apps/cli/src/deployments/targets/ownServer/ownServerDeployment.testkit';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { prepareAutomationsEverywhereDeployment } from '../../src/testkit/automationsEverywhereDeployment';
import { hasAutomaticCheckPhase } from '../../src/testkit/automationPending';
import { waitFor } from '../../src/testkit/timing';
import { fetchJson } from '../../src/testkit/http';
import { createIsolatedFakeClaudeControlShim, FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS } from '../../src/testkit/fakeClaude';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { resolveUiWebExportBeforeAllTimeoutMs, ensureUiWebExportBuilt, startExistingUiWebExport } from '../../src/testkit/process/uiWebExport';
import type { StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';
import { gotoDomContentLoadedWithRetries, waitForAuthenticatedRouteUi } from '../../src/testkit/uiE2e/pageNavigation';
import { buildExternalTicketAutomationFixture, installExternalTicketAutomationFixture } from '../../src/testkit/pluginPlatform/externalTicketAutomationFixture';

// PROGRAM §8, Plan 04 U6. V writes this journey; D consumes it. The first
// missing producer stops this single journey rather than masking later legs.
describe('Automations everywhere: composed ship journey', () => {
  let fixture: TeamSetupFFixture | undefined;
  let healthEndpoint: ReturnType<typeof createServer> | undefined;
  let ui: StartedUiWeb | undefined;
  let browser: Browser | undefined;
  let testDir: string;
  let webDist: string;
  const ticketPluginId = 'fixture.external-authoring';
  let preparedTicket: Awaited<ReturnType<typeof buildExternalTicketAutomationFixture>>;
  const webEnv = {
    ...process.env,
    EXPO_PUBLIC_DEBUG: '1',
    HAPPIER_E2E_UI_WEB_EXPORT_NO_MINIFY: process.env.HAPPIER_E2E_UI_WEB_EXPORT_NO_MINIFY ?? '1',
  };

  beforeAll(async () => {
    // Finish Metro before enrolling the actors. The static server gets the test Home at runtime.
    testDir = await mkdtemp(join(tmpdir(), 'ae-journey-'));
    const started = performance.now();
    webDist = process.env.HAPPIER_E2E_AUTOMATIONS_WEB_DIST_DIR
      ?? await ensureUiWebExportBuilt({ testDir: join(testDir, 'ui'), env: webEnv });
    console.info(`[automations journey] completed: export the App (${Math.round(performance.now() - started)} ms)`);
  }, resolveUiWebExportBeforeAllTimeoutMs(webEnv));

  beforeAll(async () => {
    const started = performance.now();
    preparedTicket = await buildExternalTicketAutomationFixture(testDir, ticketPluginId);
    console.info(`[automations journey] completed: build the external ticket plugin (${Math.round(performance.now() - started)} ms)`);
  }, 1_800_000);

  async function checkPlainAgentReply(
    account: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>,
    sessionId: string,
  ) {
    await account.withPersonActionClient(async execute => {
      const sent = await execute('session.message.send', {
        sessionId, message: 'Confirm the release journey reaches the enrolled Agent.', reply: 'none',
      });
      if (!sent.ok) throw new Error(`Release journey Agent turn refused (${sent.errorCode})`);
      expect(SessionMessageSendResultV1Schema.parse(sent.result).status).toBe('accepted');
      await waitFor(async () => {
        const response = await execute('session.transcript.get', { sessionId, roles: ['assistant'] });
        if (!response.ok) throw new Error(`Release journey transcript refused (${response.errorCode})`);
        return SessionTranscriptGetSemanticSuccessSchema.parse(response.result).items
          .some(item => item.text?.includes('FAKE_CLAUDE_OK_'));
      }, { timeoutMs: FAKE_CLAUDE_OBSERVATION_TIMEOUT_MS, context: 'Release journey Agent reply reaches the person' });
    }, { confirmation: 'direct', surface: 'coreAction' });
  }

  afterEach(async () => {
    await browser?.close();
    browser = undefined;
    await ui?.stop();
    ui = undefined;
    await fixture?.stop();
    fixture = undefined;
    if (healthEndpoint) await new Promise<void>((resolve, reject) =>
      healthEndpoint!.close(error => error ? reject(error) : resolve()));
    healthEndpoint = undefined;
  }, 0);

  it('AE.journey shares defaults, checks actor deploys, and authors from live Events', async ({ onTestFailed }) => {
    const journeyStartedAt = performance.now();
    let stageStartedAt = journeyStartedAt;
    let stage = 'start Home and enroll the actors';
    const reportStage = (outcome: 'completed' | 'failed') => {
      const now = performance.now();
      console.info(`[automations journey] ${outcome}: ${stage} (${Math.round(now - stageStartedAt)} ms, ${Math.round(now - journeyStartedAt)} ms total)`);
      stageStartedAt = now;
    };
    const startStage = (next: string) => {
      reportStage('completed');
      stage = next;
    };
    onTestFailed(() => reportStage('failed'));
    const toolsDir = join(testDir, 'tools');
    const docker = await createOwnServerDockerBoundary(toolsDir);
    fixture = await startTeamSetupFFixture({ testDir,
      dbProvider: 'postgres', observeActionRequests: true,
      serverEnv: {
        HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'e2ee',
      } });
    const homeOwner = await fixture.createAccount('Home administrator');
    const outsider = await fixture.createAccount('Outside the Team');
    const homeClaim = await fixture.claimHomeOwner(homeOwner);
    expect(homeClaim.result.status).toBe('claimed');
    const governance = await homeOwner.executeAsPerson('home.governance.get', {});
    if (!governance.ok) throw new Error(`Home governance: ${governance.errorCode}`);
    const home = HomeGovernanceProjectionV1Schema.parse(governance.result);
    const widened = await homeOwner.executeAsPerson('home.policy.set', {
      expectedRevision: home.policy.revision,
      confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' },
    });
    if (!widened.ok) throw new Error(`Home authentication policy: ${widened.errorCode}`);
    HomeGovernancePolicyProjectionV1Schema.parse(widened.result);
    // The deployment Watcher crosses Accounts through B's directly shared Machine.
    const a = await fixture.createAccount('A', { encryptionMode: 'plain' });
    const b = await fixture.createAccount('B', { encryptionMode: 'plain' });
    const agent = await createIsolatedFakeClaudeControlShim({
      testDir, invocationId: 'release-journey', captureEnvironmentKeys: [], logFullStdin: false,
    });
    const bMachine = await fixture.prepareSessionControl(b, { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      HAPPIER_CLAUDE_PATH: agent.executablePath, PATH: `${toolsDir}${delimiter}${process.env.PATH ?? ''}` } })();
    await checkPlainAgentReply(b, bMachine.sessionControl.sessionId);

    const createdTeam = await homeOwner.executeAsPerson('teams.create', { v: 1, initialOwnerAccountId: readAccountIdFromToken(a.credentials.token), name: 'Release team', requestKey: randomUUID() });
    expect(createdTeam.ok, JSON.stringify(createdTeam)).toBe(true);
    if (!createdTeam.ok) throw new Error(`Team creation: ${createdTeam.errorCode}`);
    const team = TeamCreationResultV1Schema.parse(createdTeam.result);
    const invitation = await a.executeAsPerson('teams.invitations.create', { v: 1, teamId: team.id,
      role: 'admin', historyAccess: 'from_membership', recipientEmail: null, requestKey: randomUUID() });
    expect(invitation).toMatchObject({ ok: true });
    if (!invitation.ok) throw new Error(`Invitation: ${invitation.errorCode}`);
    const { joinUrl } = TeamInvitationCreateResultV1Schema.parse(invitation.result);
    if (!joinUrl) throw new Error('Invitation has no join URL');
    const joined = await b.executeAsPerson('teams.invitations.accept', { v: 1, token: new URL(joinUrl).pathname.split('/').at(-1) });
    expect(joined).toMatchObject({ ok: true });
    if (!joined.ok) throw new Error(`Team join: ${joined.errorCode}`);
    TeamInvitationAcceptResultV1Schema.parse(joined.result);

    const created = await a.executeReviewed('projects.sources.create', { serverId: fixture.serverId,
      name: 'P', requestKey: randomUUID() });
    expect(created).toMatchObject({ ok: true });
    if (!created.ok) throw new Error(`Project creation: ${created.errorCode}`);
    const source = ProjectSourcesReadOutputV1Schema.parse(created.result);
    if (!source.ok) throw new Error(`Project creation: ${source.error}`);
    const moved = await a.executeReviewed('projects.sources.update', { serverId: fixture.serverId,
      sourceId: source.source.id, expectedRevision: source.source.revision,
      patch: { owner: { kind: 'team', teamId: team.id } } });
    expect(moved).toMatchObject({ ok: true });
    if (!moved.ok) throw new Error(`Move to Team: ${moved.errorCode}`);
    const shared = ProjectSourcesReadOutputV1Schema.parse(moved.result);
    if (!shared.ok) throw new Error(`Move to Team: ${shared.error}`);

    const profile = await a.executeAsPerson('actions.policy.set', { profileChange: {
      kind: 'create', profile: { name: 'Release approvals' },
    } });
    expect(profile).toMatchObject({ ok: true });
    if (!profile.ok) throw new Error(`Profile creation: ${profile.errorCode}`);
    const result = ActionPolicyOutputSchemas['actions.policy.set'].parse(profile.result);
    if (!('profileChange' in result) || !('id' in result.profileChange)
      || typeof result.profileChange.id !== 'string') {
      throw new Error('Profile create did not return its Artifact identity');
    }
    const profileId = result.profileChange.id;
    const granted = await a.executeReviewed('artifact.access.grants.set', { artifactId: profileId,
      principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' });
    expect(granted).toMatchObject({ ok: true });
    const changed = await a.executeReviewed('projects.sources.update', { serverId: fixture.serverId,
      sourceId: shared.source.id, expectedRevision: shared.source.revision,
      patch: { sessionDefaults: { expectedRevision: 'absent', defaults: { approvalProfileId: profileId } } } });
    // D16: this must be admitted at the Project Source owner, never saved as
    // A's personal preference or accepted only in a renderer's local state.
    expect(changed).toMatchObject({ ok: true });
    if (!changed.ok) throw new Error(`Project default: ${changed.errorCode}`);
    const readByB = await b.execute('projects.sources.read', { serverId: fixture.serverId, sourceId: shared.source.id });
    expect(readByB).toMatchObject({ ok: true, result: {
      sessionDefaults: { defaults: { approvalProfileId: profileId } },
    } });
    // C9/D16: B chooses the same shared Artifact identity through the public
    // profile read, rather than receiving an A-only default that B cannot use.
    startStage('read B’s profile defaults');
    const choices = await b.execute('actions.policy.get', { profiles: true }, { surface: 'mcp', authority: 'account_automation' });
    expect(choices).toMatchObject({ ok: true });
    if (!choices.ok) throw new Error(`Member profile discovery: ${choices.errorCode}`);
    const listedProfiles = ActionPolicyOutputSchemas['actions.policy.get'].parse(choices.result);
    if (!('profiles' in listedProfiles)) throw new Error('Profile discovery returned an Action policy row');
    expect(listedProfiles.profiles).toEqual(expect.arrayContaining([expect.objectContaining({ id: profileId })]));

    const opened = await b.execute('session.spawn_new', {
      executionTarget: bMachine.target,
      directory: { kind: 'path', path: bMachine.workspaceDir },
      projectContext: { sourceRef: { serverId: fixture.serverId, sourceId: shared.source.id } },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
      terminal: { mode: 'plain' },
    });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(`Session on P: ${opened.errorCode}`);
    const session = SessionSpawnNewActionResultV1Schema.parse(opened.result);
    expect(session.type).toBe('success');
    if (session.type !== 'success') throw new Error('Session on P did not start');
    expect(await b.readSessionMetadata(session.sessionId)).toMatchObject({
      approvalProfileId: profileId, approvalProfileTeamOrGroupDerived: true,
      machineId: bMachine.target.machineId,
    });

    const appChoices = await b.executeAsPerson('actions.policy.get', { profiles: true });
    expect(appChoices).toMatchObject({ ok: true, result: { profiles: expect.arrayContaining([
      expect.objectContaining({ id: profileId, access: 'view' }),
    ]) } });

    const outsiderChoices = await outsider.execute('actions.policy.get', { profiles: true },
      { surface: 'mcp', authority: 'account_automation' });
    expect(outsiderChoices).toMatchObject({ ok: true, result: { profiles: [] } });

    startStage('share B’s Machine with the two intended actors');
    const grantedMachine = await b.executeAsPerson('machines.access.grant.set', { ...bMachine.target,
      principal: { kind: 'account', accountId: readAccountIdFromToken(a.credentials.token) }, level: 'admin' });
    expect(grantedMachine, JSON.stringify(grantedMachine)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const sourceOwnerMachineGrant = await b.executeAsPerson('machines.access.grant.set', { ...bMachine.target,
      principal: { kind: 'team', teamId: team.id }, level: 'view' });
    expect(sourceOwnerMachineGrant, JSON.stringify(sourceOwnerMachineGrant)).toMatchObject({ ok: true, result: { kind: 'saved' } });
    const deployInput = await prepareAutomationsEverywhereDeployment({ serverId: fixture.serverId,
      projectSourceId: shared.source.id, name: 'Production', protection: 'production', machine: bMachine, docker,
      invoke: async (actionId, input) => {
        const result = await a.executeReviewed(actionId, input, {
          externalActionTarget: { kind: 'machine', machineId: bMachine.target.machineId },
        });
        if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
        return result.result;
      } });
    const createdChecks = await a.executeReviewed('workflow.definition.create', { definitionId: randomUUID(),
      metadata: { title: 'Release checks' }, definition: { version: 1, blocks: [
        { kind: 'action', id: 'release-check', actionId: 'machines.command.run', input: {
          command: { kind: 'literal', value: process.platform === 'win32'
            ? 'if exist .release-check-passed (exit /b 0) else (exit /b 7)'
            : 'test -f .release-check-passed' },
        } },
      ] } });
    expect(createdChecks.ok).toBe(true);
    if (!createdChecks.ok) throw new Error(createdChecks.errorCode);
    const checks = WorkflowDefinitionCreateResultV1Schema.parse(createdChecks.result);
    expect(await a.executeReviewed('artifact.access.grants.set', { artifactId: checks.definitionId,
      principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' })).toMatchObject({ ok: true });
    const linked = await a.executeReviewed('workflow.trigger.add', { workflow: checks.definitionId, visibleTeamId: team.id,
      // The author reviews the command check when linking it. The actor still chooses whether it may run.
      actionApproval: 'automatic',
      project: { machineId: bMachine.target.machineId, directory: bMachine.workspaceDir },
      trigger: { kind: 'action', phase: 'before', mode: 'wait', onFailure: 'ask', enabled: true,
        actionIds: [DEPLOYMENT_DEPLOY_ACTION_ID_V1], subject: { kind: 'environment',
          serverId: fixture.serverId, environmentId: deployInput.environmentId } } });
    expect(linked.ok).toBe(true);
    if (!linked.ok) throw new Error(linked.errorCode);
    const trigger = WorkflowTriggerWriteResultV1Schema.parse(linked.result);
    const agentAction = (actionId: typeof DEPLOYMENT_DEPLOY_ACTION_ID_V1 | 'approval.request.get', input: unknown) =>
      fixture!.executeSessionMcpAction(b, { sessionId: session.sessionId, logPath: agent.logPath }, actionId, input);
    const beginDeploy = async () => {
      const invoked = await agentAction(DEPLOYMENT_DEPLOY_ACTION_ID_V1, deployInput);
      expect(invoked.ok, JSON.stringify(invoked)).toBe(true);
      if (!invoked.ok) throw new Error(invoked.errorCode);
      return ActionApprovalRequestCreatedResultSchema.parse(invoked.result);
    };
    const approval = async (artifactId: string) => {
      const read = await b.execute('approval.request.get', { artifactId });
      expect(read.ok).toBe(true);
      if (!read.ok) throw new Error(read.errorCode);
      return ApprovalRequestGetResultV1Schema.parse(read.result).request;
    };
    startStage('review B’s Release checks consent');
    const pending = await beginDeploy();
    expect(await approval(pending.artifactId)).toMatchObject({ status: 'open', automaticChecks: {
      phase: 'consent', humanApprovalRequired: true,
      consents: [expect.objectContaining({ automationId: trigger.set.automationId, triggerId: trigger.triggerId, decision: 'pending' })],
    } });
    await b.withPersonActionClient(async execute => {
      const allowed = await execute('approval.request.decide', { artifactId: pending.artifactId, decision: 'approve',
        triggerConsent: { automationId: trigger.set.automationId, triggerId: trigger.triggerId, decision: 'allow' } });
      expect(allowed, JSON.stringify(allowed)).toMatchObject({ ok: true });
      expect(await approval(pending.artifactId)).toMatchObject({ status: 'open', automaticChecks: {
        phase: 'consent', humanApprovalRequired: true,
        consents: [expect.objectContaining({ automationId: trigger.set.automationId, triggerId: trigger.triggerId, decision: 'allow' })],
      } });
      const approved = await execute('approval.request.decide', { artifactId: pending.artifactId, decision: 'approve' });
      expect(approved, JSON.stringify(approved)).toMatchObject({ ok: true });
    });
    let failedCheck = await approval(pending.artifactId);
    await waitFor(async () => {
      failedCheck = await approval(pending.artifactId);
      return hasAutomaticCheckPhase(failedCheck, 'override');
    }, { failFast: true, context: 'Release checks fail on the acting Machine and request a human override' }).catch(cause => {
      const phase = 'automaticChecks' in failedCheck ? failedCheck.automaticChecks?.phase : undefined;
      throw new Error(JSON.stringify({ status: failedCheck.status, phase, execution: failedCheck.execution?.ok }), { cause });
    });
    expect(failedCheck).toMatchObject({ automaticChecks: { results: [
      expect.objectContaining({ outcome: 'failed', reason: expect.any(String) }),
    ] } });
    if (!('automaticChecks' in failedCheck) || !failedCheck.automaticChecks) throw new Error('Missing check results');
    const failedReason = failedCheck.automaticChecks.results.find(result => result.outcome === 'failed')?.reason;
    expect(failedReason).toEqual(expect.any(String));
    if (!failedReason) throw new Error('Failed Release checks have no safe reason');
    const actorRuns = await b.execute('workflow.run.list', { sourceArtifactId: checks.definitionId, starter: 'current_account' });
    expect(actorRuns.ok).toBe(true);
    if (!actorRuns.ok) throw new Error(actorRuns.errorCode);
    const runs = WorkflowRunListResultV1Schema.parse(actorRuns.result).runs;
    expect(runs).toHaveLength(1);
    const checkRunId = runs[0]!.id;
    const checkRun = await b.execute('workflow.run.get', { runId: checkRunId });
    expect(checkRun.ok).toBe(true);
    if (!checkRun.ok) throw new Error(checkRun.errorCode);
    expect(WorkflowRunGetResultV1Schema.parse(checkRun.result).acceptedContext.machineId).toBe(bMachine.target.machineId);
    expect(await a.execute('workflow.run.get', { runId: checkRunId })).toMatchObject({ ok: false, errorCode: 'run_not_found' });
    expect(await b.executeAsPerson('approval.request.decide', { artifactId: pending.artifactId, decision: 'reject' }))
      .toMatchObject({ ok: true });
    expect(await approval(pending.artifactId)).toMatchObject({ status: 'rejected' });
    const agentRead = await agentAction('approval.request.get', { artifactId: pending.artifactId });
    expect(agentRead.ok, JSON.stringify(agentRead)).toBe(true);
    if (!agentRead.ok) throw new Error(agentRead.errorCode);
    expect(ApprovalRequestGetResultV1Schema.parse(agentRead.result).request)
      .toMatchObject({ status: 'rejected', automaticChecks: { results: [
        expect.objectContaining({ outcome: 'failed', reason: failedReason }),
      ] } });
    expect((await docker.readInvocations()).filter(call => call.args[0] === 'compose' && call.args.includes('up'))).toEqual([]);

    await writeFile(join(bMachine.workspaceDir, '.release-check-passed'), 'fixed');
    startStage('retry B’s deployment after fixing the Release check');
    const retried = await beginDeploy();
    expect(await b.executeAsPerson('approval.request.decide', { artifactId: retried.artifactId, decision: 'approve' }))
      .toMatchObject({ ok: true });
    await waitFor(async () => (await approval(retried.artifactId)).status === 'executed',
      { failFast: true, context: 'Passing Release checks settle B agent deployment' });
    expect(await approval(retried.artifactId)).toMatchObject({ execution: { ok: true } });
    await waitFor(async () => (await docker.readInvocations())
      .filter(call => call.args[0] === 'compose' && call.args.includes('up')).length === 1,
    { failFast: true, context: 'Deliberate retry passes Release checks and deploys exactly once' });

    // R5: observe the deployment owner's settled receipt Event. An immediate
    // after-Action return must never stand in for a failed deployment.
    startStage('configure the failed deployment Event');
    const catalog = await b.execute('workflow.events.list', bMachine.target);
    expect(catalog.ok).toBe(true);
    if (!catalog.ok) throw new Error(catalog.errorCode);
    const failedEvent = DEPLOYMENT_RECEIPT_EVENT_REFS_V1.failed;
    const selected = AutomationEligibleEventCatalogEntryV1Schema.parse(
      WorkflowEventsListOutputV1Schema.parse(catalog.result).events.find(row =>
        row.event.identity.pluginId === failedEvent.pluginId && row.event.identity.localId === failedEvent.localId));
    expect(selected.observationBinding).toBeDefined();
    if (!selected.observationBinding) throw new Error('Deployment failure Event has no observer assignment');
    const setup = await b.execute('action.invoke', { action: selected.setupAction.identity,
      expectedContributorOccurrenceId: selected.setupAction.occurrenceId,
      input: { v: 1, serverId: fixture.serverId, environmentId: deployInput.environmentId } },
    { presentUserConfirmation: { actionId: 'action.invoke' }, externalActionTarget: {
      kind: 'machine', machineId: bMachine.target.machineId,
      project: { machineId: bMachine.target.machineId, directory: bMachine.workspaceDir },
    } });
    expect(setup.ok).toBe(true);
    if (!setup.ok) throw new Error(setup.errorCode);
    const configured = PluginEventAutomationSetupResultV1Schema.parse(setup.result);
    const diagnosis = await b.executeReviewed('workflow.trigger.add', {
      display: { name: 'Diagnose failed Production deployment', description: null },
      target: { kind: 'inline', definition: { version: 1,
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'diagnose', document: {
          text: 'Diagnose the failed Production deployment.', references: [], attachments: [],
        }, input: [], result: { kind: 'text' } }],
      } },
      project: { machineId: bMachine.target.machineId, directory: bMachine.workspaceDir },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: selected.event.identity,
        sourceInstanceId: configured.sourceInstanceId, sourceContractVersion: configured.sourceContractVersion,
        sourceConfig: configured.sourceConfig, displayLabel: configured.displayLabel,
        observationTransport: { kind: 'checkpointedPull', watcherMaterializationRef: selected.observationBinding.materializationRef },
        filter: null, maximumObservationAgeMs: null },
    });
    expect(diagnosis.ok, JSON.stringify(diagnosis)).toBe(true);
    if (!diagnosis.ok) throw new Error(diagnosis.errorCode);
    const diagnoseTrigger = WorkflowTriggerWriteResultV1Schema.parse(diagnosis.result);
    const automationRuns = async (automationId: string, owner = b) => {
      const response = await fetchJson<unknown>(`${fixture!.server.baseUrl}/v3/automations/${encodeURIComponent(automationId)}/runs`, {
        headers: { Authorization: `Bearer ${owner.credentials.token}`,
          ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) },
      });
      expect(response.status).toBe(200);
      return AutomationV3RunListResponseSchema.parse(response.data).runs;
    };
    const diagnoseRuns = () => automationRuns(diagnoseTrigger.set.automationId);
    expect(await diagnoseRuns()).toEqual([]);

    // D9: an omitted subject listens to saved health failures across A's
    // resources. Only the external HTTP endpoint is substituted.
    startStage('create A’s health Watcher and notify Workflow');
    let healthy = true;
    healthEndpoint = createServer((_request, response) => {
      response.statusCode = healthy ? 200 : 503;
      response.end();
    });
    await new Promise<void>(resolve => healthEndpoint!.listen(0, '127.0.0.1', resolve));
    const healthAddress = healthEndpoint.address();
    if (!healthAddress || typeof healthAddress === 'string') throw new Error('Health endpoint unavailable');
    const aMachine = await fixture.prepareSessionControl(a, { env: { HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
      PATH: `${toolsDir}${delimiter}${process.env.PATH ?? ''}` } })();
    const ops = aMachine.sessionControl;
    await checkPlainAgentReply(a, ops.sessionId);
    expect(await a.execute('session.title.set', { sessionId: ops.sessionId, title: '#ops' }))
      .toMatchObject({ ok: true });
    const aSourceResult = await a.executeReviewed('projects.sources.create', { serverId: fixture.serverId,
      name: 'A health project', requestKey: randomUUID() });
    expect(aSourceResult.ok).toBe(true);
    if (!aSourceResult.ok) throw new Error(aSourceResult.errorCode);
    const aSource = ProjectSourcesReadOutputV1Schema.parse(aSourceResult.result);
    if (!aSource.ok) throw new Error(aSource.error);
    const aEnvironment = await prepareAutomationsEverywhereDeployment({ serverId: fixture.serverId,
      projectSourceId: aSource.source.id, name: 'A health environment', machine: aMachine, docker,
      invoke: async (actionId, input) => {
        const result = await a.executeReviewed(actionId, input, {
          externalActionTarget: { kind: 'machine', machineId: aMachine.target.machineId },
        });
        if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
        return result.result;
      } });
    const aCatalog = await a.execute('workflow.events.list', aMachine.target);
    expect(aCatalog.ok).toBe(true);
    if (!aCatalog.ok) throw new Error(aCatalog.errorCode);
    const healthEvent = AutomationEligibleEventCatalogEntryV1Schema.parse(
      WorkflowEventsListOutputV1Schema.parse(aCatalog.result).events.find(row =>
        row.event.identity.pluginId === HEALTH_CHECK_EVENT_REFS_V1.failed.pluginId
        && row.event.identity.localId === HEALTH_CHECK_EVENT_REFS_V1.failed.localId));
    if (!healthEvent.observationBinding) throw new Error('Health observer assignment unavailable');
    const invokeHealth = async (localId: string, input: unknown) => {
      const result = await a.execute('action.invoke', { action: { pluginId: healthEvent.event.identity.pluginId, localId }, input },
        { presentUserConfirmation: { actionId: 'action.invoke' }, externalActionTarget: {
          kind: 'machine', machineId: aMachine.target.machineId,
          project: { machineId: aMachine.target.machineId, directory: aMachine.workspaceDir },
        } });
      if (!result.ok) throw new Error(`${localId}: ${result.errorCode}`);
      return result.result;
    };
    const savedHealth = PluginEventAutomationSetupResultV1Schema.parse(await invokeHealth('health/setup', {
      v: 1, subject: { kind: 'environment', environmentId: aEnvironment.environmentId },
      checks: [{ checkId: 'external', kind: { pluginId: healthEvent.event.identity.pluginId, localId: 'http' },
        binding: { kind: 'healthCheck' }, config: { endpoint: `http://127.0.0.1:${healthAddress.port}`, expectStatus: 200 },
        periodMs: 1000, consecutiveFailuresBeforeAlerting: 1 }],
    }));
    const transport = { kind: 'checkpointedPull' as const,
      watcherMaterializationRef: healthEvent.observationBinding.materializationRef };
    const watcher = await a.executeReviewed('workflow.trigger.add', { observationOnly: {
      kind: 'observationOnly',
      deploymentEnvironment: { serverId: fixture.serverId, projectSourceId: aSource.source.id,
        environmentId: aEnvironment.environmentId },
    },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: HEALTH_CHECK_EVENT_REFS_V1.status,
        sourceInstanceId: savedHealth.sourceInstanceId, sourceContractVersion: savedHealth.sourceContractVersion,
        sourceConfig: savedHealth.sourceConfig, displayLabel: savedHealth.displayLabel,
        observationTransport: transport, filter: null, maximumObservationAgeMs: null } });
    if (!watcher.ok) throw new Error('Save Environment Watcher: ' + watcher.errorCode);
    const watcherId = WorkflowTriggerWriteResultV1Schema.parse(watcher.result).triggerId;
    if (!watcherId) throw new Error('The saved Environment Watcher did not return its trigger ID');
    const anyHealth = PluginEventAutomationSetupResultV1Schema.parse(await invokeHealth(healthEvent.setupAction.identity.localId,
      { v: 1, serverId: fixture.serverId }));
    const notification = 'A saved health check failed; investigate in #ops.';
    const notify = await a.executeReviewed('workflow.trigger.add', {
      display: { name: 'Any health check fails → message #ops', description: null },
      target: { kind: 'inline', definition: { version: 1, blocks: [{ kind: 'action', id: 'notify-ops',
        actionId: 'session.message.send', input: { sessionId: { kind: 'literal', value: ops.sessionId },
          message: { kind: 'literal', value: notification } } }] } },
      project: { machineId: aMachine.target.machineId, directory: aMachine.workspaceDir },
      trigger: { kind: 'pluginEvent', enabled: true, eventRef: healthEvent.event.identity,
        sourceInstanceId: anyHealth.sourceInstanceId, sourceContractVersion: anyHealth.sourceContractVersion,
        sourceConfig: anyHealth.sourceConfig, displayLabel: anyHealth.displayLabel,
        observationTransport: transport, filter: null, maximumObservationAgeMs: null },
    });
    expect(notify.ok).toBe(true);
    if (!notify.ok) throw new Error(notify.errorCode);
    const notifyTrigger = WorkflowTriggerWriteResultV1Schema.parse(notify.result);
    const notifyRuns = () => automationRuns(notifyTrigger.set.automationId, a);
    const retainedHealth = async (status: 'up' | 'down', after = 0) => {
      const result = await a.executeAsPerson('action.invoke', {
        action: ENVIRONMENT_SAVED_HEALTH_READ_ACTION_REF_V1,
        input: { serverId: fixture.serverId, environmentId: aEnvironment.environmentId, triggerIds: [watcherId] },
      }, { externalActionTarget: { kind: 'machine', machineId: aMachine.target.machineId } });
      if (!result.ok) throw new Error('Read saved Environment Watcher: ' + result.errorCode);
      const results = savedEnvironmentHealthResultsSchema.parse(result.result);
      return results.items.some(item => item.triggerId === watcherId && item.checkId === 'external'
        && item.retained?.result.status === status && item.retained.result.observedAt > after);
    };
    await waitFor(() => retainedHealth('up'), { context: 'A healthy observation is saved before the failure' });
    expect(await notifyRuns()).toEqual([]);
    healthy = false;
    await waitFor(async () => {
      const runs = await notifyRuns();
      expect(runs.length).toBeLessThanOrEqual(1);
      return runs.length === 1 && runs[0]!.state === 'succeeded';
    }, { failFast: true, context: 'An omitted health subject sends one message to #ops' });
    const delivered = await a.execute('session.transcript.get', { sessionId: ops.sessionId, roles: ['user'] });
    expect(delivered.ok, JSON.stringify(delivered)).toBe(true);
    if (!delivered.ok) throw new Error(delivered.errorCode);
    const transcript = SessionTranscriptGetSemanticSuccessSchema.parse(delivered.result);
    expect(transcript.items.filter(message => message.text === notification)).toHaveLength(1);
    const deliveredAt = Date.now();
    await waitFor(() => retainedHealth('down', deliveredAt), { context: 'Repeated down observation does not repeat the transition' });
    expect(await notifyRuns()).toHaveLength(1);

    // D13 and §8.6 use the actual public plugin host and both Events hosts.
    startStage('serve the App');
    ui = await startExistingUiWebExport({
      testDir: join(testDir, 'ui'), distDir: webDist,
      env: { ...webEnv, EXPO_PUBLIC_HAPPIER_SERVER_URL: fixture.server.baseUrl },
    });
    const storageScope = '';
    startStage('launch Chromium and sign in as A');
    browser = await chromium.launch();
    const aPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await installAuthBootstrapStorageSnapshot(aPage, buildAuthBootstrapStorageSnapshot({
      serverUrl: fixture.server.baseUrl, serverIdentityId: fixture.serverId,
      auth: a.auth, mode: 'tokenOnly', storageScope,
    }));
    await gotoDomContentLoadedWithRetries(aPage, `${ui.baseUrl}/settings/features`);
    await waitForAuthenticatedRouteUi({ page: aPage, expectedPathname: '/settings/features',
      requiredTestIds: ['settings-feature-experiments-toggle'] });
    for (const testId of ['settings-feature-experiments-toggle', 'settings-feature-toggle-workflows']) {
      const toggle = aPage.getByRole('switch').filter({ has: aPage.getByTestId(testId) });
      await uiExpect(toggle).toBeVisible();
      if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click();
      await uiExpect(toggle).toHaveAttribute('aria-checked', 'true');
    }
    startStage('install the external ticket plugin');
    const ticket = await installExternalTicketAutomationFixture({ testDir,
      uiBaseUrl: ui.baseUrl, daemon: aMachine.daemon }, ticketPluginId, preparedTicket);
    startStage('create A’s ticket Workflow');
    const ticketWorkflowResult = await a.executeReviewed('workflow.definition.create', { definitionId: randomUUID(),
      metadata: { title: 'Ticket review' }, definition: { version: 1, blocks: [{ kind: 'action', id: 'review',
        actionId: 'actions.policy.get', input: { profiles: { kind: 'literal', value: true } } }] } });
    expect(ticketWorkflowResult.ok).toBe(true);
    if (!ticketWorkflowResult.ok) throw new Error(ticketWorkflowResult.errorCode);
    const ticketWorkflow = WorkflowDefinitionCreateResultV1Schema.parse(ticketWorkflowResult.result);
    const { installationId } = MachineInstallationIdentityV1Schema.parse(
      JSON.parse(await readFile(join(aMachine.homeDir, 'installation-identity.json'), 'utf8')),
    );
    const ticketPath = buildPluginAppPageRoutePath({
      pluginId: ticket.pluginId, localId: 'tickets',
      machine: { ...aMachine.target, installationId },
    });
    startStage('open the Machine-addressed ticket page');
    await gotoDomContentLoadedWithRetries(aPage, new URL(ticketPath, ticket.pageUrl).href);
    await aPage.getByTestId('external-ticket-picker').click();
    await aPage.getByText('Fix the checkout', { exact: true }).click();
    startStage('link the ticket Workflow in the plugin page');
    const section = aPage.getByTestId('external-ticket-automations');
    await uiExpect(section).toBeVisible();
    await section.getByRole('button', { name: 'Link workflow', exact: true }).click();
    await aPage.getByPlaceholder('Find a workflow').fill('Ticket review');
    await aPage.getByText('Ticket review', { exact: true }).last().click();
    await aPage.getByTestId('resource-link-when.trigger').click();
    await aPage.getByText('Before each Close ticket', { exact: true }).click();
    await aPage.getByTestId('resource-link-submit').click();
    const readTicketTriggers = async () => {
      const result = await a.execute('workflow.trigger.list', { workflow: ticketWorkflow.definitionId });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      return WorkflowTriggerListResultV1Schema.parse(result.result).sets;
    };
    await waitFor(async () => (await readTicketTriggers()).length === 1,
      { context: 'Public plugin section links the before-Action trigger' });
    const ticketSet = (await readTicketTriggers())[0]!;
    expect(ticketSet.triggers).toContainEqual(expect.objectContaining({ kind: 'action', phase: 'before',
      actionIds: [ticket.closeActionId], subject: { kind: 'plugin', serverId: fixture.serverId,
        pluginId: ticket.pluginId, subjectKindId: ticket.subjectKindId, identity: { ticketId: ticket.ticketId } } }));
    startStage('close the ticket and wait for the before-Action Run');
    await aPage.getByTestId('external-ticket-close').click();
    await waitFor(async () => {
      const runs = await automationRuns(ticketSet.automationId, a);
      expect(runs.length).toBeLessThanOrEqual(1);
      return runs.length === 1 && runs[0]!.state === 'succeeded';
    }, { failFast: true, context: 'Public plugin Action runs its qualified before-trigger' });

    startStage('read A’s Events');
    await gotoDomContentLoadedWithRetries(aPage, `${ui.baseUrl}/workflows`);
    await aPage.getByTestId('workflows-column:view:events').click();
    await uiExpect(aPage.getByText(healthEvent.event.title, { exact: true }).last()).toBeVisible();
    await uiExpect(aPage.getByText('Ticket review', { exact: true }).last()).toBeVisible();
    await aPage.context().close();
    startStage('sign in as B and open the live Events companion');
    const bPage = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await installAuthBootstrapStorageSnapshot(bPage, buildAuthBootstrapStorageSnapshot({
      serverUrl: fixture.server.baseUrl, serverIdentityId: fixture.serverId,
      auth: b.auth, mode: 'tokenOnly', storageScope,
    }));
    await gotoDomContentLoadedWithRetries(bPage, `${ui.baseUrl}/settings/features`);
    await waitForAuthenticatedRouteUi({ page: bPage, expectedPathname: '/settings/features',
      requiredTestIds: ['settings-feature-experiments-toggle'] });
    for (const testId of ['settings-feature-experiments-toggle', 'settings-feature-toggle-workflows']) {
      const toggle = bPage.getByRole('switch').filter({ has: bPage.getByTestId(testId) });
      await uiExpect(toggle).toBeVisible();
      if (await toggle.getAttribute('aria-checked') !== 'true') await toggle.click();
      await uiExpect(toggle).toHaveAttribute('aria-checked', 'true');
    }
    const draftResult = await b.execute('workflow.definition.create', { definitionId: randomUUID(),
      metadata: { title: 'Production response' },
      schedule: { project: { machineId: bMachine.target.machineId, directory: bMachine.workspaceDir }, triggers: [] },
      definition: { version: 1, blocks: [{ kind: 'action', id: 'response',
        actionId: 'actions.policy.get', input: { profiles: { kind: 'literal', value: true } } }] } });
    expect(draftResult.ok).toBe(true);
    if (!draftResult.ok) throw new Error(draftResult.errorCode);
    const draftWorkflow = WorkflowDefinitionCreateResultV1Schema.parse(draftResult.result);
    const readDraftTriggers = async () => {
      const result = await b.execute('workflow.trigger.list', { workflow: draftWorkflow.definitionId });
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error(result.errorCode);
      return WorkflowTriggerListResultV1Schema.parse(result.result).sets.flatMap(set => set.triggers);
    };
    expect(await readDraftTriggers()).toEqual([]);
    await gotoDomContentLoadedWithRetries(bPage, `${ui.baseUrl}/workflows/${draftWorkflow.definitionId}`);
    await bPage.getByTestId('workflow-editor-view:steps').filter({ visible: true }).click();
    await uiExpect(bPage.getByTestId('workflow-editor-steps-presentation')).toBeVisible();
    await bPage.getByRole('button', { name: 'Live events', exact: true }).click();
    const companion = bPage.getByTestId('workflow-editor-live-events');
    await uiExpect(companion.getByTestId('workflow-editor-live-events:listening:live')).toBeVisible();

    // The companion must be listening when the receipt settles. The retained
    // observer Event is a separate row with its own authoring action.
    startStage('force B’s deployment failure and wait for its diagnosis Session');
    await docker.setActivationCommandFailure(true);
    const forced = await beginDeploy();
    expect(await b.executeAsPerson('approval.request.decide', { artifactId: forced.artifactId, decision: 'approve' }))
      .toMatchObject({ ok: true });
    await waitFor(async () => {
      const runs = await diagnoseRuns();
      expect(runs.length).toBeLessThanOrEqual(1);
      return runs.length === 1 && typeof runs[0]!.producedSessionId === 'string';
    }, { failFast: true, context: 'Forced deployment failure starts one receipt-caused diagnose Session' }).catch(async cause => {
      const [forcedApproval, runs] = await Promise.all([approval(forced.artifactId), diagnoseRuns()]);
      throw new Error(JSON.stringify({
        approval: { status: forcedApproval.status, executionOk: forcedApproval.execution?.ok },
        diagnosis: runs.map(run => ({ state: run.state, workflowState: run.workflowRunState,
          dispatch: run.executionDispatchState, code: run.errorCode, hasSession: run.producedSessionId !== null })),
      }), { cause });
    });
    expect((await diagnoseRuns())[0]!.cause).toMatchObject({ kind: 'trigger', triggerKind: 'pluginEvent',
      triggerId: diagnoseTrigger.triggerId, evidence: { eventRef: failedEvent } });

    startStage('author B’s response Workflow from a live Event');
    await companion.locator('[data-testid^="workflow-editor-live-events:events:row:"][data-testid*="10:deployment"]')
      .filter({ hasText: selected.event.title }).click();
    await companion.getByRole('button', { name: 'Add to this workflow', exact: true }).click();
    const when = bPage.getByTestId('workflow-editor-when-body');
    if (!(await when.isVisible())) {
      await bPage.getByTestId('workflow-editor-when-toggle').filter({ visible: true }).click();
    }
    const draftTrigger = when.locator('[data-testid^="workflow-editor-trigger:new:"]')
      .filter({ has: bPage.locator('[data-testid$="-starts"]') });
    await uiExpect(draftTrigger).toHaveCount(1);
    expect(await readDraftTriggers()).toEqual([]);
    await bPage.getByTestId('workflow-editor-undo').click();
    await uiExpect(draftTrigger).toHaveCount(0);
    expect(await readDraftTriggers()).toEqual([]);
    await bPage.getByTestId('workflow-editor-redo').click();
    await uiExpect(draftTrigger).toHaveCount(1);
    await bPage.getByTestId('workflow-editor-save').click();
    await waitFor(async () => (await readDraftTriggers()).length === 1,
      { context: 'Only Save persists the Event trigger added to the mounted draft' });
    expect(await readDraftTriggers()).toMatchObject([
      { kind: 'pluginEvent', eventRef: failedEvent },
    ]);
    startStage('read B’s retained deployment failure Event');
    await gotoDomContentLoadedWithRetries(bPage, `${ui.baseUrl}/workflows`);
    await bPage.getByTestId('workflows-column:view:events').click();
    await uiExpect(bPage.locator('[data-testid*=":row:pluginEvent:"]')
      .filter({ hasText: selected.event.title })).toBeVisible();
    reportStage('completed');
  });
});
