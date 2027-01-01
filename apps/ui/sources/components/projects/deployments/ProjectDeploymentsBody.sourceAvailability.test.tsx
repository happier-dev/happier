import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NavigationTitleChromeProvider } from '@/components/ui/layout/navigationTitleChrome';
import { DestinationInstanceContext } from '@/components/appShell/workspace/destinationInstanceContext';
import { renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

vi.mock('react-native', async () => {
  const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
  return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

const routerMock = await vi.hoisted(async () => {
  const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
  return createExpoRouterMock();
});
vi.mock('expo-router', () => routerMock.module);
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);

const { push, replace, back } = routerMock.module.router;
const destinationNavigation = { push, replace, back };

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { ProjectDeploymentsView } = await import('./ProjectDeploymentsBody');
const { createDeploymentReadControllerV1 } = await import('@happier-dev/deployments');
const { createDeploymentReadTransport } = await import('./deploymentReadTransport');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { createDeploymentActions } = await import('./deploymentActions');

afterEach(async () => { standardCleanup(); await homes.reset(); routerMock.resetParams(); });
describe('Source availability at Environment creation', () => {
  it.each([
    { available: true, populated: false, definition: null },
    { available: true, populated: true, definition: null },
    { available: false, populated: false, definition: null },
    { available: false, populated: true, definition: null },
    { available: false, populated: false, definition: 'compose' },
  ])('offers creation only for a readable Source ($available, populated=$populated, definition=$definition)', async ({ available, populated, definition }) => {
    await homes.addHome({ name: 'Focused Home', serverUrl: 'https://source-availability-focused.test', accountId: 'alice', currentAccount: true });
    const serverId = await homes.addHome({ name: 'Deployment Home', serverUrl: 'https://source-availability.test', accountId: 'alice' });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    try {
      const { ProjectSourcesReadOutputV1Schema } = await import('@happier-dev/protocol/projects/sources/projectSourceV1');
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', available ? { body: ProjectSourcesReadOutputV1Schema.parse({ ok: true, canManage: true,
        source: { id: 'source-app', revision: 1, name: 'Deployment Home Source', owner: { kind: 'account', accountId: 'alice' }, audience: [], createdByAccountId: 'alice' } }) }
        : { status: 404, body: { ok: false, error: 'source_unavailable' } });
      const { createDeploymentEnvironmentDetailV1 } = await import('@happier-dev/deployments/testing/v1');
      const { createDeploymentEnvironmentHeaderV1 } = await import('@happier-dev/protocol/testing/deploymentHeaderFixturesV1');
      const { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } = await import('@happier-dev/deployment-protocol/v1');
      const detail = createDeploymentEnvironmentDetailV1();
      const environment = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
      if (populated) {
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
          header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Staging' }, body: JSON.stringify(detail.content) });
        homes.answer(serverId, `GET /v1/deployments/environments/${environment.id}`, { body: { ok: true, environment } });
      }
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true,
        items: populated ? [environment] : [], nextCursor: null } });
      const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
      const { FeaturesResponseSchema } = await import('@happier-dev/protocol/features/payload/featuresResponseSchema');
      primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: FeaturesResponseSchema.parse({ features: { deployments: { enabled: true } }, capabilities: {} }) } });
      storage.getState().applySettingsLocal({ featureToggles: { ...storage.getState().settings.featureToggles, deployments: true } });
      const project = <ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="alice" serverId={serverId}
        actions={createDeploymentActions(account.accountLifetime, 'source-app')} />;
      const setPageTitle = vi.fn();
      const publisher = { setPageTitle };
      const body = (newDefinition: string | null) => (
        <DestinationInstanceContext.Provider value={{
          tabId: 'project-tab', focused: true, visible: true, isFocused: () => true,
          pathname: '/deployments/source-app', navigation: destinationNavigation,
          ref: { kind: 'deployments', params: { serverId, projectSourceId: 'source-app',
            workspacePathname: '/deployments/source-app', ...(newDefinition ? { newDefinition } : {}) } },
        }}>
          <NavigationTitleChromeProvider showsTitle={false} publisher={publisher}>{project}</NavigationTitleChromeProvider>
        </DestinationInstanceContext.Provider>
      );
      const screen = await renderScreen(body(definition));
      if (available) {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId(populated
          // The Project page's one New environment (PAGE-ACCEPT-176 R11-D6).
          ? 'project-deployments.project.add' : 'project-deployments.empty.deployApp'), node => node !== null);
        expect(screen.findByTestId('project-deployments.sourceUnavailable')).toBeNull();
        if (!populated) expect(setPageTitle).toHaveBeenLastCalledWith('Deployment Home Source');
        // This Source has no repository: both agent ways open a pull request, so neither is offered (R16-D4), and the
        // Project page's agent row leads to the Source where its repository is added.
        expect(screen.findByTestId('project-deployments.prepare.open')).toBeNull();
        expect(screen.findByTestId('project-deployments.import.open')).toBeNull();
        if (populated) {
          await screen.pressByTestIdAsync('project-deployments.project.addRepository');
          const { projectSourceRoute } = await import('@/components/projects/sources/projectSourceNavigation');
          expect(routerMock.spies.push).toHaveBeenCalledWith(projectSourceRoute('source-app', serverId));
          // New environment is the one Deploy an app sheet with this Project chosen, never a page draft (ORCH-TOP R3 row 2).
          const { Modal } = await import('@/modal');
          vi.mocked(Modal.show).mockClear();
          await screen.pressByTestIdAsync('project-deployments.project.add');
          expect(vi.mocked(Modal.show).mock.calls.map(([config]) => {
            const shown = config as { chrome?: { testID?: string }; props?: { projectSourceId?: string | null } };
            return { dialog: shown.chrome?.testID, projectSourceId: shown.props?.projectSourceId };
          })).toEqual([{ dialog: 'newApp.dialog', projectSourceId: 'source-app' }]);
          expect(screen.findByTestId('project-deployments.draft')).toBeNull();
        }
        if (!populated) {
          await screen.update(body('compose'));
          expect(screen.findByTestId('project-deployments.draft.composeDocument')).not.toBeNull();
          await screen.update(body('image'));
          expect(screen.findByTestId('project-deployments.draft.imageName')).not.toBeNull();
          expect(screen.findByTestId('project-deployments.draft.composeDocument')).toBeNull();
          await screen.update(body(null));
          expect(screen.findByTestId('project-deployments.draft')).toBeNull();
        }
      } else {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.sourceUnavailable'), node => node !== null);
        expect(screen.findByTestId('project-deployments.empty.deployApp')).toBeNull();
        expect(screen.findByTestId('project-deployments.project.add')).toBeNull();
        expect(screen.findByTestId('project-deployments.rail.draft')).toBeNull();
        expect(screen.findByTestId('project-deployments.draft')).toBeNull();
        const { t } = await import('@/text');
        expect(screen.getTextContent()).toContain(t('projects.sources.unavailable'));
        expect(screen.getTextContent()).toContain(t('projects.open.sourceUnavailableHint'));
        expect(screen.findByTestId('project-deployments.prepare.open')).toBeNull();
        expect(screen.findByTestId('project-deployments.import.open')).toBeNull();
      }
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });
});

