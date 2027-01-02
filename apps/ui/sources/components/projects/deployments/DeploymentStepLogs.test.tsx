import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import {
  createDeploymentReadControllerV1,
  createDeploymentReceiptArtifactHeaderV1,
  projectDeploymentReceiptFactsV1,
  projectDeploymentReceiptHistoryPageV1,
} from '@happier-dev/deployments';
import { hasDeploymentReceiptContentV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { DeploymentReceiptDetailV1 } from '@happier-dev/deployments/contracts/v1';

import { act, createDeferred, createMachineFixture } from '@/dev/testkit';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { recordMachineRequestFailed } from '@/sync/domains/machines/reachability/machineReachability';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { HappyError } from '@/utils/errors/errors';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } =
    await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock({ translate: (key) => key });
});

afterEach(() => {
  standardCleanup();
});

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { DeploymentStepLogs } = await import('./DeploymentStepLogs');
const { NativeLogLines } = await import('@/components/machines/services/MachineServiceLogs');

it('shows and resizes Find-hit context in a completed deployment step without another log read', async () => {
  const serverId = await homes.addHome({ name: 'Step context', serverUrl: 'https://step-context.test',
    accountId: 'alice', serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true });
  const receipt = createDeploymentReceiptDetailV1();
  const step = { id: 'build', label: 'Build', state: 'failed' as const };
  const reference = { kind: 'build' as const, ref: step.id, environmentId: receipt.deployment.environmentId,
    deploymentId: receipt.deployment.id, targetLinkId: receipt.deployment.targetLinkId };
  const facts = { ...projectDeploymentReceiptFactsV1(receipt), logs: [],
    steps: [{ ...step, logs: [], stageLogs: [{ ref: step.id, range: { start: 0, end: null }, reference }] }] };
  const lines = ['outside before', 'previous', 'selected hit', 'next', 'outside after'];
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']>>(async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'step-context-page', text: lines.join('\n'), truncated: false, nextCursor: null,
    } },
  }));
  const screen = await renderScreen(<DeploymentStepLogs testID="step-context" title="Deploy"
    machineName="—" machineNames={{}} machineId={undefined} steps={[step]} facts={facts}
    running={false} serverId={serverId} readLogs={readLogs} fileStem="deploy" />);
  const visibleLines = () => (screen.findByType(NativeLogLines).props as React.ComponentProps<typeof NativeLogLines>)
    .lines.map(line => line.plainText);
  try {
    await vi.waitFor(() => expect(visibleLines()).toEqual(lines));
    expect(readLogs.mock.calls.map(([input]) => input.ref)).toEqual([step.id]);
    expect(screen.findByTestId('step-context.follow')).toBeNull();
    await screen.pressByTestIdAsync('step-context.find');
    await act(async () => screen.changeTextByTestId('step-context.findbar.input', 'selected hit'));
    await screen.pressByTestIdAsync('step-context.context');
    expect(visibleLines()).toEqual(['previous', 'selected hit', 'next']);
    await act(async () => screen.changeTextByTestId('step-context.context-lines', '2'));
    expect(visibleLines()).toEqual(['previous', 'selected hit', 'next']);
    await screen.pressByTestIdAsync('step-context.context');
    expect(visibleLines()).toEqual(lines);
    await screen.pressByTestIdAsync('step-context.context-clear');
    expect(screen.findByTestId('step-context.context-lines')).toBeNull();
    expect(visibleLines()).toEqual(lines);
    expect(readLogs).toHaveBeenCalledTimes(1);
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});

it('a failed step opens its log on the line that says what stopped it and tells the receipt that line (R10 D8)', async () => {
  const serverId = await homes.addHome({ name: 'Step cause', serverUrl: 'https://step-cause.test',
    accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
  const receipt = createDeploymentReceiptDetailV1();
  const step = { id: 'build', label: 'Build', state: 'failed' as const };
  const reference = { kind: 'build' as const, ref: step.id, environmentId: receipt.deployment.environmentId,
    deploymentId: receipt.deployment.id, targetLinkId: receipt.deployment.targetLinkId };
  const facts = { ...projectDeploymentReceiptFactsV1(receipt), logs: [],
    steps: [{ ...step, logs: [], stageLogs: [{ ref: step.id, range: { start: 0, end: null }, reference }] }] };
  const lines = ['added 35 packages', 'npm notice', 'wrangler 4.156.0', '✘ [ERROR] Missing entry-point to Worker script',
    'see the docs', 'Error: Cloudflare preparation command failed'];
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']>>(async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'step-cause-page', text: lines.join('\n'), truncated: false, nextCursor: null,
    } },
  }));
  const causes: (string | null)[] = [];
  const screen = await renderScreen(<DeploymentStepLogs testID="step-cause" title="Deploy"
    machineName="—" machineNames={{}} machineId={undefined} steps={[step]} facts={facts}
    running={false} serverId={serverId} readLogs={readLogs} fileStem="deploy" onCause={cause => { causes.push(cause); }} />);
  try {
    await vi.waitFor(() => expect(causes.at(-1)).toBe('✘ [ERROR] Missing entry-point to Worker script'));
    expect((screen.findByType(NativeLogLines).props as React.ComponentProps<typeof NativeLogLines>).openAtCause).toBe(true);
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});

it.each([true, false])('keeps the toolbar on the visible failed step (log available: %s)', async failureHasLog => {
  const serverId = await homes.addHome({ name: 'Steps filter', serverUrl: 'https://steps-filter.test',
    accountId: 'alice', serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true });
  const receipt = createDeploymentReceiptDetailV1();
  const steps = [{ id: 'build', label: 'Build', state: 'succeeded' as const },
    { id: 'health', label: 'Health', state: 'failed' as const }];
  const facts = { ...projectDeploymentReceiptFactsV1(receipt), logs: [], steps: steps.map(step => ({
    ...step, logs: [], stageLogs: step.state === 'failed' && !failureHasLog ? [] : [{
      ref: step.id, range: { start: 0, end: null }, reference: {
        kind: 'build' as const, ref: step.id, environmentId: receipt.deployment.environmentId,
        deploymentId: receipt.deployment.id, targetLinkId: receipt.deployment.targetLinkId,
      },
    }],
  })) };
  const readLogs: NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']> = async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'filter', text: input.ref === 'build' ? 'Successful build output' : 'Health check refused',
      truncated: false, nextCursor: null,
    } },
  });
  const screen = await renderScreen(<DeploymentStepLogs testID="filter-steps" title="Deploy"
    machineName="—" machineNames={{}} machineId={undefined} steps={steps} facts={facts}
    running={false} serverId={serverId} readLogs={readLogs} fileStem="deploy" />);
  try {
    const lines = () => screen.findByType(NativeLogLines)?.props.lines.map((line: { plainText: string }) => line.plainText);
    await screen.pressByTestIdAsync('project-deployments.receipt.step-row-build-details-toggle');
    await vi.waitFor(() => expect(lines()).toEqual(['Successful build output']));
    await screen.pressByTestIdAsync('filter-steps.filter:failed');
    expect(screen.findByTestId('project-deployments.receipt.step-row-build')).toBeNull();
    const { NativeLogToolbar } = await import('@/components/machines/services/NativeLogToolbar');
    const toolbar = () => screen.findByType(NativeLogToolbar).props;
    if (failureHasLog) {
      await vi.waitFor(() => expect(lines()).toEqual(['Health check refused']));
    } else {
      expect(screen.findAllByType(NativeLogLines)).toHaveLength(0);
    }
    expect(toolbar().copyDisabled).toBe(!failureHasLog);
    expect(toolbar().saveDisabled).toBe(!failureHasLog);
    await screen.pressByTestIdAsync('filter-steps.filter:all');
    await vi.waitFor(() => expect(lines()).toEqual(['Successful build output']));
  } finally { await screen.unmount(); await homes.reset(); }
});

