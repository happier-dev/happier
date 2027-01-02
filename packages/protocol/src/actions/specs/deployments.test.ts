import { installationKeyPairFixture } from '../../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from '../externalActionMachineSignature.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps } from '../actionExecutor.js';
import { doesExternalActionConsumeRequesterAccountContentV1, getActionSpec, listActionSpecMcpToolBindings, listActionSpecsForSurface, resolveActionExecutionPlacementForInput } from '../actionSpecs.js';
import { projectSessionAllowedOutcome } from '../executor/sessionAllowedOutcome.js';
import { resolveActionApprovalRouting } from '../actionApprovalPolicy.js';
import { describeApprovalActionFields, projectApprovalRequestForPublicRead } from '../actionApprovalPresentation.js';
import { bindHomeDomainHttpRequestV1 } from '../homeDomainHttpBinding.js';
import { createDeploymentApprovalScopeResolverV1 } from '../../deployments/deploymentApprovalScopeV1.js';
import { readDeploymentFailureRecoveryV1 } from '../../deployments/deploymentFailureRecoveryV1.js';
import { DeploymentEnvironmentCreateInputV1Schema, DeploymentTemplateInstantiateInputV1Schema, resolveDeploymentEnvironmentExecutionPlacementV1, type DeploymentTemplateInstantiateResultV1 } from '../../deployments/deploymentActionsV1.js';
import { formatSharedSavedSecretRefV1 } from '../../account/settings/savedSecretReferenceV1.js';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema,
  type ApprovalRequestV2 } from '../../approvals/approvalRequestV1.js';
import { buildApprovalRequestArtifactHeaderV1 } from '../../approvals/approvalArtifactHeaderV1.js';
import { createApprovalRequestArtifact, decideApprovalRequestTransition, settleApprovalRequestReplayInputs } from '../../approvals/approvalRequestTransition.js';
import { resolveApprovalExecutor } from '../../approvals/resolveApprovalExecutor.js';
import { ExternalActionExecutionAuthorizationV1Schema, createDeploymentCandidatePublicationV1, projectDeploymentNativeAdmissionV1 } from '../externalActionApi.js';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  isExternalActionAuthorizationBoundToEnvelope,
} from '../externalActionExecutionAuthorization.js';

import { getActionDefinitionForCatalogSurface } from '../actionCatalog.js';
import { DEPLOYMENT_ACTION_IDS_V1, DEPLOYMENT_SUGGESTION_ACTION_IDS_V1,
  DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, isDeploymentActionIdV1, isDeploymentTransportActionIdV1 } from '../../deployments/deploymentActionIdsV1.js';
import { getActionRequiredServerFeatureId } from '../actionRequiredServerFeature.js';
import { ActionIdSchema } from '../actionIds.js';

const DEPLOYMENT_DISCOVERY_ACTION_IDS = [
  ...DEPLOYMENT_ACTION_IDS_V1,
  ...DEPLOYMENT_SUGGESTION_ACTION_IDS_V1,
] as const;

describe('Deployment Action discovery', () => {
  it('projects Hosted Analytics queries through the exact Environment route without admitting deletion', () => {
    const id = ActionIdSchema.parse('deployments.environments.analytics.query');
    const query = { operation: 'trend', input: {
      serverId: 'srv_B9Y0FjUw17MU4Rqng6KUK6mB5JYXri0G', environmentId: 'env-one',
      since: 0, until: 60_000, bucketMs: 60_000,
    } };
    const spec = getActionSpec(id);
    for (const surface of ['ui', 'agent', 'mcp', 'cli', 'plugin', 'api'] as const) {
      expect(getActionDefinitionForCatalogSurface({ id, surface })).toMatchObject({ id, sideEffectClass: 'read' });
    }
    expect(listActionSpecMcpToolBindings()).toContainEqual(['deployments_environments_analytics_query', id]);
    expect(bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema, input: query }))
      .toEqual({ method: 'POST', path: '/v1/hosted/analytics/query', body: query });
    expect(spec.inputSchema.safeParse({ ...query, operation: 'deleteActor' }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ ...query, input: { ...query.input, environmentId: undefined } }).success).toBe(false);
  });

  it.each(DEPLOYMENT_DISCOVERY_ACTION_IDS)('advertises the effect, input and approval for %s to agents', id => {
    const action = getActionDefinitionForCatalogSurface({ surface: 'agent', id });
    expect(action).not.toBeNull();
    expect(action?.description).toEqual(expect.any(String));
    expect(action?.description?.trim()).toBeTruthy();
    expect(action?.inputSchema).toBeDefined();
    expect(action?.approval).toEqual(expect.objectContaining({ result: expect.any(String) }));
  });
});

it.each(['cli', 'agent', 'mcp', 'ui'] as const)('routes Environment update previews to their installed owner on %s', surface => {
  const spec = getActionSpec('deployments.environments.update');
  const input = { serverId: 'srv_B9Y0FjUw17MU4Rqng6KUK6mB5JYXri0G',
    environmentId: 'cmwm2589n0c81iemco4dghjs8', expectedRevision: 5,
    contentArtifactId: '258f4448-1dde-83da-b71e-222d07e42f90', contentHeaderVersion: 1, contentBodyVersion: 1,
    mode: 'preview', patch: { previewTemplate: { v: 1, enabled: true, forkPreviews: 'off',
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/qa-sweep-171-preview-20261117' },
      runtimeTargetLinkId: 'cmwm260n70c8jiemcyhvpmnj8', domain: null, bindingBlueprints: [], data: [] },
    buildMachineId: 'cb73e641-17ff-4f73-affc-ede3cbf73bcf' } };
  expect(spec.inputSchema.safeParse(input).success).toBe(true);
  expect(resolveActionExecutionPlacementForInput(spec, input, undefined, surface)).toBe('machine');
  expect(resolveActionExecutionPlacementForInput(spec, { ...input, patch: undefined, defaultsFor: 'previews' }, undefined, surface)).toBe('machine');
  const { mode: _mode, ...apply } = input;
  expect(resolveActionExecutionPlacementForInput(spec, apply, undefined, surface)).toBe('machine');
  expect(resolveActionExecutionPlacementForInput(spec, { ...apply, patch: { buildMachineId: input.patch.buildMachineId } }, undefined, surface)).toBe('account');
});

