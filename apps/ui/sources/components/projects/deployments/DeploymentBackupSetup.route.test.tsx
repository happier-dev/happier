// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DeploymentBackupConfigurationV1Schema } from '@happier-dev/deployments/contracts/v1';
import { createDeploymentManagedPostgresqlBackupSourceV1, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { DaemonContributionRegistryProjectionDescribeResponseSchema, PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/backup-destinations/src/manifest';
import { BACKUP_RECEIVER_RECIPE } from '../../../../../../packages/plugins/machine-recipes/src/backupReceiver';
import { BACKUP_RECEIVER_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { BackupDestinationContributionV1Schema, SFTP_BACKUP_DESTINATION_REF_V1 } from '@happier-dev/protocol/plugins/contributions/backupDestinations';
import { getWorkflowStarterExamplesV1 } from '@happier-dev/protocol/workflows/builtins/examples';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const modal = vi.hoisted(() => ({ show: vi.fn(() => 'backup-setup') }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: modal }).module);
const route = vi.hoisted(() => ({ environmentId: 'environment-staging', push: vi.fn() }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
  params: () => ({ deploymentEnvironment: route.environmentId, deploymentSetup: 'backups' }),
  router: { push: route.push },
}).module);
const transport = vi.hoisted(() => ({ read: vi.fn() }));
// The daemon RPC is the only substituted producer; catalog admission and setup remain real.
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', async () =>
  (await import('@/dev/testkit/mocks/serverScopedRpc')).createServerScopedMachineRpcBoundaryMock(request => transport.read(request)));
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { formatAutomationScheduleLabel } = await import('@/components/automations/list/automationListFormatting');
const { t } = await import('@/text');
/** Configure-mode props of the sheet (its props are a Configure | intent union). */
type ConfigureProps = Extract<React.ComponentProps<typeof DeploymentBackupSetupSheet>, { mode?: 'configure' }>;
/** A bundled destination as the daemon projects it: admitted through the contribution schema. */
function declaredDestination(localId: string) {
  const declared = PLUGIN_MANIFEST.contributes.backupDestinations?.find(entry => entry.id === localId);
  return declared ? BackupDestinationContributionV1Schema.parse(declared) : undefined;
}
const { formatMachineBytes } = await import('@/components/machines/vitals/machineVitalsPresentation');
const { Item } = await import('@/components/ui/lists/Item');
const { DeploymentBackupSetup, DeploymentBackupSetupSheet, DeploymentBackupControls, DeploymentBackupDestinationRow, DeploymentBackupScheduleRow } = await import('./DeploymentBackupControls');
const { ValueFieldSelect } = await import('@/components/ui/forms/ValueFieldSelect');
const { SessionMachineField } = await import('@/components/sessions/new/placement/SessionPlacementChips');
const { MachineSetupRecipeInputs } = await import('@/components/settings/machines/managed/MachineSetupRecipeInputs');
const { HappierInputField } = await import('@happier-dev/plugin-ui/presentation');
afterEach(() => { standardCleanup(); modal.show.mockClear(); transport.read.mockReset(); });

it('offers a restore drill that says a copy stays, and only where the page can open one', async () => {
  const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const onDrill = vi.fn();
  const row = (drill: (() => void) | null) => <DeploymentBackupScheduleRow detail={detail} onDrill={drill} actions={null} testID="backups" />;
  const screen = await renderScreen(row(onDrill));
  try {
    expect(screen.getTextContent()).toContain(t('projects.deployments.overviewStatus.restoreCopyHint'));
    await screen.pressByTestIdAsync('backups.drill');
    expect(onDrill).toHaveBeenCalledTimes(1);
    expect(route.push).not.toHaveBeenCalled();
    expect(transport.read).not.toHaveBeenCalled();
    await act(async () => screen.update(row(null)));
    expect(screen.findByTestId('backups.drill')).toBeNull();
  } finally { await screen.unmount(); }
});

it('shows a failed schedule read with its code, request id and Retry, not a bare Unavailable', async () => {
  const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const { HappyError } = await import('@/utils/errors/errors');
  // The page's actions owner is the injected seam; its read refuses as the Action front door does.
  const backupScheduleSets = vi.fn(async () => { throw new HappyError('internal_error', false,
    { code: 'internal_error', requestId: '5b2057fb-request' }); });
  const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
  const screen = await renderScreen(<DeploymentBackupScheduleRow detail={detail}
    actions={{ backupScheduleSets } as never} testID="backups" />);
  try {
    const card = () => screen.findAllByType(SurfaceStateCard).find(node => node.props.testID === 'backups.schedule.failed');
    await vi.waitFor(() => expect(card()).toBeDefined());
    expect(screen.findAllByProps({ testID: 'backups.schedule' })[0]?.props.subtitle).toBeUndefined();
    expect(card()!.props.title).toBe(t('projects.deployments.settingsSections.scheduleReadFailed'));
    expect(card()!.props.diagnosticCode).toBe('internal_error');
    expect(card()!.props.diagnosticDetail).toContain('5b2057fb-request');
    await act(async () => { card()!.props.action.onPress(); });
    await vi.waitFor(() => expect(backupScheduleSets).toHaveBeenCalledTimes(2));
  } finally { await screen.unmount(); }
});