it('the settled band says a repeated error once, however often the service restarted', async () => {
  const repeated = 'Error: superuser password is not specified';
  const lines = [repeated, 'restarting', repeated, 'restarting', 'Error: gave up', repeated].map((text, index) => ({
    number: index + 1, plainText: text, tokens: [{ text, start: 0, end: text.length, style: {} }] }));
  const screen = await renderScreen(<NativeLogLines testID="band" lines={lines as never} getLineRanges={() => []} revealedLine={null} tail={6} tailSettled />);
  const text = screen.getTextContent();
  expect(text.split(repeated)).toHaveLength(2);
  expect(text).toContain('Error: gave up');
  await screen.unmount();
});

it('shows a failed first deploy from opened History without demanding its exact receipt', async () => {
  const { DeploymentFirstDeployCardView } = await import('./DeploymentFirstDeployCard');
  const serverId = await homes.addHome({ name: 'First deploy', serverUrl: 'https://first-deploy.test', accountId: 'alice',
    serverIdentityId: `srv_${'h'.repeat(32)}`, currentAccount: true });
  const base = createDeploymentEnvironmentDetailV1();
  const environment = { ...base, targetLinks: base.targetLinks.map(({ targetLink: { activeDeploymentId: _active, ...targetLink }, content }) =>
    ({ targetLink, content })) };
  const fixture = createDeploymentReceiptDetailV1();
  const deployment = { ...fixture.deployment, state: 'failed' as const };
  if (!hasDeploymentReceiptContentV1(deployment)) throw new Error('Expected the fixture receipt Artifact');
  const content = { ...fixture.content, steps: [{ id: 'build', label: 'Build app image', state: 'failed' as const }] };
  const history = projectDeploymentReceiptHistoryPageV1({ items: [deployment], nextCursor: null }, [{
    artifactId: deployment.contentArtifactId, header: createDeploymentReceiptArtifactHeaderV1('First deployment', content),
    revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: deployment.contentBodyVersion }, body: JSON.stringify(content),
  }]);
  const readReceipt = vi.fn(async () => ({ ok: true as const, value: { deployment, content } }));
  const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'alice' }, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: environment }),
    listHistory: async () => ({ ok: true, value: history }),
    readReceipt,
  } });
  const onPhase = vi.fn();
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    screen = await renderScreen(<DeploymentFirstDeployCardView serverId={serverId} environmentId={deployment.environmentId}
      accountId="alice" phone={false} platformTitle={null} controller={controller} readLogs={null}
      demand={{ mounted: true, visible: true, focused: true }}
      subject={{ appName: 'Store', builder: null, what: null, environmentTitle: 'Staging' }}
      onOpenEnvironment={() => {}} onPhase={onPhase} />);
    await vi.waitFor(() => expect(onPhase).toHaveBeenLastCalledWith('failed', null));
    expect(screen.getTextContent()).toContain('Build app image');
    expect(readReceipt).toHaveBeenCalledTimes(0);
  } finally {
    await screen?.unmount();
    controller.retire();
    await homes.reset();
  }
});

