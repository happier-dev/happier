import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { createDaemonDeploymentActionDeps } from '@/deployments/createDaemonDeploymentActionDeps';
import type { RpcActionExecutorContext } from '@/rpc/handlers/_actionDispatchAdapter';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';
import { executeDeploymentAction } from '@happier-dev/protocol/actions/executor/deploymentAction';
import { DeploymentDeployIntentInputV1Schema, DeploymentEnvironmentGetInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { AUTOMATIC_DEPLOYMENT_ENVIRONMENT_OWNER_CHANGED_MESSAGE_V1 } from '@happier-dev/protocol/deployments/deploymentDeployIntentV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { AutomationRunPluginEventTriggerEvidenceV1Schema } from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { AutomationSourceSelectorIdV1Schema, deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { AutomationTriggerIdSchema, type AutomationPluginEventRef } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { PluginJsonValueV2Schema, WorkflowAcceptedSnapshotV1Schema } from '@happier-dev/protocol';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { normalizeGithubWebhookDelivery } from '../../../../../packages/plugins/scm-github/src/observations/githubWebhookNormalization';
import { normalizeGitlabWebhookDelivery } from '../../../../../packages/plugins/scm-gitlab/src/events';
import { buildGitlabProjectCollisionScope } from '../../../../../packages/plugins/scm-gitlab/src/triage/identity';
import { normalizeGitlabConfiguredBaseUrl } from '../../../../../packages/plugins/scm-gitlab/src/triage/origin';
import { resolveDeploymentTriggerOccurrence, admitDeploymentTriggerOccurrence } from './deploymentTrigger';

const triggerId = AutomationTriggerIdSchema.parse('deployment-trigger');
const sourceSelectorId = AutomationSourceSelectorIdV1Schema.parse('9d5af559-2c82-4c22-b6a0-ecabce38a631');
function occurrence(payload: unknown, eventType = 'push') {
  const delivery = normalizeGithubWebhookDelivery({ rawBody: new TextEncoder().encode(JSON.stringify(payload)), eventType,
    providerDeliveryId: 'delivery-1', receivedAtMs: 1000 }).automationEvent;
  if (!delivery) throw new Error('Missing normalized Automation event');
  return normalizedOccurrence(delivery);
}
function normalizedOccurrence(delivery: Readonly<{
  eventRef: AutomationPluginEventRef;
  sourceInstanceId: string;
  occurrenceId: string;
  occurredAtMs: number;
  payload: unknown;
}>) {
  const base = { v: 1 as const, kind: 'pluginEvent' as const, eventRef: delivery.eventRef,
    sourceSelectorId, occurrenceId: delivery.occurrenceId, occurredAt: delivery.occurredAtMs, payload: PluginJsonValueV2Schema.parse(delivery.payload) };
  const evidence = AutomationRunPluginEventTriggerEvidenceV1Schema.parse({ ...base, sourceInstanceId: delivery.sourceInstanceId,
    sourceContractVersion: 1, observationReceivedAt: 1000, filter: { version: null, result: 'matched' } });
  const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerKind: 'pluginEvent', triggerId, triggerRevision: 1,
    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: base }), occurredAt: base.occurredAt,
    evidence: { eventRef: delivery.eventRef, sourceSelectorId } });
  return { cause, evidence, triggers: [{ triggerId, branch: 'release' }] };
}
function deploySnapshot(occurrence: Readonly<{ sha: string; requestKey: string }>) {
  const environment = createDeploymentEnvironmentHeaderV1();
  const targetLink = createDeploymentTargetLinkHeaderV1();
  const definition = { version: 1, inputs: [], defaults: {}, blocks: [{ kind: 'action', id: 'deploy', actionId: 'deployments.deploy', input: {} }] };
  const snapshot = WorkflowAcceptedSnapshotV1Schema.parse({ startedBy: 'user', definition, authoredDefinition: definition,
    metadata: null, workDepth: 0, frozenChildren: {}, source: { kind: 'inline' }, inputs: {}, machineId: 'machine-a',
    executionTarget: { kind: 'detached_run' }, workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
    origin: { kind: 'direct' }, authorization: { admittedPermissionCeiling: 'default', principal: { kind: 'host' } },
    materializedLeaves: [{ sourceKey: '$root', blockId: 'deploy', kind: 'action', actionId: 'deployments.deploy', selection: {},
      authoredWorkspace: { kind: 'inherit' }, executionTarget: { kind: 'detached_run' },
      actionInput: { serverId: environment.serverId, environmentId: environment.id, targetLinkId: targetLink.id,
        sha: occurrence.sha, requestKey: occurrence.requestKey },
      actionContract: freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec('deployments.deploy'))) }] });
  return { environment, targetLink, snapshot };
}
const push = { repository: { id: 77, full_name: 'acme/widgets' }, ref: 'refs/heads/release', before: 'a'.repeat(40), after: 'b'.repeat(40) };

