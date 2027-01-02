import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { installPersonFirstUseAnswerBoundary, installPersonTransientConfirmationBoundary } from '@happier-tests/ui-action-client';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { AutomationV3RunDetailSchema, AutomationV3RunListResponseSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { openAutomationRunFailureDetailStoredEnvelopeV1 } from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { HomeGovernanceProjectionV1Schema } from '@happier-dev/protocol/home/governance/projection';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { HELPER_QUIET_REPORT_SETTING_ID } from '@happier-dev/protocol/teams/leveledSettingsV1';
import { TeamMembershipAdmissionV1Schema } from '@happier-dev/protocol/teams/membership';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';
import { WorkflowTriggerWriteResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { resolveCliAccountScopedCryptoMaterial } from '../../../../apps/cli/src/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { GITHUB_SCM_HOSTING_PROVIDER_ID } from '../../../plugins/scm-github/src/adapter';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { createRunDirs } from '../../src/testkit/runDir';
import { waitFor } from '../../src/testkit/timing';
import { execGit, initGitRepo } from '../../src/testkit/uiE2e/gitRepoFixtures';

const dirs = createRunDirs({ runLabel: 'scheduled-settings-refusal' });
const features = {
  HAPPIER_FEATURE_WORKFLOWS__ENABLED: '1',
  HAPPIER_FEATURE_AUTOMATIONS__ENABLED: '1',
  HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
};
const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;

type Person = Awaited<ReturnType<ProjectDaemonFixture['createAccount']>>;

async function act(person: Person, actionId: ActionId, input: unknown): Promise<unknown> {
  const result = await person.executeAsPerson(actionId, input);
  if (!result.ok) throw new Error(`${actionId} refused: ${result.errorCode}`);
  return result.result;
}

function accountId(person: Person) {
  const id = readAccountIdFromToken(person.credentials.token);
  if (!id) throw new Error('Fixture credential has no Account identity');
  return id;
}

it.each(['plain', 'e2ee'] as const)('records the unreadable Team setting source for a %s own scheduled Workflow', async mode => {
  onTestFinished(installPersonFirstUseAnswerBoundary());
  onTestFinished(installPersonTransientConfirmationBoundary());
  const testDir = dirs.testDir(`${mode}-${randomUUID()}`);
  const fixture = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
    ...(mode === 'plain' ? { daemonAuthentication: 'existing-terminal' as const } : {}),
    serverEnv: { ...features, HAPPIER_API_RATE_LIMITS_ENABLED: '0' } });
  onTestFinished(() => fixture.stop());
  const admin = await fixture.createAccount('Team owner');
  await fixture.claimHomeOwner(admin);
  if (mode === 'plain') {
    const home = HomeGovernanceProjectionV1Schema.parse(await act(admin, 'home.governance.get', {}));
    await act(admin, 'home.policy.set', { expectedRevision: home.policy.revision, confirmWidening: true,
      authenticationPolicy: { v: 1, permittedAccountModes: ['e2ee', 'plain'], recommendedProvisioningMode: 'plain' } });
  }
  const actor = await fixture.createAccount('Schedule owner', mode === 'plain' ? { encryptionMode: 'plain' } : undefined);
  const agent = await createIsolatedFakeClaudeControlShim({ testDir: join(testDir, 'agent'),
    captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text' });
  const machine = await fixture.enrollDaemon(actor, { env: { ...features, HAPPIER_CLAUDE_PATH: agent.executablePath,
    ANTHROPIC_API_KEY: '', ANTHROPIC_AUTH_TOKEN: '' } });

  const team = TeamCreationResultV1Schema.parse(await act(admin, 'teams.create', { v: 1, name: 'Scheduled Project Team',
    initialOwnerAccountId: accountId(admin), requestKey: randomUUID() }));
  const membership = TeamMembershipAdmissionV1Schema.parse(await act(admin, 'teams.members.add', {
    v: 1, teamId: team.id, accountId: accountId(actor), role: 'member', historyAccess: 'all_existing',
  }));
  const cloneUrl = 'https://github.com/example/scheduled-project.git';
  const repository = {
    provider: { id: GITHUB_SCM_HOSTING_PROVIDER_ID, kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
    repository: { nameWithOwner: 'example/scheduled-project', cloneUrl },
    protocol: 'https',
  };
  const created = ProjectSourcesReadOutputV1Schema.parse(await act(admin, 'projects.sources.create', {
    serverId: fixture.serverId, name: 'Scheduled Project', requestKey: randomUUID(), owner: { kind: 'team', teamId: team.id }, repository,
  }));
  if (!created.ok) throw new Error(created.error);
  await act(actor, 'settings.set', { anchor: 'coordination.helperQuietReport', value: { afterMinutes: 2 } });
  await initGitRepo({ repoDir: machine.workspaceDir });
  execGit(machine.workspaceDir, ['remote', 'add', 'origin', cloneUrl]);
  const openedResult = await actor.executeReviewed('projects.open', {
    ...machine.target, materialization: { kind: 'attach' },
    source: { kind: 'source', id: created.source.id, revision: created.source.revision, selector: repository, checkoutPath: machine.workspaceDir },
  }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
    presentUserConfirmation: { actionId: 'projects.open' } }, actor.executeAsPerson);
  if (!openedResult.ok) throw new Error(`Project open refused: ${openedResult.errorCode}`);
  const opened = OpenProjectResultV1Schema.parse(openedResult.result);
  if (opened.kind !== 'opened') throw new Error(`Project open: ${opened.kind}`);
  expect(opened.facts?.source).toMatchObject({ sourceId: created.source.id });

  const prompt = `Do the scheduled task ${randomUUID()}`;
  const { triggerId, set: { automationId } } = WorkflowTriggerWriteResultV1Schema.parse(await act(actor, 'workflow.trigger.add', {
    project: { machineId: machine.target.machineId, directory: opened.directory, workspaceRefId: opened.workspace.workspaceId },
    target: { kind: 'inline', definition: {
      version: 1, defaults: { agentTarget, permissionMode: 'read-only' },
      roles: [{ roleId: 'helper', name: 'Helper', instructions: [],
        engine: { agentTargetKey: buildBackendTargetKeyV2(agentTarget) }, runsAs: { kind: 'background_run', intent: 'task' } }],
      blocks: [{ kind: 'step', id: 'detached-task', document: { text: prompt, references: [], attachments: [] }, input: [],
        execution: { roleId: 'helper', conversation: { kind: 'fresh' } }, result: { kind: 'text' } }],
    } },
    trigger: { kind: 'schedule', enabled: true,
      schedule: { kind: 'interval', scheduleExpr: null, everyMs: 30_000, timezone: null } },
  }));
  if (!triggerId) throw new Error('Save did not return the schedule trigger identity');

  const headers = {
    Authorization: `Bearer ${actor.credentials.token}`,
    ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
  };
  const runsUrl = `${fixture.server.baseUrl}/v3/automations/${encodeURIComponent(automationId)}/runs`;
  async function waitForOccurrence(after: number) {
    let settled: ReturnType<typeof AutomationV3RunListResponseSchema.parse>['runs'][number] | undefined;
    await waitFor(async () => {
      const response = await fetchJson<unknown>(runsUrl, { headers });
      expect(response.status).toBe(200);
      const { runs } = AutomationV3RunListResponseSchema.parse(response.data);
      settled = runs.find(run => run.triggerId === triggerId && run.dueAt > after && run.finishedAt !== null);
      return settled !== undefined;
    }, { timeoutMs: 120_000, intervalMs: 1_000, failFast: true, context: 'the due Workflow occurrence settles' });
    if (!settled) throw new Error('No settled scheduled occurrence');
    return settled;
  }

  expect(await waitForOccurrence(0)).toMatchObject({ state: 'succeeded' });
  await waitForFakeClaudeUserText(agent.logPath, text => text.includes(prompt));
  await act(admin, 'teams.members.remove', { v: 1, teamId: team.id, membershipId: membership.id });
  const withdrawalObservedAt = Date.now();
  const source = ProjectSourcesReadOutputV1Schema.parse(await act(actor, 'projects.sources.read', {
    serverId: fixture.serverId, sourceId: created.source.id,
  }));
  expect(source).toMatchObject({ ok: false, error: 'source_unavailable' });

  const refused = await waitForOccurrence(withdrawalObservedAt);
  expect(refused).toMatchObject({ state: 'failed', startedAt: null, errorCode: 'target_unavailable' });
  const response = await fetchJson<unknown>(`${runsUrl}/${encodeURIComponent(refused.id)}`, { headers });
  expect(response.status).toBe(200);
  const detail = AutomationV3RunDetailSchema.parse(response.data);
  if (!detail.errorDetailEnvelope) throw new Error('The refused occurrence has no private failure envelope');
  const envelope: unknown = JSON.parse(detail.errorDetailEnvelope);
  expect(envelope).toMatchObject({ t: mode === 'e2ee' ? 'encrypted' : 'plain' });
  const material = mode === 'e2ee' ? resolveCliAccountScopedCryptoMaterial(actor.credentials) : null;
  expect(openAutomationRunFailureDetailStoredEnvelopeV1({ mode, envelope, ...(material ? { material } : {}) })).toMatchObject({
    kind: 'available', correspondence: { automationId, runId: refused.id },
    failureCause: {
      errorCode: 'target_unavailable',
      diagnostic: { reason: 'selection_unavailable', settingSource: 'team', settingId: HELPER_QUIET_REPORT_SETTING_ID },
    },
  });
}, 600_000);