it.each([false, true])('opens the serving deployment log without leaving the wizard (framed: %s)', async (framed) => {
  const { DeploymentFirstDeployCardView } = await import('./DeploymentFirstDeployCard');
  const { createHappierNodeOutlet, HappierNodeOutletView } = await import('@happier-dev/plugin-ui/presentation');
  const { ModalCardFrame } = await import('@/modal/components/card/ModalCardFrame');
  const { ModalCardFooterActions } = await import('@/modal/components/card/ModalCardFooterActions');
  const footerLogOutlet = createHappierNodeOutlet();
  const serverId = await homes.addHome({ name: 'First deploy', serverUrl: 'https://first-deploy-success.test', accountId: 'alice',
    serverIdentityId: `srv_${'j'.repeat(32)}`, currentAccount: true });
  const fixture = createDeploymentReceiptDetailV1();
  const deployment = { ...fixture.deployment, state: 'succeeded' as const };
  const base = createDeploymentEnvironmentDetailV1();
  const targetLinks = base.targetLinks.map(({ targetLink, content }) =>
    ({ targetLink: { ...targetLink, activeDeploymentId: deployment.id }, content }));
  const environment = { ...base, targetLinks,
    environment: { ...base.environment, serverId, runtimeTargetLinkId: deployment.targetLinkId } };
  if (!hasDeploymentReceiptContentV1(deployment)) throw new Error('Expected the fixture receipt Artifact');
  const content = { ...fixture.content, steps: [], ownServer: {
    approvedInputBasis: {
      v: 1 as const, environmentId: deployment.environmentId, environmentRevision: 1,
      targetLinkId: deployment.targetLinkId, targetLinkRevision: 1,
      sourceIntent: { kind: 'repository' as const, projectSourceId: 'source-app', sourceRevision: 1, sha: 'a'.repeat(40),
        compose: { path: 'compose.yaml', profiles: [], services: ['app'] } },
      manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
      services: ['app'], profiles: [], members: [{ machineId: 'machine-a', installationId: 'installation-a' }],
      bindings: [], images: [],
    },
    stageLogs: [{ machineId: 'machine-a', installationId: 'installation-a', relativePath: '.happier/deploy.log' as const }],
  } };
  const history = projectDeploymentReceiptHistoryPageV1({ items: [deployment], nextCursor: null }, [{
    artifactId: deployment.contentArtifactId, header: createDeploymentReceiptArtifactHeaderV1('First deployment', content),
    revision: { headerVersion: deployment.contentHeaderVersion, bodyVersion: deployment.contentBodyVersion }, body: JSON.stringify(content),
  }]);
  expect(history.items).toHaveLength(1);
  const controller = createDeploymentReadControllerV1({ scope: { serverId, accountId: 'alice' }, transport: {
    listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
    readEnvironment: async () => ({ ok: true, value: environment }),
    listHistory: async () => ({ ok: true, value: history }),
    readReceipt: async () => ({ ok: true, value: { deployment, content } }),
  } });
  const openEnvironment = vi.fn();
  const onPhase = vi.fn();
  const readLogs: NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']> = async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'wizard-deploy-log', text: 'Uploaded index.html', truncated: false, nextCursor: null,
    } },
  });
  const card = <DeploymentFirstDeployCardView serverId={serverId} environmentId={deployment.environmentId}
    accountId="alice" phone={false} platformTitle={null} controller={controller} readLogs={readLogs}
    demand={{ mounted: true, visible: true, focused: true }}
    subject={{ appName: 'Store', builder: null, what: null, environmentTitle: 'Production' }}
    onOpenEnvironment={openEnvironment} onPhase={onPhase}
    {...(framed ? { framedInModal: true, footerLogOutlet } : {})} />;
  const screen = await renderScreen(framed ? (
    <ModalCardFrame footer={<HappierNodeOutletView outlet={footerLogOutlet}
      render={lead => <ModalCardFooterActions lead={lead} />} />}>
      {card}
    </ModalCardFrame>
  ) : card);
  const log = 'project-deployments.environment.serving.log';
  try {
    await vi.waitFor(() => expect(onPhase).toHaveBeenLastCalledWith('live', null));
    await vi.waitFor(() => expect(screen.findByTestId(log)).not.toBeNull());
    if (framed) {
      expect(screen.findByTestId('modal-card-footer')?.findAllByProps({ testID: log }).length).toBeGreaterThan(0);
      expect(screen.findByTestId('project-deployments.environment.serving.card')?.findAllByProps({ testID: log })).toEqual([]);
    }
    await screen.pressByTestIdAsync(log);
    expect(openEnvironment).not.toHaveBeenCalled();
    await vi.waitFor(() => expect((screen.findByType(NativeLogLines)?.props as React.ComponentProps<typeof NativeLogLines> | undefined)
      ?.lines.map(line => line.plainText)).toContain('Uploaded index.html'));
  } finally {
    await screen.unmount();
    controller.retire();
    await homes.reset();
  }
});

it('keeps the receipt’s pending log read visible when pushed presence is online after a request failure', async () => {
  const serverId = await homes.addHome({ name: 'Live logs', serverUrl: 'https://deploy-live-logs.test',
    accountId: 'alice', serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const scope = account.accountLifetime.scope;
  const machine = createMachineFixture({ id: 'runtime-machine', installationId: 'runtime-installation',
    active: true, activeAt: Date.now(), storageMode: 'plain' });
  const receipt = createDeploymentReceiptDetailV1();
  receipt.content.machines = [machine.id];
  receipt.content.steps = [];
  const reference = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId, machineId: machine.id, installationId: 'runtime-installation' };
  const facts = projectDeploymentReceiptFactsV1(receipt);
  const response = createDeferred<void>();
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']>>(async input => {
    await response.promise;
    return { ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'page-1', text: 'live output', truncated: false, nextCursor: null,
    } } };
  });
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    await publishMachineInventoryForTest(scope, [machine]);
    recordMachineRequestFailed({ ...scope, machineId: machine.id });
    screen = await renderScreen(<DeploymentStepLogs testID="live-logs" title="Deploy"
      machineName="Runtime Machine" machineNames={{ [machine.id]: 'Runtime Machine' }} machineId={machine.id}
      facts={{ ...facts, placement: 'machine', logs: [{ scope: 'operation', reference, excerpt: null }] }} steps={[]}
      running={true} followLog={false} serverId={serverId} readLogs={readLogs} fileStem="deploy" />);
    expect(screen.findByTestId('live-logs.log.reading')).not.toBeNull();
    expect(screen.findByTestId('live-logs.log.offline')).toBeNull();
    expect(readLogs).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => response.resolve());
    await screen?.unmount();
    account.dispose();
    await homes.reset();
  }
});

it.each([false, true])('holds the newest lines on the Environment card (failed activation: %s)', async failed => {
  const { DeploymentLogBand } = await import('./DeploymentStepLogs');
  const serverId = await homes.addHome({ name: 'Band logs', serverUrl: 'https://deploy-band-logs.test',
    accountId: 'alice', serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const machine = createMachineFixture({ id: 'band-machine', installationId: 'band-installation',
    active: true, activeAt: Date.now(), storageMode: 'plain' });
  const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
  receipt.content.machines = [machine.id];
  receipt.content.steps = [];
  const reference = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId, machineId: machine.id, installationId: 'band-installation' };
  if (failed) {
    receipt.content.machineResults = [{ machineId: machine.id, installationId: 'band-installation', activation: 'failed',
      health: 'unknown', steps: [{ id: 'activate', label: 'Deploy services', state: 'failed' },
        { id: 'cleanup', label: 'Remove candidate', state: 'succeeded' }] }];
    const sourceIntent = receipt.content.sourceIntent?.kind === 'repository'
      ? { ...receipt.content.sourceIntent, compose: receipt.content.sourceIntent.compose ?? { path: 'compose.yaml', profiles: [], services: ['app'] } }
      : { kind: 'repository' as const, projectSourceId: 'source-app', sourceRevision: 1, sha: 'a'.repeat(40), compose: { path: 'compose.yaml', profiles: [], services: ['app'] } };
    receipt.content.ownServer = {
      approvedInputBasis: {
        v: 1, environmentId: receipt.deployment.environmentId, environmentRevision: 1,
        targetLinkId: receipt.deployment.targetLinkId, targetLinkRevision: 1, sourceIntent,
        manifestFingerprint: 'manifest', configInputDigests: [], physicalProjectName: 'project', toolVersion: '2.40.1',
        services: ['app'], profiles: [], members: [{ machineId: machine.id, installationId: 'band-installation' }],
        bindings: [], images: [],
      },
      stageLogs: [{ machineId: machine.id, installationId: 'band-installation',
        relativePath: '.happier/deploy.log', steps: [{ ref: 'activate', range: { start: 0, end: 20 } },
          { ref: 'cleanup', range: { start: 20, end: null } }] }],
    };
  }
  const facts = projectDeploymentReceiptFactsV1(receipt);
  // Blank lines stay in the log but never spend one of the band's numbered rows (DR4 D6), nor do a runtime's stack
  // frames and version footer after the error they belong to (R6 D13).
  const text = ['line one', 'line two', 'line three', '', 'line five', '  ', 'file:///workspace/project/[eval1]:9', '        ^',
    '    at ModuleJob.run (node:internal/modules/esm/module_job:561:25)',
    '    at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5)', 'Node.js v24.21.0'].join('\n');
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentLogBand>['readLogs']>>(async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'page-1', text, truncated: false, nextCursor: null,
    } } }));
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    screen = await renderScreen(<DeploymentLogBand testID="band" serverId={serverId}
      running={false}
      facts={failed ? facts : { ...facts, placement: 'machine', logs: [{ scope: 'operation', reference, excerpt: null }] }}
      readLogs={readLogs} lines={3} active />);
    await vi.waitFor(() => expect(screen!.findByTestId('band.log.lines')).not.toBeNull());
    // The band's gutter numbers say which lines it holds: the newest three written lines, nothing older, blank or internal.
    const numbers = new Set(screen.findByTestId('band.log.lines')!.findAll(node => typeof node.props?.children === 'string')
      .map(node => node.props.children as string));
    expect([...numbers].sort()).toEqual(['2', '3', '5']);
    expect(readLogs.mock.calls[0]?.[0].ref).toBe(failed ? 'activate' : undefined);
    expect(readLogs).toHaveBeenCalledTimes(1);
  } finally {
    await screen?.unmount();
    account.dispose();
    await homes.reset();
  }
});