describe('normalized deployment trigger occurrence', () => {
  it('pins the real normalized push SHA and canonical admitted occurrence identity', () => {
    const input = occurrence({ ...push, environmentId: 'foreign', command: 'untrusted' });
    expect(resolveDeploymentTriggerOccurrence(input)).toEqual({ kind: 'available', occurrence: {
      kind: 'push', sha: push.after, requestKey: input.cause.kind === 'trigger' ? input.cause.occurrenceKey : '',
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/widgets' }, trigger: input.triggers[0], range: { kind: 'revisionRange', baseOid: push.before, headOid: push.after },
    } });
  });
  it('settles unrelated branches and deleted refs from producer facts without reading deployment or Git state', () => {
    for (let index = 0; index < 1000; index += 1) {
      expect(resolveDeploymentTriggerOccurrence(occurrence({ ...push, ref: `refs/heads/topic-${index}` }))).toEqual({ kind: 'skipped' });
    }
    expect(resolveDeploymentTriggerOccurrence(occurrence({ ...push, after: '0'.repeat(40) }))).toEqual({ kind: 'skipped' });
  });
  it('keeps branch-creation history unknown and rejects mismatched admitted evidence', () => {
    const input = occurrence({ ...push, before: '0'.repeat(40) });
    expect(resolveDeploymentTriggerOccurrence(input)).toMatchObject({ kind: 'available', occurrence: { sha: push.after } });
    const result = resolveDeploymentTriggerOccurrence(input);
    if (result.kind === 'available') expect(result.occurrence.range).toBeUndefined();
    expect(resolveDeploymentTriggerOccurrence({ ...input, evidence: { ...input.evidence, payload: { ...push, after: 'c'.repeat(40) } } }))
      .toEqual({ kind: 'refused', code: 'invalid_input' });
    expect(resolveDeploymentTriggerOccurrence({ ...input, evidence: { ...input.evidence, sourceInstanceId: 'github:repository:88' } }))
      .toEqual({ kind: 'refused', code: 'invalid_input' });
  });
  it('uses the merge event SHA and PR number without inventing its absent base branch', () => {
    const input = occurrence({ action: 'closed', repository: push.repository,
      pull_request: { id: 99, number: 12, merged: true, merge_commit_sha: 'c'.repeat(40), merged_at: '2026-10-28T12:00:00Z',
        user: { id: 99, login: 'octocat', type: 'User' },
        head: { sha: 'a'.repeat(40), ref: 'preview', repo: push.repository },
        base: { ref: 'release', repo: push.repository } } }, 'pull_request');
    expect(input.evidence.payload).not.toHaveProperty('pullRequest.baseRef');
    expect(resolveDeploymentTriggerOccurrence(input)).toMatchObject({ kind: 'available', occurrence: {
      kind: 'merge', sha: 'c'.repeat(40), pullRequestNumber: 12, trigger: { branch: 'release' },
    } });
  });
  it('deploys a merged pull request only on the branch its trigger names', async () => {
    const resolved = resolveDeploymentTriggerOccurrence(occurrence({ action: 'closed', repository: push.repository,
      pull_request: { id: 99, number: 12, merged: true, merge_commit_sha: 'c'.repeat(40), merged_at: '2026-10-28T12:00:00Z',
        user: { id: 99, login: 'octocat', type: 'User' }, head: { sha: 'a'.repeat(40), ref: 'preview', repo: push.repository },
        base: { ref: 'release', repo: push.repository } } }, 'pull_request'));
    if (resolved.kind !== 'available') throw new Error('Expected the merge occurrence');
    const { environment, targetLink, snapshot } = deploySnapshot(resolved.occurrence);
    const provider = { id: 'happier.scm.forge.github', kind: 'github' as const, displayName: 'GitHub', baseUrl: 'https://github.com' };
    const admit = (baseBranch: string, state: 'merged' | 'closed' = 'merged') => admitDeploymentTriggerOccurrence({ occurrence: resolved.occurrence, snapshot,
      machineId: 'machine-a', context: { surface: 'cli', authority: 'account_automation' }, executor: { execute: async actionId => {
        // Home and GitHub are the boundaries; which branch a merge belongs to stays real.
        if (actionId === 'deployments.environments.get') return { ok: true, result: { ok: true, environment, targetLinks: [targetLink] } };
        if (actionId === 'projects.sources.read') return { ok: true, result: { ok: true, canManage: true, source: {
          id: environment.projectSourceId, revision: 1, name: 'Widgets', owner: { kind: 'account', accountId: 'account-owner' }, audience: [], createdByAccountId: 'account-owner',
          repository: { provider, repository: { nameWithOwner: 'acme/widgets' }, protocol: 'https' } } } };
        if (actionId === 'scm.pullRequest.get') return { ok: true, result: { success: true, pullRequest: {
          provider: { ...provider, nameWithOwner: 'acme/widgets' }, number: 12, title: 'Update', url: 'https://github.com/acme/widgets/pull/12',
          state, baseBranch, headBranch: 'preview' } } };
        throw new Error(`Unexpected Action ${actionId}`);
      } } });
    expect((await admit('release')).kind).toBe('deploy');
    expect(await admit('develop')).toEqual({ kind: 'skipped' });
    expect((await admit('release', 'closed')).kind).toBe('refused');
  });
  it.each([false, true])('keeps the existing push refusal away from the Environment controller (saved owner: %s)', async savedOwner => {
    const resolved = resolveDeploymentTriggerOccurrence(occurrence(push));
    if (resolved.kind !== 'available') throw new Error('Expected the push occurrence');
    const { environment, targetLink, snapshot } = deploySnapshot(resolved.occurrence);
    const result = await admitDeploymentTriggerOccurrence({ occurrence: resolved.occurrence,
      snapshot: savedOwner ? { ...snapshot, materializedLeaves: snapshot.materializedLeaves.map(leaf => ({
        ...leaf, automaticDeploymentOwner: environment.owner,
      })) } : snapshot,
      machineId: 'different-machine', context: { surface: 'cli', authority: 'account_automation' },
      executor: { execute: async actionId => {
        if (actionId === 'deployments.environments.get') {
          return { ok: true, result: { ok: true, environment, targetLinks: [targetLink] } };
        }
        throw new Error(`Unexpected Home Action ${actionId}`);
      } } });
    expect(result).toEqual({ kind: 'refused', code: 'target_mismatch' });
  });

  const accountOwner: ArtifactOwnerV1 = { kind: 'account', accountId: 'account-owner' };
  const teamOwner: ArtifactOwnerV1 = { kind: 'team', teamId: 'team-owner' };

  it.each([
    { title: 'first content read', owners: [teamOwner], owner: accountOwner, automatic: true, refused: true },
    { title: 'after earlier admission', owners: [accountOwner, teamOwner], owner: accountOwner, automatic: true, refused: true },
    { title: 'matching Team', owners: [teamOwner], owner: teamOwner, automatic: true, refused: false },
    { title: 'saved without an owner', owners: [teamOwner], owner: undefined, automatic: true, refused: false },
    { title: 'manual Deploy', owners: [teamOwner], owner: undefined, automatic: false, refused: false },
  ])('binds Environment content to the admitted Deploy owner: $title', async ({ owners, owner, automatic, refused }) => {
    const input = occurrence({ ...push, before: '0'.repeat(40) });
    const resolved = resolveDeploymentTriggerOccurrence(input);
    if (resolved.kind !== 'available') throw new Error('Expected the push occurrence');
    const { environment, targetLink, snapshot } = deploySnapshot(resolved.occurrence);
    const detail = createDeploymentEnvironmentDetailV1();
    const documents = new Map([
      [environment.contentArtifactId!, { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, content: detail.content }],
      [targetLink.contentArtifactId, { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, content: detail.targetLinks[0]!.content }],
    ]);
    let metadataReads = 0;
    const artifactReads: string[] = [];
    const storage = vi.spyOn(axios, 'request').mockImplementation(async request => {
      const path = new URL(request.url!).pathname;
      expect(request.method?.toUpperCase()).toBe('GET');
      if (path === `/v1/deployments/environments/${environment.id}`) {
        const metadataOwner = owners[metadataReads++];
        if (!metadataOwner) throw new Error('Unexpected Environment read');
        return { status: 200, data: { ok: true, environment: { ...environment, owner: metadataOwner }, targetLinks: [targetLink] } };
      }
      if (path.endsWith('/deployments')) return { status: 200, data: { ok: true, items: [], nextCursor: null } };
      throw new Error(`Unexpected Home request ${request.method} ${path}`);
    });
    const artifacts = vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(url).pathname;
      if (path === '/v1/account/encryption') return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: createAccountEncryptionCurrentnessFixture({ mode: 'plain' }) };
      const id = path.slice('/v1/artifacts/'.length);
      const document = documents.get(id);
      if (!document) throw new Error(`Unexpected Artifact read ${path}`);
      artifactReads.push(path);
      return { status: 200, data: { id, owner: teamOwner, access: 'edit',
        publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
        header: encodePlainArtifactStoredContent({ kind: document.kind, title: 'Staging' }),
        body: encodePlainArtifactStoredContent({ body: JSON.stringify(document.content) }),
        headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    });
    try {
      const context: RpcActionExecutorContext = { surface: 'cli', ...(automatic ? { authority: 'account_automation' as const } : {}),
        ...(owner ? { automaticDeploymentOwner: { environmentId: environment.id, owner } } : {}),
        machineAdmission: { actorAccountId: 'account-owner', custodianAccountId: 'account-owner', machineId: 'machine-a',
          installationId: 'installation-a', role: 'manage', encryptionMode: 'plain' },
        verifyMachineAdmissionCurrent: async () => true };
      const deps = createDaemonDeploymentActionDeps({ credentials: { token: 'fixture', encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'machine-a',
        async resolveRequesterIdentity() { throw new Error('The machine grant supplies the requester role'); },
        runtime: { async acquire() { throw new Error('The changed Environment must never acquire a runtime'); } } });
      if (owners.length > 1) {
        const admission = await admitDeploymentTriggerOccurrence({
          occurrence: resolved.occurrence, snapshot, machineId: 'machine-a', context,
          executor: { execute: async (actionId, actionInput, actionContext) => {
            if (actionId === 'deployments.environments.get') {
              return executeDeploymentAction(actionId, DeploymentEnvironmentGetInputV1Schema.parse(actionInput), actionContext ?? {}, deps);
            }
            if (actionId === 'projects.sources.read') return { ok: true, result: { ok: true, canManage: true, source: {
              id: environment.projectSourceId, revision: 1, name: 'Widgets', owner: accountOwner, audience: [], createdByAccountId: 'account-owner',
              repository: { provider: { id: 'happier.scm.forge.github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'acme/widgets' }, protocol: 'https' } } } };
            throw new Error(`Unexpected Action ${actionId}`);
          } },
        });
        expect(admission.kind).toBe('deploy');
        expect(metadataReads).toBe(1);
      }

      const actionInput = DeploymentDeployIntentInputV1Schema.parse(snapshot.materializedLeaves[0]?.actionInput);
      const result = await deps.prepareDeploymentAction({ actionId: 'deployments.deploy', context, input: actionInput });
      expect({ metadataReads, artifactReads, result }).toMatchObject({
        metadataReads: owners.length,
        artifactReads: refused ? [] : [...documents.keys()].map(id => `/v1/artifacts/${id}`),
        result: refused
          ? { ok: false, errorCode: 'source_unavailable', error: AUTOMATIC_DEPLOYMENT_ENVIRONMENT_OWNER_CHANGED_MESSAGE_V1, effectAttempted: false }
          : { ok: false, errorCode: 'secret_scope_requirements_unavailable' },
      });
    } finally {
      storage.mockRestore();
      artifacts.mockRestore();
    }
  });

  it('leaves ordinary Workflow triggers on the generic input path', () => {
    expect(resolveDeploymentTriggerOccurrence({ ...occurrence(push), triggers: undefined })).toEqual({ kind: 'unrelated' });
  });
});

describe('GitLab deployment trigger occurrence', () => {
  function gitlabOccurrence(kind: 'push' | 'merge' = 'push', baseUrl = 'https://forge.example/gitlab') {
    const payload = { project: { id: 77, path_with_namespace: 'Acme/Widgets' },
      ...(kind === 'push' ? { ref: push.ref, before: push.before, after: push.after }
        : { object_attributes: { id: 99, iid: 12, target_project_id: 77, action: 'merge', state: 'merged', merge_commit_sha: push.after } }) };
    const event = normalizeGitlabWebhookDelivery({ eventType: kind === 'push' ? 'Push Hook' : 'Merge Request Hook',
      baseUrl, providerDeliveryId: `gitlab:${kind}:delivery-1`, receivedAtMs: 1000,
      rawBody: new TextEncoder().encode(JSON.stringify(payload)) });
    if (!event) throw new Error('Expected GitLab deployment event');
    return normalizedOccurrence(event);
  }
  it.each(['push', 'merge'] as const)('retains the GitLab deployment identity and pinned %s occurrence', kind => {
    const input = gitlabOccurrence(kind);
    expect(resolveDeploymentTriggerOccurrence(input)).toMatchObject({ kind: 'available', occurrence: {
      kind, sha: push.after, repository: { kind: 'gitlab', deployment: 'https://forge.example/gitlab', repository: 'acme/widgets' },
      ...(kind === 'merge' ? { pullRequestNumber: 12 } : { range: { baseOid: push.before, headOid: push.after } }),
    } });
    expect(resolveDeploymentTriggerOccurrence({ ...input, evidence: { ...input.evidence,
      sourceInstanceId: buildGitlabProjectCollisionScope(normalizeGitlabConfiguredBaseUrl('https://other.example/gitlab')!, '77') } })).toEqual({ kind: 'refused', code: 'invalid_input' });
  });
  it('keeps branch filtering and rejects repository identities without their deployment', () => {
    const input = gitlabOccurrence();
    expect(resolveDeploymentTriggerOccurrence({ ...input, triggers: [{ triggerId, branch: 'main' }] })).toEqual({ kind: 'skipped' });
    const payload = PluginJsonValueV2Schema.parse({ repository: { repositoryId: '77', nameWithOwner: 'Acme/Widgets' },
      ref: push.ref, before: push.before, after: push.after });
    const invalid = normalizedOccurrence({ eventRef: input.evidence.eventRef, sourceInstanceId: input.evidence.sourceInstanceId,
      occurrenceId: 'delivery-2', occurredAtMs: 1000, payload });
    expect(resolveDeploymentTriggerOccurrence(invalid)).toEqual({ kind: 'refused', code: 'invalid_input' });
  });
  it('admits only the Project Source on the same GitLab deployment including its base path', async () => {
    const input = gitlabOccurrence('merge');
    const resolved = resolveDeploymentTriggerOccurrence({ ...input, triggers: [{ triggerId }] });
    expect(resolved.kind).toBe('available');
    if (resolved.kind !== 'available') return;
    const { environment, targetLink, snapshot } = deploySnapshot(resolved.occurrence);
    for (const baseUrl of ['https://forge.example/gitlab', 'https://forge.example/other', 'https://other.example/gitlab']) {
      const result = await admitDeploymentTriggerOccurrence({ occurrence: resolved.occurrence, snapshot, machineId: 'machine-a',
        context: { surface: 'cli', authority: 'account_automation' }, executor: { execute: async actionId => {
          // Home Action transport is the boundary; identity and admission remain real.
          if (actionId === 'deployments.environments.get') return { ok: true, result: { ok: true, environment, targetLinks: [targetLink] } };
          if (actionId === 'projects.sources.read') return { ok: true, result: { ok: true, canManage: true, source: {
            id: environment.projectSourceId, revision: 1, name: 'Widgets', owner: { kind: 'account', accountId: 'account-owner' }, audience: [], createdByAccountId: 'account-owner',
            repository: { provider: { id: 'happier.scm.forge.gitlab', kind: 'gitlab', displayName: 'GitLab', baseUrl },
              repository: { nameWithOwner: 'acme/widgets' }, protocol: 'https' } } } };
          throw new Error(`Unexpected Action ${actionId}`);
        } } });
      expect(result.kind).toBe(baseUrl === 'https://forge.example/gitlab' ? 'deploy' : 'refused');
      if (baseUrl !== 'https://forge.example/gitlab') expect(result).toEqual({ kind: 'refused', code: 'source_mismatch' });
    }
  });
});