describe('Deployment Action front door', () => {
  it('allows the runtime platform Link executor to open the selected Environment even with a prepared Link Artifact', () => {
    const actionId = 'deployments.targets.link';
    const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 1, requestKey: 'link',
      role: 'runtime', contentArtifactId: 'prepared-link', contentHeaderVersion: 1, contentBodyVersion: 1 };
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: { ...input,
      targetId: 'runtime', targetKind: 'vercel', machines: [],
      source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
    } })).toBe(true);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: { ...input,
      targetId: 'own-server', machines: [{ machineId: 'machine', installationId: 'installation' }],
    } })).toBe(false);
  });
  it('admits candidate backup configuration on the controller before a runtime target exists', () => {
    const spec = getActionSpec('deployments.backups.configure');
    const input = { serverId: 'home', environmentId: 'environment', expectedRevision: 1,
      intent: 'markNotNeeded' };
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    expect(spec.sideEffectClass).toBe('write');
    expect(spec.executionPlacement).toBe('machine');
    expect(spec.inputSchema.safeParse({ ...input, intent: 'save' }).success).toBe(false);
  });
  it('R17-BACKUP-APPROVAL-FACTS: emits a named Saved Secret reference for backupBindings while keeping backup configure summary', () => {
    const savedSecretRef = formatSharedSavedSecretRefV1('backup-repo-pass');
    const actionArgs = {
      serverId: 'home',
      environmentId: 'environment',
      expectedRevision: 1,
      intent: 'test',
      configuration: {
        engine: 'restic',
        destination: { kind: 'localPath', path: '/srv/backups' },
        sources: { databases: true, volumes: [] },
      },
      backupBindings: [{
        purpose: 'backupDestination',
        configKey: 'destination',
        role: 'repositoryPassword',
        source: { kind: 'secret', ref: savedSecretRef, resourceRevision: 1 },
      }],
    };
    const spec = getActionSpec('deployments.backups.configure');
    expect(spec.approvalPresentation?.summary?.(actionArgs))
      .toBe('Checks that the backup destination can be reached. Nothing is saved.');
    const presentation = describeApprovalActionFields({ actionId: 'deployments.backups.configure', actionArgs });
    const bindingsRow = presentation.rows.find(row => row.kind === 'value' && row.path === 'backupBindings');
    expect(bindingsRow).toBeDefined();
    expect(bindingsRow?.technical).not.toBe(true);
    expect(bindingsRow?.kind === 'value' ? bindingsRow.entries : []).toContainEqual(
      expect.objectContaining({ reference: { kind: 'savedSecret', id: savedSecretRef } }),
    );
    const configRow = presentation.rows.find(row => row.kind === 'value' && row.path === 'configuration');
    expect(configRow?.technical).toBe(true);
  });
  it('discloses receiver setup and Saved Secrets before testing another Machine', () => {
    const spec = getActionSpec('deployments.backups.configure');
    const input = {
      serverId: 'home', environmentId: 'environment', expectedRevision: 1, intent: 'test',
      configuration: { configRevision: 1, destinationRef: { pluginId: 'example.backup', localId: 'open' },
        occurrenceId: 'destination', config: {}, credentialBindings: [],
        sources: [{ kind: 'dump', sourceId: 'database', service: 'postgres', consistency: 'logical' }],
        ownership: { environmentId: 'environment', prefix: 'owner-prefix' } },
    };
    const summarize = (args: unknown) => spec.approvalPresentation?.summary?.(spec.inputSchema.parse(args));
    const ordinary = summarize(input);
    expect(ordinary).toContain('Nothing is saved.');
    const anotherMachine = { ...input, destinationSetup: { kind: 'anotherMachine', machineId: 'receiver',
      expectedInstallationId: 'receiver-installation', receiverInputs: { endpoint: { host: '100.100.1.2', port: 22 } } } };
    expect(summarize(anotherMachine)).toContain('Sets up the other Machine to receive backups and gets the Saved Secrets ready.');
    expect(summarize(anotherMachine)).toContain('Saving the Environment’s backup settings is a separate step.');
    expect(summarize({ ...anotherMachine, intent: 'save' })).toContain('Saves where this Environment’s backups go.');
    expect(summarize({ ...anotherMachine, intent: 'initializeAndSave' })).toContain('Creates a backup repository');
  });
  it('admits the destination write/read/delete probe as a mutation', () => {
    // Plan 45 §3.4: the exact owned probe writes and removes its own test snapshot.
    const spec = getActionSpec('deployments.backups.test');
    expect(spec.sideEffectClass).toBe('write');
    expect(spec.safety).toBe('danger');
  });
  it('reviews teardown volumes before confirmation and requires confirmation for removal', () => {
    const actionId = 'deployments.teardown';
    const spec = getActionSpec(actionId);
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } as const;
    const input = { serverId: 'home', environmentId: 'production', reason: 'manual' } as const;
    expect(resolveActionApprovalRouting({ actionId, spec, context, input: { ...input, mode: 'preview' } }))
      .toMatchObject({ required: false });
    expect(resolveActionApprovalRouting({ actionId, spec, context, input: { ...input, mode: 'preview' } }).uiConfirmationRequired).toBeUndefined();
    expect(resolveActionApprovalRouting({ actionId, spec, context, input }))
      .toMatchObject({ required: false, uiConfirmationRequired: true });
    const confirmed = resolveActionApprovalRouting({ actionId, spec, input,
      context: { ...context, presentUserConfirmation: { actionId } } });
    expect(confirmed.required).toBe(false);
    expect(confirmed.uiConfirmationRequired).toBeUndefined();
    expect(resolveActionApprovalRouting({ actionId, spec, input: { ...input, providerRemoval: 'delete' },
      context: { surface: 'agent' } }).required).toBe(true);
  });
  it.each(['retained removal', 'temporary Add'] as const)('executes a Domain %s once after durable approval', async (scenario) => {
    const adding = scenario === 'temporary Add';
    const actionId = adding ? 'deployments.domains.add' : 'deployments.domains.remove';
    const address = { serverId: 'home', environmentId: 'production', domainId: 'domain',
      expectedRevision: 4, requestKey: 'domain-change' };
    const input = adding ? { ...address, targetLinkId: 'runtime', expectedTargetLinkRevision: 1,
      content: { hostname: null, target: { service: 'app', containerPort: 8080 },
        ingress: { provider: { kind: 'builtin', id: 'cloudflareQuick' }, config: { machineId: 'controller' }, credentialRefs: [] } } }
      : { ...address, expectedDomainRevision: 2 };
    const settled = { ok: true, environmentId: 'production', revision: 5, domain: {
      v: 1, id: 'domain', environmentId: 'production', targetLinkId: 'runtime', revision: 3,
      state: adding ? 'active' : 'removing', contentArtifactId: 'retained-domain-content', contentHeaderVersion: 1,
      contentBodyVersion: 1, createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 2,
    } };
    const artifacts = new Map<string, { header: Record<string, unknown>; body: string; access: 'owner' }>();
    const readApproval = (artifactId: string) => {
      const artifact = artifacts.get(artifactId);
      return artifact ? ApprovalRequestV2Schema.parse(JSON.parse(artifact.body)) : null;
    };
    const effects: unknown[] = [];
    let approvalAttempts = 0;
    const executor = createActionExecutor({
      // Artifact storage and the installed host are external boundaries. Review,
      // decision, transition and replay run through the real Action owners.
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => ({ ok: true,
        environment: { v: 1, id: 'production', serverId: 'home', projectSourceId: 'source', revision: 4,
          owner: { kind: 'account', accountId: 'owner' }, protection: 'nonProduction', purpose: 'standard',
          deployerMode: 'managers', dataEditorMode: 'off', dataAgentAccess: 'read',
          controllerMachineId: 'controller', runtimeTargetLinkId: 'runtime',
          contentArtifactId: 'environment-content', contentHeaderVersion: 1, contentBodyVersion: 1,
          capabilities: { editData: false, role: 'manager', read: true, deploy: true, manage: true,
            manageBindings: true, manageTargets: true, delete: true },
          createdByAccountId: 'owner', createdAtMs: 1, updatedAtMs: 1 }, targetLinks: [],
      })),
      prepareHostReviewedChildren: async ({ actionId }) => actionId === 'deployments.domains.add' ? {
        children: [], requiredByPolicy: true,
        approvalPreview: { deploymentReview: { temporaryDomain: { machineId: 'controller', audience: 'public', testOnly: true } } },
      } : null,
      deploymentAction: async (actionId, admitted) => { effects.push({ actionId, input: admitted }); return settled; },
      approvalsCreate: async ({ request }) => {
        approvalAttempts += 1;
        return createApprovalRequestArtifact({ request, accountId: 'owner',
          newId: () => { throw new Error('Expected the signed request identity'); },
          read: async artifactId => artifacts.get(artifactId) ?? null,
          create: async (artifactId, header, body) => {
            if (!artifacts.has(artifactId)) artifacts.set(artifactId, { header, body, access: 'owner' });
          },
        });
      },
      approvalsGet: async ({ artifactId }) => readApproval(artifactId),
      approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
        const stored = readApproval(artifactId);
        if (!stored) throw new Error('Missing stored Domain review');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        artifacts.set(artifactId, { header: buildApprovalRequestArtifactHeaderV1(next), body: JSON.stringify(next), access: 'owner' });
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const context = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'owner', actionRequestId: 'domain-change',
      defaultSessionMachineId: 'controller' } as const;
    expect(await executor.execute(actionId, input, context)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created' },
    });
    const [artifactId] = artifacts.keys();
    if (!artifactId) throw new Error('Missing created Domain review');
    expect(readApproval(artifactId)?.actionArgs).toEqual({ ...input, serverId: context.serverIdentityId });
    expect(effects).toEqual([]);
    const decided = await executor.execute('approval.request.decide', {
      artifactId, decision: 'approve',
    }, { ...context, surface: 'ui', authority: 'present_user' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true,
      result: { status: 'executed', execution: { ok: true, result: settled } },
    });
    expect(effects).toEqual([{ actionId, input: { ...input, serverId: context.serverIdentityId } }]);
    expect(approvalAttempts).toBe(1);
  });
  it('keeps content references for deployment Environment updates', () => {
    expect(getActionSpec('deployments.environments.update').inputHints?.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: 'contentArtifactId', required: true }),
      expect.objectContaining({ path: 'contentHeaderVersion', required: true }),
      expect.objectContaining({ path: 'contentBodyVersion', required: true }),
    ]));
  });
  it.each(['prepared', 'durableAsk', 'changedCapacity'] as const)('carries catalog create review to the same apply owner without resolving defaults twice (%s)', async path => {
    const input = { serverId: 'home', newProject: { name: 'App Project', requestKey: 'project',
      owner: { kind: 'account', accountId: 'owner' } }, requestKey: 'app', name: 'App',
      definition: { from: 'catalogApp', templateRef: { sourceId: 'apps', itemId: 'app', version: '1',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } } }, protection: 'nonProduction', purpose: 'standard',
      deployerMode: 'managers', firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'installed' }] } };
    const defaults = { values: { controllerMachineId: 'runtime', buildMachineId: 'runtime', retainPreviousDeployments: 7 },
      sources: { controllerMachineId: 'builtin', buildMachineId: 'builtin', retainPreviousDeployments: 'account' } };
    let observedBytes: number | null = 1024;
    const currentReview = () => ({ creationDefaults: defaults, template: { templateRef: input.definition.templateRef,
      profiles: [], services: ['app'], bindings: [], generatedSecrets: [], domains: [], creationDefaults: defaults,
      capacity: [{ resource: 'memoryBytes', minimumBytes: 2048, observedBytes, observedAt: 1,
        state: observedBytes === null ? 'unknown' : 'shortfall' }] } });
    const review = currentReview();
    let stored: ApprovalRequestV2 | undefined;
    let preparations = 0;
    let effects = 0;
    let appliedReview: unknown;
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('New Project'); }),
      prepareDeploymentEnvironmentCreate: async ({ input: authored }) => {
        preparations++;
        return { input: { ...authored, mode: 'apply', ...defaults.values }, preview: currentReview() };
      },
      // The installed host is the boundary: it must receive the exact admitted review, not rediscover it.
      deploymentAction: async (...args: unknown[]) => {
        appliedReview = args[3];
        effects++;
        return { ok: true, environmentId: 'created', revision: 1 };
      },
      approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(structuredClone(request)); return { artifactId: 'review' }; },
      approvalsGet: async () => stored ?? null,
      approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true as const }; },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const prepared = await executor.prepare('deployments.environments.create', input, {
      surface: path === 'prepared' ? 'ui' : 'cli', authority: path === 'prepared' ? 'present_user' : 'account_automation',
      actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'owner',
      actionRequestId: 'catalog-create', executionRunTargetMachineId: 'runtime' });
    expect(effects).toBe(0);
    if (path === 'prepared') {
      expect(prepared.kind).toBe('ready');
      if (prepared.kind !== 'ready') throw new Error('Expected reviewed catalog create');
      expect(await prepared.invocation.run()).toMatchObject({ ok: true, result: { environmentId: 'created' } });
      expect(preparations).toBe(1);
    } else {
      const open = ApprovalRequestV2Schema.parse(stored);
      const approved = ApprovalRequestV2Schema.parse({ ...open, status: 'approved', updatedAtMs: open.updatedAtMs + 1,
        decision: { kind: 'approve', authority: 'present_user', decidedAtMs: open.updatedAtMs + 1 } });
      expect(decideApprovalRequestTransition(open, approved)).toMatchObject({ ok: true });
      stored = approved;
      if (path === 'changedCapacity') observedBytes = null;
      await executor.replayApprovedApprovalRequest({ artifactId: 'review', callerAuthority: 'present_user',
        currentAccount: { accountId: 'owner', serverId: 'home', serverIdentityId: 'srv_home' } });
      expect(stored?.execution).toMatchObject({ ok: path !== 'changedCapacity',
        ...(path === 'changedCapacity' ? { errorCode: 'approval_stale' } : {}) });
      if (path === 'changedCapacity') { expect(effects).toBe(0); return; }
    }
    expect(appliedReview).toEqual(review);
    expect(effects).toBe(1);
  });
  it.each(['deployments.targets.unlink', 'deployments.environments.delete'] as const)(
    'admits %s only through the irreversible scoped Action front door', async id => {
      const spec = listActionSpecsForSurface('ui').find(candidate => String(candidate.id) === id);
      expect(spec, 'Environment removal must be a registered Action').toBeDefined();
      if (!spec) return;
      const input = { serverId: 'home', environmentId: 'production', expectedRevision: 3, requestKey: 'remove-a',
        detachKeepRunning: true, ...(id === 'deployments.targets.unlink'
          ? { targetLinkId: 'runtime', expectedTargetLinkRevision: 2 } : {}) };
      expect(spec.inputSchema.parse(input)).toEqual(input);
      expect(spec.irreversible).toBe(true);
      expect(spec.approvalPolicy?.uiConfirmation).toBe('policy');
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(true);
      const result = { ok: true as const, environmentId: 'production', revision: 4, detached: true,
        ...(id === 'deployments.targets.unlink' ? { targetLinkId: 'runtime', targetLinkRevision: 3 } : {}) };
      const transported: unknown[] = [];
      const executor = createActionExecutor({
        resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'production' } }),
        deploymentAction: async (actionId, admitted) => { transported.push({ actionId, input: admitted }); return result; },
        presentUserActionConfirmation: async () => true,
      });
      const executed = await executor.execute(spec.id, input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'owner' });
      expect(executed).toEqual({ ok: true, result });
      expect(transported).toEqual([{ actionId: id, input }]);
      expect(spec.inputSchema.safeParse({ ...input, volumeDisposition: [] }).success).toBe(false);
    });
  it('retains ordinary create preparation and exact Artifact refs through review without preparing again', async () => {
    const input = { serverId: 'home', projectSourceId: 'source', requestKey: 'new-environment', name: 'App',
      definition: { from: 'image', image: 'nginx:1', port: 80 }, protection: 'nonProduction', purpose: 'standard',
      deployerMode: 'managers', firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'installed' }] } };
    const preparedInput = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: 'home', projectSourceId: 'source', requestKey: 'new-environment',
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers',
      controllerMachineId: 'project-controller', buildMachineId: 'project-builder',
      contentArtifactId: 'reviewed-content', contentHeaderVersion: 1, contentBodyVersion: 1,
      firstTargetLink: { machines: [{ machineId: 'runtime', installationId: 'installed' }],
        contentArtifactId: 'reviewed-link', contentHeaderVersion: 1, contentBodyVersion: 1 } });
    const review = { creationDefaults: { values: { buildMachineId: 'project-builder', controllerMachineId: 'project-controller', retainPreviousDeployments: 0 },
      sources: { buildMachineId: 'project', controllerMachineId: 'project', retainPreviousDeployments: 'project' } },
      creationDefaultsBasis: { projectSourceId: 'source', sourceRevision: 1, projectDefaultsRevision: 2, content: null } };
    let preparations = 0;
    let reviewedInput = preparedInput;
    const writes: unknown[] = [];
    // Protocol's installed daemon preparation/storage ports are process boundaries.
    // CLI coverage runs their real Source/Account/Artifact owners in both modes.
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('A new Environment has no previous record'); }),
      prepareDeploymentEnvironmentCreate: async () => {
        preparations += 1;
        return { input: reviewedInput, preview: review };
      },
      deploymentAction: async (_actionId, admitted) => {
        writes.push(admitted);
        return { ok: true, environmentId: 'created', revision: 1 };
      },
    });
    const prepared = await executor.prepare('deployments.environments.create', input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'owner' });
    expect(prepared.kind).toBe('ready');
    expect(preparations).toBe(1);
    expect(writes).toEqual([]);
    if (prepared.kind !== 'ready') throw new Error('Expected reviewed creation');
    await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: true });
    expect(preparations).toBe(1);
    expect(writes).toEqual([preparedInput]);
    for (const changed of [{ ...preparedInput, projectSourceId: 'foreign-project' },
      { ...preparedInput, firstTargetLink: { ...preparedInput.firstTargetLink!,
        machines: [{ machineId: 'foreign-runtime', installationId: 'foreign-installation' }] } }]) {
      reviewedInput = changed;
      await expect(executor.prepare('deployments.environments.create', input, { surface: 'ui', authority: 'present_user',
        actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'owner' })).resolves.toMatchObject({
          kind: 'settled', result: { ok: false, errorCode: 'approval_stale' },
        });
    }
    expect(writes).toEqual([preparedInput]);
  });

  it.each([
    { name: 'the admitted preview', path: 'preview', change: {}, errorCode: null },
    { name: 'the admitted companion', path: 'companion', change: {}, errorCode: null },
    { name: 'a changed template', path: 'preview', change: { preview: { templateEnvironmentId: 'other-template' } }, errorCode: 'approval_stale' },
    { name: 'a changed template revision', path: 'preview', change: { preview: { expectedTemplateRevision: 8 } }, errorCode: 'approval_stale' },
    { name: 'a changed pull request', path: 'preview', change: { preview: { pullRequestId: 'pr-18' } }, errorCode: 'approval_stale' },
    { name: 'a changed runtime link', path: 'preview', change: { preview: { runtimeTargetLinkId: 'other-runtime' } }, errorCode: 'approval_stale' },
    { name: 'a changed companion parent', path: 'companion', change: { previewCompanionOfEnvironmentId: 'another-main-preview' }, errorCode: 'approval_stale' },
    { name: 'a missing companion parent', path: 'companion', change: { previewCompanionOfEnvironmentId: undefined }, errorCode: 'invalid_action_output' },
  ] as const)('checks the prepared preview Create for $name', async ({ path, change, errorCode }) => {
    const reference = { templateEnvironmentId: 'template', expectedTemplateRevision: 7,
      pullRequestId: 'pr-17', runtimeTargetLinkId: 'template-runtime' };
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'owner/app' };
    const input = { serverId: 'home', projectSourceId: 'source', requestKey: 'preview-create',
      purpose: path === 'companion' ? 'standard' : 'preview', protection: 'nonProduction', deployerMode: 'managers',
      ...(path === 'companion' ? { previewCompanionOfEnvironmentId: 'main-preview' } : {}), preview: { ...reference,
        pullRequestTitle: 'Add preview', headSha: 'a'.repeat(40), provenance: { v: 1, templateEnvironmentId: reference.templateEnvironmentId,
          runtimeTargetLinkId: reference.runtimeTargetLinkId, repository, headRepository: repository,
          pullRequestId: reference.pullRequestId, pullRequestNumber: 17, author: { id: 'author', login: 'contributor' } } } };
    const preparedInput = DeploymentEnvironmentCreateInputV1Schema.parse({ serverId: input.serverId,
      projectSourceId: input.projectSourceId, requestKey: input.requestKey, purpose: input.purpose,
      protection: input.protection, deployerMode: input.deployerMode, preview: reference,
      ...(path === 'companion' ? { previewCompanionOfEnvironmentId: 'main-preview' } : {}),
      controllerMachineId: 'template-controller', buildMachineId: 'template-builder',
      contentArtifactId: 'child-content', contentHeaderVersion: 1, contentBodyVersion: 1,
      firstTargetLink: { machines: [{ machineId: 'template-host', installationId: 'template-installation' }],
        contentArtifactId: 'child-runtime-content', contentHeaderVersion: 1, contentBodyVersion: 1 } });
    const review = { creationDefaults: { values: { controllerMachineId: 'template-controller',
      buildMachineId: 'template-builder', retainPreviousDeployments: 0 },
      sources: { controllerMachineId: 'explicit', buildMachineId: 'explicit', retainPreviousDeployments: 'project' } },
      creationDefaultsBasis: { projectSourceId: 'source', sourceRevision: 1, projectDefaultsRevision: 2, content: null } };
    const reviewedInput = { ...preparedInput, ...change, preview: { ...reference, ...('preview' in change ? change.preview : {}) } };
    const writes: unknown[] = [];
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(
        async () => { throw new Error('New preview has no existing record'); },
        async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'source', purpose: 'standard' } })),
      // Installed-host preparation is the process boundary. CLI composed tests run
      // the real template reader, admission, defaults and Artifact materializer.
      prepareDeploymentEnvironmentCreate: async () => ({ input: reviewedInput, preview: review }),
      deploymentAction: async (_actionId, admitted) => { writes.push(admitted); return { ok: true, environmentId: 'child', revision: 2 }; },
    });
    const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
      serverId: 'home', runtimeAccountId: 'owner' } as const;
    const prepared = await executor.prepare('deployments.environments.create', input, context);
    if (errorCode !== null) {
      expect(prepared).toMatchObject({ kind: 'settled', result: { ok: false, errorCode } });
      expect(writes).toEqual([]);
      return;
    }
    expect(prepared.kind, JSON.stringify(prepared)).toBe('ready');
    if (prepared.kind !== 'ready') throw new Error('Expected admitted preview creation');
    await expect(prepared.invocation.run()).resolves.toMatchObject({ ok: true });
    expect(writes).toEqual([preparedInput]);
  });

  it('offers catalog Publish preparation as a read-only Action without deployment approval', () => {
    const spec = getActionSpec('deployments.publish.prepare');
    expect(spec.bindings?.sdkMethod).toBe('deployments.preparePublishCatalog');
    expect(spec.sideEffectClass).toBe('read');
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(false);
    expect(listActionSpecsForSurface('mcp').some(action => action.id === spec.id)).toBe(true);
    expect(spec.inputSchema.safeParse({ serverId: 'home', machineId: 'target', installationId: 'installed',
      projectSourceId: 'source', sourceRevision: 1, templateRef: { sourceId: 'apps', itemId: 'app', version: '1',
        ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } } }).success).toBe(true);
  });
  it('parses the generated Saved Secret audience on template instantiation', () => {
    const audience = { accountGrants: ['colleague'], teamGrants: ['studio'], groupGrants: ['operators'] };
    const input = DeploymentTemplateInstantiateInputV1Schema.parse({
      mode: 'preview', serverId: 'home', machineId: 'target', projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target' },
      target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [],
      generatedSecretAudience: audience,
    });
    expect(input.generatedSecretAudience).toEqual(audience);
  });
  it.each(['deploy', 'target', 'authoredDeploy'] as const)('refuses template preparation that changes an unreviewed %s operand', async mutation => {
    const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'apply', serverId: 'home', machineId: 'target', projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'app', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'App', requestKey: 'create-app', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target' },
      target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [],
      ...(mutation === 'authoredDeploy' ? { deploy: { requestKey: 'authored' } } : {}) });
    // Installed Machine preparation is the external boundary; it may only add the deploy it reviewed.
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('New Environment'); }),
      prepareDeploymentTemplateInstantiation: async ({ input: admitted }) => ({
        input: { ...admitted, ...(mutation === 'target' ? { machineId: 'another' } : {}),
          deploy: { requestKey: mutation === 'deploy' ? 'unreviewed' : 'reviewed' } },
        preview: { templateRef: admitted.templateRef, profiles: [], services: ['web'], bindings: [], generatedSecrets: [], domains: [],
          deploy: { requestKey: 'reviewed' } },
      }),
      deploymentTemplateInstantiate: async () => { throw new Error('Unreviewed effects must not run'); },
    } as ActionExecutorDeps);
    expect(await executor.prepare('deployments.templates.instantiate', input, { surface: 'ui', authority: 'present_user',
      actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'owner' })).toMatchObject({
      kind: 'settled', result: { ok: false, errorCode: 'approval_stale' },
    });
  });
  it.each(['prepared', 'durableAsk'] as const)('normalizes reviewed template deployment and rechecks facts before effects through %s', async path => {
    const input = { mode: 'apply', serverId: 'home', machineId: 'target', projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'database', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'Database', requestKey: 'create-database', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target' },
      target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [] };
    for (const change of ['capacity', 'defaultsRevision', 'observationTime'] as const) {
      let effects = 0;
      let stored: ApprovalRequestV2 | undefined;
      let observedBytes: number | null = 1024;
      let observedAt = 100;
      let defaultsRevision = 1;
      // The installed daemon preparation/effect and Artifact/host-observation
      // ports are boundaries here. CLI composition separately exercises the real
      // registry, defaults reader and template preparation behind those ports.
      const deps = {
        resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('New Environment'); }),
        prepareDeploymentTemplateInstantiation: async ({ input: admitted }) => ({
          input: { ...admitted, deploy: { requestKey: 'reviewed-deploy' } }, preview: {
          deploy: { requestKey: 'reviewed-deploy' }, templateRef: admitted.templateRef, profiles: [], services: ['db'], bindings: [], generatedSecrets: [], domains: [],
          creationDefaults: { values: { retainPreviousDeployments: 0 }, sources: { retainPreviousDeployments: 'project' } },
          creationDefaultsBasis: { projectSourceId: 'source', sourceRevision: 1, projectDefaultsRevision: defaultsRevision, content: null },
          capacity: [{ resource: 'memoryBytes', minimumBytes: 2048, observedBytes, observedAt,
            state: observedBytes === null ? 'unknown' : 'shortfall' }],
        } }),
        deploymentTemplateInstantiate: async () => {
          effects += 1;
          return { kind: 'applied' as const, environmentId: 'created', revision: 1, targetLinkId: 'runtime',
            definition: { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` }, savedSecrets: [] };
        },
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(structuredClone(request)); return { artifactId: 'review' }; },
        approvalsGet: async () => stored ?? null,
        approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true as const }; },
        isApprovalExecutionOriginCurrent: async () => true,
      } satisfies Pick<ActionExecutorDeps, 'resolveEnvironmentApprovalScope' | 'prepareDeploymentTemplateInstantiation'
        | 'deploymentTemplateInstantiate' | 'approvalsCreate' | 'approvalsGet' | 'approvalsUpdate' | 'isApprovalExecutionOriginCurrent'>;
      const executor = createActionExecutor(deps as ActionExecutorDeps);
      const context = { surface: path === 'prepared' ? 'ui' as const : 'cli' as const,
        authority: path === 'prepared' ? 'present_user' as const : 'account_automation' as const,
        actionCaller: { kind: 'host' as const }, serverId: 'home', serverIdentityId: 'srv_home',
        runtimeAccountId: 'account', actionRequestId: `template-${change}`, executionRunTargetMachineId: 'target' };
      const prepared = await executor.prepare('deployments.templates.instantiate', input, context);
      if (path === 'prepared') expect(prepared.kind).toBe('ready');
      else {
        const open = ApprovalRequestV2Schema.parse(stored);
        expect(open.preview).toMatchObject({ deploymentReview: { capacity: [{ observedBytes: 1024 }] } });
        const approved = ApprovalRequestV2Schema.parse({ ...open, status: 'approved', updatedAtMs: open.updatedAtMs + 1,
          decision: { kind: 'approve', authority: 'present_user', decidedAtMs: open.updatedAtMs + 1 } });
        expect(decideApprovalRequestTransition(open, approved)).toMatchObject({ ok: true });
        stored = approved;
      }
      if (change === 'capacity') observedBytes = null;
      else if (change === 'defaultsRevision') defaultsRevision = 2;
      else observedAt = 200;
      const result = path === 'prepared' && prepared.kind === 'ready' ? await prepared.invocation.run()
        : await executor.replayApprovedApprovalRequest({ artifactId: 'review', callerAuthority: 'present_user',
          currentAccount: { accountId: 'account', serverId: 'home', serverIdentityId: 'srv_home' } });
      if (change === 'observationTime') {
        expect.soft(effects).toBe(1);
        expect.soft(path === 'prepared' ? result : stored?.execution).toMatchObject({ ok: true });
      } else {
        expect.soft(effects).toBe(0);
        expect.soft(path === 'prepared' ? result : stored?.execution).toMatchObject({ ok: false, errorCode: 'approval_stale' });
      }
    }
  });

  it('completes an app-approved repository template Apply inside its Action operation', async () => {
    const destination = { kind: 'repositoryPullRequest', workspace: { kind: 'workspace-ref', serverId: 'home', id: 'checkout' },
      sourceRevision: 1, repository: { kind: 'github', deployment: 'https://github.com', repository: 'fixture/app' },
      baseCommit: 'a'.repeat(40), baseBranch: 'main', branchName: 'add-postgresql', composePath: 'compose.yaml', title: 'Add PostgreSQL' } as const;
    const input = DeploymentTemplateInstantiateInputV1Schema.parse({ mode: 'apply', intent: 'add',
      serverId: 'home', machineId: 'target', projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'postgresql', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'existing', environmentId: 'environment', expectedRevision: 2 },
      target: { kind: 'existing', targetLinkId: 'runtime', expectedRevision: 1, installationId: 'installed' }, destination, bindings: [] });
    const baseUrl = destination.repository.deployment;
    const repositoryWebUrl = `${baseUrl}/${destination.repository.repository}`;
    const pullRequest = { provider: { id: 'github', kind: 'github' as const, displayName: 'GitHub', baseUrl,
      nameWithOwner: destination.repository.repository, repositoryWebUrl, remoteName: 'origin', urlSafety: { allowedSchemes: ['https:'] } },
      number: 4, providerNativeId: '4', title: destination.title, url: `${repositoryWebUrl}/pull/4`,
      baseBranch: destination.baseBranch, headBranch: destination.branchName, state: 'open' as const, isDraft: false,
      headSha: 'b'.repeat(40), baseSha: destination.baseCommit, createdAtMs: 1 };
    let stored: ApprovalRequestV2 | null = null;
    let pullRequests = 0;
    const operationId = 'template-apply-operation';
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('Metadata reader owns this query'); },
        async ({ environmentId }) => ({ ok: true, environment: { id: environmentId, projectSourceId: 'source', purpose: 'standard' } })),
      // The installed template effect requires the runner's context for checkout cleanup after opening its PR.
      prepareDeploymentTemplateInstantiation: async ({ input: admitted }) => ({
        input: admitted,
        preview: { templateRef: admitted.templateRef, profiles: [], services: ['db'], bindings: [], generatedSecrets: [], domains: [],
          repositoryChange: { ...destination, files: [] } },
        hostReviewedChildren: { children: [], async executeAdmittedAction({ actionId, context }) {
          pullRequests += 1;
          if (context.operationAcceptance?.actionId !== actionId || context.operationAcceptance.operationId !== operationId
            || !context.operationProgress || !context.operationOwnerUpdate || !context.signal) {
            return { ok: false, errorCode: 'project_setup_operation_unavailable', error: 'project_setup_operation_unavailable', effectAttempted: true };
          }
          return { ok: true, result: { kind: 'pullRequest', environmentId: 'environment', revision: 3,
            pullRequest, headCommit: pullRequest.headSha, branchName: destination.branchName, savedSecrets: [] } };
        } },
      }),
      runActionOperation: async ({ execute, context, actionId }) => execute({ ...context,
        signal: new AbortController().signal, operationAcceptance: { actionId, operationId, accept() {} },
        operationProgress: { update() {} }, operationOwnerUpdate: { update() {} },
      }),
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(structuredClone(request));
        return { artifactId: 'repository-template-review' };
      },
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing template review');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = structuredClone(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
    });
    const context = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'account', actionRequestId: 'add-postgresql',
      executionRunTargetMachineId: 'target' } as const;
    expect(await executor.execute('deployments.templates.instantiate', input, context)).toMatchObject({
      ok: true, result: { kind: 'approval_request_created' },
    });
    expect(pullRequests).toBe(0);

    const decided = await executor.execute('approval.request.decide', { artifactId: 'repository-template-review', decision: 'approve' },
      { ...context, surface: 'ui', authority: 'present_user' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
      result: { kind: 'pullRequest', revision: 3, pullRequest: { number: 4 } },
    } } });
    expect(pullRequests).toBe(1);
  });

  it('retains acknowledged template effects and an unknown secret candidate in an Action failure', async () => {
    const input = { mode: 'apply', serverId: 'home', machineId: 'target', projectSourceId: 'source',
      templateRef: { sourceId: 'apps', itemId: 'database', version: '1', ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } },
      environment: { kind: 'create', name: 'Database', requestKey: 'create-database', protection: 'nonProduction',
        purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'target' },
      target: { kind: 'new', installationId: 'installed' }, destination: { kind: 'stored' }, bindings: [] };
    const partial = { kind: 'partial', phase: 'generation', errorCode: 'outcome_unknown', environmentId: 'created', revision: 2,
      savedSecrets: [{ name: 'FIRST_PASSWORD', phase: 'runtime', source: { kind: 'secret',
        ref: formatSharedSavedSecretRefV1('acknowledged'), resourceRevision: 1 } }],
      unknownSecret: { name: 'SECOND_PASSWORD', phase: 'runtime', ref: formatSharedSavedSecretRefV1('unknown-candidate') },
    } satisfies Extract<DeploymentTemplateInstantiateResultV1, { kind: 'partial' }>;
    let failBeforeEffect = false;
    // Protocol dispatches the reached host's result; its platform/HTTP owner
    // supplies this boundary. The real schema, scope and approval policy run.
    const deps = {
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => { throw new Error('New Environment has no existing metadata'); }),
      deploymentTemplateInstantiate: async () => failBeforeEffect
        ? { ok: false as const, errorCode: 'target_mismatch', error: 'target_mismatch' } : partial,
    } satisfies Pick<ActionExecutorDeps, 'resolveEnvironmentApprovalScope' | 'deploymentTemplateInstantiate'>;
    const executor = createActionExecutor(deps as ActionExecutorDeps);
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account', actionCaller: { kind: 'host' as const } };
    expect(await executor.execute('deployments.templates.instantiate', input, context))
      .toEqual({ ok: false, errorCode: 'outcome_unknown',
        error: readDeploymentFailureRecoveryV1('outcome_unknown', partial).remedy, details: partial });
    failBeforeEffect = true;
    expect(await executor.execute('deployments.templates.instantiate', input, context))
      .toEqual({ ok: false, errorCode: 'target_mismatch', error: readDeploymentFailureRecoveryV1('target_mismatch').remedy });
  });

  it.each(['terminal', 'session'] as const)('keeps the original %s deployment root and signed prepared inputs distinct through durable Ask', async actor => {
    const actionId = 'deployments.promote';
    const originalInput = { serverId: 'home', environmentId: 'production', expectedRevision: 4,
      targetLinkId: 'production-runtime', expectedTargetLinkRevision: 2, requestKey: 'promote-a',
      contentArtifactId: 'original-receipt', contentHeaderVersion: 1, contentBodyVersion: 1,
      sourceEnvironmentId: 'staging', sourceDeploymentId: 'receipt-a', artifact: 'image', destinationContent: {
        contentArtifactId: 'original-destination', contentHeaderVersion: 1, contentBodyVersion: 1 } };
    const preparedInput = { ...originalInput, contentArtifactId: 'reviewed-receipt', destinationContent: {
      contentArtifactId: 'reviewed-destination', contentHeaderVersion: 1, contentBodyVersion: 1 } };
    const target = { kind: 'machine' as const, machineId: 'controller' };
    const envelope = { v: 1 as const, requestId: 'original-promote', target, input: originalInput };
    const caller = { kind: 'session' as const, sessionId: 'proposer', starterDepth: 0, turnDepth: 0 };
    const sessionActionOrigin = { v: 1, caller, sourceTurnId: 'proposing-turn', callerPermissionMode: 'default',
      requestId: envelope.requestId };
    const serverIdentityId = `srv_${'a'.repeat(32)}`;
    const requestEnvelopeDigest = computeExternalActionRequestEnvelopeDigestV1(envelope);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-admitted-root', binding: {
      accountId: 'requester', authentication: { kind: actor === 'session' ? 'account' : 'terminal', tokenEpoch: 1 }, custodianAccountId: 'requester',
      serverIdentityId, machineId: target.machineId, installationId: 'controller-installation',
      accountEncryptionMode: 'plain', actionId, requestId: envelope.requestId,
      ...(actor === 'session' ? { sessionActionOrigin,
        sessionActionSource: { machineId: target.machineId, installationId: 'controller-installation' } } : {}),
      requestEnvelopeDigest, target, deploymentChildRoot: true, environmentId: originalInput.environmentId,
      deploymentNativeAdmission: projectDeploymentNativeAdmissionV1(actionId, originalInput),
      deploymentCandidatePublication: createDeploymentCandidatePublicationV1({ accountId: 'requester', serverIdentityId,
        actionId, requestId: envelope.requestId, requestEnvelopeDigest, environmentId: originalInput.environmentId,
        source: { id: 'destination-source', revision: 1 } }),
    } });
    const keys = installationKeyPairFixture(new Uint8Array(32).fill(27));
    let stored: ApprovalRequestV2 | undefined;
    // Only Artifact persistence is substituted. Origin capture, input signing,
    // strict replay decoding and durable transition rules remain real.
    const deps = {
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: originalInput.environmentId } }),
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request)));
        return { artifactId: 'promote-approval' };
      },
    } satisfies Pick<ActionExecutorDeps, 'resolveEnvironmentApprovalScope' | 'approvalsCreate'>;
    // This focused persistence/transport fixture does not mount unrelated host domains.
    const executor = createActionExecutor(deps as ActionExecutorDeps);
    expect(await executor.execute('approval.request.create', { actionId, actionArgs: preparedInput,
      summary: 'Promote reviewed images', createdBy: { surface: 'system' } }, {
      surface: actor === 'session' ? 'agent' : 'cli', authority: 'account_automation',
      actionCaller: actor === 'session' ? caller : { kind: 'host' },
      ...(actor === 'session' ? { defaultSessionId: caller.sessionId, callerPermissionMode: 'default',
        sessionInputSource: { sourceSessionId: caller.sessionId, sourceTurnId: sessionActionOrigin.sourceTurnId, via: 'action' as const } } : {}),
      serverId: 'home', serverIdentityId: authorization.binding.serverIdentityId, runtimeAccountId: 'requester',
      actionRequestId: envelope.requestId, externalActionExecutionAuthorization: authorization, externalActionTarget: target,
      originalActionEnvelope: envelope, signExternalActionApprovalInput: request => signExternalActionApprovalInputV1({
        actionId: request.actionId, input: request.input, target: request.target,
        authorizationToken: request.authorization.token, privateKey: keys.secretKey }),
    })).toEqual({ ok: true, result: { artifactId: 'promote-approval' } });
    const open = ApprovalRequestV2Schema.parse(stored);
    expect(open.executionOriginV1.originalActionEnvelope).toEqual(envelope);
    const approved = ApprovalRequestV2Schema.parse({ ...open, status: 'approved', updatedAtMs: open.updatedAtMs + 1,
      decision: { kind: 'approve', authority: 'present_user', decidedAtMs: open.updatedAtMs + 1 } });
    expect(decideApprovalRequestTransition(open, approved)).toMatchObject({ ok: true });
    const resumed = StoredApprovalRequestSchema.parse(JSON.parse(JSON.stringify(approved)));
    expect(resolveApprovalExecutor(resumed)).toEqual({ kind: 'daemon', machineId: target.machineId });
    expect(resumed.actionArgs).toEqual(preparedInput);
    const origin = resumed.v === 2 ? resumed.executionOriginV1 : undefined;
    expect(origin?.originalActionEnvelope).toEqual(envelope);
    expect(origin?.externalActionExecutionAuthorization).toEqual(authorization);
    if (!origin?.originalActionEnvelope || !origin.externalActionInputSignature) throw new Error('Replay proof was not retained');
    expect(isExternalActionAuthorizationBoundToEnvelope(authorization.binding,
      { actionId, machineId: target.machineId, envelope: origin.originalActionEnvelope })).toBe(true);
    expect(ApprovalRequestV2Schema.safeParse({ ...resumed, executionOriginV1: { ...origin,
      originalActionEnvelope: { ...envelope, input: preparedInput } } }).success).toBe(false);
    const proof = { authorizationToken: authorization.token, actionId, target,
      publicKey: keys.publicKey, signature: origin.externalActionInputSignature };
    expect(verifyExternalActionApprovalInputV1({ ...proof, input: resumed.actionArgs })).toBe(true);
    expect(verifyExternalActionApprovalInputV1({ ...proof, input: originalInput })).toBe(false);
    expect(projectApprovalRequestForPublicRead(resumed)).not.toHaveProperty('executionOriginV1.originalActionEnvelope');
    const settled = { ...settleApprovalRequestReplayInputs(resumed), status: 'failed' as const,
      updatedAtMs: resumed.updatedAtMs + 1,
      execution: { ok: false, executedAtMs: resumed.updatedAtMs + 1, errorCode: 'target_unavailable', error: 'target_unavailable' } };
    expect(decideApprovalRequestTransition(resumed, settled)).toMatchObject({ ok: true });
    expect(settled.v === 2 ? settled.executionOriginV1.originalActionEnvelope : undefined).toBeUndefined();
  });

  it('hands off personal Prepare only through authenticated workspace context, without a child approval waiver', async () => {
    const input = { projectSourceId: 'source', sourceRevision: 1,
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/repo' },
      baseCommit: 'a'.repeat(40), workspace: { kind: 'workspace-ref', serverId: 'home', id: 'workspace' },
      sessionRef: { serverId: 'home', sessionId: 'proposal-session' } };
    const spec = getActionSpec('deployments.prepare');
    expect(spec.inputSchema.parse(input)).toEqual(input);
    for (const invalid of [{ ...input, approved: true }, { ...input, serverId: 'home' },
      { ...input, workspace: { ...input.workspace, rootPath: '/actor/path' } }, { ...input, baseCommit: 'main' }]) {
      expect(spec.inputSchema.safeParse(invalid).success).toBe(false);
    }
    const result = { kind: 'handedOff' as const, sessionRef: { serverId: 'home', sessionId: 'proposal-session' } };
    let handedOff: unknown;
    const deps = {
      resolveEnvironmentApprovalScope: createDeploymentApprovalScopeResolverV1(async () => {
        throw new Error('Personal Prepare must not fetch an invented Environment.');
      }),
      // This is the authenticated target-daemon handoff boundary, not a Session/SCM implementation.
      deploymentPrepare: async (value: unknown) => { handedOff = value; return result; },
    } satisfies Pick<ActionExecutorDeps, 'resolveEnvironmentApprovalScope' | 'deploymentPrepare'>;
    const executor = createActionExecutor(deps as ActionExecutorDeps);
    const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: 'home', runtimeAccountId: 'account',
      actionCaller: { kind: 'host' as const } };
    expect(await executor.execute('deployments.prepare', input, context)).toEqual({ ok: true, result });
    expect(handedOff).toEqual(input);
    handedOff = undefined;
    expect(await executor.execute('deployments.prepare', { ...input, workspace: { ...input.workspace, serverId: 'foreign' } }, context))
      .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    expect(handedOff).toBeUndefined();
    expect(await executor.execute('deployments.prepare', input, { ...context, runtimeAccountId: undefined }))
      .toMatchObject({ ok: false, errorCode: 'admission_unavailable' });
    expect(handedOff).toBeUndefined();
  });

  it('registers bounded native reads without a server-storage route or default approval', () => {
    const service = { kind: 'deployment', machineId: 'runtime', environmentId: 'staging',
      environmentInstanceId: 'instance', composeService: 'web', serviceId: 'instance/web' };
    const target = { serverId: 'home', environmentId: 'staging', deploymentId: 'active',
      targetLinkId: 'runtime-link', machineId: 'runtime', installationId: 'installed' };
    for (const [id, input] of [
      ['deployments.health.read', { ...target, service }],
      ['deployments.drift.read', { ...target, expectedRevision: 3, service }],
      ['deployments.logs.read', { ...target, kind: 'runtime', service,
        cursor: { sourceRevision: 'native-occurrence', token: 'native-cursor' } }],
    ] as const) {
      const spec = listActionSpecsForSurface('agent').find(row => String(row.id) === id);
      expect(spec, `${id} must be registered at the existing deployment read seam`).toBeDefined();
      if (!spec) continue;
      for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
        expect(listActionSpecsForSurface(surface).filter(row => String(row.id) === id)).toHaveLength(1);
      }
      expect(spec.inputSchema.parse(input)).toEqual(input);
      expect(spec.inputSchema.safeParse({ ...input, environmentId: 'other' }).success).toBe(false);
      expect(spec.inputSchema.safeParse({ ...input, repair: true }).success).toBe(false);
      expect(spec).toMatchObject({ safety: 'safe', sideEffectClass: 'read', approvalScope: 'environment',
        executionPlacement: 'account' });
      expect(spec.serverTransport).toBeUndefined();
      expect(spec.operation).toBeUndefined();
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(false);
      expect(spec.outputSchema.safeParse({ ok: false, error: 'deployment_unavailable' }).success).toBe(true);
    }
  });

  it('registers one strict controller setter through the existing storage transport and approval scope', () => {
    const id = 'deployments.environments.controller.set';
    const spec = listActionSpecsForSurface('agent').find(row => String(row.id) === id);
    expect(spec, 'controller reassignment must use the canonical Environment Action family').toBeDefined();
    if (!spec) return;
    for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
      expect(listActionSpecsForSurface(surface).filter(row => String(row.id) === id)).toHaveLength(1);
    }
    const input = { serverId: 'home', environmentId: 'staging', expectedRevision: 3, controllerMachineId: 'new-controller' };
    expect(spec.inputSchema.parse(input)).toEqual(input);
    for (const patch of [{ controllerMachineId: '' }, { expectedRevision: 0 },
      { contentArtifactId: 'actor-content' }, { patch: { buildMachineId: 'builder' } }, { machineResults: [] }]) {
      expect(spec.inputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
    }
    expect(spec).toMatchObject({ executionPlacement: 'account', safety: 'danger', sideEffectClass: 'write',
      approvalScope: 'environment', approvalPolicy: { uiConfirmation: 'direct' } });
    expect(spec.operation).toBeUndefined();
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(true);
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec,
      context: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
    expect(spec.serverTransport).toMatchObject({ method: 'POST', path: '/v1/deployments/environments/:environmentId/controller' });
    expect(bindHomeDomainHttpRequestV1({ transport: spec.serverTransport!, inputSchema: spec.inputSchema, input }))
      .toEqual({ method: 'POST', path: '/v1/deployments/environments/staging/controller', body: input });
    expect(spec.inputHints?.fields?.map(field => field.path)).toEqual(expect.arrayContaining(['expectedRevision', 'controllerMachineId']));
    expect(spec.inputHints?.fields?.some(field => field.path.startsWith('content'))).toBe(false);
  });

  it('registers one irreversible general teardown front door with no preview alias', () => {
    const spec = listActionSpecsForSurface('cli').find(candidate => String(candidate.id) === 'deployments.teardown');
    expect(spec, 'general teardown must use the canonical Action family').toBeDefined();
    expect(spec!.serverTransport?.path).toBe('/v1/deployments/environments/:environmentId/teardown');
    expect(spec!.irreversible).toBe(true);
    expect(listActionSpecsForSurface('cli').some(candidate => String(candidate.id) === 'deployments.previews.cleanup')).toBe(false);
  });
  it('retains the typed unavailable result when a requested deployment effect is unsupported', () => {
    expect(getActionSpec('deployments.rollback').outputSchema.safeParse({ ok: false, error: 'unsupported_action' }).success).toBe(true);
  });
  it('admits storage-only rollout cancellation without requiring content or a controller operation', async () => {
    const spec = listActionSpecsForSurface('agent').find(row => row.id === 'deployments.cancel');
    expect(spec, 'Stop this rollout must reach the canonical Action family while its controller is offline').toBeDefined();
    if (!spec) return;
    const input = { serverId: 'home', environmentId: 'production', deploymentId: 'running-rollout', expectedReceiptRevision: 4 };
    expect(spec.inputSchema.safeParse(input).success).toBe(true);
    expect(listActionSpecsForSurface('agent').filter(row => row.id === 'deployments.cancel')).toHaveLength(1);
    for (const patch of [{ contentArtifactId: 'actor-authored-member-facts' }, { contentHeaderVersion: 1 },
      { contentBodyVersion: 1 }, { content: { t: 'plain', v: { machineResults: [] } } }, { machineResults: [] }, { state: 'cancelled' }]) {
      expect(spec.inputSchema.safeParse({ ...input, ...patch }).success).toBe(false);
    }
    expect(spec.inputHints?.fields?.some(field => field.path.startsWith('content'))).toBe(false);
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(true);
    expect(spec.serverTransport?.path).toBe('/v1/deployments/environments/:environmentId/deployments/:deploymentId/transitions');
    const acknowledged = { ok: true as const, environmentId: 'production', revision: 7,
      deploymentId: 'running-rollout', deploymentRevision: 5, state: 'outcome_unknown' as const };
    // The authenticated HTTP/daemon transport is the system boundary here;
    // schema admission and present-person approval use their real owners.
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'production' } }),
      deploymentAction: async (id, admitted) => {
      expect(id).toBe('deployments.cancel');
      expect(admitted).toEqual(input);
      return acknowledged;
    } } as ActionExecutorDeps);
    expect(await executor.execute('deployments.cancel', input, { surface: 'ui', authority: 'present_user', serverId: 'home' }))
      .toEqual({ ok: true, result: acknowledged });
  });
  it('admits promotion only with the reviewed destination candidate and exact source receipt', () => {
    const spec = listActionSpecsForSurface('cli').find(candidate => candidate.id === 'deployments.promote');
    expect(spec, 'promotion must enter the canonical Action front door').toBeDefined();
    const input = { serverId: 'home', environmentId: 'production', expectedRevision: 4,
      targetLinkId: 'production-runtime', expectedTargetLinkRevision: 2, requestKey: 'promote-a',
      contentArtifactId: 'promoted-receipt', contentHeaderVersion: 1, contentBodyVersion: 1,
      sourceEnvironmentId: 'staging', sourceDeploymentId: 'receipt-a', artifact: 'image', destinationContent: {
        contentArtifactId: 'production-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 } };
    expect(spec!.inputSchema.parse(input)).toEqual(input);
    expect(spec!.inputSchema.safeParse({ ...input, destinationContent: undefined }).success).toBe(false);
    expect(spec!.inputSchema.safeParse({ ...input, artifact: 'automatic' }).success).toBe(false);
  });
  it('keeps an exact optional pre-migration backup selector on the one rollback Action', () => {
    const input = { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'rollback-a',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1, deploymentId: 'receipt-a',
      contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const schema = getActionSpec('deployments.rollback').inputSchema;
    expect(schema.parse({ ...input, restoreBackupId: 'backup-before-migration' })).toEqual({ ...input,
      restoreBackupId: 'backup-before-migration' });
    expect(schema.parse(input)).toEqual(input);
    expect(schema.safeParse({ ...input, restoreBackupId: '' }).success).toBe(false);
  });
  it('registers one Prepare handoff with direct person consent and agent Ask', () => {
    // P60 must co-land the handoff producer before this planned id can join the union.
    const actionId = 'deployments.prepare' as Parameters<typeof getActionSpec>[0];
    const spec = getActionSpec(actionId);

    expect(spec.safety).toBe('danger');
    expect(spec.sideEffectClass).toBe('write');
    expect(spec.approvalPolicy?.uiConfirmation).toBe('direct');
    for (const surface of ['ui', 'agent', 'mcp', 'cli'] as const) {
      expect(listActionSpecsForSurface(surface).filter(candidate => candidate.id === actionId)).toHaveLength(1);
    }
    // Prepare reaches the target daemon through original Action dispatch;
    // Machine placement does not invent an unregistered raw RPC method.
    expect(spec.surfaces.rpc).toBe(false);
    expect(resolveActionApprovalRouting({ actionId, spec, context: { surface: 'ui',
      authority: 'present_user', actionCaller: { kind: 'host' } } }).required).toBe(false);
    expect(resolveActionApprovalRouting({ actionId, spec, context: { surface: 'agent' } }).required).toBe(true);
  });

  it('pins the same native review for an explicitly requested durable approval', async () => {
    const input = { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'deploy-a',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1, contentArtifactId: 'candidate',
      contentHeaderVersion: 1, contentBodyVersion: 1 };
    const reviewed = { ...input, contentArtifactId: 'reviewed-candidate' };
    let persisted: unknown;
    // The durable Artifact writer is the system boundary; generic approval and
    // deployment preparation admission remain the real canonical owners.
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: input.environmentId } }),
      prepareDeploymentAction: async () => ({ input: reviewed, preview: { images: ['pinned-image'] } }),
      approvalsCreate: async ({ request }) => { persisted = request; return { artifactId: 'deployment-approval' }; },
    } as ActionExecutorDeps);
    expect(await executor.execute('approval.request.create', { actionId: 'deployments.deploy', actionArgs: input,
      summary: 'Deploy', createdBy: { surface: 'system' } }, { surface: 'ui', authority: 'present_user',
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', actionRequestId: 'explicit-deploy',
      actionCaller: { kind: 'host' } })).toMatchObject({ ok: true });
    expect(persisted).toMatchObject({ actionArgs: reviewed, preview: { deploymentReview: { images: ['pinned-image'] } } });
  });
  it.each([true, false])('prepares a simple promotion once and requires reviewed destination references (prepared=%s)', async prepared => {
    const input = { serverId: 'home', environmentId: 'production', sourceEnvironmentId: 'staging',
      sourceDeploymentId: 'retained-source', artifact: 'image', requestKey: 'promote-simple' };
    const reviewed = { ...input, expectedRevision: 4, targetLinkId: 'runtime', expectedTargetLinkRevision: 2,
      contentArtifactId: 'reviewed-receipt', contentHeaderVersion: 1, contentBodyVersion: 2,
      destinationContent: { contentArtifactId: 'reviewed-destination', contentHeaderVersion: 1, contentBodyVersion: 1 } };
    let persisted: unknown;
    // Native preparation and durable approval storage are the host/network boundaries.
    const executor = createActionExecutor({
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: input.environmentId } }),
      prepareDeploymentAction: async request => {
        expect(request.input).toEqual(input);
        return { input: prepared ? reviewed : input, preview: { promotion: { artifact: 'image' } } };
      },
      approvalsCreate: async ({ request }) => { persisted = request; return { artifactId: 'promotion-approval' }; },
    } as ActionExecutorDeps);
    expect(await executor.execute('approval.request.create', { actionId: 'deployments.promote', actionArgs: input,
      summary: 'Promote', createdBy: { surface: 'system' } }, { surface: 'ui', authority: 'present_user',
      serverId: 'home', serverIdentityId: 'home', runtimeAccountId: 'account', actionRequestId: 'explicit-promote',
      actionCaller: { kind: 'host' } })).toMatchObject(prepared ? { ok: true } : { ok: false, errorCode: 'invalid_parameters' });
    if (prepared) expect(persisted).toMatchObject({ actionArgs: reviewed, preview: { deploymentReview: { promotion: { artifact: 'image' } } } });
    else expect(persisted).toBeUndefined();
  });
  it.each([
    { name: 'clean inspection', exact: false, retry: false, direct: true, ask: false, questions: 0 },
    { name: 'unchanged Redeploy', exact: true, retry: false, direct: true, ask: false, questions: 0 },
    { name: 'unchanged Deploy again', exact: true, retry: true, direct: true, ask: false, questions: 0 },
    { name: 'changed Deploy again', exact: true, retry: true, direct: false, ask: false, questions: 1 },
    { name: 'explicit Ask after a clean inspection', exact: false, retry: false, direct: true, ask: true, questions: 1 },
  ])('counts Deploy questions for $name and dispatches the prepared Artifact', async ({ exact, retry, direct, ask, questions }) => {
    const input = { serverId: 'home', environmentId: 'staging', requestKey: 'deploy-a', targetLinkId: 'runtime',
      ...(exact ? { sha: 'a'.repeat(40) } : {}), ...(retry ? { retryDeploymentId: 'retained' } : {}) };
    const reviewed = { serverId: input.serverId, environmentId: input.environmentId, expectedRevision: 1,
      requestKey: input.requestKey, targetLinkId: input.targetLinkId, expectedTargetLinkRevision: 1,
      contentArtifactId: 'reviewed-candidate', contentHeaderVersion: 1, contentBodyVersion: 1 };
    let dispatched: unknown;
    const reviews: unknown[] = [];
    // The installed host port crosses the native Docker/SCM and authenticated Artifact boundaries.
    const executor = createActionExecutor({
      prepareDeploymentAction: async request => {
        expect(request.input).toEqual(input);
        return { input: reviewed, preview: { summary: 'Deploy the reviewed image vector.' },
          ...(direct ? { defaultUiConfirmation: false as const } : {}) };
      },
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: 'staging' } }),
      presentUserActionConfirmation: async request => {
        expect(dispatched).toBeUndefined();
        reviews.push(request.input);
        return true;
      },
      deploymentAction: async (_id, admitted) => {
        dispatched = admitted;
        return { ok: true, environmentId: 'staging', revision: 2,
          deploymentId: 'receipt-a', deploymentRevision: 2, state: 'succeeded' };
      },
    } as ActionExecutorDeps);
    expect(await executor.execute('deployments.deploy', input, { surface: 'ui', authority: 'present_user', serverId: 'home',
      actionsSettings: { v: 1, actions: ask ? { 'deployments.deploy': { approvalRequiredSurfaces: ['ui'] } } : {} },
    })).toMatchObject({ ok: true, result: { deploymentId: 'receipt-a' } });
    expect(reviews).toEqual(questions === 0 ? [] : [reviewed]);
    expect(dispatched).toEqual(reviewed);
  });
  it.each([
    { name: 'code only, cancel', restore: false, ask: false, surface: 'ui', accept: false, questions: 1 },
    { name: 'code only, confirm', restore: false, ask: false, surface: 'ui', accept: true, questions: 1 },
    { name: 'restore data', restore: true, ask: false, surface: 'ui', accept: true, questions: 1 },
    { name: 'explicit Ask', restore: false, ask: true, surface: 'ui', accept: true, questions: 1 },
    { name: 'agent policy', restore: false, ask: false, surface: 'agent', accept: false, questions: 0 },
  ] as const)('counts rollback confirmations for $name', async ({ restore, ask, surface, accept, questions }) => {
    const actionId = 'deployments.rollback';
    const input = { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'rollback-press',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1, deploymentId: 'retained',
      contentArtifactId: 'candidate', contentHeaderVersion: 1, contentBodyVersion: 1,
      ...(restore ? { restoreBackupId: 'backup-before-migration' } : {}) };
    let prompts = 0;
    let approvalRequests = 0;
    let effects = 0;
    const executor = createActionExecutor({
      prepareDeploymentAction: async () => ({ input, preview: { rollbackData: restore ? 'restoreBackup' : 'keep' } }),
      resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment', environmentId: input.environmentId } }),
      presentUserActionConfirmation: async () => { prompts++; return accept; },
      approvalsCreate: async () => { approvalRequests++; return { artifactId: 'agent-review' }; },
      deploymentAction: async () => {
        effects++;
        return { ok: true, environmentId: input.environmentId, revision: 2,
          deploymentId: 'rollback-result', deploymentRevision: 1, state: 'succeeded' };
      },
    } as ActionExecutorDeps);
    const result = await executor.execute(actionId, input, {
      surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
      serverId: 'home', serverIdentityId: 'srv_home', runtimeAccountId: 'account', actionRequestId: 'rollback-press',
      actionCaller: surface === 'ui' ? { kind: 'host' } : { kind: 'session', sessionId: 'requesting-session', starterDepth: 0, turnDepth: 0 },
      defaultSessionId: 'requesting-session', defaultSessionMachineId: 'requesting-machine',
      actionsSettings: { v: 1, actions: ask ? { [actionId]: { approvalRequiredSurfaces: ['ui'] } } : {} },
    });
    expect(prompts).toBe(questions);
    if (surface === 'agent') {
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
      expect(approvalRequests).toBe(1);
      expect(effects).toBe(0);
    } else if (accept) {
      expect(result).toMatchObject({ ok: true });
      expect(approvalRequests).toBe(0);
      expect(effects).toBe(1);
    } else {
      expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
      expect(approvalRequests).toBe(0);
      expect(effects).toBe(0);
    }
  });

  // Activate with P41/P42's admitted candidate producer and its live finite-exec consumer.
  it('admits an exact receipt selector without caller-owned Environment context', () => {
    const receipt = getActionSpec('deployments.receipts.get');
    expect(receipt.inputSchema.safeParse({ serverId: 'home', deploymentId: 'candidate' }).success).toBe(true);
    expect(receipt.inputSchema.safeParse({ serverId: 'home', environmentId: 'staging', deploymentId: 'candidate' }).success).toBe(true);
    expect(receipt.inputSchema.safeParse({ serverId: 'home', deploymentId: 'candidate', projectSourceId: 'forged' }).success).toBe(false);
  });

  it('returns the deployment recovery sentence with a typed Environment creation refusal', async () => {
    const executor = createActionExecutor({
      deploymentAction: async () => ({ ok: false, error: 'credential_scope_denied' }),
      presentUserActionConfirmation: async () => true,
    } as ActionExecutorDeps);
    const input = { serverId: 'home', projectSourceId: 'source', requestKey: 'create',
      protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'guest',
      contentArtifactId: 'private-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    expect(await executor.execute('deployments.environments.create', input, {
      surface: 'cli', serverId: 'home', authority: 'present_user',
    })).toMatchObject({ ok: false, errorCode: 'credential_scope_denied',
      error: readDeploymentFailureRecoveryV1('credential_scope_denied').remedy });
  });

  it('executes storage and deployment intents through the registered strict Action family', async () => {
    const artifacts = { contentArtifactId: 'private-content', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const intent = { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'deploy-a',
      targetLinkId: 'runtime', expectedTargetLinkRevision: 1, ...artifacts };
    const requests = [
      ['deployments.environments.create', { serverId: 'home', projectSourceId: 'source', requestKey: 'create',
        protection: 'nonProduction', purpose: 'standard', deployerMode: 'managers', controllerMachineId: 'guest', ...artifacts },
        { ok: true, environmentId: 'staging', revision: 1 }],
      ['deployments.environments.update', { serverId: 'home', environmentId: 'staging', expectedRevision: 1, ...artifacts },
        { ok: true, environmentId: 'staging', revision: 2 }],
      ['deployments.environments.controller.set', { serverId: 'home', environmentId: 'staging', expectedRevision: 1,
        controllerMachineId: 'new-controller' }, { ok: true, environmentId: 'staging', revision: 2 }],
      ['deployments.targets.link', { serverId: 'home', environmentId: 'staging', expectedRevision: 1, requestKey: 'link',
        role: 'runtime', targetId: 'own-server', machines: [{ machineId: 'guest', installationId: 'installation' }], ...artifacts },
        { ok: true, environmentId: 'staging', revision: 2, targetLinkId: 'runtime', targetLinkRevision: 1 }],
      ['deployments.deploy', intent, { ok: true, environmentId: 'staging', revision: 3,
        deploymentId: 'receipt-a', deploymentRevision: 2, state: 'succeeded' }],
      ['deployments.rollback', { ...intent, requestKey: 'rollback-a', deploymentId: 'receipt-a' },
        { ok: true, environmentId: 'staging', revision: 4, deploymentId: 'receipt-rollback', deploymentRevision: 2, state: 'succeeded' }],
    ] as const;
    // HTTP/daemon dispatch is this owner's genuine system boundary.
    const deps = { resolveEnvironmentApprovalScope: async () => ({ scope: { kind: 'environment' as const, environmentId: 'staging' } }),
      deploymentAction: async (id, input) => {
      const row = requests.find(row => row[0] === id);
      expect(input).toEqual(row?.[1]);
      return row![2];
    } } satisfies Pick<ActionExecutorDeps, 'deploymentAction' | 'resolveEnvironmentApprovalScope'>;
    const executor = createActionExecutor({ ...deps, presentUserActionConfirmation: async () => true } as ActionExecutorDeps);
    for (const [id, input, expected] of requests) {
      const spec = getActionSpec(id);
      expect(resolveActionApprovalRouting({ actionId: id, spec, context: { surface: 'agent' } }).required).toBe(true);
      expect(listActionSpecsForSurface('cli').some(row => row.id === id)).toBe(true);
      expect(await executor.execute(id, input, { surface: 'ui', serverId: 'home',
        authority: 'present_user' })).toEqual({ ok: true, result: expected });
    }
  });

  it('places a saved Environment Check on its recorded controller, keeping the App and Environment-less Checks on the Account', async () => {
    const spec = getActionSpec(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1);
    const saved = { serverId: 'srv_home', projectSourceId: 'source', environmentId: 'env', target: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' },
      fields: {}, credentialRef: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'cf-1' } };
    const place = (input: unknown, surface: 'cli' | 'mcp' | 'agent' | 'ui' | 'api') => resolveActionExecutionPlacementForInput(spec, input, undefined, surface);
    for (const surface of ['cli', 'mcp', 'agent'] as const) expect(place(saved, surface)).toBe('machine');
    for (const surface of ['ui', 'api'] as const) expect(place(saved, surface)).toBe('account');
    const { environmentId: _environmentId, ...beforeEnvironment } = saved;
    expect(place(beforeEnvironment, 'cli')).toBe('account');
    const { credentialRef: _credentialRef, ...hosted } = saved;
    expect(place({ ...hosted, controllerMachineId: null, hostedCredential: {} }, 'cli')).toBe('account');
    expect(spec.executionPlacements).toEqual(['account', 'machine']);

    const readEnvironmentController = (machineId: string | null) => async () => ({ ok: true as const, machineId });
    expect(await resolveDeploymentEnvironmentExecutionPlacementV1(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, saved,
      { readEnvironmentController: readEnvironmentController('controller-machine') })).toEqual({ ok: true, machineId: 'controller-machine' });
    // An Environment with no controller has no Machine to place at; the Check stays where it was asked.
    expect(await resolveDeploymentEnvironmentExecutionPlacementV1(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1, saved,
      { readEnvironmentController: readEnvironmentController(null) })).toEqual({ ok: true, machineId: null, environmentId: 'env' });
  });

  it('includes deployments.targets.check in DEPLOYMENT_ACTION_IDS_V1 as a specialized non-transport action with inputHints', () => {
    expect(DEPLOYMENT_ACTION_IDS_V1).toContain(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1);
    expect(isDeploymentActionIdV1(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1)).toBe(true);
    expect(isDeploymentTransportActionIdV1(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1)).toBe(false);
    expect(getActionRequiredServerFeatureId(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1)).toBe('deployments');
    const spec = getActionSpec(DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1);
    const hintPaths = spec.inputHints?.fields.map(field => field.path) ?? [];
    expect(hintPaths).toEqual(expect.arrayContaining([
      'serverId', 'projectSourceId', 'environmentId', 'target', 'fields', 'controllerMachineId', 'credentialRef', 'hostedCredential',
    ]));
    expect(doesExternalActionConsumeRequesterAccountContentV1({
      actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
      input: {
        serverId: 'srv_home',
        projectSourceId: 'source-1',
        controllerMachineId: 'machine-1',
        target: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' },
        fields: { projectName: 'my-pages' },
        credentialRef: { service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, accountId: 'cf-1' },
      },
      target: { kind: 'machine', machineId: 'machine-1' },
    })).toBe(true);
    expect(doesExternalActionConsumeRequesterAccountContentV1({
      actionId: DEPLOYMENT_TARGET_CHECK_ACTION_ID_V1,
      input: {
        serverId: 'srv_home',
        projectSourceId: 'source-1',
        controllerMachineId: null,
        target: { pluginId: 'happier.deploy.cloudflare', localId: 'pages' },
        fields: { projectName: 'my-pages' },
        hostedCredential: { kind: 'account', accountId: 'acc-1', service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' }, connectedAccountId: 'cf-1' },
      },
    })).toBe(false);
  });

  it('surfaces permission-changing update fields and rollout deploy fields on approval review cards', () => {
    const updateSpec = getActionSpec('deployments.environments.update');
    const updateHintPaths = updateSpec.inputHints?.fields.map(field => field.path) ?? [];
    expect(updateHintPaths).toEqual(expect.arrayContaining([
      'patch.deployerMode',
      'patch.deployerPrincipals',
      'patch.dataEditorMode',
      'patch.dataEditors',
      'patch.dataAgentAccess',
    ]));
    const deploySpec = getActionSpec('deployments.deploy');
    const deployHintPaths = deploySpec.inputHints?.fields.map(field => field.path) ?? [];
    expect(deployHintPaths).toEqual(expect.arrayContaining([
      'sha', 'onFailure', 'sourceMethod', 'whenBusy', 'services',
    ]));

    const updatePresentation = describeApprovalActionFields({
      actionId: 'deployments.environments.update',
      actionArgs: {
        serverId: 'home',
        environmentId: 'env-1',
        expectedRevision: 2,
        patch: {
          deployerMode: 'selected',
          deployerPrincipals: [{ kind: 'account', accountId: 'acc-2' }],
          dataEditorMode: 'selected',
          dataEditors: [{ kind: 'account', accountId: 'acc-3' }],
          dataAgentAccess: 'write',
        },
      },
    });
    const updatePaths = updatePresentation.rows
      .filter(row => row.kind === 'value' && row.technical !== true)
      .map(row => row.path);
    expect(updatePaths).toEqual(expect.arrayContaining([
      'patch.deployerMode',
      'patch.deployerPrincipals',
      'patch.dataEditorMode',
      'patch.dataEditors',
      'patch.dataAgentAccess',
    ]));

    const deployPresentation = describeApprovalActionFields({
      actionId: 'deployments.deploy',
      actionArgs: {
        serverId: 'home',
        environmentId: 'env-1',
        targetLinkId: 'link-1',
        requestKey: 'req-1',
        sha: 'a'.repeat(40),
        onFailure: 'keepPartial',
        sourceMethod: 'upload',
        whenBusy: 'supersede',
        services: ['web'],
      },
    });
    const deployPaths = deployPresentation.rows
      .filter(row => row.kind === 'value' && row.technical !== true)
      .map(row => row.path);
    expect(deployPaths).toEqual(expect.arrayContaining([
      'sha', 'onFailure', 'sourceMethod', 'whenBusy', 'services',
    ]));
  });

  it('uses provider-agnostic operationReentry and telemetry collector copy in core deployment specs', () => {
    const linkSpec = getActionSpec('deployments.targets.link');
    const baseSnapshot = {
      v: 1,
      operationId: 'op-1',
      actionId: 'deployments.targets.link',
      title: 'Link deployment target',
      state: 'failed',
      startedAtMs: 1,
      updatedAtMs: 2,
      cancellation: 'unsupported',
      progress: { kind: 'indeterminate' },
    } as unknown as Parameters<NonNullable<typeof linkSpec.operationReentry>>[0];
    expect(linkSpec.operationReentry?.({
      ...baseSnapshot,
      error: { errorCode: 'provider_unavailable', error: 'Provider unavailable', effectAttempted: false },
    })).toBe('freshEquivalentInput');
    expect(linkSpec.operationReentry?.({
      ...baseSnapshot,
      error: { errorCode: 'provider_unavailable', error: 'Provider unavailable', effectAttempted: true },
    })).toBe('replay');
    expect(linkSpec.operationReentry?.({
      ...baseSnapshot,
      error: { errorCode: 'provider_unavailable', error: 'Provider unavailable' },
    })).toBe('replay');

    const telemetrySpec = getActionSpec('deployments.environments.telemetry.set');
    const collectorDomainHint = telemetrySpec.inputHints?.fields.find(field => field.path === 'publicCollectorDomain');
    expect(collectorDomainHint?.title).toBeDefined();
    expect(collectorDomainHint?.title).not.toMatch(/Vercel|Cloudflare/i);
  });

  it('exposes optional projectSourceId and newProject on deployments.targets.check and patch.serviceEdit on deployments.environments.update', () => {
    const checkFields = getActionSpec('deployments.targets.check').inputHints?.fields ?? [];
    const projectSourceField = checkFields.find(field => field.path === 'projectSourceId');
    expect(projectSourceField).toBeDefined();
    expect(projectSourceField?.required).not.toBe(true);
    expect(checkFields).toContainEqual(expect.objectContaining({
      path: 'newProject',
      title: 'New Project and owner',
      widget: 'json',
    }));

    const updateFields = getActionSpec('deployments.environments.update').inputHints?.fields ?? [];
    expect(updateFields).toContainEqual(expect.objectContaining({
      path: 'patch.serviceEdit',
      title: 'Single-service definition edit',
      widget: 'json',
    }));
  });
});

describe('Session Allow deployment history', () => {
  const receipt = { ok: true, environmentId: 'environment', revision: 3, deploymentId: 'deployment',
    deploymentRevision: 4 } as const;

  it.each(['deployments.deploy', 'deployments.promote', 'deployments.rollback'] as const)(
    'records only a newly settled receipt for %s', actionId => {
      const spec = getActionSpec(actionId);
      expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true,
        result: { ...receipt, state: 'succeeded', createdByRequest: true } })).toBe('done');
      expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true,
        result: { ...receipt, state: 'succeeded' } })).toBeUndefined();
      expect(projectSessionAllowedOutcome(spec, { ok: true, allowedInSession: true,
        result: { ...receipt, state: 'queued', createdByRequest: true } })).toBeUndefined();
      expect(projectSessionAllowedOutcome(spec, { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
        details: { ...receipt, state: 'outcome_unknown', createdByRequest: true, requiredFact: 'deploymentActionResult', remedy: 'Check the deployment receipt.' } })).toBe('unknown');
      expect(projectSessionAllowedOutcome(spec, { ok: false, errorCode: 'outcome_unknown', error: 'outcome_unknown',
        details: { ...receipt, state: 'outcome_unknown', requiredFact: 'deploymentActionResult', remedy: 'Check the deployment receipt.' } })).toBeUndefined();
    },
  );
});
