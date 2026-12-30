import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { definePlugin, deploymentTargetRoleWithNativeSelectorV1, PluginError, DeploymentTargetRoleInputProtocolSchemasV1 } from '@happier-dev/plugin-sdk';
import { defineProtocolObject, defineProtocolString, defineProtocolArray } from '@happier-dev/plugin-sdk/protocol';
import { createDeploymentReadControllerV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readDeploymentRefusalRecoveryV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { DeploymentDataPreviewParentV1ProtocolSchema } from '@happier-dev/protocol/plugins/contributions/deploymentTargets';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/utils/web/radixCjs', async () => (await import('@/dev/testkit/mocks/radixCjs')).createRadixCjsModuleMock());
vi.mock('@/components/ui/popover', async importOriginal => (await import('@/dev/testkit/mocks/popover'))
  .createInlinePopoverModuleMock(importOriginal, { maxHeight: 640, maxWidth: 280, placement: 'bottom' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/projects/sources/useProjectSources', () => ({
  useProjectSource: () => ({ status: 'ready', source: { source: {
    id: 'source-1', name: 'App',
    repository: { provider: { kind: 'github', baseUrl: 'https://github.com' }, repository: { nameWithOwner: 'owner/app' } },
  } } }),
}));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { createDeploymentActions } = await import('./deploymentActions');
const { PreviewTemplateRows } = await import('./DeploymentPreviewTemplateRows');
const { Switch } = await import('@/components/ui/forms/Switch');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
afterEach(standardCleanup);

it.each(['enabled editor', 'initial Setup', 'implicit role', 'parent removed', 'only parent removed', 'saved link removed', 'switching from Own', 'provider branch',
  'Vercel initial Setup', 'Vercel with a provider branch'] as const)
('keeps preview branch selections recoverable in %s', async mode => {
  const setup = mode === 'initial Setup' || mode === 'Vercel initial Setup';
  const checkRefusal = mode === 'enabled editor';
  const hosted = mode === 'Vercel initial Setup' || mode === 'Vercel with a provider branch';
  const native = mode === 'provider branch' || mode === 'Vercel with a provider branch';
  const implicitRole = mode === 'implicit role';
  const alternateAvailable = mode === 'parent removed';
  const parentRemoved = alternateAvailable || mode === 'only parent removed';
  const linkRemoved = mode === 'saved link removed';
  const fromOwn = mode === 'switching from Own';
  const pluginId = 'com.example.preview-database';
  const execution = { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activate' } } as const;
  const closed = { type: 'object', properties: {}, additionalProperties: false } as const;
  const nativeSelectorSchema = { ...closed, properties: { branchId: { type: 'string', minLength: 1 } } } as const;
  const roleSchema = (role: 'branches.list' | 'branches.create' | 'branches.delete') =>
    deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1[role].jsonSchema, nativeSelectorSchema);
  const str = defineProtocolString();
  const output = defineProtocolObject({ branches: defineProtocolArray(defineProtocolObject({ providerProjectId: str, branchId: str, name: str }, { policy: 'closed' })),
    previewParent: DeploymentDataPreviewParentV1ProtocolSchema.optional() }, { policy: 'closed' });
  let reads = 0;
  let mutations = 0;
  let refuse = () => {};
  const pending = new Promise<void>(resolve => { refuse = resolve; });
  const failureCause = { errorClass: 'Error', phase: 'deployment.domain.native_execution',
    errorCode: 'deployment_conflict', httpStatus: 409 } as const;
  const read = { title: 'List database parents', execution, surfaces: ['ui'], dangerLevel: 'safe', readOnly: true,
    inputSchema: roleSchema('branches.list'),
    resultSchema: output,
    run: async () => { reads++; if (parentRemoved) throw new PluginError({ code: 'deployment_unavailable' });
      if (checkRefusal && reads === 1) { await pending; throw new PluginError({ code: 'deployment_failed' }); }
      if (checkRefusal && reads === 2) return { branches: [] };
      return { branches: [{ providerProjectId: 'project', branchId: 'main', name: 'Production' }], previewParent: {
        parentBranchRef: { providerProjectId: 'project', branchId: 'main' }, title: 'Production',
        databases: ['app', 'analytics'], roles: implicitRole ? ['app_owner'] : ['app_owner', 'reporter'] } }; } } as const;
  const write = { ...read, readOnly: false, dangerLevel: 'writesRemote', confirmation: { title: 'Change database?' },
    run: async () => { mutations++; return { branches: [] }; } } as const;
  // A real third-party data contribution exercises declaration discovery, Action dispatch and schema admission.
  const plugin = definePlugin({ id: pluginId, version: '1.0.0', displayName: 'Preview database',
    actions: { parents: read, create: { ...write, inputSchema: roleSchema('branches.create') },
      remove: { ...write, inputSchema: roleSchema('branches.delete'), dangerLevel: 'destructive' } },
    deploymentTargets: { database: { role: 'data', title: 'Database', targetKind: 'database', icon: 'server-outline',
      targetSchema: closed, linkSchema: closed, nativeSelectorSchema, dataV1: { branches: { listAction: 'parents', create: 'create', delete: 'remove', previewChoices: true, ...(native ? { providerNativePreview: true } : {}) } } } } });
  const serverId = await homes.addHome({ name: 'Preview database', serverUrl: 'https://preview-parent.test',
    serverIdentityId: 'srv_preview_database', accountId: 'owner', currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest,
    activate: api => plugin.activateAccount(api, execution.account), accountLifetime: account.accountLifetime, publishProjection: true });
  const link = createDeploymentTargetLinkHeaderV1({ id: 'data-link', role: 'data', targetKind: 'database', machines: [], members: [],
    source: { kind: 'plugin', contribution: { pluginId, localId: 'database' } } });
  const alternate = createDeploymentTargetLinkHeaderV1({ ...link, id: 'alternate-link', contentArtifactId: 'alternate-link-content' });
  const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
    serverId: account.accountLifetime.scope.serverId, runtimeTargetLinkId: 'runtime' }),
    targetLinks: [{ targetLink: link, content: {
      providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'main' },
      providerEnvironment: { kind: 'native', selection: { branchId: 'main' } }, credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId, localId: 'link' }, purpose: 'database.manage' },
        target: { kind: 'account', account: { service: { pluginId, localId: 'database' }, accountId: 'token' } } },
    } }] });
  await account.createArtifactDocument({ artifactId: link.contentArtifactId,
    header: { kind: 'deployment-target-link.v1', title: 'Customer database' }, body: JSON.stringify(detail.targetLinks[0]!.content) });
  if (alternateAvailable) {
    const alternateContent = { ...detail.targetLinks[0]!.content,
      providerIdentity: { providerAccountId: 'organization', providerResourceId: 'project', providerEnvironment: 'different' },
      providerEnvironment: { kind: 'native' as const, selection: { branchId: 'different' } } };
    detail.targetLinks.push({ targetLink: alternate, content: alternateContent });
    await account.createArtifactDocument({ artifactId: alternate.contentArtifactId,
      header: { kind: 'deployment-target-link.v1', title: 'Alternate database' }, body: JSON.stringify(alternateContent) });
  }
  type Template = NonNullable<ReturnType<typeof createDeploymentEnvironmentDetailV1>['content']>['previewTemplate'];
  const previous: Template = { v: 1, enabled: true, forkPreviews: 'off',
    repository: { kind: 'github', deployment: 'https://github.com', repository: 'owner/app' },
    runtimeTargetLinkId: 'runtime', domain: null, bindingBlueprints: [], data: [{
      kind: 'managed', dataTargetLinkId: linkRemoved ? 'removed-link' : link.id, ownership: 'happierManaged',
      parentBranchRef: { providerProjectId: 'project', branchId: 'old', displayName: 'Previous parent' },
      database: 'previous_database', role: 'previous_role',
    }] };
  const own: Template = { ...previous, data: [{ kind: 'template',
    templateRef: { sourceId: 'store', itemId: 'postgres', version: '17',
      ref: { kind: 'content', digest: `sha256:${'a'.repeat(64)}` } }, dataExportNames: [] }] };
  const runtime = hosted ? createDeploymentTargetLinkHeaderV1({
    id: 'runtime', environmentId: detail.environment.id, role: 'runtime', targetKind: 'vercel',
    source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' } },
    machines: [], members: [],
  }) : null;
  if (runtime) detail.targetLinks.push({ targetLink: runtime, content: {
    providerIdentity: { providerAccountId: 'team-one', providerResourceId: 'vercel-project', providerEnvironment: 'production' },
    providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
    credentialPrincipal: { kind: 'account', accountId: 'owner',
      purpose: { consumer: { pluginId: 'happier.deploy.vercel', localId: 'link' }, purpose: 'deploy.manage' },
      target: { kind: 'account', account: { service: { pluginId: 'happier.deploy.vercel', localId: 'service' }, accountId: 'token' } } },
    sourceMethod: 'gitIntegration', repositoryAccess: { status: 'ready', repository: previous.repository },
    preparedNative: { projectName: 'vercel-project', gitSource: { type: 'github', repoId: '4321' } },
  } });
  detail.content.previewTemplate = setup ? undefined : fromOwn ? own : hosted ? { ...previous, data: [] } : previous;
  const saved: Template[] = [];
  const controller = createDeploymentReadControllerV1({
    scope: { serverId, accountId: 'owner', projectSourceId: detail.environment.projectSourceId },
    transport: {
      listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readEnvironment: async () => ({ ok: true, value: detail }),
      listHistory: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
      readReceipt: async () => ({ ok: true, value: null }),
      listDomains: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    },
  });
  await answerExternalActionAccountForHome(homes, serverId, {
    machineId: detail.environment.controllerMachineId, actionId: 'action.invoke', tokenEpoch: 0,
    requesterInvocation: 'required', execute: async raw => {
      const invocation = getActionSpec('action.invoke').inputSchema.parse(raw);
      expect(invocation.action).toEqual({ pluginId, localId: 'parents' });
      const input = invocation.input;
      // The exact linked parent with its names, never a page of the provider's branches.
      expect(input).toMatchObject({ previewChoices: true });
      // Controller HTTP and the provider are the boundary; placement, custody and Action admission stay real.
      try { return output.parse(await read.run()); }
      catch (error) { if (error instanceof PluginError) return { errorCode: error.code, error: error.code }; throw error; }
    },
    failure: result => typeof result === 'object' && result !== null && 'errorCode' in result
      ? { errorCode: String(result.errorCode), error: String(result.errorCode), failureCause: parentRemoved
        ? { errorClass: 'Error', phase: 'deployment.supabase.branch.preview_parent', errorCode: 'deployment_unavailable', httpStatus: 404 }
        : failureCause } : null,
  });
  const readsBeforeOpen = homes.requestsFor('/v1/artifacts/read').length;
  const render = (key = 'original') => <PreviewTemplateRows key={key}
    detail={{ ...detail, content: { ...detail.content }, runtimeTargetLink: runtime, memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
    controller={controller} demand={{ mounted: true, visible: true, focused: true }} machineName={id => id}
    lifetime={account.accountLifetime} previewAvailability={setup ? 'off' : 'on'}
    inspect={createDeploymentActions(account.accountLifetime, detail.environment.projectSourceId).inspectPlatformTarget}
    prepareDefaults={async () => ({ values: { previewDatabase: 'branch', retainPreviousDeployments: 3 },
      sources: { previewDatabase: 'project' } })}
    saving={false} onSave={template => saved.push(template)} testID="preview" />;
  const screen = await renderScreen(render());
  try {
    const menu = (field: string) => screen.root.findAllByType(DropdownMenu)
      .find(node => node.props.testID === `preview.branch.${field}`);
    const picker = () => menu('parent')!;
    const setupSave = () => screen.root.findAll(node => node.props.testID === 'preview.setup.save'
      && typeof node.props.disabled === 'boolean' && typeof node.props.onPress === 'function')[0]!;
    const assertPending = async () => {
      if (setup) {
        expect(setupSave().props.disabled).toBe(true);
        await act(async () => setupSave().props.onPress());
      }
      expect(saved).toEqual([]);
    };
    if (setup) await act(async () => {
      const change = screen.root.findByType(Switch).props.onValueChange;
      if (!change) throw new Error('Expected the preview switch to accept changes');
      change(true);
    });
    if (hosted) {
      expect(screen.findByTestId('preview.domain')).toBeNull();
      expect(screen.findByTestId('preview.data:own')?.props.accessibilityState?.disabled).toBe(true);
      await screen.pressByTestIdAsync('preview.data:branch');
    }
    if (fromOwn) {
      await screen.pressByTestIdAsync('preview.data:branch');
      await assertPending();
      await screen.pressByTestIdAsync('preview.data:own');
      expect(picker()).toBeUndefined();
      await assertPending();
      await screen.pressByTestIdAsync('preview.data:branch');
    }
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(picker().props.items).toHaveLength(alternateAvailable ? 2 : 1);
    });
    if (setup) {
      await assertPending();
      expect(homes.requestsFor('/v1/artifacts/read').length).toBe(readsBeforeOpen);
    }
    await act(async () => picker().props.onOpenChange(true));
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(picker().props.items[0].title).toBe('Customer database'); });
    expect(reads).toBe(0);
    if (linkRemoved) {
      expect(picker().props.itemTrigger?.subtitle).toBe(t('projects.deployments.settingsSections.previewsDataBranchUnavailable'));
      expect(picker().props.items.map((item: { id: string }) => item.id)).toEqual([link.id]);
      expect(picker().props.itemTrigger?.itemProps?.disabled).toBe(false);
      expect(menu('database')).toBeUndefined();
      expect(menu('role')).toBeUndefined();
    }
    await act(async () => picker().props.onSelect(link.id));
    if (parentRemoved) {
      const missing = () => screen.root.findAllByType(SurfaceStateCard)
        .find(node => node.props.diagnosticCode === 'deployment_unavailable');
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(missing()).toBeDefined(); });
      if (!alternateAvailable) {
        expect(missing()?.props.action).toBeUndefined();
        expect(menu('database')).toBeUndefined();
        expect(menu('role')).toBeUndefined();
        expect(reads).toBe(1);
        expect(saved).toHaveLength(0);
        return;
      }
      expect(menu('database')).toBeUndefined();
      expect(menu('role')).toBeUndefined();
      expect(missing()?.props.action?.label).not.toBe(t('common.retry'));
      await act(async () => { await missing()?.props.action?.onPress(); });
      expect(picker().props.open).toBe(true);
      expect(picker().props.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: link.id, disabled: true }),
        expect.objectContaining({ id: alternate.id, disabled: false }),
      ]));
      expect(reads).toBe(1);
      expect(saved).toHaveLength(0);
      return;
    }
    if (checkRefusal) {
      await waitForHomeGovernance(async () => { await act(async () => {}); expect(reads).toBe(1); });
      expect(picker().props.itemTrigger?.itemProps?.disabled).toBe(true);
      await assertPending();
      await act(async () => refuse());
      const failure = () => screen.root.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'preview.branch.failed');
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(failure()?.props.diagnosticCode).toBe('deployment_failed');
        expect(failure()?.props.reason).toBe(readDeploymentRefusalRecoveryV1('deployment_failed', { failureCause })?.remedy);
      });
      const retry = failure()?.props.action;
      if (!retry) throw new Error('Expected the failure card to offer Retry');
      await act(async () => { await retry.onPress(); });
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(reads).toBe(2);
        expect(screen.findByTestId('preview.branch.empty')).not.toBeNull();
        expect(failure()).toBeUndefined();
      });
      await assertPending();
      await act(async () => picker().props.onSelect(link.id));
    }
    await waitForHomeGovernance(async () => { await act(async () => {});
      expect(menu('database')?.props.items.map((item: { id: string }) => item.id)).toEqual(['app', 'analytics']);
    });
    await assertPending();
    if (native) {
      expect(menu('ownership')?.props.items.map((item: { id: string }) => item.id)).toEqual(['happierManaged', 'providerNative']);
      expect(screen.getTextContent()).toContain(t('projects.deployments.settingsSections.previewsDataParentBody'));
      expect(screen.getTextContent()).not.toMatch(/copy of the main database/i);
      await act(async () => menu('ownership')?.props.onSelect('providerNative'));
      expect(screen.getTextContent()).toMatch(/copy of the main database/i);
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.settingsSections.previewsDataParentBody'));
      await assertPending();
    }
    await act(async () => menu('database')?.props.onSelect('analytics'));
    if (implicitRole) {
      expect(menu('role')).toBeUndefined();
    } else {
      await assertPending();
      await act(async () => menu('role')?.props.onSelect('reporter'));
    }
    if (setup) {
      expect(saved).toEqual([]);
      expect(setupSave().props.disabled).toBe(false);
      await act(async () => setupSave().props.onPress());
    }
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ enabled: true, runtimeTargetLinkId: 'runtime', data: [{
      kind: 'managed', dataTargetLinkId: link.id, ownership: native ? 'providerNative' : 'happierManaged',
      parentBranchRef: { providerProjectId: 'project', branchId: 'main', displayName: 'Production' },
      database: 'analytics',
    }] });
    const selection = saved[0]!.data[0]!;
    if (implicitRole) expect(selection).not.toHaveProperty('role');
    else expect(selection).toHaveProperty('role', 'reporter');
    if (!setup) {
      detail.content.previewTemplate = saved[0]!;
      const readsBeforeReload = reads;
      await act(async () => screen.update(render('reloaded')));
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(picker().props.itemTrigger?.detailFormatter?.(null)).toBe('Customer database · Production');
        expect(menu('database')?.props.itemTrigger?.detailFormatter?.(null)).toBe('analytics');
        if (native) expect(menu('ownership')?.props.selectedId).toBe('providerNative');
        if (implicitRole) expect(menu('role')).toBeUndefined();
        else expect(menu('role')?.props.itemTrigger?.detailFormatter?.(null)).toBe('reporter');
      });
      expect(reads).toBe(readsBeforeReload);
      await act(async () => menu('database')?.props.onOpenChange(true));
      await waitForHomeGovernance(async () => { await act(async () => {});
        expect(menu('database')?.props.selectedId).toBe('analytics');
      });
      expect(saved).toHaveLength(1);
    }
    expect(mutations).toBe(0);
  } finally { await screen.unmount(); await installed.dispose(); account.dispose(); await homes.reset(); }
});