describe('an unreadable Source', () => {
  it('says the Source is unavailable and leads to another one, never offering Retry for a refusal', async () => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://source-refusal.test', accountId: 'dana', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    try {
      // Another person's Source: the Home refuses both reads.
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { status: 404, body: { ok: false, error: 'source_unavailable' } });
      homes.answer(serverId, 'GET /v1/deployments/environments', { status: 404, body: { ok: false, error: 'deployment_unavailable' } });
      const screen = await renderScreen(<ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
        controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="dana" serverId={serverId}
        actions={createDeploymentActions(account.accountLifetime, 'source-app')} />);
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.error'), node => node !== null);
      const { t } = await import('@/text');
      expect(screen.findByTestId('project-deployments.sourceUnavailable')).not.toBeNull();
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.loadErrorTitle'));
      expect(screen.getTextContent()).not.toContain(t('common.retry'));
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });
});

describe('a Source whose Team wants another sign-in', () => {
  const signIn = { ok: false, error: 'team_authentication_required', signInTeamId: 'team-acme' };
  it.each([
    // The Home lists no Environments of a Source it refuses.
    { place: 'Project', selected: false, refusal: signIn, card: 'project-deployments.source.teamSignIn' },
    { place: 'Environment', selected: true, refusal: signIn, card: 'project-deployments.environment.teamSignIn' },
    { place: 'Environment without a named Team', selected: true,
      refusal: { ok: false, error: 'team_authentication_required' }, card: null },
  ])('says so once on the page and leads to that Team\'s sign-in ($place)', async ({ selected, refusal, card }) => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://source-team-sign-in.test', accountId: 'dana', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    try {
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', { status: 403, body: refusal });
      homes.answer(serverId, 'GET /v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
      homes.answer(serverId, 'GET /v1/deployments/environments/environment-staging', { status: 403, body: refusal });
      const screen = await renderScreen(
        <DestinationInstanceContext.Provider value={{
          tabId: 'project-tab', focused: true, visible: true, isFocused: () => true,
          pathname: '/deployments/source-app', navigation: destinationNavigation,
          ref: { kind: 'deployments', params: { serverId, projectSourceId: 'source-app',
            workspacePathname: '/deployments/source-app', ...(selected ? { deploymentEnvironment: 'environment-staging' } : {}) } },
        }}>
          <ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
            controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="dana" serverId={serverId}
            actions={createDeploymentActions(account.accountLifetime, 'source-app')} />
        </DestinationInstanceContext.Provider>,
      );
      const { t } = await import('@/text');
      if (!card) {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId('project-deployments.environment.state'), node => node !== null);
        expect(screen.getTextContent()).toContain(t('projects.deployments.environmentErrorTitle'));
        expect(screen.findByTestId('project-deployments.environment.teamSignIn')).toBeNull();
      } else {
        await waitForTestEvent(screen.subscribe, () => screen.findByTestId(card), node => node !== null);
        const text = screen.getTextContent();
        expect(text.split(t('teams.entry.ssoRequiredTitle'))).toHaveLength(2);
        for (const other of ['projects.sources.unavailable', 'projects.deployments.environmentErrorTitle', 'projects.deployments.emptyTitle'] as const)
          expect(text).not.toContain(t(other));
        routerMock.spies.push.mockClear();
        await screen.pressByTestIdAsync(`${card}-action`);
        const target = new URL(String(routerMock.spies.push.mock.calls[0]?.[0]), 'https://app.test');
        expect(target.pathname).toBe('/teams/team-acme/sign-in');
        expect(target.searchParams.get('serverId')).toBe(serverId);
      }
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });
});