it('reads local path capacity on the runtime Machine before Test, on path changes and when the saved destination reopens', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Backup path capacity', serverUrl: 'https://backup-capacity.test',
    accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const runtime = selectDeploymentRuntimeTargetLinkV1(initial);
  if (!runtime) throw new Error('Expected runtime target fixture');
  const runtimeMachineId = 'backup-runtime-machine';
  const replacementMachineId = 'replacement-runtime-machine';
  const detail = { ...initial, environment: { ...initial.environment, serverId },
    runtimeTargetLink: { ...runtime, machines: [runtimeMachineId],
      members: runtime.members.map(member => ({ ...member, machineId: runtimeMachineId })) },
    memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  await publishMachineInventoryForTest(account.accountLifetime.scope, [
    createMachineFixture({ id: runtimeMachineId, activeAt: Date.now() }),
    createMachineFixture({ id: replacementMachineId, activeAt: Date.now() }),
    createMachineFixture({ id: detail.environment.controllerMachineId, activeAt: Date.now() }),
  ]);
  const definition = declaredDestination('local');
  if (!definition) throw new Error('Expected local destination');
  const destination = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
    pluginVersion: PLUGIN_MANIFEST.version, definition };
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { backupDestinations: { family: 'backupDestinations', entriesById: { [destination.id]: destination } } } });
  const reads: Array<{ machineId: string; path: string }> = [];
  let settlePreviousPath: ((value: unknown) => void) | undefined;
  transport.read.mockImplementation((request: { method: string; machineId: string; payload: { path: string } }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    if (request.method === 'daemon.storage.path.capacity.get') {
      reads.push({ machineId: request.machineId, path: request.payload.path });
      if (request.payload.path === '/pending') return new Promise(resolve => { settlePreviousPath = resolve; });
      return request.payload.path === '/unavailable' ? { status: 'unknown', path: '/unavailable', reason: 'path_not_found' }
        : { status: 'known', path: request.payload.path, freeBytes: request.payload.path === '/full' ? 0
          : request.machineId === detail.environment.controllerMachineId ? 12288
            : request.machineId === replacementMachineId ? 8192 : 4096,
          observedAt: 1794300000000, volume: { volumeId: 'archive', mountPath: '/archive-disk', label: 'Archive' } };
    }
    throw new Error(`Capacity review must not run a repository effect: ${request.method}`);
  });
  const configure = vi.fn<ConfigureProps['configure']>();
  const common = { detail, destination, lifetime: account.accountLifetime, machine: runtimeMachineId,
    testID: 'capacity-setup', sourceChoices: [{ kind: 'volume' as const, sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' as const }],
    review: { pendingId: null, request() {}, open() {} }, configure, onChanged() {}, onClose() {} };
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { endpointStatus } = storage.getState();
  // The focused Home's socket is disconnected by the fixture. Supply its online ingress for the destination projection read.
  storage.setState({ endpointStatus: 'online' });
  const screen = await renderScreen(<DeploymentBackupSetupSheet {...common} />);
  const changePath = (path: string) => act(async () => screen.findAllByType(HappierInputField)
    .find(field => field.props.field.path === 'path')!.props.onChange(path));
  try {
    await changePath('/backups');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatMachineBytes(4096, 'storage')));
    await changePath('/pending');
    await vi.waitFor(() => expect(settlePreviousPath).toBeDefined());
    await changePath('/full');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatMachineBytes(0, 'storage')));
    await act(async () => settlePreviousPath?.({ status: 'known', path: '/pending', freeBytes: 65536, observedAt: 1794300000000 }));
    expect(screen.getTextContent()).toContain(formatMachineBytes(0, 'storage'));
    expect(screen.getTextContent()).not.toContain(formatMachineBytes(65536, 'storage'));
    await changePath('/unavailable');
    // An unreadable path is the page's failure line: it names where, and keeps the typed cause behind Details (VISUAL-136 E3).
    await vi.waitFor(() => expect(screen.findAllByProps({ diagnosticCode: 'path_not_found' }).length).toBeGreaterThan(0));
    expect(screen.getTextContent()).not.toContain('path_not_found');
    expect(reads).toEqual(['/backups', '/pending', '/full', '/unavailable'].map(path => ({ machineId: runtimeMachineId, path })));
    expect(configure).not.toHaveBeenCalled();
    const configuration = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
      destinationRef: { pluginId: destination.pluginId, localId: definition.id }, occurrenceId: definition.id,
      config: { path: '/backups' }, credentialBindings: [], sources: common.sourceChoices,
      ownership: { environmentId: detail.environment.id, prefix: '' }, retention: { kind: 'keepEverything' } });
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={detail} configuration={configuration}
      lifetime={account.accountLifetime} actions={null} testID="capacity-saved" />));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatMachineBytes(4096, 'storage')));
    expect(reads.at(-1)).toEqual({ machineId: runtimeMachineId, path: '/backups' });
    expect(reads).toHaveLength(5);
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={{ ...detail, runtimeTargetLink: {
      ...detail.runtimeTargetLink, machines: [replacementMachineId],
      members: detail.runtimeTargetLink.members.map(member => ({ ...member, machineId: replacementMachineId })),
    } }} configuration={configuration} lifetime={account.accountLifetime} actions={null} testID="capacity-saved" />));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatMachineBytes(8192, 'storage')));
    expect(reads.at(-1)).toEqual({ machineId: replacementMachineId, path: '/backups' });
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={{ ...detail, runtimeTargetLink: null }}
      configuration={configuration} lifetime={account.accountLifetime} actions={null} testID="capacity-saved" />));
    expect(screen.getTextContent()).not.toContain(formatMachineBytes(4096, 'storage'));
    expect(screen.getTextContent()).not.toContain(formatMachineBytes(8192, 'storage'));
    expect(reads).toHaveLength(6);

    const managedSources = [createDeploymentManagedPostgresqlBackupSourceV1('managed-link')];
    const managedConfiguration = { ...configuration, sources: managedSources };
    const controllerCapacity = formatMachineBytes(12288, 'storage');
    await act(async () => screen.update(<DeploymentBackupSetupSheet {...common}
      sourceChoices={managedSources} current={managedConfiguration} />));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(controllerCapacity));
    expect(reads.at(-1)).toEqual({ machineId: detail.environment.controllerMachineId, path: '/backups' });
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={detail} configuration={managedConfiguration}
      lifetime={account.accountLifetime} actions={null} testID="capacity-saved" />));
    await vi.waitFor(() => expect(reads).toHaveLength(8));
    expect(reads.at(-1)).toEqual({ machineId: detail.environment.controllerMachineId, path: '/backups' });
    expect(screen.getTextContent()).toContain(controllerCapacity);
  } finally { await screen.unmount(); storage.setState({ endpointStatus }); account.dispose(); }
});

it('shows unknown local capacity before effects and keeps zero capacity eligible for Keep everything', async () => {
  const base = createDeploymentEnvironmentDetailV1();
  const initial = createDeploymentEnvironmentDetailV1({ content: { ...base.content, bindings: [
    { purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword',
      source: { kind: 'secret', ref: 'happier:shared-secret:v1:repository-password', resourceRevision: 1 } },
  ] } });
  const detail = { ...initial, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const definition = declaredDestination('local');
  if (!definition) throw new Error('Expected canonical local destination');
  const destination = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
    pluginVersion: PLUGIN_MANIFEST.version, definition };
  const configure = vi.fn<ConfigureProps['configure']>(async input => input.intent === 'test'
    ? { kind: 'tested', test: { kind: 'reachable', repositoryId: 'a'.repeat(64) },
      review: { capacity: { status: 'known', path: '/backups/repository', freeBytes: 0, observedAt: 1794300000000,
        volume: { volumeId: 'archive', mountPath: '/archive-disk', label: 'Archive' } } } }
    : { kind: 'configured', environmentId: detail.environment.id, revision: 2,
      configuration: DeploymentBackupConfigurationV1Schema.parse(input.configuration) });
  const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
    machine="Backup Machine" testID="local-setup" configure={configure}
    sourceChoices={[{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }]}
    review={{ pendingId: null, request() {}, open() {} }} onChanged={() => {}} onClose={() => {}} />);
  try {
    // No directory yet: nothing is said about free space (R16-D7: "Free space unavailable" before any path).
    expect(screen.findAllByType(SurfaceStateCard).find(row => row.props.testID === 'local-setup.capacityReview')).toBeUndefined();
    expect(configure).not.toHaveBeenCalled();
    await act(async () => screen.findAllByType(HappierInputField).find(field => field.props.field.path === 'path')!.props.onChange('/backups'));
    expect(screen.findAllByType(SurfaceStateCard).find(row => row.props.testID === 'local-setup.capacityReview')?.props.title)
      .toBe(t('projects.deployments.settingsSections.setupCapacityUnknown'));
    await screen.pressByTestIdAsync('local-setup.test');
    expect(configure).toHaveBeenCalledWith(expect.objectContaining({ intent: 'test' }));
    expect(screen.getTextContent()).toContain(formatMachineBytes(0, 'storage'));
    expect(screen.findAllByType(Item).find(row => row.props.testID === 'local-setup.capacity')?.props.subtitle)
      .toContain('/archive-disk');
    await screen.pressByTestIdAsync('local-setup.save');
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'save',
      configuration: expect.objectContaining({ retention: { kind: 'keepEverything' } }) }));
  } finally { await screen.unmount(); }
});