// DESIGN-ACCEPT-OWNED-1202 §1 (a): a running deploy's step log may not be readable yet; the card's band says the deploy
// is at work, not a rose "Couldn't read logs" for the whole run. Once the deploy settles, a failed read is said.
it('keeps a running band at work while its log cannot be read yet, and says the failure once the deploy settles', async () => {
  const { DeploymentLogBand } = await import('./DeploymentStepLogs');
  const serverId = await homes.addHome({ name: 'Band unread', serverUrl: 'https://deploy-band-unread.test',
    accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const machine = createMachineFixture({ id: 'band-machine', installationId: 'band-installation',
    active: true, activeAt: Date.now(), storageMode: 'plain' });
  const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
  receipt.content.machines = [machine.id];
  receipt.content.steps = [];
  const reference = { kind: 'build' as const, ref: 'pull', environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId, machineId: machine.id, installationId: 'band-installation' };
  const facts = projectDeploymentReceiptFactsV1(receipt);
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentLogBand>['readLogs']>>(async input => ({
    ...input, ok: false, error: 'deployment_log_unavailable' }) as never);
  const renderBand = (running: boolean) => <DeploymentLogBand testID="band" serverId={serverId} running={running}
    facts={{ ...facts, placement: 'machine', steps: [{ id: 'pull', label: 'Acquire images', state: running ? 'running' : 'failed',
      logs: [], stageLogs: [{ ref: 'pull', range: { start: 0, end: null }, reference }] }] }}
    readLogs={readLogs} lines={6} active />;
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    screen = await renderScreen(renderBand(true));
    await vi.waitFor(() => expect(readLogs).toHaveBeenCalled());
    await vi.waitFor(() => expect(screen!.findByTestId('band.log.working')).not.toBeNull());
    expect(screen.findByTestId('band.log.error')).toBeNull();
    await screen.update(renderBand(false));
    await vi.waitFor(() => expect(screen!.findByTestId('band.log.error')).not.toBeNull());
    expect(screen.findByTestId('band.log.working')).toBeNull();
  } finally {
    await screen?.unmount();
    account.dispose();
    await homes.reset();
  }
});

it('says one working line in a running band until its step writes, never an empty-log message (R9 D4)', async () => {
  const { DeploymentLogBand } = await import('./DeploymentStepLogs');
  const serverId = await homes.addHome({ name: 'Band blank', serverUrl: 'https://deploy-band-blank.test',
    accountId: 'alice', serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const machine = createMachineFixture({ id: 'band-machine', installationId: 'band-installation',
    active: true, activeAt: Date.now(), storageMode: 'plain' });
  const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
  receipt.content.machines = [machine.id];
  receipt.content.steps = [];
  const reference = { kind: 'build' as const, ref: 'build', environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId, machineId: machine.id, installationId: 'band-installation' };
  const facts = projectDeploymentReceiptFactsV1(receipt);
  let logText = '';
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentLogBand>['readLogs']>>(async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: `page-${logText.length}`, text: logText, truncated: false, nextCursor: null,
    } } }));
  const renderBand = () => <DeploymentLogBand testID="band" serverId={serverId} running
    facts={{ ...facts, placement: 'platform', steps: [{ id: 'build', label: 'Build', state: 'running',
      logs: [], stageLogs: [{ ref: 'build', range: { start: 0, end: null }, reference }] }] }}
    readLogs={readLogs} lines={6} active />;
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    screen = await renderScreen(renderBand());
    await vi.waitFor(() => expect(readLogs).toHaveBeenCalled());
    await vi.waitFor(() => expect(screen!.findByTestId('band.log.working')).not.toBeNull());
    expect(screen.findByTestId('band.log.empty')).toBeNull();
    expect(screen.getTextContent()).not.toContain('projects.deployments.stepLogEmpty');
  } finally {
    await screen?.unmount();
    account.dispose();
    await homes.reset();
  }
});

