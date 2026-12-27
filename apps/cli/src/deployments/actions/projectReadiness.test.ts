import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import axios from 'axios';
import { normalizeComposeTemplateV1 } from '@happier-dev/protocol/registries/formats/composeTemplateNormalizationV1';
import { DeploymentTemplateV1Schema } from '@happier-dev/protocol/plugins/contributions/deploymentTemplates';
import { prepareDeploymentTemplateInstantiationV1 } from '@happier-dev/deployments';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionExecutor, type ActionExecutorDeps, FeaturesResponseSchema, DeploymentBackupManifestV1Schema, DeploymentBackupRunResultV1Schema,
  DeploymentBackupVerifyResultV1Schema } from '@happier-dev/protocol';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol';
import { type DeploymentBackupConfigurationV1, type DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { encodePlainArtifactStoredContent, ARTIFACT_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createFilesystemEffectAdmission } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemEffectAdmission';
import { createDaemonDeploymentActionDeps } from '../createDaemonDeploymentActionDeps';
import { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { ProjectSourceV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createProjectReadinessActionForHost } from './projectReadiness';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainV1';

it('preserves an admitted source refusal and adds the readiness step', async () => {
  const errorCode = 'target_mismatch';
  const details = { requiredFact: 'selectedSource', remedy: 'Select the source again.' };
  const read = createProjectReadinessActionForHost({
    readProjectSources: async () => { throw createActionExecuteFailureError({ ok: false, errorCode, error: errorCode, details }); },
    readEnvironment: async () => { throw new Error('Unexpected environment read'); },
    readHealthAndAlerts: async () => [],
  });
  await expect(read({ serverId: 'home', machineId: 'controller', projectId: 'project', environments: [] }, {}))
    .resolves.toMatchObject({ ok: false, errorCode, details: { ...details, step: 'readiness', code: errorCode } });
});

afterEach(() => vi.restoreAllMocks());

function readinessFixture(sourcePorts: Pick<Parameters<typeof createDaemonDeploymentActionDeps>[0],
  'acquirePluginRuntimeRegistryLease' | 'executeSourceReadAction'> & {
    readCollector?: () => unknown;
  } = {}) {
  let recordedTime = 1_800_000_000_000;
  vi.spyOn(Date, 'now').mockImplementation(() => recordedTime++);
  const detail = createDeploymentEnvironmentDetailV1();
  Object.assign(detail.environment, { id: 'production', projectSourceId: 'project', controllerMachineId: 'controller', revision: 2 });
  detail.targetLinks = [];
  detail.content.template = { templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1',
      ref: { kind: 'version', version: '1' } },
    definition: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` }, services: ['db'],
    data: [{ engine: 'postgres', service: 'db' }] };
  let metadataReads = 0;
  let projectSourceReads = 0;
  let healthSourceReads = 0;
  const projectSource = ProjectSourceV1Schema.parse({ id: 'project', revision: 1, name: 'App', owner: { kind: 'account', accountId: 'account' }, audience: [], createdByAccountId: 'account' });
  const additionalEnvironments = new Map<string, typeof detail>();
  const receipts = new Map<string, DeploymentReceiptDetailV1>();
  const domains: Array<ReturnType<typeof DeploymentDomainHeaderV1Schema.parse>> = [];
  // Only HTTP and target-daemon routing are replaced. Environment metadata,
  // private Artifact opening, access/scope/revision admission and composition stay real.
  const metadata = vi.spyOn(axios, 'request').mockImplementation(async config => {
    if (config.url?.includes('/v1/projects/sources/')) {
      projectSourceReads += 1;
      return { status: 200, data: { ok: true, source: projectSource, canManage: true } };
    }
    if (config.url?.includes('/v1/deployments/receipts/')) {
      const deploymentId = decodeURIComponent(new URL(String(config.url), 'https://home.test').pathname.split('/').at(-1)!);
      const receipt = receipts.get(deploymentId);
      if (!receipt) return { status: 404, data: { ok: false, error: 'deployment_not_found' } };
      return { status: 200, data: { ok: true, deployment: receipt.deployment, cancellable: false } };
    }
    if (new URL(String(config.url)).pathname.endsWith('/domains')) {
      return { status: 200, data: { ok: true, environmentId: 'production', revision: 2, domains, nextCursor: null } };
    }
    metadataReads += 1;
    const environmentId = decodeURIComponent(new URL(String(config.url), 'https://home.test').pathname.split('/').at(-1)!);
    const selected = additionalEnvironments.get(environmentId) ?? detail;
    return { status: 200, data: { ok: true, environment: selected.environment,
      ...(selected.secretScope ? { secretScope: selected.secretScope } : {}),
      ...(selected.controller ? { controller: selected.controller } : {}),
      targetLinks: selected.targetLinks.map(item => item.targetLink) } };
  });
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    if (url.endsWith('/v1/machines/collector')) return { status: 200, data: { machine: sourcePorts.readCollector?.() } };
    if (url.endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
    if (url.endsWith('/v1/account/encryption')) return { status: 200, data: { mode: 'plain', updatedAt: 0 } };
    if (new URL(String(url)).pathname === '/v3/automations') { healthSourceReads++; return { status: 200,
      data: { automations: [], nextCursor: null } }; }
    const link = detail.targetLinks.find(item => url.endsWith(`/${item.targetLink.contentArtifactId}`));
    if (link) return { status: 200, data: { id: link.targetLink.contentArtifactId, ownerAccountId: 'owner', access: 'owner',
      publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Runtime' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(link.content) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    const receipt = [...receipts.values()].find(item => url.endsWith(`/${item.deployment.contentArtifactId}`));
    if (receipt) return { status: 200, data: { id: receipt.deployment.contentArtifactId, ownerAccountId: 'owner', access: 'owner',
      publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deployment receipt' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(receipt.content) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
    return { status: 200, data: { id: detail.environment.contentArtifactId, ownerAccountId: 'owner', access: 'owner',
      publicAudience: 'none', encryptionMode: 'plain', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
      header: encodePlainArtifactStoredContent({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'App' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify(detail.content) }),
      headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 } };
  });
  vi.spyOn(axios, 'post').mockImplementation(async url => {
    if (new URL(String(url)).pathname === '/v3/automations/query') { healthSourceReads++; return { status: 200,
      data: { automations: [], nextCursor: null } }; }
    throw new Error('Unexpected Account mutation');
  });
  const identity = createFilesystemEffectAdmission();
  const operations = createHostActionOperationRuntime({ machineId: 'controller', resolveAccountId: async () => 'account' });
  const deps = createDaemonDeploymentActionDeps({ credentials: { token: 'fixture', encryption: null },
    serverId: 'home', serverHttpBaseUrl: 'https://home.test', machineId: 'controller',
    async resolveRequesterIdentity(context) {
      const requester = await identity.resolveActionRequester!(context);
      try { return requester.identity; } finally { await requester.dispose(); }
    }, readBackupOperations: (target) => operations.readDeploymentBackupOperations({ target }),
    runtime: { acquire: async () => { throw new Error('Unexpected runtime acquisition'); } }, ...sourcePorts });
  const nativeReads: string[] = [];
  const executor = createActionExecutor({ ...deps,
    prepareHostReviewedChildren: deps.prepareHostReviewedChildren as ActionExecutorDeps['prepareHostReviewedChildren'],
    routeHostChildAction: async request => {
    nativeReads.push(request.actionId);
    throw new Error('Unexpected native transport');
  } });
  const token = `header.${Buffer.from(JSON.stringify({ sub: 'account', tokenEpoch: 1,
    provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`;
  const credentialedExecutor = createCliActionExecutorFromCredentials({ credentials: { token, encryption: null },
    serverId: 'home', serverApiUrl: 'https://home.test', serverIdentityId: 'srv_home', machineId: 'controller',
    projectReadinessRead: deps.projectReadinessRead,
    resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
      features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {} }) }),
    actionsSettingsProvider: { getActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }) } });
  return { detail, metadata, executor, credentialedExecutor, operations, nativeReads, domains, readHomeReadiness: deps.projectReadinessRead,
    metadataReads: () => metadataReads,
    readCollectorReadiness: deps.projectReadinessRead, projectSourceReads: () => projectSourceReads, healthSourceReads: () => healthSourceReads, projectSource, additionalEnvironments, receipts };
}

describe('Project readiness through the public Action', () => {
  it('reads one retained health source for both Health and Alerts without native probes', async () => {
    const f = readinessFixture();
    expect(await f.credentialedExecutor.execute('projects.readiness.read', { serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }] },
    { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' })).toMatchObject({ ok: true, result: { facts: expect.arrayContaining([
      expect.objectContaining({ kind: 'health', status: 'actionNeeded', reason: 'health_checks_required' }),
      expect.objectContaining({ kind: 'alerts', status: 'actionNeeded', reason: 'health_alerts_required' }),
    ]) } });
    expect(f.healthSourceReads()).toBe(1);
    expect(f.metadataReads()).toBe(1);
    expect(f.nativeReads).toEqual([]);
  });
  it('reports the Home’s saved HTTP outcome and requires a separate check for an active Domain', async () => {
    const f = readinessFixture();
    const link = createDeploymentTargetLinkHeaderV1({ id: 'runtime', environmentId: 'production' });
    f.detail.environment.runtimeTargetLinkId = link.id;
    f.detail.targetLinks = [{ targetLink: link, content: {} }];
    const subject = { kind: 'environment', environmentId: 'production' };
    const source = { v: 1, subject, checks: [{ checkId: 'home-http',
      kind: { pluginId: 'happier.machine.services', localId: 'http' }, binding: { kind: 'healthCheck' },
      config: { endpoint: 'https://example.test/health', expectStatus: 200 }, periodMs: 300_000,
      consecutiveFailuresBeforeAlerting: 1 }] };
    const outcomes: unknown[] = [];
    for (const status of [undefined, 'up', 'down', 'up']) {
      if (outcomes.length === 3) f.domains.push(DeploymentDomainHeaderV1Schema.parse({
        v: 1, id: 'public-domain', environmentId: 'production', targetLinkId: link.id, revision: 1, state: 'active',
        contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1, createdByAccountId: 'account',
        createdAtMs: 1, updatedAtMs: 1,
      }));
      const output = await f.readHomeReadiness({ serverId: 'home', machineId: 'controller', projectId: 'project',
        environments: [{ environmentId: 'production', expectedRevision: 2 }], observeHealthChecks: true },
      { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' }, async actionId => {
        if (actionId !== 'workflow.trigger.list') throw new Error('Unexpected Account Action');
        return { ok: true, result: { sets: [], healthSources: [], homeHealthChecks: status === undefined ? [] : [{
          automationId: 'monitor', triggerId: 'home-http', enabled: true, source, result: { status, observedAt: 123 },
        }] } };
      });
      outcomes.push('facts' in output ? output.facts.find(fact => fact.kind === 'health') : output);
    }
    expect(outcomes).toMatchObject([
      { status: 'actionNeeded', reason: 'health_checks_required' },
      { status: 'ready', reason: 'health_checks_observed' },
      { status: 'actionNeeded', reason: 'health_check_failed' },
      { status: 'actionNeeded', reason: 'health_domain_coverage_required' },
    ]);
  });
  it('keeps admitted backup and secret facts when the health source transport fails', async () => {
    const f = readinessFixture();
    const diagnostic = vi.spyOn(logger, 'infoFile').mockImplementation(() => {});
    f.detail.content.backup = { notNeeded: true };
    f.detail.secretScope = { status: 'ready', reason: 'secret_scope_current', requiredGrantCount: 0, missingGrantCount: 0 };
    // The HTTP boundary fails; the saved-source reader and composite stay real.
    vi.spyOn(axios, 'post').mockRejectedValue(Object.assign(new Error('PRIVATE-TRANSPORT'), { code: 'ECONNRESET' }));
    const result = await f.credentialedExecutor.execute('projects.readiness.read', { serverId: 'home', machineId: 'controller',
      projectId: 'project', environments: [{ environmentId: 'production', expectedRevision: 2 }] },
    { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' });
    expect(result).toMatchObject({ ok: true, result: { status: 'unavailable', facts: expect.arrayContaining([
      expect.objectContaining({ kind: 'health', status: 'unavailable' }),
      expect.objectContaining({ kind: 'alerts', status: 'unavailable' }),
      expect.objectContaining({ kind: 'backups', status: 'ready', reason: 'notNeeded' }),
      expect.objectContaining({ kind: 'secrets', status: 'ready', reason: 'secret_scope_current' }),
    ]) } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE-TRANSPORT');
    expect(diagnostic.mock.calls.map(([message]) => JSON.parse(message))).toContainEqual(expect.objectContaining({
      event: 'workflow_action_failure', originalCode: 'ECONNRESET',
    }));
    expect(f.nativeReads).toEqual([]);
  });
  it('uses the selected collector’s current presence and exact retained trigger revision', async () => {
    let online = true;
    let installationId = 'collector-installation';
    const f = readinessFixture({ readCollector: () => ({
      id: 'collector', installationId, storageMode: 'plain', managedMachineRef: null, metadata: null, metadataVersion: 1,
      daemonState: null, daemonStateVersion: 1, active: online, activeAt: Date.now(), presenceProtocolVersion: 1,
    }) });
    f.detail.controller = { machineId: 'controller', state: 'available' };
    const request = f.metadata.getMockImplementation()!;
    f.metadata.mockImplementation(async config => new URL(String(config.url)).pathname.endsWith('/domains')
      ? { status: 200, data: { ok: true, environmentId: 'production', revision: 2, domains: [], nextCursor: null } }
      : request(config));
    const { createHealthCheckSourceInstanceIdV1 } = await import('@happier-dev/protocol/deployments/healthCheckSubjectV1');
    const { workflowTriggerHealthSourceRevisionV1 } = await import('@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1');
    const { healthResultCheckpointKey } = await import('@happier-dev/plugins-machine-services/health-results');
    const subject = { kind: 'environment', environmentId: 'production' } as const;
    const sourceInstanceId = createHealthCheckSourceInstanceIdV1(subject);
    const saved = { sourceInstanceId, enabled: true, automationId: 'check-automation', triggerId: 'check-trigger',
      revision: workflowTriggerHealthSourceRevisionV1('check-automation', 'check-trigger', 2),
      observer: { machineId: 'collector', machineInstallationId: 'collector-installation',
        pluginId: 'happier.machine.services', materializationId: 'collector-service' },
      source: { v: 1, subject, checks: [{ checkId: 'key-flow',
        kind: { pluginId: 'happier.machine.services', localId: 'http' }, binding: { kind: 'healthCheck' },
        config: { endpoint: 'https://example.test/health', expectStatus: 200 }, periodMs: 60_000,
        consecutiveFailuresBeforeAlerting: 1 }],
        alerts: { channels: [{ channelId: 'mail', destination: { connectionId: 'saved-mail' } }], phases: ['open', 'recovered'] } },
    };
    const read = async (triggerRevision: number, status: 'up' | 'down') => {
      const output = await f.readCollectorReadiness({ serverId: 'home', machineId: 'controller', projectId: 'project',
        environments: [{ environmentId: 'production', expectedRevision: 2 }], observeHealthChecks: true },
      { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' }, async actionId => {
        if (actionId === 'workflow.trigger.list') return { ok: true, result: { sets: [], healthSources: [saved] } };
        if (actionId !== 'action.invoke') throw new Error('Unexpected Account Action');
        return { ok: true, result: { items: [{ key: healthResultCheckpointKey(sourceInstanceId), source: { sourceInstanceId, subject },
          projection: { v: 1, members: [{ automationId: saved.automationId, triggerId: saved.triggerId,
            triggerRevision, sourceSelectorId: 'selector' }], checks: [{ checkId: 'key-flow', result: {
              status, observedAt: 123, evidence: { v: 1, items: [{ source: { kind: 'alert', label: 'HTTP' },
                author: { kind: 'process' }, text: 'Retained observation' }] },
            } }] },
        }] } };
      });
      return 'facts' in output ? output.facts.filter(fact => fact.kind === 'health' || fact.kind === 'alerts') : output;
    };
    expect(await read(2, 'up')).toMatchObject([
      { kind: 'health', status: 'ready', reason: 'health_checks_observed' },
      { kind: 'alerts', status: 'unavailable', reason: expect.not.stringMatching(/^health_observer_|^source_unavailable$/) },
    ]);
    expect(await read(1, 'down')).toMatchObject([
      { kind: 'health', status: 'unavailable', reason: 'health_check_observation_unavailable' },
      { kind: 'alerts', status: 'unavailable' },
    ]);
    installationId = 'replacement-installation';
    expect(await read(2, 'up')).toMatchObject([
      { kind: 'health', status: 'unavailable', reason: 'health_observer_presence_unavailable' },
      { kind: 'alerts', status: 'unavailable', reason: 'health_observer_presence_unavailable' },
    ]);
    installationId = 'collector-installation';
    online = false;
    for (const status of ['up', 'down'] as const) {
      expect(await read(2, status)).toMatchObject([
        { kind: 'health', status: 'unavailable', reason: 'health_observer_offline' },
        { kind: 'alerts', status: 'unavailable', reason: 'health_observer_offline' },
      ]);
    }
  });
  it('spends one retained Account source census for two selected Environments on the admitted controller', async () => {
    const f = readinessFixture();
    f.additionalEnvironments.set('staging', { ...f.detail, environment: { ...f.detail.environment, id: 'staging' } });
    const result = await f.credentialedExecutor.execute('projects.readiness.read', { serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }, { environmentId: 'staging', expectedRevision: 2 }] },
    { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' });
    expect(result).toMatchObject({ ok: true, result: { facts: expect.arrayContaining([
      expect.objectContaining({ kind: 'health', environmentId: 'production', reason: 'health_checks_required' }),
      expect.objectContaining({ kind: 'alerts', environmentId: 'production', reason: 'health_alerts_required' }),
      expect.objectContaining({ kind: 'health', environmentId: 'staging', reason: 'health_checks_required' }),
      expect.objectContaining({ kind: 'alerts', environmentId: 'staging', reason: 'health_alerts_required' }),
    ]) } });
    expect(f.healthSourceReads()).toBe(1);
    expect(f.metadataReads()).toBe(2);
    expect(f.projectSourceReads()).toBe(1);
    expect(f.nativeReads).toEqual([]);
  });
  it('binds admitted provider facts to the exact saved repository and preserves source transport failures', async () => {
    const runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.scm.forge.github'] } });
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'octo-org/example-app' };
    const currentResult = { repository,
      ci: { status: 'ready', reason: 'ci_source_present', setupSurface: { pluginId: 'happier.scm.forge.github', localId: 'actions' } },
      security: { status: 'actionNeeded', reason: 'security_source_required',
        setupSurface: { pluginId: 'happier.scm.forge.github', localId: 'triage-sources' } } };
    let response: ActionExecuteResult = { ok: true, result: currentResult };
    const requests: unknown[] = [];
    const f = readinessFixture({ acquirePluginRuntimeRegistryLease: () => runtime.controller.acquireRuntimeRegistry({
      resolveRuntimeRegistry: async () => runtime.registry }),
      // Account Action transport is the system boundary. Admission and provider lookup remain real.
      executeSourceReadAction: async (action, input) => { requests.push({ action, input }); return response; } });
    f.projectSource.repository = { provider: { id: 'happier.scm.forge.github/github', kind: 'github',
      displayName: 'GitHub', baseUrl: 'https://github.com' }, repository: { nameWithOwner: repository.repository }, protocol: 'https' };
    const request = { serverId: 'home', machineId: 'controller', projectId: 'project', environments: [] };
    const context = { surface: 'agent', serverId: 'home', runtimeAccountId: 'account' } as const;
    try {
      const projected = await f.credentialedExecutor.execute('projects.readiness.read', request, context);
      expect(projected, JSON.stringify({ projected, requests, providers: runtime.registry.contributes.scmHostingProviders?.map(provider => ({
        pluginId: provider.pluginId, id: provider.id, projectReadinessAction: provider.definition.projectReadinessAction,
      })) })).toMatchObject({ ok: true,
        result: { facts: expect.arrayContaining([expect.objectContaining({ kind: 'ci', status: 'ready' }),
          expect.objectContaining({ kind: 'security', status: 'actionNeeded', setupSurface: currentResult.security.setupSurface })]) } });
      expect(requests).toEqual([{ action: { pluginId: 'happier.scm.forge.github', localId: 'github/actions/project-readiness-read' },
        input: { repository } }]);
      response = { ok: true, result: { ...currentResult, repository: { ...repository, repository: 'octo-org/other' } } };
      expect(await f.credentialedExecutor.execute('projects.readiness.read', request, context)).toMatchObject({ ok: true,
        result: { facts: expect.arrayContaining([expect.objectContaining({ kind: 'ci', status: 'unavailable', reason: 'project_source_repository_mismatch' }),
          expect.objectContaining({ kind: 'security', status: 'unavailable', reason: 'project_source_repository_mismatch' })]) } });
      response = { ok: false, errorCode: 'source_transport_unavailable', error: 'PRIVATE-TOKEN' };
      const failed = await f.credentialedExecutor.execute('projects.readiness.read', request, context);
      expect(failed).toMatchObject({ ok: true, result: { facts: expect.arrayContaining([
        expect.objectContaining({ kind: 'ci', status: 'unavailable', reason: 'source_transport_unavailable' }),
        expect.objectContaining({ kind: 'security', status: 'unavailable', reason: 'source_transport_unavailable' }),
      ]) } });
      expect(JSON.stringify(failed)).not.toContain('PRIVATE-TOKEN');
    } finally { await runtime.dispose(); }
  });
  it('carries value-free grant coverage from the same admitted Environment read', async () => {
    const { credentialedExecutor: executor, detail, metadataReads } = readinessFixture();
    detail.secretScope = { status: 'ready', reason: 'secret_scope_current', requiredGrantCount: 2, missingGrantCount: 0 };
    const input = { serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }] };
    const context = { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' } as const;
    expect(await executor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({ kind: 'secrets', status: 'ready', reason: 'secret_scope_current',
        secretScope: { requiredGrantCount: 2, missingGrantCount: 0 } })]),
    } });
    expect(metadataReads()).toBe(1);
    detail.secretScope = { ...detail.secretScope, status: 'actionNeeded', reason: 'secret_scope_grants_required', missingGrantCount: 1 };
    expect(await executor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({ kind: 'secrets', status: 'actionNeeded',
        secretScope: { requiredGrantCount: 2, missingGrantCount: 1 } })]),
    } });
    expect(metadataReads()).toBe(2);
  });
  it('reads the exact saved Project source without an Environment or checkout', async () => {
    const { credentialedExecutor: executor, projectSourceReads, metadataReads, nativeReads } = readinessFixture();
    expect(await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project', environments: [],
    }, { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' })).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([
        expect.objectContaining({ kind: 'ci', status: 'actionNeeded', reason: 'project_repository_required' }),
        expect.objectContaining({ kind: 'security', status: 'actionNeeded', reason: 'project_repository_required' }),
      ]),
    } });
    expect(projectSourceReads()).toBe(1);
    expect(metadataReads()).toBe(0);
    expect(nativeReads).toEqual([]);
  });
  it('reads recorded backup facts from the admitted runtime when the caller selects only its Environment', async () => {
    const { credentialedExecutor: executor, detail, nativeReads } = readinessFixture();
    detail.content.backup = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
      occurrenceId: 'storage', config: {}, credentialBindings: [],
      sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
      ownership: { environmentId: 'production', prefix: 'production' }, retention: { kind: 'keepEverything' } };
    detail.targetLinks = [{ targetLink: createDeploymentTargetLinkHeaderV1({ environmentId: 'production',
      members: [{ machineId: 'controller', installationId: 'installation', state: 'active' }], machines: ['controller'] }), content: {} }];
    const result = await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }],
    }, { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({ kind: 'backups', status: 'actionNeeded',
        reason: 'no_verified_backup_yet', backups: expect.objectContaining({ history: { entries: [] } }) })]),
    } });
    expect(nativeReads).toEqual([]);
  });
  it('preserves the metadata transport owner failure code and safe step without private payload', async () => {
    const { executor, metadata } = readinessFixture();
    metadata.mockRejectedValue(Object.assign(new Error('PRIVATE-NATIVE-STDERR'), { code: 'stale_input',
      stderr: 'PRIVATE-NATIVE-STDERR', token: 'PRIVATE-TOKEN' }));
    const result = await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }],
    }, { surface: 'cli', serverId: 'home', runtimeAccountId: 'account' });
    expect(result).toMatchObject({ ok: false, errorCode: 'home_unreachable', error: 'home_unreachable',
      details: { step: 'readiness', code: 'home_unreachable' },
      failureCause: { errorClass: 'Error' } });
    expect(JSON.stringify(result)).not.toContain('PRIVATE-');
  });
  it('reports recorded current-source verification without opening the repository or acquiring secrets', async () => {
    const backup: DeploymentBackupConfigurationV1 = { configRevision: 2,
      destinationRef: { pluginId: 'example.storage', localId: 's3' }, occurrenceId: 'storage', config: {}, credentialBindings: [],
      sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' },
        { kind: 'dump', sourceId: 'analytics', service: 'analytics', consistency: 'logical' }],
      ownership: { environmentId: 'production', prefix: 'production' }, retention: { kind: 'keepEverything' } };
    const snapshot = { snapshotId: 'a'.repeat(64), treeId: 'b'.repeat(64), hostname: 'backup-host',
      time: '2026-11-04T09:00:00Z', paths: ['/db.dump'], tags: [] };
    const { credentialedExecutor: executor, detail, operations, nativeReads } = readinessFixture();
    detail.content.backup = backup;
    const input = { serverId: 'home', machineId: 'controller', projectId: 'project', environments: [{ environmentId: 'production',
      expectedRevision: 2, backups: { serverId: 'home', machineId: 'controller', installationId: 'installation', targetLinkId: 'link',
        deploymentId: 'deployment', environmentId: 'production', expectedRevision: 2, configRevision: 2 } }] };
    const context = { surface: 'cli', serverId: 'home', runtimeAccountId: 'account' } as const;
    expect(await executor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: { facts:
      expect.arrayContaining([expect.objectContaining({ kind: 'backups', status: 'actionNeeded', reason: 'no_verified_backup_yet',
        backups: expect.objectContaining({ history: { entries: [] } }) })]) } });
    const target = input.environments[0]!.backups;
    const record = (operationId: string, actionId: string, authoredInput: unknown, result: unknown) => {
      operations.store.create({ operationId, actionId, scope: { accountId: 'account', machineId: 'controller' },
        title: operationId, cancellation: 'unsupported', inputIdentity: JSON.stringify(authoredInput) });
      return operations.store.succeed(operationId, result)!;
    };
    const manifests = backup.sources.map((source, index) => DeploymentBackupManifestV1Schema.parse({
      schemaVersion: 1, environmentId: 'production', sourceId: source.sourceId, kind: 'dump', configRevision: 2,
      repositoryId: 'c'.repeat(64), snapshot: { ...snapshot, snapshotId: (index ? 'd' : 'a').repeat(64) },
      totalBytesProcessed: 1, totalFilesProcessed: 1, producerChecksumSha256: 'e'.repeat(64),
    }));
    const capture = record('capture', 'deployments.backups.run', target,
      DeploymentBackupRunResultV1Schema.parse({ kind: 'verified', operationId: 'capture', manifests }));
    const verify = (index: number) => {
      const snapshotId = manifests[index]!.snapshot.snapshotId;
      return record(`verify-${index}`, 'deployments.backups.verify', { ...target, backupOperationId: 'capture', snapshotId,
        level: 'manifestReadBack' }, DeploymentBackupVerifyResultV1Schema.parse({ kind: 'verified', operationId: `verify-${index}`,
        backupOperationId: 'capture', environmentId: 'production', configRevision: 2, repositoryId: 'c'.repeat(64),
        snapshotId, level: 'manifestReadBack', verified: true }));
    };
    verify(0);
    expect(await executor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: { facts:
      expect.arrayContaining([expect.objectContaining({ kind: 'backups', status: 'actionNeeded', reason: 'backup_verification_required' })]) } });
    const verified = verify(1);
    expect(await executor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: { facts:
      expect.arrayContaining([expect.objectContaining({ kind: 'backups', status: 'ready', reason: 'configured_sources_verified', backups: expect.objectContaining({
        lastSuccessfulBackup: { operationId: 'capture', completedAt: capture.settledAt, configRevision: 2,
          snapshotIds: manifests.map(manifest => manifest.snapshot.snapshotId) },
        lastVerification: { operationId: 'verify-1', completedAt: verified.settledAt, configRevision: 2,
          backupOperationId: 'capture', snapshotId: manifests[1]!.snapshot.snapshotId, level: 'manifestReadBack', result: 'verified' },
      }) })]) } });

    // The next backup had to leave one service out: the earlier, checked copy of it is no sign that it is still backed up.
    const partial = record('partial', 'deployments.backups.run', target, DeploymentBackupRunResultV1Schema.parse({ kind: 'verified',
      operationId: 'partial', manifests: [manifests[0]], missingServices: ['database-2'] }));
    record('verify-partial', 'deployments.backups.verify', { ...target, backupOperationId: 'partial',
      snapshotId: manifests[0]!.snapshot.snapshotId, level: 'manifestReadBack' }, DeploymentBackupVerifyResultV1Schema.parse({
      kind: 'verified', operationId: 'verify-partial', backupOperationId: 'partial', environmentId: 'production', configRevision: 2,
      repositoryId: 'c'.repeat(64), snapshotId: manifests[0]!.snapshot.snapshotId, level: 'manifestReadBack', verified: true }));
    expect(await executor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: { facts:
      expect.arrayContaining([expect.objectContaining({ kind: 'backups', status: 'actionNeeded', reason: 'backup_incomplete',
        backups: expect.objectContaining({
          lastSuccessfulBackup: expect.objectContaining({ operationId: 'partial', completedAt: partial.settledAt, missingServices: ['database-2'] }),
          history: { entries: expect.arrayContaining([expect.objectContaining({ operationId: 'partial', missingServices: ['database-2'] })]) },
        }) })]) } });

    // The backups move to another place: what was made and checked in the old one says nothing about the new one.
    detail.content.backup = { ...backup, configRevision: 3, destinationRef: { ...backup.destinationRef, localId: 'offsite' } };
    const moved = await executor.execute('projects.readiness.read', { ...input, environments: [{ ...input.environments[0]!,
      backups: { ...target, configRevision: 3 } }] }, context);
    expect(moved).toMatchObject({ ok: true, result: { facts: expect.arrayContaining([expect.objectContaining({ kind: 'backups',
      status: 'actionNeeded', reason: 'no_verified_backup_yet', backups: { history: { entries: expect.arrayContaining([
        expect.objectContaining({ operationId: 'capture', configRevision: 2, state: 'succeeded' })]) } } })]) } });
    expect(JSON.stringify(moved)).not.toMatch(/lastSuccessfulBackup|lastVerification/);
    expect(nativeReads).toEqual([]);
  });
  it('shows failed backup attempts and pruned snapshots alongside the last verification from scoped receipts', async () => {
    const { executor, detail, operations, nativeReads } = readinessFixture();
    detail.content.backup = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
      occurrenceId: 'storage', config: {}, credentialBindings: [],
      sources: [{ kind: 'dump', sourceId: 'db', service: 'db', consistency: 'logical' }],
      ownership: { environmentId: 'production', prefix: 'production' }, retention: { kind: 'keepEverything' } };
    const target = { serverId: 'home', machineId: 'controller', installationId: 'installation', targetLinkId: 'link',
      deploymentId: 'deployment', environmentId: 'production', expectedRevision: 2, configRevision: 1 };
    const record = (operationId: string, actionId: string, input: unknown) => operations.store.create({
      operationId, actionId, scope: { accountId: 'account', machineId: 'controller' }, title: operationId,
      cancellation: 'unsupported', inputIdentity: JSON.stringify(input),
    });
    record('failed-backup', 'deployments.backups.run', target);
    operations.store.fail('failed-backup', { errorCode: 'backup_failed', error: 'private-native-message' },
      { step: 'backup', privateValue: 'private-native-output' });
    record('prune', 'deployments.backups.prune', { ...target, retention: { kind: 'keep', last: 1 } });
    operations.store.succeed('prune', { kind: 'pruned', environmentId: 'production', configRevision: 1,
      forgottenSnapshotIds: ['a'.repeat(64)] });
    record('verification', 'deployments.backups.verify', { ...target, backupOperationId: 'capture',
      snapshotId: 'b'.repeat(64), level: 'repositoryCheck' });
    operations.store.succeed('verification', DeploymentBackupVerifyResultV1Schema.parse({ kind: 'verified',
      operationId: 'verification', backupOperationId: 'capture', environmentId: 'production', configRevision: 1,
      repositoryId: 'c'.repeat(64), snapshotId: 'b'.repeat(64), level: 'repositoryCheck', verified: true }));
    record('partial-prune', 'deployments.backups.prune', { ...target, retention: { kind: 'keep', last: 1 } });
    operations.store.fail('partial-prune', { errorCode: 'backup_failed', error: 'private-native-message' },
      { step: 'prune', code: 'backup_failed', removedSnapshotIds: ['d'.repeat(64)], uncertainSnapshotIds: [],
        privateValue: 'private-native-output' });
    const result = await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2, backups: target }],
    }, { surface: 'agent', serverId: 'home', runtimeAccountId: 'account' });
    expect(result).toMatchObject({ ok: true, result: { facts: expect.arrayContaining([
      expect.objectContaining({ kind: 'backups', backups: expect.objectContaining({ history: { entries: [
        expect.objectContaining({ operationId: 'partial-prune', action: 'prune', state: 'failed', snapshotIds: ['d'.repeat(64)] }),
        expect.objectContaining({ operationId: 'verification', action: 'verify', state: 'succeeded', snapshotIds: ['b'.repeat(64)] }),
        expect.objectContaining({ operationId: 'prune', action: 'prune', state: 'succeeded', snapshotIds: ['a'.repeat(64)] }),
        expect.objectContaining({ operationId: 'failed-backup', action: 'backup', state: 'failed', code: 'backup_failed', step: 'backup' }),
      ] }, lastVerification: expect.objectContaining({ operationId: 'verification', result: 'verified' }) }) }),
    ]) } });
    expect(JSON.stringify(result)).not.toContain('private-native');
    expect(nativeReads).toEqual([]);
  });
  it('reports remote backup receipts unavailable without inventing an empty local history', async () => {
    const { credentialedExecutor: executor, detail, nativeReads } = readinessFixture();
    detail.content.backup = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
      occurrenceId: 'storage', config: {}, credentialBindings: [],
      sources: [{ kind: 'dump', sourceId: 'main', service: 'db', consistency: 'logical' }],
      ownership: { environmentId: 'production', prefix: 'production' }, retention: { kind: 'keepEverything' } };
    expect(await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project', environments: [{ environmentId: 'production',
        expectedRevision: 2, backups: { serverId: 'home', machineId: 'another-target', installationId: 'installation',
          targetLinkId: 'link', deploymentId: 'deployment', environmentId: 'production', expectedRevision: 2, configRevision: 1 } }],
    }, { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' })).toMatchObject({ ok: true, result: { facts:
      expect.arrayContaining([expect.objectContaining({ kind: 'backups', status: 'unavailable', reason: 'service_operation_unavailable' })]) } });
    expect(nativeReads).toEqual([]);
  });
  it.each([
    ['membership', 'target_mismatch'], ['revision', 'stale_input'], ['access', 'deployment_access_denied'],
  ] as const)('does not contact selected native targets when the Environment owner refuses %s', async (refusal, code) => {
    const { executor, detail, nativeReads } = readinessFixture();
    if (refusal === 'membership') detail.environment.projectSourceId = 'another-project';
    else if (refusal === 'revision') detail.environment.revision = 1;
    else detail.environment.capabilities.read = false;
    expect(await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2,
        backups: { serverId: 'home', environmentId: 'production', expectedRevision: 2, configRevision: 1,
          machineId: 'native', installationId: 'installation', targetLinkId: 'link', deploymentId: 'deployment' } }],
    }, { surface: 'cli', serverId: 'home', runtimeAccountId: 'account' }))
      .toMatchObject({ ok: false, errorCode: code, details: { step: 'readiness', code } });
    expect(nativeReads).toEqual([]);
  });
  it('reads an exact Environment once through the credentialed host factory and discloses missing owners', async () => {
    const { credentialedExecutor: executor, detail, metadataReads } = readinessFixture();
    detail.content.backup = { notNeeded: true };
    delete detail.secretScope;
    const result = await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }],
    }, { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' });
    expect(result).toMatchObject({ ok: true, result: { status: 'unavailable', facts: expect.arrayContaining([
      { kind: 'backups', owner: 'deploymentBackups', environmentId: 'production', status: 'ready', reason: 'notNeeded' },
      expect.objectContaining({ kind: 'ci', status: 'actionNeeded', reason: 'project_repository_required' }),
      expect.objectContaining({ kind: 'secrets', environmentId: 'production', status: 'unavailable', reason: 'secret_scope_projection_unavailable' }),
    ]) } });
    expect(metadataReads()).toBe(1);
  });

  it('honors saved backup choices and the volume policy of an imported template', async () => {
    const { credentialedExecutor: executor, detail, receipts, nativeReads } = readinessFixture();
    const normalized = normalizeComposeTemplateV1({ title: 'Stateful service',
      document: JSON.stringify({ services: { app: { image: 'alpine:3', volumes: ['app-data:/data'] } },
        volumes: { 'app-data': {} } }) });
    if (normalized.state !== 'ready') throw new Error(JSON.stringify(normalized.diagnostics));
    const definition = detail.content.template!.definition;
    const templateRef = detail.content.template!.templateRef;
    const prepare = (template: typeof normalized.app,
      bindings: Parameters<typeof prepareDeploymentTemplateInstantiationV1>[0]['bindings'] = []) => ({
      ...prepareDeploymentTemplateInstantiationV1({ template, templateRef,
        source: parse(template.compose.document), bindings }).template,
      definition,
    });
    const read = async () => await executor.execute('projects.readiness.read', {
      serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }],
    }, { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' });
    const hasBackupFact = (fact: Record<string, unknown> = {}) => ({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({ kind: 'backups', environmentId: 'production', ...fact })]),
    } });

    detail.content.template = prepare(normalized.app);
    expect.soft(await read()).toMatchObject(hasBackupFact({ status: 'actionNeeded', reason: 'backup_configuration_required' }));

    const deploymentId = 'serving-deployment';
    const link = createDeploymentTargetLinkHeaderV1({ id: 'runtime-link', environmentId: 'production',
      activeDeploymentId: deploymentId,
      machines: ['controller'], members: [{ machineId: 'controller', installationId: 'installation', state: 'active' }] });
    detail.environment.runtimeTargetLinkId = link.id;
    detail.targetLinks = [{ targetLink: link, content: {} }];
    const catalog = JSON.parse(await readFile(new URL(
      '../../../../../packages/plugins/deployment-templates/resources/registry/apps.json', import.meta.url), 'utf8')) as {
      apps: Array<{ itemId: string; app: unknown }>;
    };
    const collector = DeploymentTemplateV1Schema.parse(catalog.apps.find(item => item.itemId === 'telemetry-collector')?.app);
    const collectorTemplate = prepare(collector, [{ purpose: 'variable', name: 'HAPPIER_SERVER_URL', phase: 'runtime',
      source: { kind: 'value', value: 'https://home.example.test' } }]);
    detail.content.template = collectorTemplate;
    const receipt = createDeploymentReceiptDetailV1();
    Object.assign(receipt.deployment, { id: deploymentId, environmentId: 'production', targetLinkId: link.id, state: 'succeeded' });
    receipt.content.machines = ['controller'];
    receipt.content.machineResults = [{ machineId: 'controller', installationId: 'installation', steps: [],
      currentDeploymentId: deploymentId, activation: 'succeeded', health: 'healthy', durableData: 'present' }];
    receipts.set(receipt.deployment.id, receipt);
    const optedOut = await read();
    expect(optedOut).toMatchObject({ ok: true });
    expect(optedOut).not.toMatchObject(hasBackupFact());

    detail.content.template = { ...collectorTemplate, volumes: undefined };
    expect.soft(await read()).toMatchObject(hasBackupFact({ status: 'actionNeeded', reason: 'backup_configuration_required' }));
    detail.content.template = collectorTemplate;
    detail.content.backup = { notNeeded: true };
    expect.soft(await read()).toMatchObject(hasBackupFact({ status: 'ready', reason: 'notNeeded' }));

    detail.content.template = prepare(normalized.app);
    detail.content.backup = { configRevision: 1, destinationRef: { pluginId: 'example.storage', localId: 's3' },
      occurrenceId: 'storage', config: {}, credentialBindings: [],
      sources: [{ kind: 'volume', sourceId: 'app-data', service: 'app', volume: 'app-data', consistency: 'stopDuringCopy' }],
      ownership: { environmentId: 'production', prefix: 'production' }, retention: { kind: 'keepEverything' } };
    expect.soft(await read()).toMatchObject(hasBackupFact({ status: 'actionNeeded', reason: 'no_verified_backup_yet' }));

    delete detail.content.template;
    detail.targetLinks = [];
    detail.content.backup = { notNeeded: true };
    expect.soft(await read()).toMatchObject(hasBackupFact({ status: 'ready', reason: 'notNeeded' }));
    expect(nativeReads).toEqual([]);
  });

  it('omits backups for an owner-confirmed Environment without durable data and rejects cross-Environment selectors', async () => {
    const { executor, detail } = readinessFixture();
    delete detail.content.template!.data;
    const input = { serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }] };
    const context = { surface: 'cli', serverId: 'home', runtimeAccountId: 'account' } as const;
    const result = await executor.execute('projects.readiness.read', input, context);
    expect(result).toMatchObject({ ok: true });
    expect(result).not.toMatchObject({ result: { facts: expect.arrayContaining([expect.objectContaining({ kind: 'backups' })]) } });
    const refused = await executor.execute('projects.readiness.read', { ...input, environments: [{ ...input.environments[0],
      backups: { serverId: 'home', machineId: 'native-target', installationId: 'installation', targetLinkId: 'link',
        deploymentId: 'deployment', environmentId: 'another-environment', expectedRevision: 2, configRevision: 1 },
    }] }, context);
    expect(refused).toMatchObject({ ok: false });
  });

  it('classifies public-repository Compose durability from the serving P41 receipt and fails closed without P41 proof', async () => {
    const f = readinessFixture();
    delete f.detail.content.template;
    const runtimeLink = createDeploymentTargetLinkHeaderV1({
      id: 'runtime-link', environmentId: 'production', targetKind: 'ownServer',
      machines: ['controller'], members: [{ machineId: 'controller', installationId: 'installation-a', state: 'active' }],
      activeDeploymentId: undefined,
    });
    f.detail.environment.runtimeTargetLinkId = runtimeLink.id;
    f.detail.targetLinks = [{ targetLink: runtimeLink, content: {} }];
    const input = { serverId: 'home', machineId: 'controller', projectId: 'project',
      environments: [{ environmentId: 'production', expectedRevision: 2 }] };
    const context = { surface: 'ui', serverId: 'home', runtimeAccountId: 'account' } as const;

    // 1. Undeployed public-repository Compose Environment (no serving receipt / P41 proof yet) -> fails closed!
    expect(await f.credentialedExecutor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({
        kind: 'backups', environmentId: 'production', status: 'unavailable', reason: 'durable_data_projection_unavailable',
      })]),
    } });

    // 2. Serving receipt without P41 durableData proof (legacy receipt) -> still fails closed!
    const makeReceipt = (id: string, durableData?: 'present' | 'absent') => {
      const base = createDeploymentReceiptDetailV1();
      return {
        deployment: { ...base.deployment, id, environmentId: 'production', targetLinkId: runtimeLink.id, state: 'succeeded' as const,
          contentArtifactId: `artifact-${id}` },
        content: {
          ...base.content,
          machines: ['controller'],
          machineResults: [{
            machineId: 'controller', installationId: 'installation-a', steps: [],
            currentDeploymentId: id, activation: 'succeeded' as const, health: 'healthy' as const,
            ...(durableData ? { durableData } : {}),
          }],
        },
      };
    };
    f.receipts.set('dep-legacy', makeReceipt('dep-legacy'));
    runtimeLink.activeDeploymentId = 'dep-legacy';
    expect(await f.credentialedExecutor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({
        kind: 'backups', environmentId: 'production', status: 'unavailable', reason: 'durable_data_projection_unavailable',
      })]),
    } });

    // 3. Serving receipt with P41 durableData: 'absent' (no Compose volumes and no image-declared/anonymous volumes) -> backup fact omitted!
    f.receipts.set('dep-stateless', makeReceipt('dep-stateless', 'absent'));
    runtimeLink.activeDeploymentId = 'dep-stateless';
    const statelessResult = await f.credentialedExecutor.execute('projects.readiness.read', input, context);
    expect(statelessResult).toMatchObject({ ok: true });
    expect(statelessResult).not.toMatchObject({ result: { facts: expect.arrayContaining([expect.objectContaining({ kind: 'backups' })]) } });

    // 4. Serving receipt with P41 durableData: 'present' (Compose volume or image-declared/anonymous volume) -> backup_configuration_required!
    f.receipts.set('dep-stateful', makeReceipt('dep-stateful', 'present'));
    runtimeLink.activeDeploymentId = 'dep-stateful';
    expect(await f.credentialedExecutor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({
        kind: 'backups', environmentId: 'production', status: 'actionNeeded', reason: 'backup_configuration_required',
      })]),
    } });

    // 5. Configuring backup as notNeeded transitions stateful Compose Environment to ready!
    f.detail.content.backup = { notNeeded: true };
    expect(await f.credentialedExecutor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({
        kind: 'backups', environmentId: 'production', status: 'ready', reason: 'notNeeded',
      })]),
    } });

    // 6. Active managed data target link proves durableData: 'present' even without template or serving receipt!
    delete f.detail.content.backup;
    runtimeLink.activeDeploymentId = undefined;
    f.detail.targetLinks.push({
      targetLink: createDeploymentTargetLinkHeaderV1({
        id: 'managed-db-link', environmentId: 'production', role: 'data', targetKind: 'plugin',
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deployments.neon', localId: 'postgres' } },
        machines: [], members: [],
      }),
      content: {},
    });
    expect(await f.credentialedExecutor.execute('projects.readiness.read', input, context)).toMatchObject({ ok: true, result: {
      facts: expect.arrayContaining([expect.objectContaining({
        kind: 'backups', environmentId: 'production', status: 'actionNeeded', reason: 'backup_configuration_required',
      })]),
    } });
  });
});