it.each([
  { path: 'prefix', valid: 'shop/eu', invalid: ['shop/', 'shop//eu', 'shop/./eu', 'shop/../eu'] },
  { path: 'bucket', valid: 'recovery', invalid: ['my bucket'] },
])('explains an invalid S3 $path and blocks both Test and Save before configuring', async ({ path, valid, invalid }) => {
  const base = createDeploymentEnvironmentDetailV1();
  const definition = declaredDestination('s3');
  if (!definition) throw new Error('Expected canonical S3 destination');
  const initial = createDeploymentEnvironmentDetailV1({ content: { ...base.content, bindings:
    definition.credentialRoles.filter(role => !role.optional).map(({ role }) => ({
      purpose: 'backupDestination', configKey: 'destination', role,
      source: { kind: 'secret', ref: `happier:shared-secret:v1:${role}`, resourceRevision: 1 },
    })) } });
  const detail = { ...initial, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const destination = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
    pluginVersion: PLUGIN_MANIFEST.version, definition };
  const configure = vi.fn<ConfigureProps['configure']>(async () =>
    ({ kind: 'tested', test: { kind: 'reachable', repositoryId: 'a'.repeat(64) } }));
  const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
    machine="Backup Machine" testID="s3-setup" configure={configure}
    sourceChoices={[{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }]}
    review={{ pendingId: null, request() {}, open() {} }} onChanged={() => {}} onClose={() => {}} />);
  const fill = (fieldPath: string, value: string) => act(async () =>
    screen.findAllByType(HappierInputField).find(field => field.props.field.path === fieldPath)!.props.onChange(value));
  const isDisabled = (id: string) => screen.findAll(node => node.props.testID === id && node.props.disabled !== undefined)[0]?.props.disabled;
  try {
    await fill('endpoint', 'https://objects.example.test');
    await fill('bucket', 'recovery');
    await fill('prefix', 'shop/eu');
    for (const value of invalid) {
      await fill(path, value);
      expect(isDisabled('s3-setup.test')).toBe(true);
      expect(isDisabled('s3-setup.save')).toBe(true);
      expect(screen.getTextContent()).toContain(t('deploymentRecovery.remedy.invalid_destination_config'));
      await screen.pressByTestIdAsync('s3-setup.test');
      await screen.pressByTestIdAsync('s3-setup.save');
      expect(configure).not.toHaveBeenCalled();
    }

    await fill(path, valid);
    expect(screen.getTextContent()).not.toContain(t('deploymentRecovery.remedy.invalid_destination_config'));
    await screen.pressByTestIdAsync('s3-setup.test');
    expect(configure).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ intent: 'test',
      configuration: expect.objectContaining({ config: expect.objectContaining({ endpoint: 'https://objects.example.test',
        bucket: 'recovery', prefix: 'shop/eu' }) }) }));
  } finally { await screen.unmount(); }
});

it.each(['test', 'save'] as const)('shows the registry limit and opens Container registries when Backups %s is refused', async intent => {
  const base = createDeploymentEnvironmentDetailV1();
  const initial = createDeploymentEnvironmentDetailV1({ content: { ...base.content, bindings: [
    { purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword',
      source: { kind: 'secret', ref: 'happier:shared-secret:v1:repository-password', resourceRevision: 1 } },
  ] } });
  const detail = { ...initial, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const definition = declaredDestination('local');
  if (!definition) throw new Error('Expected canonical local destination');
  const destination = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
    pluginVersion: PLUGIN_MANIFEST.version, definition };
  const { HappyError } = await import('@/utils/errors/errors');
  const configure = vi.fn<ConfigureProps['configure']>(async () => {
    throw new HappyError('native_failed', false, { code: 'native_failed', failureCause: {
      phase: 'deployment.native.image.registry.deployment_image_rate_limited', errorClass: 'Error',
      errorCode: 'deployment_image_rate_limited', httpStatus: null, nativeErrorReason: 'docker_hub',
    } });
  });
  const openRecovery = vi.fn();
  const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
    machine="Backup Machine" testID="limited-setup" configure={configure}
    sourceChoices={[{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }]}
    review={{ pendingId: null, request() {}, open() {}, openRecovery }} onChanged={() => {}} onClose={() => {}} />);
  try {
    await act(async () => screen.findAllByType(HappierInputField).find(field => field.props.field.path === 'path')!.props.onChange('/backups'));
    await screen.pressByTestIdAsync(`limited-setup.${intent}`);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Docker Hub is limiting pulls on Backup Machine.'));
    await screen.pressByTestIdAsync('limited-setup.refused.recovery');
    expect(openRecovery).toHaveBeenCalledWith('registryCredentials');
  } finally { await screen.unmount(); }
});