it.each(['already settled', 'following'] as const)('leads a failed Build band with the error that stopped it (%s)', async initial => {
  const { DeploymentLogBand } = await import('./DeploymentStepLogs');
  const serverId = await homes.addHome({ name: 'Band failure', serverUrl: 'https://deploy-band-failure.test',
    accountId: 'alice', serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
  const account = await captureLazyActionAccountContext(serverId);
  const machine = createMachineFixture({ id: 'band-machine', installationId: 'band-installation',
    active: true, activeAt: Date.now(), storageMode: 'plain' });
  const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
  receipt.content.machines = [machine.id];
  receipt.content.steps = [];
  const reference = { kind: 'build' as const, ref: 'build', environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId, machineId: machine.id, installationId: 'band-installation' };
  const facts = projectDeploymentReceiptFactsV1(receipt);
  // A Wrangler upload that found no entry point, then the controller's wrapper threw (the R7 field-guide log's shape).
  const text = ['Uploading field-guide-r7', '✘ [ERROR] Missing entry-point to Worker script or to assets directory', '',
    '  If there is code to deploy, you can either:', '  ```', '  {', '    "main": "src/index.ts"', '  }', '  ```', '',
    '🪵  Logs were written to "/tmp/.config/.wrangler/logs/wrangler-2026-12-02_07-38-44_666.log"',
    'file:///workspace/controller/prepare.mjs:9',
    "  if (result.error || result.status !== 0) throw new Error('Cloudflare preparation command failed');",
    '                                                  ^', '', 'Error: Cloudflare preparation command failed',
    '    at file:///workspace/controller/prepare.mjs:9:51', 'Node.js v22.12.0'].join('\n');
  let logText = initial === 'following' ? 'Compiling Worker\n' : text;
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentLogBand>['readLogs']>>(async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'page-1', text: logText, truncated: false, nextCursor: null,
    } } }));
  const renderBand = (running: boolean) => <DeploymentLogBand testID="band" serverId={serverId} running={running}
    facts={{ ...facts, placement: 'platform', steps: [{ id: 'build', label: 'Build', state: running ? 'running' : 'failed',
      logs: [], stageLogs: [{ ref: 'build', range: { start: 0, end: null }, reference }] }] }}
    readLogs={readLogs} lines={6} active />;
  let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
  try {
    await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
    screen = await renderScreen(renderBand(initial === 'following'));
    const clampedLines = () => (screen!.findByTestId('band.log.lines')?.findAll(node => node.props?.numberOfLines === 1) ?? []).length;
    if (initial === 'following') {
      await vi.waitFor(() => expect(screen!.getTextContent()).toContain('Compiling Worker'));
      // While the run goes on each line keeps one row, so the card never grows as long lines arrive (R9 D4).
      expect(clampedLines()).toBeGreaterThan(0);
      logText = text;
      await screen.update(renderBand(false));
    }
    await vi.waitFor(() => expect(screen!.getTextContent()).toContain('Missing entry-point to Worker script'));
    await screen.update(renderBand(false));
    expect(readLogs.mock.calls.map(([input]) => input.ref)).toEqual(initial === 'following' ? ['build', 'build'] : ['build']);
    const numbers = new Set(screen.findByTestId('band.log.lines')!.findAll(node => typeof node.props?.children === 'string' && /^\d+$/.test(node.props.children))
      .map(node => node.props.children as string));
    // Line 2 is Wrangler's cause and line 16 the wrapper's error: those two, and nothing else.
    expect([...numbers].sort()).toEqual(['16', '2']);
    // Error lines in the band are tinted with danger ink (Fix 5).
    const nativeLines = (screen.findByType(NativeLogLines).props as React.ComponentProps<typeof NativeLogLines>).lines;
    const errorLine = nativeLines.find(line => line.plainText.includes('Missing entry-point to Worker script'));
    const normalLine = nativeLines.find(line => line.plainText.includes('Uploading field-guide-r7'));
    expect(errorLine?.tokens.some(token => token.style.foreground === '#ff0000')).toBe(true);
    expect(normalLine?.tokens.some(token => token.style.foreground !== undefined)).toBe(false);
    // Once it has ended, the cause wraps so it can be read whole.
    expect(clampedLines()).toBe(0);
  } finally {
    await screen?.unmount();
    account.dispose();
    await homes.reset();
  }
});

// Vercel records no steps: its build log grows until the build ends, so the lines read at the start never hold the error.
it.each(['band', 'receipt'] as const)('reads the last lines of a log without steps once the deploy has ended (%s)', async surface => {
  const { DeploymentLogBand } = await import('./DeploymentStepLogs');
  const serverId = await homes.addHome({ name: 'Platform failure', serverUrl: 'https://deploy-platform-failure.test',
    accountId: 'alice', serverIdentityId: `srv_${'f'.repeat(32)}`, currentAccount: true });
  const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
  receipt.content.steps = [];
  const reference = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId };
  const facts = { ...projectDeploymentReceiptFactsV1(receipt), placement: 'platform' as const, steps: [],
    logs: [{ scope: 'operation' as const, reference, excerpt: null }] };
  let text = 'Running build';
  const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentLogBand>['readLogs']>>(async input => ({
    ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
      sourceRevision: 'page-1', text, truncated: false, nextCursor: null,
    } } }));
  const render = (running: boolean) => surface === 'band'
    ? <DeploymentLogBand testID="log" serverId={serverId} running={running} facts={facts} readLogs={readLogs} lines={6} active />
    : <DeploymentStepLogs testID="log" title="Deploy" machineName="—" machineNames={{}} machineId={undefined} steps={[]}
        facts={facts} running={running} serverId={serverId} readLogs={readLogs} fileStem="deploy" />;
  const screen = await renderScreen(render(true));
  const written = () => (screen.findByType(NativeLogLines).props as React.ComponentProps<typeof NativeLogLines>)
    .lines.map(line => line.plainText);
  try {
    await vi.waitFor(() => expect(written()).toEqual(['Running build']));
    text = 'Running build\nError: Command "npm run build" exited with 1';
    await screen.update(render(false));
    await vi.waitFor(() => expect(written().at(-1)).toContain('exited with 1'));
    await screen.update(render(false));
    expect(readLogs).toHaveBeenCalledTimes(2);
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});

it('explains why a platform build log is refused after the shared key is withdrawn', async () => {
  const serverId = await homes.addHome({ name: 'Withdrew deployment key', serverUrl: 'https://deploy-key-withdrawn.test',
    accountId: 'alice', serverIdentityId: `srv_${'e'.repeat(32)}`, currentAccount: true });
  const receipt = createDeploymentReceiptDetailV1();
  const reference = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId };
  const facts = { ...projectDeploymentReceiptFactsV1(receipt), placement: 'platform' as const, steps: [],
    logs: [{ scope: 'operation' as const, reference, excerpt: null }] };
  const readLogs: NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']> = async () => ({
    ok: false, error: 'broker_credential_withdrawn', errorCode: 'broker_credential_withdrawn',
  });
  const screen = await renderScreen(<DeploymentStepLogs testID="withdrawn-log" title="Deploy" machineName="—" machineNames={{}}
    machineId={undefined} steps={[]} facts={facts} running={false} serverId={serverId} readLogs={readLogs} fileStem="deploy" />);
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain('deploymentRecovery.remedy.broker_credential_withdrawn'));
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});

