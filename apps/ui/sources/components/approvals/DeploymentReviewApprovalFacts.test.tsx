import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';

import { createMachineFixture, createMachineMetadataFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { storage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createDeploymentServingReleaseVariablesRefusalV1 } from '@happier-dev/protocol/deployments/deploymentFailureRecoveryV1';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  const { en } = await import('@/text/translations/en');
  const { review, domainFieldHost, unnamedVolume } = en.projects.deployments;
  return createTextModuleMock({ translate: (key, params) => key === 'projects.deployments.domainFieldHost' ? domainFieldHost
    : key === 'projects.deployments.unnamedVolume' ? unnamedVolume({ id: String(params?.id) })
    : key === 'projects.deployments.review.removalDeletesProviderScope' ? review.removalDeletesProviderScope({ scope: String(params?.scope) })
    : key === 'projects.deployments.review.removalDomainStops' ? review.removalDomainStops
    : key === 'projects.deployments.review.removalStepService' ? review.removalStepService({ name: String(params?.name) })
    : key === 'projects.deployments.review.removalStepResource' ? review.removalStepResource({ name: String(params?.name) })
    : key === 'projects.deployments.review.removalStepItsDomain' ? review.removalStepItsDomain
    : key === 'projects.deployments.review.decisionRemoveDomain' ? review.decisionRemoveDomain({ hostname: String(params?.hostname) })
    : key === 'projects.deployments.review.replacesNote'
    ? `${key} ${String(params?.revision)}`
    : key === 'projects.deployments.review.versionStored' ? `Compose revision ${String(params?.revision)}`
    : key === 'projects.deployments.review.updatePreviewsOn' ? review.updatePreviewsOn({ environment: String(params?.environment) })
    : key === 'projects.deployments.review.updatePreviewsOff' ? review.updatePreviewsOff({ environment: String(params?.environment) })
    : key === 'projects.deployments.review.decisionUpdatePreviews' ? review.decisionUpdatePreviews({ environment: String(params?.environment) })
    : key === 'projects.deployments.review.updatePreviewsOnNote' ? review.updatePreviewsOnNote({ repository: String(params?.repository), machine: String(params?.machine) })
    : key === 'projects.deployments.review.previewCreateValue' ? review.previewCreateValue({ environment: String(params?.environment), number: Number(params?.number) })
    : key === 'projects.deployments.review.decisionPreviewCreate' ? review.decisionPreviewCreate({ environment: String(params?.environment) })
    : key === 'projects.deployments.review.decisionPreviewCreatePullRequest' ? review.decisionPreviewCreatePullRequest({
        project: String(params?.project), number: Number(params?.number), title: String(params?.title) })
    : key === 'projects.deployments.deleteConfirmRemove' ? en.projects.deployments.deleteConfirmRemove({ name: String(params?.name) })
    : key === 'projects.deployments.environmentInProject' ? en.projects.deployments.environmentInProject({
        project: String(params?.project), environment: String(params?.environment) })
    : key === 'projects.deployments.review.decisionPromote' ? `Promote ${String(params?.version)} to ${String(params?.environment)}`
    : key === 'projects.deployments.review.railwayVolumeWillKeep' ? `${key} ${params?.count}`
    : key === 'projects.deployments.review.folderContents'
        ? review.folderContents({ count: Number(params?.count), size: String(params?.size) })
    : key === 'projects.deployments.review.namedVolumeWillRemove'
      ? review.namedVolumeWillRemove({ name: String(params?.name), provider: String(params?.provider) })
    : key === 'projects.deployments.settingsSections.receivingImageDiskNeeds'
      ? `${params?.importing} ${params?.loading} ${params?.total}`
    : key === 'projects.deployments.settingsSections.migrationReviewBackupOwner'
      ? en.projects.deployments.settingsSections.migrationReviewBackupOwner({ service: String(params?.service) })
    : key === 'projects.deployments.settingsSections.migrationReviewBackupDisabledOwner'
      ? en.projects.deployments.settingsSections.migrationReviewBackupDisabledOwner({ service: String(params?.service) }) : key });
});

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentReviewApprovalFacts, DeploymentEnvironmentUpdateApprovalFacts, DeploymentPreviewCreateApprovalFacts, describeDeploymentMachineReviewItems, describeDeploymentReviewDecision, readDeploymentReviewApproval,
  readDeploymentReviewRailpackSetupMachineId,
  readDeploymentEnvironmentUpdateApproval, describeDeploymentEnvironmentUpdateFields, describeDeploymentEnvironmentUpdateDecision,
  readDeploymentPreviewCreateApproval, describeDeploymentPreviewCreateFields, describeDeploymentPreviewCreateDecision,
  readDeploymentReviewedNames, describeDeploymentEnvironmentUpdateApprove } = await import('./DeploymentReviewApprovalFacts');


const { ApprovalIncludedSteps, readApprovalIncludedSteps } = await import('./ApprovalIncludedSteps');

const initialState = storage.getState();
afterEach(() => {
  standardCleanup();
  storage.setState(initialState, true);
});

const machineReview = {
  inspection: 'complete' as const,
  services: [
    { name: 'web', replicas: 1, resources: { cpus: null, memory: null }, restartPolicy: 'unless-stopped', healthcheck: 'configured' as const,
      ports: [], mounts: [] },
  ],
  risks: [{ kind: 'privileged' as const, service: 'web' }, { kind: 'docker_socket' as const, service: 'web' }],
  target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const },
};