it('shows the saved custom schedule for the stable Environment before a deployment exists', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Scheduled backups', serverUrl: 'https://scheduled-backups.test',
    serverIdentityId: `srv_${'6'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId }, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const starter = getWorkflowStarterExamplesV1().find(entry => entry.key === 'nightly-backups');
  if (!starter) throw new Error('Expected canonical Nightly starter');
  const schedule = { kind: 'cron' as const, scheduleExpr: '30 3 * * *', everyMs: null, timezone: 'Europe/Amsterdam' };
  const initialRow = createWorkflowAutomationDetailFixture({ id: 'custom-backup-schedule', revision: 1,
    triggerId: 'custom-nightly', definition: starter.definition });
  const automations = createWorkflowAutomationHttpBoundary();
  automations.rows.set(initialRow.id, AutomationDefinitionDetailSchema.parse({ ...initialRow,
    executionRecipe: { ...initialRow.executionRecipe, workflow: { t: 'plain', v: {
      workspace: { directory: '~' }, executionTarget: { kind: 'detached_run' }, inlineDefinition: starter.definition,
      inputs: { backupEnvironment: { serverId: account.accountLifetime.scope.serverId, environmentId: detail.environment.id },
        verificationLevel: 'manifestReadBack' } } } },
    triggers: initialRow.triggers.map(trigger => ({ ...trigger, schedule })) }));
  homes.answer(serverId, 'POST /v3/automations/query', { select: async (input, request) => {
    const response = await automations.handle(new URL(request.url), { ...request.init, body: JSON.stringify(input) });
    if (!response) throw new Error('Expected canonical Automation read boundary');
    const body: unknown = await response.json();
    expect(body).toEqual(expect.objectContaining({ automations: [expect.objectContaining({ id: initialRow.id })] }));
    return { status: response.status, body };
  } });
  const { createDeploymentActions } = await import('./deploymentActions');
  const actions = createDeploymentActions(account.accountLifetime, detail.environment.projectSourceId);
  const screen = await renderScreen(<DeploymentBackupScheduleRow detail={detail}
    actions={actions} testID="backups" />);
  try {
    await vi.waitFor(() => expect(screen.findAllByType(Item).find(row => row.props.testID === 'backups.schedule')?.props.subtitle)
      .toContain(formatAutomationScheduleLabel({ schedule })));
    expect(automations.creates).toEqual([]);
  } finally { await screen.unmount(); account.dispose(); }
});

it('turns nightly backups on for the night where the person is', async () => {
  const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // The page's actions owner is the injected seam; it answers with the schedule it was given.
  const addBackupSchedule = vi.fn(async ({ schedule }: Readonly<{ schedule: unknown }>) => ({ set: { automationId: 'nightly', revision: 1,
    enabled: true, health: 'available', context: { inputs: {}, actionApprovals: [{ triggerId: 'nightly-trigger' }] },
    triggers: [{ id: 'nightly-trigger', kind: 'schedule', enabled: true, schedule }] } }));
  const screen = await renderScreen(<DeploymentBackupScheduleRow detail={detail}
    actions={{ backupScheduleSets: async () => [], addBackupSchedule } as never} testID="backups" />);
  try {
    await vi.waitFor(() => expect(screen.findByTestId('backups.schedule.on')).not.toBeNull());
    await screen.pressByTestIdAsync('backups.schedule.on');
    expect(screen.findAllByType(Item).find(row => row.props.testID === 'backups.schedule')?.props.subtitle).toContain(formatAutomationScheduleLabel({
      schedule: { kind: 'cron', scheduleExpr: '0 2 * * *', everyMs: null, timezone: zone } }));
  } finally { await screen.unmount(); }
});

it('changes the time of the nightly backup, turns it off and, after a reload, the same one on again', async () => {
  const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  type Change = Readonly<{ schedule: unknown }>;
  const at = (scheduleExpr: string) => ({ kind: 'cron' as const, scheduleExpr, everyMs: null, timezone: 'Europe/Amsterdam' });
  // What the trigger owner lists: a schedule that is off runs without an approval, which it gets back when it is turned on.
  const nightly = (schedule: unknown, enabled: boolean, revision: number) => ({ automationId: 'nightly', revision, enabled: true, health: 'available',
    context: { inputs: { backupEnvironment: { environmentId: detail.environment.id } }, ...(enabled ? { actionApprovals: [{ triggerId: 'nightly-trigger' }] } : {}) },
    triggers: [{ id: 'nightly-trigger', kind: 'schedule', enabled, schedule }] });
  let saved = nightly(at('0 2 * * *'), true, 1);
  // The page's actions owner is the injected seam; its own test proves what a change writes and what the list returns.
  const changeBackupSchedule = vi.fn(async ({ schedule }: Change) => {
    saved = nightly(schedule ?? saved.triggers[0]!.schedule, schedule !== null, saved.revision + 1);
    return { set: saved };
  });
  const addBackupSchedule = vi.fn();
  const page = () => renderScreen(<DeploymentBackupScheduleRow detail={detail}
    actions={{ backupScheduleSets: async () => [saved], changeBackupSchedule, addBackupSchedule } as never} testID="backups" />);
  let screen = await page();
  const says = () => screen.findAllByType(Item).find(row => row.props.testID === 'backups.schedule')?.props.subtitle;
  const { ScheduleRows } = await import('@/components/workflows/triggers/TriggerPopover');
  const { readScheduleWhen } = await import('@/components/workflows/triggers/sessionTriggerForm');
  const time = formatAutomationScheduleLabel({ schedule: at('45 4 * * *') });
  try {
    await vi.waitFor(() => expect(screen.findByTestId('backups.schedule.change')).not.toBeNull());
    expect(screen.findByTestId('backups.schedule.on')).toBeNull();
    await screen.pressByTestIdAsync('backups.schedule.change');
    const fields = screen.findAllByType(ScheduleRows)[0]!;
    // Nightly backups never become a single one.
    expect(screen.findByTestId('backups.schedule.fields-repeat:daily') ?? screen.findByTestId('backups.schedule.fields-repeat')).not.toBeNull();
    expect(screen.getTextContent()).not.toContain(t('workflows.triggers.once.label'));
    await act(async () => fields.props.onChange(readScheduleWhen(at('45 4 * * *'))));
    expect(changeBackupSchedule).not.toHaveBeenCalled();
    await screen.pressByTestIdAsync('backups.schedule.save');
    expect(changeBackupSchedule).toHaveBeenLastCalledWith(expect.objectContaining({ triggerId: 'nightly-trigger',
      schedule: expect.objectContaining({ scheduleExpr: '45 4 * * *', timezone: 'Europe/Amsterdam' }) }));
    expect(says()).toBe(time);
    expect(screen.findAllByType(ScheduleRows)).toHaveLength(0);
    await screen.pressByTestIdAsync('backups.schedule.off');
    expect(changeBackupSchedule).toHaveBeenLastCalledWith(expect.objectContaining({ schedule: null }));

    await screen.unmount();
    screen = await page();
    await vi.waitFor(() => expect(screen.findByTestId('backups.schedule.on')).not.toBeNull());
    expect(says()).toContain(time);
    expect(says()).not.toBe(time);
    // When that fails it stays off, and the same press tries again.
    changeBackupSchedule.mockClear();
    changeBackupSchedule.mockRejectedValueOnce(new Error('refused'));
    await screen.pressByTestIdAsync('backups.schedule.on');
    expect(says()).not.toBe(time);
    await screen.pressByTestIdAsync('backups.schedule.on');
    expect(addBackupSchedule).not.toHaveBeenCalled();
    expect(changeBackupSchedule).toHaveBeenLastCalledWith(expect.objectContaining({ triggerId: 'nightly-trigger',
      schedule: expect.objectContaining({ scheduleExpr: '45 4 * * *' }) }));
    expect(says()).toBe(time);
  } finally { await screen.unmount(); }
});

it.each(['anotherEnvironment', 'asksEachTime'] as const)('names the Workflow of a schedule this page must not change (%s) and leads there', async kind => {
  const detail = { ...createDeploymentEnvironmentDetailV1(), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const schedule = { kind: 'cron' as const, scheduleExpr: '45 4 * * *', everyMs: null, timezone: 'Europe/Amsterdam' };
  const set = { automationId: 'both', name: 'Back up both', revision: 1, enabled: true, health: 'available',
    context: { inputs: { backupEnvironment: { environmentId: kind === 'anotherEnvironment' ? 'another' : detail.environment.id } },
      ...(kind === 'anotherEnvironment' ? { actionApprovals: [{ triggerId: 'both-trigger' }] } : {}) },
    triggers: [{ id: 'both-trigger', kind: 'schedule', enabled: true, schedule }] };
  const screen = await renderScreen(<DeploymentBackupScheduleRow detail={detail}
    actions={{ backupScheduleSets: async () => [set] } as never} testID="backups" />);
  try {
    await vi.waitFor(() => expect(screen.findByTestId('backups.schedule.open')).not.toBeNull());
    const row = screen.findAllByType(Item).find(item => item.props.testID === 'backups.schedule');
    expect(row?.props.subtitle).toContain(formatAutomationScheduleLabel({ schedule }));
    expect(row?.props.subtitle).toContain('Back up both');
    expect(screen.findByTestId('backups.schedule.off')).toBeNull();
    // Its own time can still be moved, and it keeps asking.
    expect(screen.findByTestId('backups.schedule.change') !== null).toBe(kind === 'asksEachTime');
    expect(screen.getTextContent().includes(t('projects.deployments.settingsSections.scheduleAsks'))).toBe(kind === 'asksEachTime');
    await screen.pressByTestIdAsync('backups.schedule.open');
    expect(route.push).toHaveBeenLastCalledWith({ pathname: '/workflows', params: { trigger: 'both', triggerId: 'both-trigger' } });
  } finally { await screen.unmount(); }
});

it('asks object storage for its place first, and never reviews free space for it', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Bucket backup', serverUrl: 'https://bucket-backup.test',
    accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId },
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(initial) ?? null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  await publishMachineInventoryForTest(account.accountLifetime.scope,
    [...new Set([...(detail.runtimeTargetLink?.machines ?? []), detail.environment.controllerMachineId])]
      .flatMap(id => id ? [createMachineFixture({ id, activeAt: Date.now() })] : []));
  const definition = declaredDestination('s3');
  if (!definition) throw new Error('Expected S3 destination');
  const destination = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
    pluginVersion: PLUGIN_MANIFEST.version, definition };
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { backupDestinations: { family: 'backupDestinations', entriesById: { [destination.id]: destination } } } });
  transport.read.mockImplementation((request: { method: string }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    throw new Error(`Object storage has no path to read: ${request.method}`);
  });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { endpointStatus } = storage.getState();
  storage.setState({ endpointStatus: 'online' });
  const sources = [{ kind: 'volume' as const, sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' as const }];
  const configuration = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
    destinationRef: { pluginId: destination.pluginId, localId: definition.id }, occurrenceId: definition.id,
    config: { endpoint: 'https://s3.test', region: 'eu', addressing: 'path', bucket: 'acme-backups', prefix: 'shop/' },
    credentialBindings: [], sources, ownership: { environmentId: detail.environment.id, prefix: '' }, retention: { kind: 'keepEverything' } });
  const screen = await renderScreen(<DeploymentBackupDestinationRow detail={detail} configuration={configuration}
    lifetime={account.accountLifetime} actions={null} testID="bucket" />);
  try {
    await vi.waitFor(() => expect(screen.findAllByType(Item).find(row => row.props.testID === 'bucket.destination')?.props.subtitle)
      .toContain('acme-backups'));
    expect(screen.findAllByType(SurfaceStateCard)).toHaveLength(0);
    await act(async () => screen.update(<DeploymentBackupSetupSheet detail={detail} destination={destination} machine="Machine"
      lifetime={account.accountLifetime} sourceChoices={sources} review={{ pendingId: null, request() {}, open() {} }}
      configure={vi.fn<ConfigureProps['configure']>()} onChanged={() => {}} onClose={() => {}} testID="bucket-setup" />));
    expect(screen.findAllByType(HappierInputField).map(field => field.props.field.path))
      .toEqual(['endpoint', 'bucket', 'prefix', 'region', 'addressing']);
  } finally { await screen.unmount(); storage.setState({ endpointStatus }); account.dispose(); }
});

it('keeps schedule setup off the screen when the Environment has no controller Machine', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Hosted backup schedules', serverUrl: 'https://hosted-backup-schedules.test',
    serverIdentityId: `srv_${'7'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const { createDeploymentActions } = await import('./deploymentActions');
  const account = await captureLazyActionAccountContext(serverId);
  const environment = createDeploymentEnvironmentHeaderV1({ serverId, runtimeTargetLinkId: undefined });
  const initial = createDeploymentEnvironmentDetailV1({ environment, targetLinks: [] });
  const detail = { ...initial, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const hosted = { ...detail, environment: createDeploymentEnvironmentHeaderV1({ ...environment, controllerMachineId: null,
    buildMachineId: undefined }) };
  const automations = createWorkflowAutomationHttpBoundary();
  homes.answer(serverId, 'POST /v3/automations/query', { select: async (input, request) => {
    const response = await automations.handle(new URL(request.url), { ...request.init, body: JSON.stringify(input) });
    if (!response) throw new Error('Expected canonical Automation read boundary');
    return { status: response.status, body: await response.json() };
  } });
  const actions = createDeploymentActions(account.accountLifetime, environment.projectSourceId);
  const screen = await renderScreen(<DeploymentBackupScheduleRow detail={detail}
    actions={actions} testID="backups" />);
  try {
    await vi.waitFor(() => expect(screen.findByTestId('backups.schedule.on')).not.toBeNull());
    await act(async () => screen.update(<DeploymentBackupScheduleRow detail={hosted}
      actions={actions} testID="backups" />));
    expect(screen.findByTestId('backups.schedule')).not.toBeNull();
    expect(screen.findByTestId('backups.schedule.on')).toBeNull();
    expect(automations.creates).toEqual([]);
  } finally { await screen.unmount(); account.dispose(); }
});

it('sets up another Machine through its receiver recipe and retains settled credentials from Test to Save', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Receiver setup', serverUrl: 'https://receiver-setup.test',
    serverIdentityId: `srv_${'9'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId }, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const receiver = createMachineFixture({ id: 'receiver', installationId: 'receiver-installation', activeAt: Date.now() });
  await publishMachineInventoryForTest(account.accountLifetime.scope, [
    createMachineFixture({ id: detail.environment.controllerMachineId, activeAt: Date.now() }), receiver,
  ]);
  const definition = declaredDestination(SFTP_BACKUP_DESTINATION_REF_V1.localId);
  if (!definition) throw new Error('Expected canonical SFTP destination');
  const destination = { id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id,
    pluginVersion: PLUGIN_MANIFEST.version, definition };
  const recipeRef = BACKUP_RECEIVER_RECIPE_REF_V1;
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
    machineRecipes: { family: 'machineRecipes', entriesById: { [`${recipeRef.pluginId}/${recipeRef.recipeId}`]: {
      id: `${recipeRef.pluginId}/${recipeRef.recipeId}`, pluginId: recipeRef.pluginId, pluginVersion: '1.0.0',
      definition: { id: recipeRef.recipeId, ...BACKUP_RECEIVER_RECIPE },
    } } },
  } });
  const capacityReads: Array<{ machineId: string; path: string }> = [];
  transport.read.mockImplementation((request: { method: string; machineId: string; payload: { path: string } }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    if (request.method === 'daemon.storage.path.capacity.get') {
      capacityReads.push({ machineId: request.machineId, path: request.payload.path });
      return request.payload.path === '/srv/archive/unavailable'
        ? { status: 'unknown', path: request.payload.path, reason: 'path_not_found' }
        : { status: 'known', path: request.payload.path, freeBytes: 16384, observedAt: 1794300000000 };
    }
    throw new Error(`Reviewing receiver inputs must not execute an effect: ${request.method}`);
  });
  const receiverInputs = { username: 'archive', chrootPath: '/srv/archive', repositoryPath: '/srv/archive/repository',
    endpoint: { host: '100.100.1.2', port: 2222 }, connection: { host: 'sender', address: '100.100.1.1' },
    administrator: { username: 'root', host: 'administrator', address: '100.100.1.3' }, sshServiceUnit: 'ssh.service' };
  const senderIdentity = { publicKey: 'ssh-ed25519 cHVibGlj', sshPrivateKey: { kind: 'secret' as const,
    ref: 'happier:shared-secret:v1:sender-key', resourceRevision: 1 }, repositoryPassword: { kind: 'secret' as const,
    ref: 'happier:shared-secret:v1:repository-password', resourceRevision: 2 } };
  const configure = vi.fn<ConfigureProps['configure']>(async input => input.intent === 'test'
    ? { kind: 'tested', test: { kind: 'reachable', repositoryId: 'a'.repeat(64) },
      destinationSetup: { ...input.destinationSetup!, senderIdentity }, setupOperation: { operationId: 'receiver-setup' } }
    : { kind: 'configured', environmentId: detail.environment.id, revision: 2,
      configuration: DeploymentBackupConfigurationV1Schema.parse(input.configuration) });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { endpointStatus } = storage.getState();
  // The focused Home's socket is disconnected by the fixture. Supply its online ingress for the receiver projection read.
  storage.setState({ endpointStatus: 'online' });
  const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail} destination={destination}
    lifetime={account.accountLifetime} machine="Controller" testID="receiver-setup"
    sourceChoices={[{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }]}
    review={{ pendingId: null, request() {}, open() {} }} configure={configure} onChanged={() => {}} onClose={() => {}} />);
  try {
    const select = screen.findAllByType(ValueFieldSelect).find(entry => entry.props.testID === 'receiver-setup.destination');
    expect(select).toBeDefined();
    expect(select!.props.items.some((entry: { id: string }) => entry.id === 'anotherMachine')).toBe(true);
    const expectUnknown = () => expect(screen.findAllByType(SurfaceStateCard)
      .find(row => row.props.testID === 'receiver-setup.capacityReview')?.props.title)
      .toBe(t('projects.deployments.settingsSections.setupCapacityUnknown'));
    expectUnknown(); // An external SFTP destination has no known host filesystem.
    await act(async () => select!.props.onSelect('anotherMachine'));
    expectUnknown();
    await act(async () => screen.findAllByType(SessionMachineField)[0]!.props.onSelectMachine(receiver));
    await vi.waitFor(() => expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(1));
    expectUnknown();
    expect(capacityReads).toEqual([]);
    const recipe = screen.findAllByType(MachineSetupRecipeInputs)[0]!;
    expect(recipe.props.suppliedInputKeys).toEqual(['senderPublicKey']);
    const { endpoint, ...inputsWithoutEndpoint } = receiverInputs;
    await act(async () => recipe.props.onChange({ items: [{ kind: 'setupRecipe', selection: { ref: recipeRef, inputs: inputsWithoutEndpoint } }] }));
    const testDisabled = () => screen.findAll(node => node.props.testID === 'receiver-setup.test' && node.props.disabled !== undefined)[0]?.props.disabled;
    expect(testDisabled()).toBe(true);
    expect(screen.getTextContent()).toContain(t('projects.deployments.settingsSections.setupNeedsReceiverEndpoint'));
    const endpointFields = screen.findAllByType(HappierInputField).filter(field => field.props.field.path.split('.')[0] === 'endpoint');
    expect(endpointFields.length).toBeGreaterThan(0);
    expect(endpointFields.every(field => field.props.field.required)).toBe(true);
    expect(configure).not.toHaveBeenCalled();
    await act(async () => recipe.props.onChange({ items: [{ kind: 'setupRecipe', selection: { ref: recipeRef, inputs: { ...inputsWithoutEndpoint, endpoint } } }] }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatMachineBytes(16384, 'storage')));
    expect(capacityReads).toEqual([{ machineId: receiver.id, path: receiverInputs.repositoryPath }]);
    await act(async () => recipe.props.onChange({ items: [{ kind: 'setupRecipe', selection: { ref: recipeRef,
      inputs: { ...receiverInputs, repositoryPath: '/srv/archive/unavailable' } } }] }));
    await vi.waitFor(() => expect(screen.findAllByProps({ diagnosticCode: 'path_not_found' }).length).toBeGreaterThan(0));
    expect(screen.getTextContent()).not.toContain(formatMachineBytes(16384, 'storage'));
    await act(async () => recipe.props.onChange({ items: [{ kind: 'setupRecipe', selection: { ref: recipeRef, inputs: receiverInputs } }] }));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(formatMachineBytes(16384, 'storage')));
    configure.mockImplementationOnce(async input => ({
      kind: 'setupIncomplete', errorCode: 'no_shared_private_network', destinationSetup: input.destinationSetup!,
    }));
    await screen.pressByTestIdAsync('receiver-setup.test');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.deployments.settingsSections.setupNeedsSharedReceiverNetwork')));
    await screen.pressByTestIdAsync('receiver-setup.test');
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'test', destinationSetup: {
      kind: 'anotherMachine', machineId: receiver.id, expectedInstallationId: receiver.installationId, receiverInputs },
      configuration: expect.objectContaining({ destinationRef: SFTP_BACKUP_DESTINATION_REF_V1 }) }));
    await screen.pressByTestIdAsync('receiver-setup.save');
    expect(configure).toHaveBeenLastCalledWith(expect.objectContaining({ intent: 'save',
      destinationSetup: expect.objectContaining({ senderIdentity }) }));
    const saved = DeploymentBackupConfigurationV1Schema.parse(configure.mock.calls.at(-1)![0].configuration);
    const readsBeforeReopen = capacityReads.length;
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={detail} configuration={saved}
      lifetime={account.accountLifetime} actions={null} testID="receiver-saved" />));
    // The reopened row has no destination it can name here, so it says nothing about free space (one message per state).
    expect(screen.findAllByType(SurfaceStateCard).find(row => row.props.testID === 'receiver-saved.destination.capacityReview')).toBeUndefined();
    expect(capacityReads).toHaveLength(readsBeforeReopen);
  } finally { await screen.unmount(); storage.setState({ endpointStatus }); account.dispose(); }
});

it('starts another machine from the usual values and names the first thing still missing', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Receiver form', serverUrl: 'https://receiver-form.test',
    serverIdentityId: `srv_${'8'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId }, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const receiver = createMachineFixture({ id: 'receiver', installationId: 'receiver-installation', activeAt: Date.now() });
  await publishMachineInventoryForTest(account.accountLifetime.scope, [
    createMachineFixture({ id: detail.environment.controllerMachineId, activeAt: Date.now() }), receiver,
  ]);
  const definition = declaredDestination(SFTP_BACKUP_DESTINATION_REF_V1.localId);
  if (!definition) throw new Error('Expected canonical SFTP destination');
  const recipeRef = BACKUP_RECEIVER_RECIPE_REF_V1;
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, familiesById: {
    machineRecipes: { family: 'machineRecipes', entriesById: { [`${recipeRef.pluginId}/${recipeRef.recipeId}`]: {
      id: `${recipeRef.pluginId}/${recipeRef.recipeId}`, pluginId: recipeRef.pluginId, pluginVersion: '1.0.0',
      definition: { id: recipeRef.recipeId, ...BACKUP_RECEIVER_RECIPE, inputHints: { fields: [
        { path: 'chrootPath', title: 'Folder for the backups', widget: 'text', required: true },
        { path: 'repositoryPath', title: 'Subfolder', widget: 'text', required: true },
        { path: 'endpoint.host', title: 'Address', widget: 'text' },
        { path: 'endpoint.port', title: 'SSH port', widget: 'integer' },
        { path: 'username', title: 'Login name', widget: 'text', defaultValue: 'happier-backup' },
      ] } },
    } } },
  } });
  transport.read.mockImplementation((request: { method: string }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    throw new Error(`Reviewing receiver inputs must not execute an effect: ${request.method}`);
  });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { endpointStatus } = storage.getState();
  storage.setState({ endpointStatus: 'online' });
  const screen = await renderScreen(<DeploymentBackupSetupSheet detail={detail}
    destination={{ id: `${PLUGIN_MANIFEST.id}/${definition.id}`, pluginId: PLUGIN_MANIFEST.id, pluginVersion: PLUGIN_MANIFEST.version, definition }}
    lifetime={account.accountLifetime} machine="Controller" testID="receiver-form"
    sourceChoices={[{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }]}
    review={{ pendingId: null, request() {}, open() {} }} configure={vi.fn()} onChanged={() => {}} onClose={() => {}} />);
  try {
    await act(async () => screen.findAllByType(ValueFieldSelect).find(entry => entry.props.testID === 'receiver-form.destination')!.props.onSelect('anotherMachine'));
    await act(async () => screen.findAllByType(SessionMachineField)[0]!.props.onSelectMachine(receiver));
    await vi.waitFor(() => expect(screen.findAllByType(MachineSetupRecipeInputs)).toHaveLength(1));
    const inputs = () => screen.findAllByType(MachineSetupRecipeInputs)[0]!.props.setup.items[0].selection.inputs;
    expect(inputs()).toEqual({ endpoint: { port: 22 }, username: 'happier-backup' });
    const change = (next: Record<string, unknown>) => act(async () => screen.findAllByType(MachineSetupRecipeInputs)[0]!.props.onChange({
      items: [{ kind: 'setupRecipe', selection: { ref: recipeRef, inputs: next } }] }));
    await change({ endpoint: { host: '100.100.1.2', port: 22 }, repositoryPath: '/srv/backups/files' });
    // A cleared value stays cleared; the footer names what is still to fill in.
    expect(inputs()).not.toHaveProperty('username');
    expect(screen.getTextContent()).toContain(t('session.actionsDraft.validation.requiredField', { field: 'Folder for the backups' }));
  } finally { await screen.unmount(); storage.setState({ endpointStatus }); account.dispose(); }
});