it.each([
  { code: 'target_unavailable', why: 'the computer is away or no longer shared', sentence: 'build_log_computer_away' },
  { code: 'source_access_denied', why: 'the person may not deploy here', sentence: 'deployment_access_denied' },
])('says why a platform build log is refused when $why', async ({ code, sentence }) => {
  const serverId = await homes.addHome({ name: 'Refused log', serverUrl: `https://deploy-log-${code.replaceAll('_', '-')}.test`,
    accountId: 'alice', serverIdentityId: `srv_${'9'.repeat(32)}`, currentAccount: true });
  const receipt = createDeploymentReceiptDetailV1();
  const reference = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
    targetLinkId: receipt.deployment.targetLinkId };
  const facts = { ...projectDeploymentReceiptFactsV1(receipt), placement: 'platform' as const, steps: [],
    logs: [{ scope: 'operation' as const, reference, excerpt: null }] };
  const readLogs: NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']> = async () => { throw new HappyError(code, false, { code }); };
  const screen = await renderScreen(<DeploymentStepLogs testID="refused-log" title="Deploy" machineName="—" machineNames={{}}
    machineId={undefined} steps={[]} facts={facts} running={false} serverId={serverId} readLogs={readLogs} fileStem="deploy" />);
  try {
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(`deploymentRecovery.remedy.${sentence}`));
  } finally {
    await screen.unmount();
    await homes.reset();
  }
});