describe('a Home that is not answering', () => {
  it.each([false, true])('says the Home outage once even if a direct Environment is open (selected=%s, R2-D3)', async selected => {
    const serverId = await homes.addHome({ name: 'Project', serverUrl: 'https://source-away.test', accountId: 'erin', currentAccount: true });
    const account = await captureLazyActionAccountContext(serverId);
    const previous = storage.getState();
    const controller = createDeploymentReadControllerV1({ scope: { ...account.accountLifetime.scope, projectSourceId: 'source-app' },
      transport: createDeploymentReadTransport(account.accountLifetime) });
    try {
      const away = { select: () => { throw new TypeError('Failed to fetch'); } };
      homes.answer(serverId, 'GET /v1/projects/sources/source-app', away);
      homes.answer(serverId, 'GET /v1/deployments/environments', away);
      if (selected) homes.answer(serverId, 'GET /v1/deployments/environments/environment-staging', away);
      const screen = await renderScreen(
        <DestinationInstanceContext.Provider value={{
          tabId: 'project-tab', focused: true, visible: true, isFocused: () => true,
          pathname: '/deployments/source-app', navigation: destinationNavigation,
          ref: { kind: 'deployments', params: { serverId, projectSourceId: 'source-app',
            workspacePathname: '/deployments/source-app', ...(selected ? { deploymentEnvironment: 'environment-staging' } : {}) } },
        }}>
          <ProjectDeploymentsView lifetime={account.accountLifetime} sourceId="source-app"
            controller={controller} demand={{ mounted: true, visible: true, focused: true }} accountId="erin" serverId={serverId}
            actions={createDeploymentActions(account.accountLifetime, 'source-app')} />
        </DestinationInstanceContext.Provider>,
      );
      const state = selected ? 'project-deployments.environment.state' : 'project-deployments.error';
      await waitForTestEvent(screen.subscribe, () => screen.findByTestId(state), node => node !== null);
      const { t } = await import('@/text');
      expect(screen.findByTestId('project-deployments.sourceUnavailable')).toBeNull();
      expect(screen.getTextContent()).not.toContain(t('projects.sources.unavailable'));
      expect(screen.getTextContent().split(t('projects.deployments.unavailableTitle'))).toHaveLength(2);
      expect(screen.getTextContent()).not.toContain(t('projects.deployments.loadErrorTitle'));
      await screen.unmount();
    } finally { standardCleanup(); controller.retire(); account.dispose(); storage.setState(previous); }
  });
});