it('opens the existing backup setup sheet for the exact readiness Environment without a write or Session', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Backup setup', serverUrl: 'https://backup-setup.test',
    serverIdentityId: `srv_${'7'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId },
    runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(initial), memberVersions: {}, secretRevisions: [], builtInUrls: [],
    content: { ...initial.content, template: { templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '1',
      ref: { kind: 'version' as const, version: '1' } }, definition: { kind: 'stored' as const, contentRevision: 1,
      composeDigest: `sha256:${'a'.repeat(64)}` }, services: ['db'], data: [{ engine: 'postgres' as const, service: 'db' }] } } };
  const machineId = detail.environment.controllerMachineId;
  await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: machineId, activeAt: Date.now() })]);
  const destination = PLUGIN_MANIFEST.contributes.backupDestinations?.find(entry => entry.id === 's3');
  if (!destination) throw new Error('Expected canonical S3 destination');
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { backupDestinations: { family: 'backupDestinations', entriesById: {
      [`${PLUGIN_MANIFEST.id}/${destination.id}`]: { id: `${PLUGIN_MANIFEST.id}/${destination.id}`,
        pluginId: PLUGIN_MANIFEST.id, pluginVersion: PLUGIN_MANIFEST.version, definition: destination },
    } } } });
  transport.read.mockImplementation((request: { method: string }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    throw new Error(`Opening backup setup must not execute an effect: ${request.method}`);
  });
  const { createDeploymentActions } = await import('./deploymentActions');
  const configureBackup = vi.fn<ReturnType<typeof createDeploymentActions>['configureBackup']>();
  const actions = { ...createDeploymentActions(account.accountLifetime, detail.environment.projectSourceId), configureBackup };
  const sourceChoices = [{ kind: 'dump' as const, sourceId: 'db', service: 'db', consistency: 'logical' as const }];
  homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`, {
    body: { ok: true, environment: detail.environment, targetLinks: [] },
  });
  await answerExternalActionAccountForHome(homes, serverId, { machineId,
    actionId: 'deployments.environments.update', tokenEpoch: 0, execute: raw => {
      expect(raw).toMatchObject({ mode: 'preview', defaultsFor: 'backups' });
      expect(raw).not.toHaveProperty('patch');
      return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision,
        creationDefaults: { values: { retainPreviousDeployments: 1 }, sources: {} }, backupSourceChoices: sourceChoices };
    } });
  const { storage } = await import('@/sync/domains/state/storageStore');
  const { endpointStatus } = storage.getState();
  // The focused Home's socket is disconnected by the fixture. Supply its online ingress for the projection read.
  storage.setState({ endpointStatus: 'online' });
  const screen = await renderScreen(<DeploymentBackupSetup detail={detail} serverId={serverId} testID="backups"
    review={{ pendingId: null, request() {}, open() {} }} machineName={id => id} onChanged={() => {}}
    actions={actions} lifetime={account.accountLifetime} />);
  try {
    expect(screen.findByTestId('backups.setup.notNeeded')).toBeNull();
    await waitForHomeGovernance(() => expect(modal.show, screen.getTextContent()).toHaveBeenCalledWith(expect.objectContaining({
      component: DeploymentBackupSetupSheet, props: expect.objectContaining({ detail,
        sourceChoices }),
    })));
    await act(async () => screen.update(<DeploymentBackupSetup detail={detail} serverId={serverId} testID="backups"
      review={{ pendingId: null, request() {}, open() {} }} machineName={id => id} onChanged={() => {}}
      actions={actions} lifetime={account.accountLifetime} />));
    expect(modal.show).toHaveBeenCalledTimes(1);
    expect(homes.requests.filter(request => request.path.includes('/sessions'))).toEqual([]);

    // The place was saved but its credentials were not: saving again in the open sheet continues from what was saved.
    const { HappyError } = await import('@/utils/errors/errors');
    const [{ props: { configure } }] = modal.show.mock.calls[0] as unknown as [{ props: Pick<ConfigureProps, 'configure'> }];
    const draft: Parameters<typeof configure>[0] = { intent: 'save', configuration: { configRevision: 1, occurrenceId: 'nightly',
      destinationRef: { pluginId: PLUGIN_MANIFEST.id, localId: destination.id }, config: {}, credentialBindings: [], sources: sourceChoices,
      ownership: { environmentId: detail.environment.id, prefix: '' } } };
    configureBackup.mockRejectedValueOnce(new HappyError('deployment_access_denied', false, { code: 'deployment_access_denied',
      details: { environmentId: detail.environment.id, revision: detail.environment.revision + 1, backupBindings: [] } }));
    await expect(configure(draft)).rejects.toMatchObject({ code: 'deployment_access_denied' });
    // Any other refusal, such as someone else's change, is not carried on from.
    configureBackup.mockRejectedValueOnce(new HappyError('deployment_conflict', false, { code: 'deployment_conflict',
      details: { environmentId: detail.environment.id, revision: detail.environment.revision + 7 } }));
    await expect(configure(draft)).rejects.toMatchObject({ code: 'deployment_conflict' });
    configureBackup.mockResolvedValueOnce({ kind: 'notNeeded', environmentId: detail.environment.id, revision: 9 });
    await configure(draft);
    expect(configureBackup.mock.calls.map(([environment]) => environment.revision))
      .toEqual([0, 1, 1].map(saved => detail.environment.revision + saved));

    // A configured destination opens the same sheet, filled with what is saved, for whoever can change settings.
    modal.show.mockClear();
    const current = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 2,
      destinationRef: { pluginId: PLUGIN_MANIFEST.id, localId: destination.id }, occurrenceId: destination.id, config: { bucket: 'backups' },
      credentialBindings: [], sources: sourceChoices, ownership: { environmentId: detail.environment.id, prefix: '' },
      retention: { kind: 'keep', daily: 7 } });
    const setup = { detail, serverId, testID: 'backups', review: { pendingId: null, request() {}, open() {} },
      machineName: (id: string) => id, onChanged: () => {}, actions, lifetime: account.accountLifetime };
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={detail} configuration={current}
      actions={null} testID="backups" />));
    expect(screen.findByTestId('backups.destination')).not.toBeNull();
    expect(screen.findByTestId('backups.destination.change')).toBeNull();
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={detail} configuration={current}
      actions={null} testID="backups" setup={setup} />));
    const { SectionActionButton } = await import('@/components/ui/lists/SectionActionButton');
    await waitForHomeGovernance(() => expect(screen.findAllByType(SectionActionButton)
      .find(node => node.props.testID === 'backups.destination.change')?.props.disabled).toBe(false));
    await screen.pressByTestIdAsync('backups.destination.change');
    await waitForHomeGovernance(() => expect(modal.show).toHaveBeenCalledWith(expect.objectContaining({
      component: DeploymentBackupSetupSheet, props: expect.objectContaining({ detail, current, sourceChoices }) })));

    // A run that finds no repository leads to that same sheet from its own refusal, not back to the page it stands on.
    modal.show.mockClear();
    const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
    const { readDeploymentFailureRecoveryText } = await import('./deploymentRecoveryText');
    const openRecovery = vi.fn();
    const outcome = { kind: 'refused' as const, reason: 'other' as const, code: 'backup_repository_missing',
      failure: { ok: false as const, errorCode: 'backup_repository_missing', error: 'backup_repository_missing' } };
    const operations = { deployed: true, machineId: null, result: null, run: null, verify: null, prune: null, configRevision: 2,
      change: { running: false, outcome, outcomeAt: 'backupRun', followup: null, cleanupWarnings: [], press: async () => false, retry() {},
        banner: { outcome, openRecovery, pending: false, retry() {}, openReview() {} } },
    } as unknown as React.ComponentProps<typeof DeploymentBackupControls>['operations'];
    await act(async () => screen.update(<DeploymentBackupControls operations={operations} facts={null} machineName={id => id}
      testID="backups" setup={{ props: setup, configuration: current }} />));
    const { remedy, nextAction } = readDeploymentFailureRecoveryText('backup_repository_missing');
    expect(screen.getTextContent()).toContain(remedy);
    const press = () => screen.findAllByType(RoundButton).find(node => node.props.title === nextAction.label)?.props.onPress();
    await waitForHomeGovernance(async () => {
      await act(async () => { await press(); });
      expect(modal.show).toHaveBeenCalledWith(expect.objectContaining({ component: DeploymentBackupSetupSheet,
        props: expect.objectContaining({ current }) }));
    });
  } finally { await screen.unmount(); storage.setState({ endpointStatus }); account.dispose(); }
});