describe('DeploymentReviewApprovalFacts', () => {
  it('R15-D3: a backup setup review is titled by what that press does, not by the Action\'s generic name', async () => {
    const { describeDeploymentBackupConfigureDecision } = await import('./DeploymentReviewApprovalFacts');
    const { t } = await import('@/text');
    const id = 'deployments.backups.configure';
    expect(describeDeploymentBackupConfigureDecision(id, { intent: 'test' })).toEqual({
      title: t('projects.deployments.review.decisionBackupTest'), approve: t('projects.deployments.review.approveBackupTest') });
    expect(describeDeploymentBackupConfigureDecision(id, { intent: 'initializeAndSave' })?.title)
      .toBe(t('projects.deployments.review.decisionBackupInitialize'));
    expect(describeDeploymentBackupConfigureDecision(id, { intent: 'save' })?.approve).toBe(t('projects.deployments.review.approveBackupSave'));
    expect(describeDeploymentBackupConfigureDecision('deployments.deploy', { intent: 'test' })).toBeNull();
  });
  it('reads a provider teardown as the decision it is: what it deletes, from where, and what goes with it (UI refinements 03:57Z)', async () => {
    const preview = { actionId: 'deployments.teardown', deploymentReview: { summary: 'Tear down deployment resources.', removal: {
      subject: { kind: 'platformResource', name: 'checkout-api', platform: 'Railway' }, environment: 'Production API',
      removeEnvironment: true, domains: ['shop.example.com'], volumes: [{ name: 'orders-data', removed: true }, { name: 'cache', removed: false }] } } };
    const approval = readDeploymentReviewApproval({ preview });
    if (!approval) throw new Error('Expected a typed removal review');
    expect(describeDeploymentReviewDecision(approval, 'deployments.teardown', null)).toEqual({
      title: 'projects.deployments.review.decisionDeletePlatform', description: 'projects.deployments.review.consequence',
      approve: 'projects.deployments.platformLink.confirmDelete',
    });
    const own = readDeploymentReviewApproval({ preview: { deploymentReview: { removal: { subject: { kind: 'ownServer' }, environment: 'Staging' } } } });
    expect(own && describeDeploymentReviewDecision(own, 'deployments.teardown', null)?.title).toBe('Stop and remove Staging');
    // R22-D7: once its Project is read, the Inbox row and page say which Project's Environment goes.
    expect(own && describeDeploymentReviewDecision(own, 'deployments.teardown', null, 'field-guide-site'))
      .toMatchObject({ title: 'Stop and remove field-guide-site Staging', approve: 'Stop and remove field-guide-site Staging' });
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="removal-facts"
      technicalRows={[{ kind: 'value', path: 'environmentId', title: 'Environment ID', value: 'env-7f3a', technical: true }]} />);
    const text = screen.getTextContent();
    expect(text).toContain('projects.deployments.review.removalWhatTitle');
    for (const value of ['Production API', 'Railway', 'checkout-api', 'Domain', 'shop.example.com', 'Stops responding',
      'orders-data', 'cache', 'projects.deployments.review.removalKeptTitle',
      'projects.deployments.review.removalEnvironmentToo']) expect(text).toContain(value);
    expect(text).not.toContain('env-7f3a');
    expect(text).not.toContain('manual');
    expect(text).not.toContain('projects.deployments.factStopsDomains');
  });

  it('names the exact provider project and environment in a mounted Delete review', async () => {
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: { removal: {
      subject: { kind: 'platformResource', name: 'Database template', platform: 'Cloud provider' },
      environment: 'Happier production',
      providerScope: { projectName: 'Storefront', environmentName: 'EU staging' },
    } } } });
    if (!approval) throw new Error('Expected the typed provider removal review');
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="delete-review" />);
    expect(describeDeploymentReviewDecision(approval, 'deployments.teardown', null)?.title).toMatch(/^Deletes Storefront ·\sEU staging$/);
    expect(screen.getTextContent()).toMatch(/Storefront ·\sEU staging/);
    expect(screen.getTextContent()).not.toContain('Database template');
  });

  it.each([
    [{ kind: 'removed', volume: { name: 'postgres-volume', provider: 'Railway' } }, 'postgres-volume', false],
    [{ kind: 'removed' }, 'projects.deployments.review.railwayVolumeWillRemove', false],
    [{ kind: 'kept', otherEnvironments: 2, url: 'https://railway.com/project/storefront/volume/orders' },
      'projects.deployments.review.railwayVolumeWillKeep 2', true],
    [{ kind: 'unchecked' }, 'projects.deployments.review.railwayVolumeUnchecked', false],
    [{ kind: 'unchecked', unverifiedCreation: { name: 'postgres-volume', url: 'https://railway.com/project/storefront/volume/orders' } },
      'projects.deployments.review.railwayVolumeCreationUnverified', true],
  ] as const)('renders the Railway database volume decision in the Delete review (%j)', async (volumeRemoval, fact, hasLink) => {
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: { removal: {
      subject: { kind: 'platformResource', name: 'orders-db', platform: 'Railway PostgreSQL' },
      environment: 'Production', volumeRemoval,
    } } } });
    if (!approval) throw new Error('Expected a typed Railway database removal review');
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="delete-review" />);
    const text = screen.getTextContent();
    expect(text).toContain(fact);
    expect(Boolean(screen.findHostByTestId('delete-review.volumeRemoval.open'))).toBe(hasLink);
    if ('unverifiedCreation' in volumeRemoval) expect(text).toContain(volumeRemoval.unverifiedCreation.name);
  });

  it.each([
    ['Railway', 'teardown', 'observe', 'Remove the orders-api service'],
    ['Vercel', 'teardown', 'observe', 'Remove orders-api'],
    ['Cloudflare Pages', 'teardown', 'observe', 'Remove orders-api'],
    ['Cloudflare Workers', 'teardown', 'observe', 'Remove orders-api'],
    ['Railway', 'projects.delete', 'projects.observe', 'Remove orders-api'],
  ])('names the approved removal effects for %s (%s) while retaining the observation in the plan', async (platform, teardown, observe, title) => {
    const subject = { kind: 'platformResource', name: 'orders-api', platform };
    const action = { pluginId: 'fixture.deploy', localId: 'remove' };
    const preview = {
      deploymentReview: { removal: { subject, domains: ['orders.example.com'] } },
      hostReviewedChildren: { children: [
        { action, role: teardown },
        { action: { ...action, localId: 'observe' }, role: observe },
        { action, role: 'domains.remove', input: { domain: { hostname: 'orders.example.com' } } },
      ] },
    };
    const original = structuredClone(preview);
    const screen = await renderScreen(<ApprovalIncludedSteps preview={preview} serverId={null} testID="steps" />);
    expect(screen.findHostByTestId('steps.rows.row:step.0')).not.toBeNull();
    expect(screen.findHostByTestId('steps.rows.row:step.1')).not.toBeNull();
    expect(screen.findHostByTestId('steps.rows.row:step.2')).toBeNull();
    expect(screen.getTextContent()).toContain(title);
    expect(screen.getTextContent()).toContain('Remove its domain');
    expect(preview).toEqual(original);
    expect(readApprovalIncludedSteps(preview).map(step => step.role)).toEqual([teardown, observe, 'domains.remove']);
  });

  it.each([
    [{ kind: 'ownServer' }, 'disable', 'Remove its domain'],
    [{ kind: 'domain', hostname: 'orders.example.com' }, 'disable', 'Remove orders.example.com'],
    [{ kind: 'domain', hostname: 'orders.example.com' }, 'domains.remove', 'Remove orders.example.com'],
  ])('names the Domain removal for %j', async (subject, role, title) => {
    const preview = {
      deploymentReview: { removal: { subject, environment: 'Production', ...(subject.kind === 'ownServer'
        ? { domains: ['orders.example.com'] } : {}) } },
      hostReviewedChildren: { children: [{ action: { pluginId: 'fixture.deploy', localId: 'remove' }, role }] },
    };
    const approval = readDeploymentReviewApproval({ preview });
    if (!approval) throw new Error('Expected a typed removal review');
    const screen = await renderScreen(<>
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="facts" />
      <ApprovalIncludedSteps preview={preview} serverId={null} testID="steps" />
    </>);
    const text = screen.getTextContent();
    expect(text).toContain('Domain');
    expect(text).toContain('orders.example.com');
    expect(text).toContain('Stops responding');
    expect(text).toContain(title);
  });

  it('names the native placement and serving services with the retained volume decision', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({ id: 'serving-machine-id', metadata: { displayName: 'Bakery server',
      host: 'bakery.local', platform: 'linux', happyCliVersion: '0.0.0-test', happyHomeDir: '/h', homeDir: '/h' } });
    storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] },
      machineListStatusByServerId: { [serverId]: 'idle' } });
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: { removal: {
      subject: { kind: 'ownServer' }, environment: 'Production',
      placements: [{ machineId: machine.id, services: ['web', 'database'] }],
      volumes: [{ name: 'bakery_data', removed: false }],
    } } } });
    if (!approval) throw new Error('Expected a typed native removal review');
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={serverId} testID="native" />);
    const text = screen.getTextContent();
    expect(text).toContain('Bakery server');
    expect(text).toContain('web, database');
    expect(text).toContain('projects.deployments.review.removalKeptTitle');
    expect(text).toContain('bakery_data');
    expect(text).not.toContain(machine.id);
  });

  it('names unnamed image data by its kind and short id, deleted or kept like a named volume', async () => {
    const deletedId = 'a'.repeat(64);
    const keptId = 'b'.repeat(64);
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: { removal: {
      subject: { kind: 'ownServer' }, environment: 'Production',
      volumes: [{ name: 'uploads', removed: false }, { name: deletedId, removed: true, anonymous: true },
        { name: keptId, removed: false, anonymous: true }],
    } } } });
    if (!approval) throw new Error('Expected a typed native removal review');
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="unnamed" />);
    const textOf = (testID: string) => (screen.findByTestId(testID)?.findAll(node => typeof node.props?.children === 'string')
      .map(node => node.props.children as string) ?? []).join(' ');
    expect(textOf('unnamed.fields')).toContain('Unnamed volume aaaaaaaaaaaa (from image)');
    expect(textOf('unnamed.fields')).not.toContain(deletedId);
    expect(textOf('unnamed.kept')).toContain('Unnamed volume bbbbbbbbbbbb (from image)');
    expect(textOf('unnamed.kept')).not.toContain(keptId);
    expect(textOf('unnamed.kept')).toContain('uploads');
  });

  it('R22-D7: a teardown whose host listed no named volumes says nothing about keeping or deleting them', async () => {
    const removal = (volumes?: []) => readDeploymentReviewApproval({ preview: { deploymentReview: { removal: {
      subject: { kind: 'ownServer' }, environment: 'pr-3', removeEnvironment: true,
      placements: [{ machineId: 'serving-machine-id', services: ['web'] }], ...(volumes ? { volumes } : {}) } } } })!;
    const none = await renderScreen(<DeploymentReviewApprovalFacts approval={removal([])} serverId={null} testID="none" />);
    expect(none.getTextContent()).not.toContain('projects.deployments.factDataValue');
    // A host that did not list them still gets the reminder.
    const unlisted = await renderScreen(<DeploymentReviewApprovalFacts approval={removal()} serverId={null} testID="unlisted" />);
    expect(unlisted.getTextContent()).toContain('projects.deployments.factDataValue');
  });

  it('R19-D6: kept data reads under its own section, after what gets deleted, and a long volume name keeps one line', async () => {
    const raw = 'happier-dd861394d50d2003879d0ff0e91bea8c43397e5ecd64bb8c4562dd18f1a5ced2_postgres-data';
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: { removal: {
      subject: { kind: 'ownServer' }, environment: 'Production',
      volumes: [{ name: 'uploads', removed: true }, { name: raw, removed: false }],
    } } } });
    if (!approval) throw new Error('Expected a typed native removal review');
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="teardown"
      technicalRows={[{ kind: 'value', path: 'environmentId', title: 'Environment ID', value: 'env-7f3a', technical: true }]} />);
    const textOf = (testID: string) => (screen.findByTestId(testID)?.findAll(node => typeof node.props?.children === 'string')
      .map(node => node.props.children as string) ?? []).join(' ');
    const deleted = textOf('teardown.fields');
    const kept = textOf('teardown.kept');
    expect(deleted).toContain('projects.deployments.review.removalWhatTitle');
    expect(deleted).toContain('uploads');
    expect(deleted).not.toContain(raw);
    expect(kept).toContain('projects.deployments.review.removalKeptTitle');
    expect(kept).toContain(raw);
    expect(kept).not.toContain('uploads');
    // The body never wraps a long name: one line, its exact value one press away under Technical details.
    expect(screen.findAll(node => node.props?.children === raw && node.props?.numberOfLines === 1).length).toBeGreaterThan(0);
    expect(deleted).not.toContain('approvals.technicalDetails');
    expect(kept).toContain('approvals.technicalDetails');
  });

  it('reads a host-reviewed provider create as the decision: what it creates, where, and from what (RAILWAY-VISUAL-ACCEPT D1)', async () => {
    const preview = { actionId: 'deployments.targets.link', hostReviewedContent: { summary: 'Create service checkout-api.',
      deploymentReview: { summary: 'Create service checkout-api.', platformCreate: { platformName: 'Railway', resourceName: 'checkout-api',
        parentResource: { label: 'Project', name: 'Checkout infrastructure' },
        environment: { id: 'env-production-api', name: 'Production API' },
        repository: 'acme/checkout', productionBranch: 'release', followsBranch: true } } } };
    const approval = readDeploymentReviewApproval({ preview });
    if (!approval) throw new Error('Expected a typed create review');
    expect(describeDeploymentReviewDecision(approval, 'deployments.targets.link', null)).toEqual({
      title: 'projects.deployments.review.decisionCreate', description: 'projects.deployments.review.consequence',
      approve: 'projects.deployments.review.approveCreate',
    });
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="create-facts" />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('projects.deployments.review.createWhatTitle');
    // The Happier Environment the new resource joins leads the facts, by name (RAILWAY-VISUAL-ACCEPT2 N1).
    expect(text).toContain('projects.deployments.review.environment');
    expect(text).toContain('Production API');
    expect(text).not.toContain('env-production-api');
    expect(text).toContain('Railway');
    expect(text).toContain('checkout-api');
    expect(text).toContain('Checkout infrastructure');
    expect(text).toContain('acme/checkout');
    expect(text).toContain('projects.deployments.review.createFollowsBranch');
    // A create without a branch to follow (an uploaded Vercel project) still reads as its own decision.
    const upload = readDeploymentReviewApproval({ preview: { hostReviewedContent: { deploymentReview: {
      platformCreate: { platformName: 'Vercel', resourceName: 'upload-app' } } } } });
    expect(describeDeploymentReviewDecision(upload, 'deployments.targets.link', null)?.approve).toBe('projects.deployments.review.approveCreate');
  });

  it('counts one reviewed file as one file', async () => {
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: { ...machineReview, revision: { kind: 'folder',
      manifestFingerprint: `sha256:${'a'.repeat(64)}`, fileCount: 1, totalBytes: 2_000_000,
      includedPaths: ['a.html'], excludedPaths: [], exclusionReasons: [] } } } });
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval!} serverId={null} testID="one-file-facts" />,
    );
    expect(screen.getTextContent()).toContain('1 file · 2\u00A0MB');
  });

  it('shows the reviewed folder count, size and excluded paths before confirmation', async () => {
    const deploymentReview = { ...machineReview, revision: { kind: 'folder',
      manifestFingerprint: `sha256:${'a'.repeat(64)}`, fileCount: 7, totalBytes: 2_000_000,
      includedPaths: ['a.html', 'b.html', 'c.html', 'd.html', 'e.html', 'f.html', 'g.html'],
      excludedPaths: ['.env.local', 'build.pipe', 'node_modules'], unsupportedFilePaths: ['build.pipe'],
      exclusionReasons: [{ path: 'node_modules', reason: 'nodeModules' }] } };
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview } });
    if (!approval) throw new Error('Expected a typed folder review');
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="folder-facts" />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('7 files · 2\u00A0MB');
    expect(text).not.toContain('a.html');
    const contents = screen.findAllByType(TextLinkButton).find(button => button.props.label === '7 files · 2\u00A0MB');
    expect(contents).toBeDefined();
    await act(async () => contents!.props.onPress());
    expect(screen.getTextContent()).toContain('a.html');
    expect(screen.getTextContent()).not.toContain('g.html');
    await act(async () => screen.findAllByType(TextLinkButton)
      .find(button => button.props.label === 'tools.common.more')!.props.onPress());
    expect(screen.getTextContent()).toContain('g.html');
    expect(text).toContain('.env.local');
    expect(text).toContain('build.pipe (projects.deployments.review.folderUnsupportedFile)');
    expect(text).toContain('node_modules (projects.deployments.review.folderDependenciesExcluded)');
  });
  it('calls running the serving release again a deploy, and another release of the same commit a roll back', () => {
    const revision = { kind: 'repository', sha: 'a'.repeat(40) };
    const decision = (deploymentId: string) => describeDeploymentReviewDecision(readDeploymentReviewApproval({ preview: { deploymentReview: {
      ...machineReview, environment: { id: 'env', name: 'Production' }, revision, rollbackData: 'keep',
      replaces: { deploymentId: 'serving', revision } } } }), 'deployments.rollback', null, null, { environmentId: 'env', deploymentId });
    expect(decision('serving')?.title).toMatch(/^projects\.deployments\.review\.decisionDeploy/);
    expect(decision('serving')?.approve).toMatch(/^projects\.deployments\.review\.approveDeploy/);
    expect(decision('older')?.title).toMatch(/^projects\.deployments\.review\.decisionRollback/);
  });
  it.each(['own-server', 'platform'] as const)('renders the version, replaced version, target and data effect for %s rollback', async target => {
    const facts = {
      environment: { id: 'env', name: 'Production' },
      revision: { kind: 'repository', sha: 'a'.repeat(40) },
      replaces: { deploymentId: 'serving', revision: { kind: 'repository', sha: 'b'.repeat(40) } },
    };
    const deploymentReview = target === 'own-server'
      ? { ...machineReview, ...facts, rollbackData: 'restoreBackup', stoppedServices: ['database-2'] }
      : { platformRollback: { ...facts, platformName: 'Vercel', providerResourceId: 'production-project', providerEnvironment: 'production',
          data: 'keep' }, providerReview: { sourceMethod: 'gitIntegration' } };
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview } });
    if (!approval) throw new Error('Expected a typed Rollback review');
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="rollback-facts" />,
    );
    const displayed = screen.getTextContent();
    expect(displayed).toContain('aaaaaaa');
    expect(displayed).toContain('projects.deployments.review.replacesNote bbbbbbb');
    expect(displayed).toContain(target === 'own-server' ? 'projects.deployments.review.engineNative' : 'production-project');
    expect(displayed).toContain(target === 'own-server'
      ? 'projects.deployments.review.rollbackDataRestored' : 'projects.deployments.review.rollbackDataKept');
    // A version with fewer services stops the rest; the review names them and says their data stays.
    const stops = /overviewStatus\.stopsTitle\s*database-2\s*projects\.deployments\.overviewStatus\.stopsDataNote/;
    if (target === 'own-server') expect(displayed).toMatch(stops);
    else expect(displayed).not.toContain('stopsTitle');
  });
  it.each(['own-server', 'platform'] as const)('names the selected %s Destination before the version', async target => {
    const environment = { id: 'destination', name: 'Production website' };
    const revision = { kind: 'repository', sha: 'a'.repeat(40) };
    const deploymentReview = target === 'own-server'
      ? { deployment: { ...machineReview, environment,
          revision: { kind: 'stored', contentRevision: 4, composeDigest: `sha256:${'d'.repeat(64)}` }, replaces: null },
        promotion: { artifact: 'image', previousDocument: 'previous', candidateDocument: 'candidate',
          sourceRevision: { kind: 'stored', contentRevision: 1, composeDigest: `sha256:${'c'.repeat(64)}` } } }
      : { platformPromotion: { environment, revision, platformName: 'Vercel',
          providerResourceId: 'public-website', providerEnvironment: 'production' },
        providerReview: { sourceMethod: 'gitIntegration' } };
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview } });
    if (!approval) throw new Error('Expected a typed Promotion review');
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="promotion-facts" />,
    );
    const text = screen.getTextContent().replace(/\s+/g, ' ').trim();
    expect(text.startsWith('projects.deployments.review.whatTitle projects.deployments.promotion.destination Production website ')).toBe(true);
    // One name for a deployed version on every surface (PAGE-ACCEPT-176 R12-D4): its short id, as the Receipt and Roll back say.
    expect(text).toContain(target === 'own-server' ? 'ccccccc' : 'aaaaaaa');
    expect(text).not.toContain('ddddddd');
    expect(text).not.toContain('Compose revision');
    // What the destination serves now belongs to the Destination, not to the version promoted (R12-D4).
    if (target === 'own-server') expect(text.indexOf('projects.deployments.review.replacesNothing'))
      .toBeLessThan(text.indexOf('projects.deployments.review.version'));
    expect(describeDeploymentReviewDecision(approval, 'deployments.promote', null)?.title)
      .toBe(target === 'own-server' ? 'Promote ccccccc to Production website' : 'Promote aaaaaaa to Production website');
    if (target === 'platform') expect(text).not.toContain('projects.deployments.review.promotionImages');
  });

  it('shows when the saved Environment count overrides repository Compose', async () => {
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview: {
      ...machineReview, services: [{ ...machineReview.services[0], replicasFromEnvironment: true }],
    } } });
    if (!approval) throw new Error('Expected a typed deployment review');
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="repository-copies-review" />,
    );
    expect(screen.getTextContent()).toContain('projects.deployments.review.copiesFromEnvironment');
  });

  it('shows that the selected Production version will be rebuilt', async () => {
    const revision = { kind: 'repository' as const, sha: 'a'.repeat(40) };
    const preview = { deploymentReview: {
      deployment: { ...machineReview, environment: { id: 'destination', name: 'Production' }, revision },
      promotion: { artifact: 'rebuild', sourceRevision: revision },
    } };
    const approval = readDeploymentReviewApproval({ preview });
    if (!approval) throw new Error('Expected a typed rebuild review');
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={approval} serverId={null} testID="promotion-rebuild-facts" />,
    );
    expect(screen.getTextContent()).toContain('projects.deployments.review.promotionRebuild');
    expect(screen.getTextContent()).not.toContain('projects.deployments.review.promotionImages');
  });

  it.each([false, true])('shows required build platforms and the emulation cost without claiming an observed execution mode (controller: %s)', async controller => {
    const review = { ...machineReview,
      buildSupport: { status: 'notObserved' as const, requestedPlatforms: ['linux/amd64', 'linux/arm64'] } };
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: controller ? { ...machineReview,
        runtimeMachines: ['linux/amd64', 'linux/arm64'].map((platform, index) => ({ machineId: `runtime-${index}`,
          review: { ...review, buildSupport: { status: 'notObserved' as const, requestedPlatforms: [platform] } } })) } : review,
        promotion: null }}
        serverId={getActiveServerSnapshot().serverId} testID="build-facts" />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('linux/amd64, linux/arm64');
    expect(text).toContain('projects.deployments.review.buildPlatforms');
    expect(text).toContain('projects.deployments.review.emulationCost');
  });
  it.each([false, true])('shows changed reference names and phases from the host review (controller: %s)', async controller => {
    const review = { ...machineReview, risks: [], referenceChanges: [
      { name: 'DATABASE_URL', phase: 'runtime' as const },
      { name: 'BUILD_ENDPOINT', phase: 'build' as const },
    ] };
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: controller
        ? { ...machineReview, risks: [], runtimeMachines: [{ machineId: 'machine-target', review }] } : review,
        promotion: null }} serverId={getActiveServerSnapshot().serverId} testID="facts" />,
    );
    expect(screen.findHostByTestId('facts.risks')).not.toBeNull();
    const text = screen.getTextContent();
    for (const fact of ['DATABASE_URL', 'BUILD_ENDPOINT', 'projects.deployments.phaseRuntime',
      'projects.deployments.phaseBuild', 'projects.deployments.editors.reviewAddressChanged']) expect(text).toContain(fact);
    const unchanged = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, risks: [] }, promotion: null }}
        serverId={getActiveServerSnapshot().serverId} testID="unchanged" />,
    );
    expect(unchanged.findHostByTestId('unchanged.risks')).toBeNull();
  });

  it('says which Happier network path a changed reference took, and nothing for a native-network one', async () => {
    const review = { ...machineReview, risks: [], referenceChanges: [
      { name: 'DATABASE_URL', phase: 'runtime' as const, route: { kind: 'iroh' as const, observedPath: 'relay' as const } },
      { name: 'CACHE_URL', phase: 'runtime' as const, route: { kind: 'iroh' as const, observedPath: 'direct' as const } },
      { name: 'QUEUE_URL', phase: 'runtime' as const, route: { kind: 'iroh' as const, observedPath: 'unknown' as const } },
      { name: 'SEARCH_URL', phase: 'runtime' as const },
    ] };
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review, promotion: null }}
        serverId={getActiveServerSnapshot().serverId} testID="routes" />,
    );
    const text = screen.getTextContent();
    for (const route of ['referenceRouteRelay', 'referenceRouteDirect', 'referenceRouteUnknown']) {
      expect(text.split(`projects.deployments.editors.${route}`)).toHaveLength(2);
    }
    // The changed-address treatment still applies to every changed reference, routed or not.
    expect(text.split('projects.deployments.editors.reviewAddressChanged')).toHaveLength(5);
  });

  it('says a redeploy of the running version as that, not "replaces" itself (PAGE-ACCEPT-100 D10)', async () => {
    const revision = { kind: 'stored' as const, contentRevision: 2, composeDigest: `sha256:${'a'.repeat(64)}` };
    const other = { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'b'.repeat(64)}` };
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, risks: [], revision, replaces: { revision } } as never, promotion: null }}
        serverId={getActiveServerSnapshot().serverId} testID="same" />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('projects.deployments.review.replacesSame');
    expect(text).not.toContain('projects.deployments.review.replacesNote');
    const older = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, risks: [], revision, replaces: { revision: other } } as never, promotion: null }}
        serverId={getActiveServerSnapshot().serverId} testID="older" />,
    );
    expect(older.getTextContent()).toContain('projects.deployments.review.replacesNote');
  });

  it('names both Machines in a mixed-version rollback confirmation without a serving-version claim', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machines = [
      createMachineFixture({ id: 'machine-a', metadata: createMachineMetadataFixture({ displayName: 'Server A' }) }),
      createMachineFixture({ id: 'machine-b', metadata: createMachineMetadataFixture({ displayName: 'Server B' }) }),
    ];
    storage.setState({ machines: Object.fromEntries(machines.map(machine => [machine.id, machine])),
      machineListByServerId: { [serverId]: machines }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const revision = { kind: 'stored' as const, contentRevision: 1, composeDigest: `sha256:${'a'.repeat(64)}` };
    const deploymentReview = { ...machineReview, risks: [], revision, rollbackData: 'keep',
      environment: { id: 'release-env', name: 'Production' },
      runtimeMachines: machines.map(machine => ({ machineId: machine.id, review: { ...machineReview, risks: [] } })) };
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview } });
    if (!approval) throw new Error('Expected a typed rollback review');
    expect(describeDeploymentReviewDecision(approval, 'deployments.rollback', null, null, { deploymentId: 'v1' })?.title)
      .toBe('projects.deployments.review.decisionRollback');
    const { ActionConfirmationReviewFacts } = await import('./ActionConfirmationReview');
    const screen = await renderScreen(<ActionConfirmationReviewFacts actionId="deployments.rollback"
      actionArgs={{ deploymentId: 'v1' }} preview={{ deploymentReview }} serverId={serverId} testID="rollback" />);
    const text = screen.getTextContent();
    expect(text).toContain('Server A');
    expect(text).toContain('Server B');
    expect(text).not.toContain('projects.deployments.review.replacesSame');
    expect(text).not.toContain('projects.deployments.review.replacesNote');
    expect(text).not.toContain('projects.deployments.review.replacesNothing');
  });

  it('stops asking to check once the request is decided, and keeps what it flagged (PAGE-ACCEPT-100 D10)', async () => {
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: machineReview, promotion: null }} decided
        serverId={getActiveServerSnapshot().serverId} testID="decided" />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('projects.deployments.review.risksNotedTitle');
    expect(text).not.toContain('projects.deployments.review.risksTitle');
    expect(text).toContain('projects.deployments.review.risk.privileged');
  });

  it('shows the selected deployment failure policy independently of migration recovery', async () => {
    const fleet = [{ machineId: 'machine-a', review: machineReview }, { machineId: 'machine-b', review: machineReview }];
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, onFailure: 'keepPartial', runtimeMachines: fleet,
        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true } }, promotion: null } as never}
        serverId={getActiveServerSnapshot().serverId} testID="facts" />,
    );
    expect(screen.getTextContent()).toContain('projects.deployments.receipt.keepPartial');
  });

  // PAGE-ACCEPT-176 R12-D4: "If a Machine fails" is a fleet choice; a one-Machine Environment has no other Machine.
  it('omits the fleet failure policy for a one-Machine deploy', async () => {
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, onFailure: 'rollbackAll',
        ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true } }, promotion: null }}
        serverId={getActiveServerSnapshot().serverId} testID="facts" />,
    );
    expect(screen.getTextContent()).not.toContain('projects.deployments.receipt.policy');
  });

  it('shows the collector and when its private route resolves for a multi-Machine deploy', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const collector = createMachineFixture({ id: 'collector-id', metadata: { displayName: 'Staging collector', host: 'collector.local',
      platform: 'linux', happyCliVersion: '0.0.0-test', happyHomeDir: '/h', homeDir: '/h' } });
    storage.setState({ machines: { [collector.id]: collector },
      machineListByServerId: { [serverId]: [collector] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    const deploymentReview = { ...machineReview, runtimeMachines: [
      { machineId: collector.id, review: machineReview },
      { machineId: 'app-machine', review: { ...machineReview, deferredTelemetryCollectorMachineId: collector.id } },
    ] };
    const approval = readDeploymentReviewApproval({ preview: { deploymentReview } });
    if (!approval) throw new Error('Expected a typed deploy review');
    const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={serverId} testID="facts" />);
    const contents = screen.getTextContent();
    expect(contents).toContain('projects.deployments.review.telemetryCollector');
    expect(contents).toContain('Staging collector');
    expect(contents).toContain('projects.deployments.review.telemetryCollectorAtLaunch');
    expect(contents).not.toContain('collector-id');
  });

  it.each([['x64', false], ['arm64', true], [null, true]] as const)(
    'says the emulation cost only when the build is not for the Machine\'s own CPU (arch %s)', async (arch, emulated) => {
      const serverId = getActiveServerSnapshot().serverId;
      const machine = createMachineFixture({ id: 'machine-target', metadata: { displayName: 'Build box', host: 'b.local',
        platform: 'linux', happyCliVersion: '0.0.0-test', happyHomeDir: '/h', homeDir: '/h', ...(arch ? { arch } : {}) } });
      storage.setState({ machines: { [machine.id]: machine }, machineListByServerId: { [serverId]: [machine] },
        machineListStatusByServerId: { [serverId]: 'idle' } });
      const screen = await renderScreen(
        <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, machineId: 'machine-target',
          buildSupport: { status: 'notObserved' as const, requestedPlatforms: ['linux/amd64'] } }, promotion: null }}
          serverId={serverId} testID="facts" />,
      );
      expect(screen.getTextContent()).toContain('linux/amd64');
      expect(screen.getTextContent().includes('projects.deployments.review.emulationCost')).toBe(emulated);
    });

  it('promises no restored release on a first deploy, where nothing served before (R20-D8)', async () => {
    const ownServer = { rollout: 'recreate', autoRestorePreviousRelease: true };
    const render = (replaces: unknown) => renderScreen(<DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, risks: [],
      revision: { kind: 'repository', sha: 'a'.repeat(40) }, replaces, ownServer } as never, promotion: null }}
      serverId={null} testID="facts" />);
    const first = (await render(null)).getTextContent();
    expect(first).not.toContain('projects.deployments.review.ifItFails');
    // Nothing serves yet, so there is no old version to stop: no rollout line (R21-D7).
    expect(first).not.toContain('projects.deployments.review.rollouts.recreate');
    standardCleanup();
    const next = (await render({ deploymentId: 'serving', revision: { kind: 'repository', sha: 'b'.repeat(40) } })).getTextContent();
    expect(next).toContain('projects.deployments.review.restoresVersion');
    expect(next).toContain('projects.deployments.review.rollouts.recreate');
  });

  it('does not redraw the approval page when only the Machine presence changes', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const machine = createMachineFixture({ id: 'machine-target', metadata: { displayName: 'Rebound workstation', host: 'w.local',
      platform: 'darwin', happyCliVersion: '0.0.0-test', happyHomeDir: '/h', homeDir: '/h' } });
    const publish = (next: typeof machine) => storage.setState({ machines: { [next.id]: next },
      machineListByServerId: { [serverId]: [next] }, machineListStatusByServerId: { [serverId]: 'idle' } });
    publish(machine);
    const commits = vi.fn();
    const screen = await renderScreen(
      <React.Profiler id="facts" onRender={commits}>
        <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview, machineId: 'machine-target' }, promotion: null }}
          serverId={serverId} testID="facts" />
      </React.Profiler>,
    );
    expect(screen.getTextContent()).toContain('Rebound workstation');
    commits.mockClear();
    for (const active of [false, true, false]) {
      await act(async () => publish({ ...machine, active, activeAt: active ? 5 : 1 }));
    }
    expect(commits).not.toHaveBeenCalled();
    // A rename is a real change of what the page says.
    await act(async () => publish({ ...machine, metadata: { ...machine.metadata!, displayName: 'Renamed workstation' } }));
    expect(screen.getTextContent()).toContain('Renamed workstation');
  });

  it('puts the root-granting settings in one callout above the rest, not in the neutral rows', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const screen = await renderScreen(
      <DeploymentReviewApprovalFacts approval={{ review: { ...machineReview }, promotion: null }} serverId={serverId} testID="facts" />,
    );
    expect(screen.findByTestId('facts.risks')).not.toBeNull();
    const text = screen.getTextContent();
    expect(text).toContain('projects.deployments.review.risk.privileged');
    expect(text).toContain('projects.deployments.review.risk.docker_socket');
  });
});


it.each([false, true])('presents name-only Compose use warnings from the host review (controller: %s)', async controller => {
  const review = { ...machineReview, risks: [], variableUseWarnings: [
    { kind: 'unusedBinding' as const, name: 'LOG_LEVEL' }, { kind: 'unboundVariable' as const, name: 'REDIS_URL' },
  ] };
  const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={{ review: controller
    ? { ...machineReview, risks: [], runtimeMachines: [{ machineId: 'target', review }] } : review,
    promotion: null }} serverId={getActiveServerSnapshot().serverId} testID="facts" />);
  expect(screen.findHostByTestId('facts.risks')).not.toBeNull();
  expect(screen.getTextContent()).toContain('LOG_LEVEL');
  expect(screen.getTextContent()).toContain('REDIS_URL');
});

it('asks in place about every point the review flags, in the same words and order (SEC-BATCH-AK K4)', async () => {
  const review = { ...machineReview,
    automaticRecoveryUnavailable: createDeploymentServingReleaseVariablesRefusalV1(),
    variableUseWarnings: [{ kind: 'unusedBinding' as const, name: 'LOG_LEVEL' },
      ...['DB_PASSWORD', 'SMTP_HOST', 'S3_BUCKET'].map(name => ({ kind: 'unboundVariable' as const, name }))],
    referenceChanges: [{ name: 'DATABASE_URL', phase: 'runtime' as const, route: { kind: 'iroh' as const, observedPath: 'relay' as const } }],
    storage: { warnings: [{ kind: 'writable_source' as const, service: 'web', target: '/srv' }] },
  };
  const approval = readDeploymentReviewApproval({ preview: { deploymentReview: review } })!;
  const items = describeDeploymentMachineReviewItems(approval).filter(item => item.tone === 'warning');
  // Access to the Machine leads; variables are one item per kind however many there are, with their names under it.
  expect(items.map(item => item.id.replace(/^0\./u, ''))).toEqual(['risk.privileged', 'risk.docker_socket', 'storage.0',
    'automaticRecoveryUnavailable', 'variable.unboundVariable', 'variable.unusedBinding', 'reference.runtime.DATABASE_URL']);
  expect(items[4]!.detail).toContain('DB_PASSWORD, SMTP_HOST, S3_BUCKET');
  const asked = items.map(item => item.title);
  const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={getActiveServerSnapshot().serverId} testID="facts" />);
  // The ask keeps a fact and its dot on one line; the callout lets them wrap.
  const plain = (value: string) => value.replace(/\s+/gu, ' ');
  const text = plain(screen.getTextContent());
  const places = asked.map(point => text.indexOf(plain(point)));
  expect(places.every(place => place >= 0), text).toBe(true);
  expect(places).toEqual([...places].sort((left, right) => left - right));
});

it('says first that the builder has no Railpack yet, with its setup one press away', async () => {
  const { en } = await import('@/text/translations/en');
  expect(en.projects.deployments.preparation.railpack.setupNeeded).not.toContain('again');
  const review = { ...machineReview, machineId: 'builder',
    buildStrategy: { kind: 'railpack' as const, overrides: {}, bindingPhases: [], unavailable: 'railpack_setup_required' as const } };
  const approval = readDeploymentReviewApproval({ preview: { deploymentReview: review } })!;
  const [first, second] = describeDeploymentMachineReviewItems(approval);
  expect(first).toMatchObject({ tone: 'warning', title: 'projects.deployments.preparation.railpack.setupNeeded' });
  expect(second?.id).toContain('risk.privileged');
  expect(readDeploymentReviewRailpackSetupMachineId(approval)).toBe('builder');
  const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval} serverId={getActiveServerSnapshot().serverId} testID="facts" />);
  // Without a setting or variable of its own, the build has no section to show.
  expect(screen.findHostByTestId('facts.railpack')).toBeNull();
  expect(screen.getTextContent()).toContain('projects.deployments.preparation.railpack.setupNeeded');
  // No other installation helps a builder Railpack can't run on.
  const unsupported = readDeploymentReviewApproval({ preview: { deploymentReview: { ...review,
    buildStrategy: { ...review.buildStrategy, unavailable: 'railpack_unsupported_platform' } } } })!;
  expect(describeDeploymentMachineReviewItems(unsupported)[0]?.title).toBe('projects.deployments.preparation.railpack.builderUnsupported');
  expect(readDeploymentReviewRailpackSetupMachineId(unsupported)).toBeNull();
});

it('carries receiving image staging space into the saved and immediate deploy reviews', async () => {
  const carried = { ...machineReview, runtimeMachines: [
    { machineId: 'builder', review: machineReview },
    { machineId: 'receiver', review: { ...machineReview, receivingImageStagingDisk: {
      stagingFreeBytes: 2_000_000_000, archiveBytes: 14_000_000,
      diskNeeds: { importArchivePayloadBytes: 30_000_000, loadArchivePayloadBytes: 10_000_000, simultaneousDiskBytes: null },
    } } },
    // A new build has no archive yet, and this disk could not be read.
    { machineId: 'fresh-receiver', review: { ...machineReview, receivingImageStagingDisk: {
      stagingFreeBytes: null, archiveBytes: null,
    } } },
  ] };
  const approval = readDeploymentReviewApproval({ preview: { deploymentReview: carried } });
  expect(approval).not.toBeNull();
  const immediate = describeDeploymentMachineReviewItems(approval!);
  expect(immediate.filter(item => item.id.endsWith('.receivingImageStagingDisk')))
    .toMatchObject([{ id: 'receiver.receivingImageStagingDisk', title: expect.stringMatching(/2.*GB/u) },
      { id: 'fresh-receiver.receivingImageStagingDisk', title: expect.stringContaining('common.unknown') }]);
  const screen = await renderScreen(<DeploymentReviewApprovalFacts approval={approval!}
    serverId={getActiveServerSnapshot().serverId} testID="facts" />);
  expect(screen.getTextContent()).toMatch(/2.*GB/u);
  expect(screen.getTextContent()).toMatch(/30.*MB/u);
  expect(screen.getTextContent()).toMatch(/10.*MB/u);
  expect(immediate.find(item => item.id === 'receiver.receivingImageStagingDisk')?.detail)
    .toContain('common.unknown');
});

describe('an Environment update approval (a data Move cutover) reads as what it changes', () => {
  // The Move's cutover request as the Workflow sends it: exact ids, revisions, Compose text and a secret reference.
  const document = 'services:\n  web:\n    image: app:1\n    environment:\n      DATABASE_URL: postgres://happier:${DB_MOVE_PASSWORD}@${DB_MOVE_HOST}:${DB_MOVE_PORT}/app\n';
  const secretRef = 'happier:shared-secret:v1:9b2558ae-476f-436c-b63b-e4fca6098553';
  const actionArgs = { serverId: 'server-1', environmentId: 'env-app', expectedRevision: 4, contentArtifactId: '786dc6c9-0f58-831a-be04-e2fe84052d00',
    contentHeaderVersion: 1, contentBodyVersion: 1,
    patch: { definition: { from: 'compose', document, profiles: [], services: ['web'], primaryService: 'web' },
      bindings: { set: [
        { purpose: 'variable', phase: 'runtime', name: 'DB_MOVE_HOST', source: { kind: 'reference', environmentId: 'env-reporting', export: 'postgres', via: 'auto', component: 'host' } },
        { purpose: 'variable', phase: 'runtime', name: 'DB_MOVE_PORT', source: { kind: 'reference', environmentId: 'env-reporting', export: 'postgres', via: 'auto', component: 'port' } },
        { purpose: 'variable', phase: 'runtime', name: 'DB_MOVE_PASSWORD', source: { kind: 'secret', ref: secretRef, resourceRevision: 1 } },
      ], remove: [] } } };

  it('names the Environment, what stops and what each variable reads, with no ids, Compose text or secret reference', () => {
    const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update', actionArgs });
    expect(approval).not.toBeNull();
    const { rows } = describeDeploymentEnvironmentUpdateFields(approval!, { name: 'Harbor QA', services: ['web', 'postgres'] },
      { 'env-reporting': 'Reporting' });
    const facts = rows.map(row => row.kind === 'value' ? `${row.title}=${row.value}` : row.kind);
    expect(facts).toEqual([
      'projects.deployments.review.environment=Harbor QA',
      'projects.deployments.review.updateRemovesServices=postgres',
      'DB_MOVE_HOST=projects.deployments.sourceReference',
      'DB_MOVE_PORT=projects.deployments.sourceReference',
      'DB_MOVE_PASSWORD=projects.deployments.sourceSavedSecret',
      'projects.deployments.review.updateDefinition=projects.deployments.review.updateDefinitionChanged',
    ]);
    const shown = JSON.stringify(rows);
    for (const raw of ['env-app', 'env-reporting', '786dc6c9', secretRef, 'DATABASE_URL']) expect(shown).not.toContain(raw);
    expect(describeDeploymentEnvironmentUpdateDecision(approval, 'Harbor QA')).toBe('projects.deployments.review.decisionUpdateEnvironment');
  });

  it('names the branch and how a changed repository builds', () => {
    const facts = (definition: Record<string, unknown>) => {
      const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
        actionArgs: { ...actionArgs, patch: { definition } } });
      return describeDeploymentEnvironmentUpdateFields(approval!, { name: 'Harbor QA', services: null }, {}).rows
        .map(row => row.kind === 'value' ? `${row.title}=${row.value}` : row.kind);
    };
    expect(facts({ from: 'repository', ref: 'main', railpack: {} })).toEqual([
      'projects.deployments.review.environment=Harbor QA',
      'projects.deployments.branch=main',
      'projects.deployments.preparation.railpack.buildStrategy=projects.deployments.preparation.railpack.automatic',
    ]);
    expect(facts({ from: 'repository', ref: 'next', compose: { path: 'deploy/compose.yaml', profiles: [], services: [] } })).toEqual([
      'projects.deployments.review.environment=Harbor QA',
      'projects.deployments.branch=next',
      'projects.deployments.composeFile=deploy/compose.yaml',
    ]);
  });

  it('keeps the generic reading for a preview or a settings-only update', () => {
    expect(readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
      actionArgs: { ...actionArgs, mode: 'preview' } })).toBeNull();
    expect(readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
      actionArgs: { ...actionArgs, patch: { protection: 'production' } } })).toBeNull();
    expect(readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.deploy', actionArgs })).toBeNull();
  });

  it.each([
    ['restoreBackupAndRollbackCode', 'migrationRestore', 'restoreBackupAndRollbackCode'],
    ['rollbackCodeOnly', 'migrationCode', 'rollbackCodeOnly'],
    ['ask', 'migrationAsk', null],
  ] as const)('reviews the exact recovery choice and consequence for %s', (recovery, label, warning) => {
    const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
      actionArgs: { ...actionArgs, patch: { ownServer: { migrationFailurePolicy: recovery } } } });
    expect(approval).not.toBeNull();
    const { rows } = describeDeploymentEnvironmentUpdateFields(approval!, { name: 'Harbor QA', services: ['web'] }, {});
    expect(rows).toEqual([expect.objectContaining({ kind: 'value', path: 'environmentUpdate.migrationRecovery',
      value: `projects.deployments.settingsSections.${label}`,
      ...(warning ? { note: `projects.deployments.settingsSections.migrationRecoveryWarning.${warning}` } : {}),
    })]);
    if (!warning) expect(rows[0]).not.toHaveProperty('note');
    expect(describeDeploymentEnvironmentUpdateDecision(approval, 'Harbor QA'))
      .toBe('projects.deployments.review.decisionChangeRecovery');
    expect(describeDeploymentEnvironmentUpdateApprove(approval!, null))
      .toBe('projects.deployments.review.approveChangeRecovery');
  });

  it('keeps the Environment and general title when recovery and its backup setting change together', () => {
    const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
      actionArgs: { ...actionArgs, patch: { ownServer: { migrationFailurePolicy: 'rollbackCodeOnly', backupBeforeMigration: true } } } });
    expect(approval).not.toBeNull();
    expect(describeDeploymentEnvironmentUpdateDecision(approval, 'Harbor QA'))
      .toBe('projects.deployments.review.decisionUpdateEnvironment');
    expect(describeDeploymentEnvironmentUpdateApprove(approval!, null)).toBeNull();
    const { rows } = describeDeploymentEnvironmentUpdateFields(approval!, { name: 'Harbor QA', services: ['web'] }, {});
    expect(rows).toContainEqual(expect.objectContaining({ kind: 'value', path: 'environmentUpdate.environment', value: 'Harbor QA' }));
  });

  // The previews switch's Save as the Settings page sends it (R20-D2): ids, a boolean and the forge's identity.
  const previewTemplate = { v: 1, enabled: true, forkPreviews: 'off',
    repository: { kind: 'github', deployment: 'https://github.com', repository: 'hapier-qa/field-guide-site' },
    runtimeTargetLinkId: 'link-runtime', domain: null, bindingBlueprints: [], data: [] };
  const previewsArgs = { serverId: 'server-1', environmentId: 'env-fg', expectedRevision: 3,
    contentArtifactId: '786dc6c9-0f58-831a-be04-e2fe84052d00', contentHeaderVersion: 1, contentBodyVersion: 1,
    patch: { previewTemplate } };

  it.each(['enable', 'create'] as const)('names both runtime Machines in the preview %s confirmation', async kind => {
    const homeId = `srv_preview_${kind}`;
    const serverId = await homes.addHome({ name: 'Preview Home', serverUrl: `https://preview-review-${kind}.test`,
      serverIdentityId: homeId, accountId: 'owner', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    try {
      const fixture = createDeploymentEnvironmentDetailV1();
      const environment = { ...fixture.environment, id: previewsArgs.environmentId, serverId: homeId };
      const machines = ['machine-east', 'machine-west'];
      const targetLink = createDeploymentTargetLinkHeaderV1({ id: previewTemplate.runtimeTargetLinkId,
        environmentId: environment.id, machines,
        members: machines.map(machineId => ({ machineId, installationId: `${machineId}-installation`, state: 'active' as const })) });
      await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: fixture.content.name }, body: JSON.stringify(fixture.content) });
      homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { body: { ok: true, environment, targetLinks: [targetLink] } });
      await publishMachineInventoryForTest(account.accountLifetime.scope, machines.map((id, index) => createMachineFixture({
        id, metadata: createMachineMetadataFixture({ host: index === 0 ? 'East Runner' : 'West Runner' }),
      })));
      const update = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update', actionArgs: previewsArgs })!;
      const create = { templateEnvironmentId: environment.id, runtimeTargetLinkId: targetLink.id, pullRequestNumber: 3 };
      const screen = await renderScreen(kind === 'enable'
        ? <DeploymentEnvironmentUpdateApprovalFacts approval={update} serverId={serverId} testID="preview-review" />
        : <DeploymentPreviewCreateApprovalFacts approval={create} serverId={serverId} testID="preview-review" />);
      try {
        await waitForHomeGovernance(() => {
          expect(screen.getTextContent()).toContain('East Runner');
          expect(screen.getTextContent()).toContain('West Runner');
        });
      } finally { await screen.unmount(); }
    } finally { account.dispose(); await homes.reset(); }
  });

  it('says a previews switch turns previews on for the Environment, where each copy runs, with no ids or booleans', () => {
    const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update', actionArgs: previewsArgs });
    expect(approval).not.toBeNull();
    const { rows } = describeDeploymentEnvironmentUpdateFields(approval!,
      { name: 'field-guide-site Production', services: null, previewsOn: false, previewMachine: 'NODE3-5-36-33' }, {});
    const facts = rows.map(row => row.kind === 'value' ? `${row.title}=${row.value}` : row.kind);
    // R22-D7: the decision already names the switch and its Environment; the row says only On, with where copies run.
    expect(facts).toEqual(['projects.deployments.review.updatePreviews=common.on']);
    const shown = JSON.stringify(rows);
    for (const raw of ['env-fg', 'link-runtime', '786dc6c9', 'true', 'github']) expect(shown).not.toContain(raw);
    // Turning previews off says so; a change while they stay on says it changes how they are made.
    const off = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
      actionArgs: { ...previewsArgs, patch: { previewTemplate: { ...previewTemplate, enabled: false } } } });
    expect(describeDeploymentEnvironmentUpdateFields(off!, { name: 'Staging', services: null, previewsOn: true, previewMachine: null }, {})
      .rows.map(row => row.kind === 'value' ? row.value : row.kind)).toEqual(['common.off']);
    // The confirm verb stays short on a phone; the title carries the Environment (R22-D7).
    expect(describeDeploymentEnvironmentUpdateApprove(approval!, false)).toBe('projects.deployments.review.approvePreviewsOn');
    expect(describeDeploymentEnvironmentUpdateApprove(off!, true)).toBe('projects.deployments.review.approvePreviewsOff');
    expect(describeDeploymentEnvironmentUpdateApprove(approval!, true)).toBeNull();
    expect(describeDeploymentEnvironmentUpdateFields(approval!, { name: 'Staging', services: null, previewsOn: true, previewMachine: null }, {})
      .rows.map(row => row.kind === 'value' ? row.value : row.kind)).toEqual(['projects.deployments.review.updatePreviewsChanged']);
  });

  it('reads a preview create as the preview of its template for one pull request', () => {
    const approval = readDeploymentPreviewCreateApproval({ actionId: 'deployments.environments.create', actionArgs: {
      serverId: 'server-1', projectSourceId: 'source-1', requestKey: 'a'.repeat(64), mode: 'apply', name: 'pr-3', purpose: 'preview',
      protection: 'nonProduction', deployerMode: 'managers',
      preview: { templateEnvironmentId: 'env-fg', expectedTemplateRevision: 3, runtimeTargetLinkId: 'link-runtime',
        pullRequestId: '5536414932', headSha: 'b'.repeat(40), provenance: { v: 1, templateEnvironmentId: 'env-fg',
          runtimeTargetLinkId: 'link-runtime', repository: previewTemplate.repository, headRepository: previewTemplate.repository,
          pullRequestId: '5536414932', pullRequestNumber: 3, author: { id: '1', login: 'octo' } } } } });
    expect(approval).toEqual({ templateEnvironmentId: 'env-fg', runtimeTargetLinkId: 'link-runtime', pullRequestNumber: 3 });
    const { rows } = describeDeploymentPreviewCreateFields(approval!, { name: 'field-guide-site Production', machine: 'NODE3-5-36-33' });
    expect(rows.map(row => row.kind === 'value' ? `${row.title}=${row.value}` : row.kind)).toEqual([
      'projects.deployments.review.previewCreate=Create a preview of field-guide-site Production for #3',
      'projects.deployments.review.previewCreateMachine=NODE3-5-36-33',
    ]);
    // R22-D7: the reviewed pull request title follows its number.
    const titled = describeDeploymentPreviewCreateFields(approval!, { name: 'field-guide-site Production', machine: null },
      { projectName: 'field-guide-site', environmentName: 'Production', pullRequestNumber: 3, pullRequestTitle: 'Add trail maps' });
    expect(titled.rows[0]?.kind === 'value' ? titled.rows[0].value : null)
      .toMatch(/^Create a preview of field-guide-site Production for #3 ·\sAdd trail maps$/);
    expect(describeDeploymentPreviewCreateDecision(approval, 'field-guide-site'))
      .toBe('Create a preview of field-guide-site for #3');
    // A standard Create keeps its own reading.
    expect(readDeploymentPreviewCreateApproval({ actionId: 'deployments.environments.create',
      actionArgs: { serverId: 'server-1', purpose: 'standard' } })).toBeNull();
  });

  it('shows the reviewed fork commit when the retained Create operands omit its SHA', () => {
    const approval = readDeploymentPreviewCreateApproval({
      actionId: 'deployments.environments.create',
      actionArgs: { purpose: 'preview', preview: { templateEnvironmentId: 'env-fg', runtimeTargetLinkId: 'link-runtime' } },
      preview: { hostReviewedContent: { preview: { headSha: `12abcd3${'a'.repeat(33)}` } } },
    });
    expect(describeDeploymentPreviewCreateFields(approval!, { name: 'Staging', machine: null }).rows)
      .toContainEqual(expect.objectContaining({ title: 'common.commit', value: '12abcd3', valueFormat: 'code' }));
  });

  it('R21-D3: titles a previews switch by what it does to the named Environment, never "Update deployment environment"', () => {
    const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update', actionArgs: previewsArgs });
    const off = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update',
      actionArgs: { ...previewsArgs, patch: { previewTemplate: { ...previewTemplate, enabled: false } } } });
    expect(describeDeploymentEnvironmentUpdateDecision(approval, 'field-guide-site Production', false))
      .toBe('Turn on previews for field-guide-site Production');
    expect(describeDeploymentEnvironmentUpdateDecision(approval, 'field-guide-site Production', true))
      .toBe('Update previews for field-guide-site Production');
    expect(describeDeploymentEnvironmentUpdateDecision(off, 'field-guide-site Production', true))
      .toBe('Turn off previews for field-guide-site Production');
    // Not read yet: the generic reading stays until the name lands.
    expect(describeDeploymentEnvironmentUpdateDecision(approval, null, false)).toBeNull();
  });

  it('R21-D3: the previews note does not repeat what the request\'s own lead already says about reaching this Home', () => {
    const approval = readDeploymentEnvironmentUpdateApproval({ actionId: 'deployments.environments.update', actionArgs: previewsArgs });
    const { rows } = describeDeploymentEnvironmentUpdateFields(approval!,
      { name: 'field-guide-site Production', services: null, previewsOn: false, previewMachine: 'NODE3-5-36-33' }, {});
    const note = rows[0]?.kind === 'value' ? rows[0].note : undefined;
    expect(note).toBe('Each new pull request in hapier-qa/field-guide-site gets its own copy on NODE3-5-36-33.');
  });

  it('R21-D3: a preview create leads with the Project and the pull request number', () => {
    const create = (provenanceNumber: number | null) => readDeploymentPreviewCreateApproval({ actionId: 'deployments.environments.create',
      actionArgs: { serverId: 'server-1', purpose: 'preview', preview: { templateEnvironmentId: 'env-fg', runtimeTargetLinkId: 'link-runtime',
        ...(provenanceNumber === null ? {} : { provenance: { v: 1, templateEnvironmentId: 'env-fg', runtimeTargetLinkId: 'link-runtime',
          repository: previewTemplate.repository, headRepository: previewTemplate.repository, pullRequestId: '1',
          pullRequestNumber: provenanceNumber, author: { id: '1', login: 'octo' } } }) } } });
    expect(describeDeploymentPreviewCreateDecision(create(4), 'field-guide-site')).toBe('Create a preview of field-guide-site for #4');
    expect(describeDeploymentPreviewCreateDecision(create(null), 'field-guide-site')).toBe('Create a preview of field-guide-site');
    expect(describeDeploymentPreviewCreateDecision(create(4), null)).toBeNull();
  });

  it('R21-D3: a previews switch keeps its folded mechanism steps one press away, not as the sheet\'s biggest block', async () => {
    const preview = { hostReviewedChildren: { children: [
      { action: 'workflow.trigger.list', role: 'list-triggers', input: {} },
      { action: 'workflow.trigger.add', role: 'add-trigger', input: {} },
    ] } };
    const screen = await renderScreen(<ApprovalIncludedSteps preview={preview} serverId={null} placement="technical"
      testID="included" />);
    // One quiet disclosure row; the raw step names are not on the sheet until it opens.
    expect(screen.findByTestId('included.technical')).not.toBeNull();
    expect(screen.findByTestId('included.rows.row:step.0')).toBeNull();
  });

  it('R21-D3: reads the names the host reviewed with the request, and the pull request it previews', () => {
    expect(readDeploymentReviewedNames({ hostReviewedContent: { previewsUpdate: {
      projectName: 'field-guide-site', environmentName: 'Production' } } }))
      .toEqual({ projectName: 'field-guide-site', environmentName: 'Production', pullRequestNumber: null, pullRequestTitle: null });
    const create = readDeploymentReviewedNames({ deploymentReview: { previewCreate: { projectName: 'field-guide-site',
      environmentName: 'Production', pullRequestNumber: 4, pullRequestTitle: 'Add ranger station hours' } } });
    expect(create).toEqual({ projectName: 'field-guide-site', environmentName: 'Production', pullRequestNumber: 4,
      pullRequestTitle: 'Add ranger station hours' });
    // An older request carries none of it; the page then reads the Environment's own record.
    expect(readDeploymentReviewedNames({ deploymentReview: {} })).toBeNull();
    expect(readDeploymentReviewedNames(undefined)).toBeNull();
    const approval = readDeploymentPreviewCreateApproval({ actionId: 'deployments.environments.create',
      actionArgs: { serverId: 'server-1', purpose: 'preview', preview: { templateEnvironmentId: 'env-fg', runtimeTargetLinkId: 'link-runtime' } } });
    expect(describeDeploymentPreviewCreateDecision(approval, 'field-guide-site', create))
      .toBe('Create a preview of field-guide-site for #4 Add ranger station hours');
    // A title-less pull request still reads by its number.
    expect(describeDeploymentPreviewCreateDecision(approval, 'field-guide-site', { ...create!, pullRequestTitle: null }))
      .toBe('Create a preview of field-guide-site for #4');
  });

  it('P41 §3.2b: discloses bound P45 pre-migration backup owner, availability, and migrated-schema compatibility', async () => {
    const baseReview = {
      machineId: 'machine-a',
      environment: { id: 'env-1', name: 'Production' },
      revision: { kind: 'repository' as const, sha: 'a'.repeat(40) },
      replaces: { deploymentId: 'dep-0', revision: { kind: 'repository' as const, sha: 'b'.repeat(40) } },
      inspection: 'complete' as const,
      services: [{ name: 'app', ports: [] }, { name: 'db', ports: [] }],
      risks: [],
      target: { engine: 'native' as const, requiresAwakeComputerAndDockerDesktop: false, domains: 'notDetermined' as const },
    };
    const migration = { service: 'app', argv: ['pnpm', 'db:migrate'] };
    const readBeforeStartNote = async (review: Record<string, unknown>) => {
      await standardCleanup();
      const screen = await renderScreen(
        <DeploymentReviewApprovalFacts approval={{ review: review as never, promotion: null }} serverId={null} testID="mig" />,
      );
      return screen.getTextContent();
    };

    // Unavailable backup + rollbackCodeOnly: must NOT claim generic "Backs up the data first", must disclose unavailability + schema compatibility.
    const unavailableCodeOnly = await readBeforeStartNote({
      ...baseReview,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration, backupBeforeMigration: true, migrationFailurePolicy: 'rollbackCodeOnly' },
      preMigrationBackup: { status: 'unavailable', reason: 'no_backup_configuration' },
    });
    expect(unavailableCodeOnly).not.toContain('projects.deployments.review.backupFirst');
    expect(unavailableCodeOnly).toContain('projects.deployments.settingsSections.migrationReviewBackupUnavailable');
    expect(unavailableCodeOnly).toContain('projects.deployments.settingsSections.migrationReviewCodeOnlyCompatibility');

    // Available bound P45 data owner + restoreBackupAndRollbackCode: names bound owner and data-loss warning.
    const availableRestore = await readBeforeStartNote({
      ...baseReview,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration, backupBeforeMigration: true, migrationFailurePolicy: 'restoreBackupAndRollbackCode' },
      preMigrationBackup: { status: 'available', service: 'db', adapter: 'postgres-v1' },
    });
    expect(availableRestore).toContain('Backs up db before migrating.');
    expect(availableRestore).toContain('projects.deployments.settingsSections.migrationReviewRestoreWarning');

    // Unavailable backup + restoreBackupAndRollbackCode: never claims automatic restore coverage.
    const unavailableRestore = await readBeforeStartNote({
      ...baseReview,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration, backupBeforeMigration: true, migrationFailurePolicy: 'restoreBackupAndRollbackCode' },
      preMigrationBackup: { status: 'unavailable', reason: 'no_serving_deployment' },
    });
    expect(unavailableRestore).toContain('projects.deployments.settingsSections.migrationReviewBackupUnavailable');
    expect(unavailableRestore).toContain('projects.deployments.settingsSections.migrationReviewRestoreUnavailable');
    expect(unavailableRestore).not.toContain('projects.deployments.settingsSections.migrationReviewRestoreWarning');

    // A rollback never runs the migration again, so its question doesn't announce one.
    const rollback = await readBeforeStartNote({
      ...baseReview, rollbackData: 'restoreBackup',
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration, backupBeforeMigration: true, migrationFailurePolicy: 'ask' },
      preMigrationBackup: { status: 'available', service: 'db', adapter: 'postgres-v1' },
    });
    expect(rollback).toContain('projects.deployments.review.rollbackDataRestored');
    expect(rollback).not.toContain('projects.deployments.review.beforeStart');
    expect(rollback).not.toContain('Backs up db before migrating.');

    // Deliberately disabled backup: shows that choice with the bound owner.
    const disabled = await readBeforeStartNote({
      ...baseReview,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration, backupBeforeMigration: false, migrationFailurePolicy: 'ask' },
      preMigrationBackup: { status: 'disabled', service: 'db' },
    });
    expect(disabled).toContain('Pre-migration backup is off for db.');

    // Older host omitting preMigrationBackup with backupBeforeMigration: true fails closed (never fabricates backup availability).
    const olderHost = await readBeforeStartNote({
      ...baseReview,
      ownServer: { rollout: 'recreate', autoRestorePreviousRelease: true, migration, backupBeforeMigration: true, migrationFailurePolicy: 'ask' },
    });
    expect(olderHost).toContain('projects.deployments.settingsSections.migrationReviewBackupUnavailable');
    expect(olderHost).not.toContain('projects.deployments.review.backupFirst');
  });
});