describe('Deployment step logs on a platform receipt (TYPES-ODEPLOY TS18047)', () => {
  it.each([false, true])('keeps the mounted receipt readable when its Machine-less platform log arrives and disappears (single log: %s)', async single => {
    const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
    receipt.content.ownServer = undefined;
    receipt.content.platform = {
      targetLinkRevision: 1,
      credentialPrincipal: {
        kind: 'account',
        accountId: 'actor',
        purpose: {
          consumer: { pluginId: 'acme.alpha', localId: 'inspect' },
          purpose: 'deploy',
        },
        target: {
          kind: 'account',
          account: {
            service: { pluginId: 'acme.alpha', localId: 'account' },
            accountId: 'provider',
          },
        },
      },
      providerIdentity: {
        providerAccountId: 'provider',
        providerResourceId: 'project',
        providerEnvironment: 'production',
      },
      providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
      observation: {
        v: 1,
        state: 'succeeded',
        observedAtMs: 1,
        providerDeploymentId: 'dpl_exact',
      },
    };
    receipt.deployment.acceptedExecution = undefined;
    receipt.content.steps = single ? [] : [
      { id: 'build', label: 'Build', state: 'succeeded' },
    ] as typeof receipt.content.steps;
    const facts = projectDeploymentReceiptFactsV1(receipt);
    expect(facts.logs[0]?.reference.machineId).toBeUndefined();
    const { providerDeploymentId: _providerDeploymentId, ...observationWithoutId } = receipt.content.platform.observation;
    const noLogContent: typeof receipt.content = {
      ...receipt.content,
      platform: { ...receipt.content.platform, observation: observationWithoutId },
    } as typeof receipt.content;
    const noLogFacts = projectDeploymentReceiptFactsV1({ ...receipt, content: noLogContent });
    expect(noLogFacts.logs).toEqual([]);
    let finishRead!: () => void;
    const pendingRead = new Promise<void>(resolve => { finishRead = resolve; });
    const readLogs: NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']> = async input => {
      await pendingRead;
      return {
        ok: true, kind: 'build', environmentId: input.environmentId, deploymentId: input.deploymentId,
        targetLinkId: input.targetLinkId, machineId: input.machineId, installationId: input.installationId,
        logs: { kind: 'page', page: { sourceRevision: 'source-a', text: 'build output', truncated: false,
          nextCursor: { sourceRevision: 'source-a', token: '12' } } },
      };
    };
    const renderLogs = (currentFacts: typeof facts) => (
      <DeploymentStepLogs
        testID="logs"
        title="Deploy"
        machineName="—"
        machineNames={{}}
        machineId={undefined}
        steps={receipt.content.steps}
        facts={currentFacts}
        running={single}
        followLog={false}
        serverId="home-a"
        readLogs={readLogs}
        fileStem="deploy"
      />
    );
    const screen = await renderScreen(renderLogs(noLogFacts));
    if (!single) expect(screen.getTextContent()).toContain('Build');
    expect(screen.findByTestId('logs.toolbar')).toBeNull();
    await screen.update(renderLogs(facts));
    // The recorded step keeps its row; the platform's Machine-less operation log no longer crashes the dedupe.
    try {
      if (!single) expect(screen.getTextContent()).toContain('Build');
      expect(screen.findByTestId('logs.toolbar')).not.toBeNull();
      expect(screen.findByTestId('logs.log.offline')).toBeNull();
      expect(screen.findByTestId('logs.follow')).toBeNull();
      if (single) {
        expect(screen.findByTestId('logs.log.reading')).not.toBeNull();
        expect(screen.getTextContent()).not.toContain('projects.deployments.logWhole');
      }
    } finally {
      finishRead();
    }
    await screen.update(renderLogs(noLogFacts));
    if (!single) expect(screen.getTextContent()).toContain('Build');
    expect(screen.findByTestId('logs.toolbar')).toBeNull();
  });

  it('offers the whole platform deploy log as a link under the steps, never as an unfinished step (R9 D6)', async () => {
    const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
    receipt.content.ownServer = undefined;
    receipt.content.platform = { targetLinkRevision: 1,
      credentialPrincipal: { kind: 'account', accountId: 'actor',
        purpose: { consumer: { pluginId: 'acme.alpha', localId: 'inspect' }, purpose: 'deploy' },
        target: { kind: 'account', account: { service: { pluginId: 'acme.alpha', localId: 'account' }, accountId: 'provider' } } },
      providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
      providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
      observation: { v: 1, state: 'succeeded', observedAtMs: 1, providerDeploymentId: 'dpl_exact' } };
    receipt.deployment.acceptedExecution = undefined;
    receipt.content.steps = [{ id: 'clone', label: 'Clone', state: 'succeeded' },
      { id: 'build', label: 'Build', state: 'succeeded' }] as typeof receipt.content.steps;
    const facts = projectDeploymentReceiptFactsV1(receipt);
    const readLogs: NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']> = async input => ({
      ok: true, kind: 'build', environmentId: input.environmentId, deploymentId: input.deploymentId,
      targetLinkId: input.targetLinkId, machineId: input.machineId, installationId: input.installationId,
      logs: { kind: 'page', page: { sourceRevision: 'source-a', text: 'provider build output', truncated: false, nextCursor: null } },
    });
    const screen = await renderScreen(<DeploymentStepLogs testID="logs" title="Steps" machineName="—" machineNames={{}}
      machineId={undefined} steps={receipt.content.steps} facts={facts} running={false} followLog={false}
      serverId="home-a" readLogs={readLogs} fileStem="deploy" />);
    try {
      const rowIds = screen.findAll(node => typeof node.props.testID === 'string'
        && node.props.testID.startsWith('project-deployments.receipt.step-row-')).map(node => node.props.testID as string);
      expect(rowIds.some(id => id.includes('build-log'))).toBe(false);
      expect(rowIds.some(id => id.endsWith('-row-build'))).toBe(true);
      const links = screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('logs.link.')
        && typeof node.props.onPress === 'function');
      expect(links.length).toBeGreaterThan(0);
      // The link opens that log under it, in the same log body a step opens.
      const body = () => screen.findAll(node => typeof node.props.testID === 'string' && node.props.testID.startsWith('logs.log.'));
      expect(body()).toEqual([]);
      await screen.pressByTestIdAsync(links[0]!.props.testID as string);
      await vi.waitFor(() => expect(body().length).toBeGreaterThan(0));
    } finally { await screen.unmount(); }
  });

  it('does not re-index step logs on receipt ticks when the log reference values and bytes are unchanged', async () => {
    const logIndexModule = await import('@/components/machines/services/machineServiceLogIndex');
    const buildSpy = vi.spyOn(logIndexModule, 'buildMachineServiceLogIndex');
    const serverId = await homes.addHome({ name: 'Tick logs', serverUrl: 'https://deploy-tick-logs.test',
      accountId: 'alice', serverIdentityId: `srv_${'d'.repeat(32)}`, currentAccount: true });
    const receipt = createDeploymentReceiptDetailV1();
    receipt.content.steps = [];
    const baseRef = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
      targetLinkId: receipt.deployment.targetLinkId };
    const baseFacts = projectDeploymentReceiptFactsV1(receipt);
    const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentStepLogs>['readLogs']>>(async input => ({
      ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
        sourceRevision: 'page-1', text: 'line 1\nline 2\n', truncated: false, nextCursor: null,
      } },
    }));
    const makeElement = (tick: number) => (
      <DeploymentStepLogs
        testID="tick-logs"
        title="Deploy"
        machineName="—"
        machineNames={{}}
        machineId={undefined}
        steps={[]}
        facts={{ ...baseFacts, placement: 'platform', logs: [{ scope: 'operation', reference: { ...baseRef }, excerpt: { text: `tick-${tick}`, truncated: false } }] }}
        running={true}
        followLog={true}
        serverId={serverId}
        readLogs={readLogs}
        fileStem="deploy"
      />
    );
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      screen = await renderScreen(makeElement(0));
      await vi.waitFor(() => expect(screen!.findByTestId('tick-logs.log.lines')).not.toBeNull());
      const callsAfterLoad = buildSpy.mock.calls.length;
      await screen.update(makeElement(1));
      await screen.update(makeElement(2));
      await screen.update(makeElement(3));
      expect(buildSpy.mock.calls.length - callsAfterLoad).toBe(0);
    } finally {
      buildSpy.mockRestore();
      await screen?.unmount();
      await homes.reset();
    }
  });

  it('uses the opened History receipt for the live log band and reads the receipt only when History has no opened facts', async () => {
    const { DeploymentReceiptLogBand } = await import('./DeploymentStepLogs');
    const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
    const serverId = await homes.addHome({ name: 'Band settled', serverUrl: 'https://deploy-band-settled.test',
      accountId: 'alice', serverIdentityId: `srv_${'c'.repeat(32)}`, currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const machine = createMachineFixture({ id: 'band-machine', installationId: 'band-installation',
      active: true, activeAt: Date.now(), storageMode: 'plain' });
    const receipt: DeploymentReceiptDetailV1 = createDeploymentReceiptDetailV1();
    receipt.content.machines = [machine.id];
    receipt.content.steps = [];
    const reference = { kind: 'build' as const, environmentId: receipt.deployment.environmentId, deploymentId: receipt.deployment.id,
      targetLinkId: receipt.deployment.targetLinkId, machineId: machine.id, installationId: 'band-installation' };
    const facts = { ...projectDeploymentReceiptFactsV1(receipt), placement: 'machine' as const,
      logs: [{ scope: 'operation' as const, reference, excerpt: null }] };
    const readReceipt = vi.fn(async () => ({ ok: true as const, value: receipt }));
    const controller = createDeploymentReadControllerV1({
      scope: { serverId, accountId: 'alice', projectSourceId: 'source-app' },
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: false, failure: { code: 'not_found', retryable: false } }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        readReceipt,
      },
    });
    const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentReceiptLogBand>['readLogs']>>(async input => ({
      ...input, ok: true, kind: 'build', logs: { kind: 'page', page: {
        sourceRevision: 'page-1', text: 'deployment log line\n', truncated: false, nextCursor: null,
      } },
    }));
    const demand = { mounted: true, visible: true, focused: true };
    const renderBand = (running: boolean, openedFacts: typeof facts | null) => (
      <DeploymentReceiptLogBand
        testID="receipt-band"
        serverId={serverId}
        controller={controller}
        environmentId={receipt.deployment.environmentId}
        deploymentId={receipt.deployment.id}
        demand={demand}
        running={running}
        facts={openedFacts}
        readLogs={readLogs}
        lines={3}
      />
    );
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
      screen = await renderScreen(renderBand(true, facts));
      expect(readReceipt).toHaveBeenCalledTimes(0);
      await vi.waitFor(() => expect(screen!.findByTestId('receipt-band.log.lines')).not.toBeNull());
      expect(readLogs).toHaveBeenCalledTimes(1);

      await screen.update(renderBand(false, facts));
      expect(readReceipt).toHaveBeenCalledTimes(0);
      // The ended log is read once more for its last lines.
      await vi.waitFor(() => expect(readLogs).toHaveBeenCalledTimes(2));

      await screen.update(renderBand(true, null));
      await vi.waitFor(() => expect(readReceipt).toHaveBeenCalledTimes(1));
    } finally {
      await screen?.unmount();
      controller.retire();
      account.dispose();
      await homes.reset();
    }
  });

  it('re-issues deployments.logs.read instead of sticking on Reading when a step is collapsed and re-expanded while the first read is in flight', async () => {
    const { DeploymentReceiptLogBand } = await import('./DeploymentStepLogs');
    const serverId = await homes.addHome({
      name: 'Step Log Re-expand Home',
      serverUrl: 'https://step-log-reexpand.test',
      serverIdentityId: 'srv_step_log_reexpand',
      accountId: 'alice',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const machine = {
      id: 'machine-reexpand',
      seq: 1,
      createdAt: 1,
      updatedAt: 1,
      active: true,
      activeAt: 1,
      metadata: { host: 'reexpand-box', platform: 'linux', happyCliVersion: '0.3.0', happyHomeDir: '/tmp', homeDir: '/tmp' },
      metadataVersion: 1,
      daemonState: null,
      daemonStateVersion: 0,
    };
    const receipt = createDeploymentReceiptDetailV1();
    const reference = {
      kind: 'build' as const,
      environmentId: receipt.deployment.environmentId,
      deploymentId: receipt.deployment.id,
      targetLinkId: receipt.deployment.targetLinkId,
      machineId: machine.id,
      installationId: 'reexpand-installation',
    };
    const facts = {
      ...projectDeploymentReceiptFactsV1(receipt),
      placement: 'machine' as const,
      logs: [{ scope: 'operation' as const, reference, excerpt: null }],
    };

    type ReadLogsFn = NonNullable<React.ComponentProps<typeof DeploymentReceiptLogBand>['readLogs']>;
    type ReadLogsResult = Awaited<ReturnType<ReadLogsFn>>;
    let resolveFirst!: (value: ReadLogsResult) => void;
    let callCount = 0;
    const readLogs = vi.fn<ReadLogsFn>(async (input) => {
      callCount += 1;
      if (callCount === 1) {
        return await new Promise<ReadLogsResult>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return {
        ...input,
        ok: true,
        kind: 'build',
        logs: {
          kind: 'page',
          page: {
            sourceRevision: 'page-2',
            text: 'Missing entry-point to Worker script.\n',
            truncated: false,
            nextCursor: null,
          },
        },
      };
    });
    const controller = createDeploymentReadControllerV1({
      scope: { serverId, accountId: 'alice', projectSourceId: 'source-app' },
      transport: {
        listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
        readEnvironment: async () => ({ ok: false, failure: { code: 'not_found', retryable: false } }),
        listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
        readReceipt: async () => ({ ok: true, value: receipt }),
      },
    });
    const renderBand = (demand: { mounted: boolean; visible: boolean; focused: boolean }, openedFacts: typeof facts | null) => (
      <DeploymentReceiptLogBand
        testID="receipt-reexpand"
        serverId={serverId}
        controller={controller}
        environmentId={receipt.deployment.environmentId}
        deploymentId={receipt.deployment.id}
        demand={demand}
        running={false}
        facts={openedFacts}
        readLogs={readLogs}
        lines={3}
      />
    );
    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);
      screen = await renderScreen(renderBand({ mounted: true, visible: true, focused: true }, facts));
      await vi.waitFor(() => expect(readLogs).toHaveBeenCalledTimes(1));

      // Collapse/hide while the first read is still in flight, then re-open.
      await screen.update(renderBand({ mounted: true, visible: false, focused: false }, facts));
      await screen.update(renderBand({ mounted: true, visible: true, focused: true }, facts));

      // Resolving the stale first read must not populate stale data; a fresh second read must settle with the build error line.
      resolveFirst({
        ...reference,
        ok: true,
        kind: 'build',
        logs: {
          kind: 'page',
          page: {
            sourceRevision: 'page-1-stale',
            text: 'stale first line\n',
            truncated: false,
            nextCursor: null,
          },
        },
      });
      await vi.waitFor(() => expect(readLogs).toHaveBeenCalledTimes(2));
      await vi.waitFor(() => {
        const linesNode = screen!.findByTestId('receipt-reexpand.log.lines');
        expect(linesNode).not.toBeNull();
      });
      expect(screen.getTextContent()).toContain('Missing entry-point to Worker script.');
      expect(screen.getTextContent()).not.toContain('stale first line');
    } finally {
      await screen?.unmount();
      controller.retire();
      account.dispose();
      await homes.reset();
    }
  });

  it('survives log projection transitions between available and unavailable without violating Rules of Hooks', async () => {
    const { DeploymentLogBand } = await import('./DeploymentStepLogs');
    const serverId = await homes.addHome({
      name: 'Log Transition Home',
      serverUrl: 'https://log-transition.test',
      serverIdentityId: `srv_${'k'.repeat(32)}`,
      accountId: 'alice',
      currentAccount: true,
    });
    const account = await captureLazyActionAccountContext(serverId);
    const machine = createMachineFixture({
      id: 'transition-machine',
      installationId: 'transition-installation',
      active: true,
      activeAt: Date.now(),
      storageMode: 'plain',
    });
    const receipt = createDeploymentReceiptDetailV1();
    receipt.content.machines = [machine.id];
    receipt.content.steps = [];
    const baseFacts = projectDeploymentReceiptFactsV1(receipt);
    const makeFacts = (ref: string) => {
      const reference = {
        kind: 'build' as const,
        ref,
        environmentId: receipt.deployment.environmentId,
        deploymentId: receipt.deployment.id,
        targetLinkId: receipt.deployment.targetLinkId,
        machineId: machine.id,
        installationId: 'transition-installation',
      };
      return {
        ...baseFacts,
        placement: 'machine' as const,
        steps: [
          {
            id: ref,
            label: ref,
            state: 'failed' as const,
            logs: [],
            stageLogs: [{ ref, range: { start: 0, end: null }, reference }],
          },
        ],
      };
    };

    const readLogs = vi.fn<NonNullable<React.ComponentProps<typeof DeploymentLogBand>['readLogs']>>(async (input) => {
      if (input.ref === 'unavailable-step') {
        return {
          ...input,
          ok: true,
          kind: 'build',
          logs: { kind: 'unavailable', reason: 'denied' },
        };
      }
      return {
        ...input,
        ok: true,
        kind: 'build',
        logs: {
          kind: 'page',
          page: {
            sourceRevision: `rev-${input.ref ?? 'default'}`,
            text: `log output for ${input.ref ?? 'default'}\n`,
            truncated: false,
            nextCursor: null,
          },
        },
      };
    });

    const renderBand = (ref: string) => (
      <DeploymentLogBand
        testID="transition-band"
        serverId={serverId}
        running={false}
        facts={makeFacts(ref)}
        readLogs={readLogs}
        lines={3}
        active
      />
    );

    let screen: Awaited<ReturnType<typeof renderScreen>> | undefined;
    try {
      await publishMachineInventoryForTest(account.accountLifetime.scope, [machine]);

      // 1. Start available (projection.kind === 'index').
      screen = await renderScreen(renderBand('available-step'));
      await vi.waitFor(() => expect(screen!.findByTestId('transition-band.log.lines')).not.toBeNull());
      expect(screen.getTextContent()).toContain('log output for available-step');

      // 2. Transition available -> unavailable (projection.kind === 'unavailable').
      await screen.update(renderBand('unavailable-step'));
      await vi.waitFor(() => expect(screen!.findByTestId('transition-band.log.unavailable')).not.toBeNull());

      // 3. Transition unavailable -> available again (projection.kind === 'index').
      await screen.update(renderBand('recovered-step'));
      await vi.waitFor(() => expect(screen!.findByTestId('transition-band.log.lines')).not.toBeNull());
      expect(screen.getTextContent()).toContain('log output for recovered-step');
    } finally {
      await screen?.unmount();
      account.dispose();
      await homes.reset();
    }
  });
});