it('keeps the descriptor name and same-disk warning visible for a configured local destination', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Local backup', serverUrl: 'https://local-backup.test',
    serverIdentityId: `srv_${'8'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId }, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  const machineId = detail.environment.controllerMachineId;
  await publishMachineInventoryForTest(account.accountLifetime.scope, [createMachineFixture({ id: machineId, activeAt: Date.now() })]);
  const destination = PLUGIN_MANIFEST.contributes.backupDestinations?.find(entry => entry.id === 'local');
  if (!destination) throw new Error('Expected canonical local destination');
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    familiesById: { backupDestinations: { family: 'backupDestinations', entriesById: {
      [`${PLUGIN_MANIFEST.id}/${destination.id}`]: { id: `${PLUGIN_MANIFEST.id}/${destination.id}`,
        pluginId: PLUGIN_MANIFEST.id, pluginVersion: PLUGIN_MANIFEST.version, definition: destination },
    } } } });
  transport.read.mockImplementation((request: { method: string }) => {
    if (request.method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE)
      return DaemonContributionRegistryProjectionDescribeResponseSchema.parse({ protocolVersion: 1, projection });
    throw new Error(`Destination summary must not run an effect: ${request.method}`);
  });
  const configuration = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
    destinationRef: { pluginId: PLUGIN_MANIFEST.id, localId: destination.id }, occurrenceId: destination.id,
    config: { path: '/backups' }, credentialBindings: [{ purpose: 'backupDestination', configKey: 'destination', role: 'repositoryPassword' }],
    sources: [{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }],
    ownership: { environmentId: detail.environment.id, prefix: '' }, retention: { kind: 'keepEverything' } });
  const screen = await renderScreen(<DeploymentBackupDestinationRow detail={detail} configuration={configuration} actions={null} testID="backups" />);
  try {
    await vi.waitFor(() => expect(screen.findAllByType(Item).find(row => row.props.testID === 'backups.destination')?.props.title).toBe('Local directory'));
    const warning = () => screen.findAllByType(Item).find(row => row.props.testID === 'backups.destination.localWarning');
    expect(warning()?.props.subtitle).toBe(t('projects.deployments.settingsSections.setupLocalGrowth'));
    expect(homes.requests.filter(request => request.path.includes('/actions/'))).toEqual([]);
    // Pruned counts do delete old backups: the disk-growth sentence would be false (PAGE-ACCEPT-176 round 3, live billing-db).
    await act(async () => screen.update(<DeploymentBackupDestinationRow detail={detail} actions={null} testID="backups"
      configuration={{ ...configuration, retention: { kind: 'keep', last: 3 } }} />));
    expect(warning()).toBeDefined();
    expect(warning()?.props.subtitle).toBeUndefined();
  } finally { await screen.unmount(); account.dispose(); }
});

it('says a destination it cannot read once: no free-space line under a destination that is itself unavailable', async () => {
  await homes.reset();
  const serverId = await homes.addHome({ name: 'Unread backup', serverUrl: 'https://unread-backup.test',
    serverIdentityId: `srv_${'9'.repeat(32)}`, accountId: 'alice', currentAccount: true });
  const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
  const account = await captureLazyActionAccountContext(serverId);
  const initial = createDeploymentEnvironmentDetailV1();
  const detail = { ...initial, environment: { ...initial.environment, serverId }, runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
  // The Machine's plugin projection can't be read: the destination row has nothing but its own name to say.
  transport.read.mockImplementation(() => { throw new Error('projection unavailable'); });
  const configuration = DeploymentBackupConfigurationV1Schema.parse({ configRevision: 1,
    destinationRef: SFTP_BACKUP_DESTINATION_REF_V1, occurrenceId: 'sftp', config: { path: '/backups' }, credentialBindings: [],
    sources: [{ kind: 'volume', sourceId: 'content', service: 'web', volume: 'content', consistency: 'stopDuringCopy' }],
    ownership: { environmentId: detail.environment.id, prefix: '' }, retention: { kind: 'keepEverything' } });
  const screen = await renderScreen(<DeploymentBackupDestinationRow detail={detail} configuration={configuration}
    lifetime={account.accountLifetime} actions={null} testID="unread" />);
  try {
    await vi.waitFor(() => expect(screen.findAllByType(Item).find(row => row.props.testID === 'unread.destination')?.props.subtitle)
      .toBe(t('common.unavailable')));
    expect(screen.getTextContent()).not.toContain(t('projects.deployments.settingsSections.setupCapacityUnknown'));
  } finally { await screen.unmount(); account.dispose(); }
});
