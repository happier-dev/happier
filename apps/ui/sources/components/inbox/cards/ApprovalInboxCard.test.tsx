import { createApprovedSecondOpinionFixture } from '@/dev/testkit/fixtures/approvedSecondOpinionFixture';
import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMachineFixture, createSessionFixture, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { act } from 'react-test-renderer';
import type { ArtifactHeader, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { installApprovalCommonModuleMocks } from '../../approvals/approvalsTestHelpers';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { buildApprovalRequestArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const APPROVAL_ARTIFACT_HEADER: ArtifactHeader = {
  title: 'Approve answering the user',
  actionId: 'session.user_action.answer',
  sessionId: 'session-1',
};

function createApprovalArtifact(): Extract<DecryptedArtifact, { isDecrypted: true }> {
  return { id: 'artifact-1', title: 'Approval', headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
    isDecrypted: true, header: { ...APPROVAL_ARTIFACT_HEADER } };
}

installApprovalCommonModuleMocks({ text: () => vi.importActual('@/text') });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
const incomingHomes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(incomingHomes);

// After the platform is chosen: the shared rows read it when they load.
const { joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
// Install the real translation boundary before the store and approval runtime capture it.
const { preloadTranslations, setPreferredLanguageFromSettings, t } = await import('@/text/i18n');
await import('@/sync/syncEngine');
const { readOpenApprovalInboxEntry } = await import('@/sync/domains/artifacts/approvalArtifactAdmission');
const { storage } = await import('@/sync/domains/state/storageStore');
const { buildSessionListRenderableFromSession } = await import('@/sync/domains/session/listing/sessionListRenderable');
const { removeServerProfile, resolveServerProfileScopeIdForIdentifier, setServerProfileIdentityForUrl, upsertServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { buildDiscussionRequesterApprovalArtifact } = await import('@/dev/testkit/fixtures/discussionRequesterApprovalArtifact');
const { canShowApprovalQuickActions } = await import('@/components/approvals/approvalQuickActions');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { createAccountTokenForTests, waitForHomeGovernance } = await import('@/dev/testkit/harness/homeGovernanceHarness');

const initialState = storage.getState();
let serverIdB = '';
beforeEach(async () => {
  await upsertServerProfile({ serverUrl: 'https://home-b.example.test', name: 'Home B' });
  const profile = await setServerProfileIdentityForUrl('https://home-b.example.test', 'srv_approval_home_b');
  if (!profile) throw new Error('Expected the approval Home profile');
  serverIdB = profile.id;
  const primary = createSessionFixture({ id: 'session-1', metadata: {
    ...createSessionFixture().metadata!, name: 'Repo session', path: '/Users/leeroy/stale-repo',
    host: 'tester.local', homeDir: '/Users/leeroy', machineId: 'machine-stale',
  } });
  const secondary = createSessionFixture({ id: 'session-1', serverId: serverIdB, metadata: {
    ...createSessionFixture().metadata!, name: 'Secondary Home session', path: '/Users/secondary/repo',
    host: 'secondary.local', homeDir: '/Users/secondary', machineId: 'machine-secondary',
  } });
  // Home B's Session list has been read, so a Session it does not hold is absent rather than still loading.
  storage.setState({ sessions: { [primary.id]: primary }, sessionListRowsByServerId: {
    [serverIdB]: { [secondary.id]: buildSessionListRenderableFromSession(secondary) },
  }, concurrentSessionListCacheByServerId: { [serverIdB]: { serverName: null, listObservation: { phase: 'ready', lastSuccessAt: 1 } } } });
});
afterEach(async () => {
  setPreferredLanguageFromSettings('en');
  standardCleanup();
  storage.setState(initialState, true);
  if (serverIdB) await removeServerProfile(serverIdB);
});

describe('ApprovalInboxCard', () => {
  it('identifies an incoming Channel message in its first row and accessible name using public names', async () => {
    const { AppShellPluginUiProjectionValueProvider } = await import('@/components/appShell/plugins/AppShellPluginUiProjection');
    const { EMPTY_PLUGIN_UI_PROJECTION } = await import('@/sync/domains/plugins/ui/projection');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
      await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const harness = incomingHomes;
    const previousApplied = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const ownerAccountId = 'opaque-channel-owner-account';
    const providerPluginId = 'example.opaque-email-provider';
    const inputLocalId = 'channel-input-opaque-binding';
    const messageBody = 'Private incoming message body';
    const home = await harness.addHome({ name: 'Channel Home', serverUrl: 'https://incoming-channel.test',
      accountId: ownerAccountId, serverIdentityId: 'srv_incoming_channel' });
    harness.answer(home, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [
      { kind: 'account', accountId: ownerAccountId, name: 'Channel owner', firstName: null, lastName: null,
        username: null, avatarUrl: null },
    ] } });
    const homeScopeId = resolveServerProfileScopeIdForIdentifier(home);
    publishAppliedActiveServerSnapshot({ serverId: homeScopeId, serverUrl: 'https://incoming-channel.test', generation: 1 }, true);
    storage.setState({ profileScope: { serverId: homeScopeId, accountId: ownerAccountId }, endpointStatus: 'online' });
    const accountLifetime = captureActiveServerAccountScopeLifetime();
    if (!accountLifetime) throw new Error('Expected the incoming Channel Account lifetime');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system', pluginId: 'happier.channels', contributionLocalId: 'ingress' },
      actionId: 'discussion.post', summary: getActionSpec('discussion.post').title,
      actionArgs: { discussionId: 'opaque-discussion-id', localId: inputLocalId,
        content: { v: 1, parts: [{ t: 'text', text: messageBody }], externalSource: {
          kind: 'channel', providerPluginId, conversationDisplayName: 'Billing thread', senderDisplayName: 'Billing sender', inputLocalId,
        } } },
      executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'plugin', pluginId: 'happier.channels',
        contributionLocalId: 'ingress', sourceCustody: { kind: 'development', registeredRootId: 'channels-root' } }, requestId: 'incoming-message',
        surface: 'plugin', serverId: home, serverIdentityId: 'srv_incoming_channel', accountId: ownerAccountId,
        actionId: 'discussion.post' },
    });
    const artifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const projectionValue = {
      pluginUiProjection: { ...EMPTY_PLUGIN_UI_PROJECTION, installedPackagesById: {
        [providerPluginId]: { id: providerPluginId, displayName: 'Email', version: '1.0.0', enabled: true,
          source: { kind: 'registryPackage', locator: providerPluginId } },
      } }, pluginBrowserProjection: null, phase: 'current', interactionEnabled: true,
      machineId: null, serverId: home, platform: 'web', accountLifetime,
      reloadConnectedAccountProjection: () => {}, clientExecutableActivation: { status: 'ready' }, reloadClientExecutables: () => {},
    } satisfies import('@/components/appShell/plugins/AppShellPluginUiProjection').AppShellPluginUiProjectionValue;
    const render = (value: typeof projectionValue) => <AppShellPluginUiProjectionValueProvider value={value}>
      <ApprovalInboxCard artifact={artifact} onPress={() => {}} />
    </AppShellPluginUiProjectionValueProvider>;
    const screen = await renderScreen(render(projectionValue));
    try {
      await waitForHomeGovernance(async () => {
        await flushHookEffects({ cycles: 25 });
        expect(harness.requests.map(read => read.path)).toContain('/v1/session-access/principals/resolve');
        const firstLine = screen.findByTestId('inbox.approval.artifact-1.summary:title')?.children.join('');
        const accessibleName = String(screen.findByTestId('inbox.approval.artifact-1')?.props.accessibilityLabel);
        for (const text of ['Incoming message', 'Email', 'Channel owner', 'Billing thread']) {
          expect(firstLine).toContain(text);
          expect(accessibleName).toContain(text);
        }
      });
      const accessibleName = String(screen.findByTestId('inbox.approval.artifact-1')?.props.accessibilityLabel);
      for (const privateValue of [providerPluginId, ownerAccountId, inputLocalId, 'opaque-discussion-id', messageBody]) {
        expect(screen.getTextContent()).not.toContain(privateValue);
        expect(accessibleName).not.toContain(privateValue);
      }
      const principalReads = harness.requestsFor('/v1/session-access/principals/resolve');
      expect(principalReads).toHaveLength(1);
      expect(principalReads.every(read => read.serverId === home
        && JSON.stringify(read.input) === JSON.stringify({ v: 1, subjects: [{ kind: 'account', accountId: ownerAccountId }] }))).toBe(true);
      await screen.update(render(projectionValue));
      await flushHookEffects({ cycles: 25 });
      expect(harness.requestsFor('/v1/session-access/principals/resolve')).toHaveLength(principalReads.length);

      const otherHome = await harness.addHome({ name: 'Other Account Home', serverUrl: 'https://other-incoming-channel.test',
        accountId: 'opaque-other-account', serverIdentityId: 'srv_other_incoming_channel', active: false });
      const otherHomeScopeId = resolveServerProfileScopeIdForIdentifier(otherHome);
      publishAppliedActiveServerSnapshot({ serverId: otherHomeScopeId, serverUrl: 'https://other-incoming-channel.test', generation: 2 }, true);
      storage.setState({ profileScope: { serverId: otherHomeScopeId, accountId: 'opaque-other-account' } });
      const otherAccountLifetime = captureActiveServerAccountScopeLifetime();
      if (!otherAccountLifetime) throw new Error('Expected the other Account lifetime');
      await screen.update(render({ ...projectionValue, serverId: otherHome, accountLifetime: otherAccountLifetime,
        pluginUiProjection: { ...projectionValue.pluginUiProjection, installedPackagesById: {
          [providerPluginId]: { ...projectionValue.pluginUiProjection.installedPackagesById[providerPluginId], displayName: 'Other Account integration' },
        } } }));
      await flushHookEffects({ cycles: 25 });
      const scopedTitle = screen.findByTestId('inbox.approval.artifact-1.summary:title')?.children.join('');
      const scopedAccessibleName = String(screen.findByTestId('inbox.approval.artifact-1')?.props.accessibilityLabel);
      for (const text of ['Incoming message', 'Channel owner', 'Billing thread']) {
        expect(scopedTitle).toContain(text);
        expect(scopedAccessibleName).toContain(text);
      }
      expect(screen.getTextContent()).not.toContain('Other Account integration');
      expect(scopedAccessibleName).not.toContain('Other Account integration');
    } finally {
      await screen.unmount();
      await harness.reset();
      publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    }
  });

  it('names the origin Machine of a sessionless daemon approval from its exact Home', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const machine = createMachineFixture({ id: 'daemon-machine', metadata: {
      ...createMachineFixture().metadata!, displayName: 'Build Mac', host: 'build.test',
    } });
    const otherHomeMachine = { ...machine, metadata: { ...machine.metadata!, displayName: 'Other Home machine' } };
    storage.setState({ machines: { [machine.id]: otherHomeMachine }, machineListByServerId: { [serverIdB]: [machine] } });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system', pluginId: 'example.observer', contributionLocalId: 'observer' },
      actionId: 'automation.event.sources.list', actionArgs: { transport: { kind: 'checkpointedPull' } }, summary: 'Read sources',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'plugin', serverId: serverIdB,
        serverIdentityId: 'srv_approval_home_b', machineId: machine.id, actionId: 'automation.event.sources.list', requestId: 'request',
        caller: { kind: 'plugin', pluginId: 'example.observer', contributionLocalId: 'observer',
          sourceCustody: { kind: 'development', registeredRootId: 'observer-root' } } } });
    const artifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} onPress={() => {}} />);
    expect(screen.getTextContent()).toContain('Build Mac');
    expect(screen.getTextContent()).not.toContain('Other Home machine');
    expect(String(screen.findByTestId('inbox.approval.artifact-1')?.props.accessibilityLabel)).toContain('Build Mac');
  });

  it('says where a request comes from on its one line under the title, never above it', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const machine = createMachineFixture({ id: 'origin-machine', metadata: { ...createMachineFixture().metadata!, displayName: 'Build Mac', host: 'build.test' } });
    storage.setState({ machineListByServerId: { [serverIdB]: [machine] } });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system', pluginId: 'example.observer', contributionLocalId: 'observer' },
      actionId: 'automation.event.sources.list', actionArgs: { transport: { kind: 'checkpointedPull' } }, summary: 'Read sources',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'plugin', serverId: serverIdB,
        serverIdentityId: 'srv_approval_home_b', machineId: machine.id, actionId: 'automation.event.sources.list', requestId: 'request',
        caller: { kind: 'plugin', pluginId: 'example.observer', contributionLocalId: 'observer',
          sourceCustody: { kind: 'development', registeredRootId: 'observer-root' } } } });
    const artifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} onPress={() => {}} />);
    expect(screen.findByTestId(`inbox.approval.${artifact.id}.summary:source`)).toBeNull();
    expect(screen.findByTestId(`inbox.approval.${artifact.id}.summary:facts`)).not.toBeNull();
    expect(screen.getTextContent()).toContain('Build Mac');
  });

  it('does not redraw a sessionless approval when its origin Machine only reports presence', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const machine = createMachineFixture({ id: 'daemon-machine', active: false, activeAt: 1, metadata: {
      ...createMachineFixture().metadata!, displayName: 'Build Mac', host: 'build.test',
    } });
    storage.setState({ machineListByServerId: { [serverIdB]: [machine] } });
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system', pluginId: 'example.observer', contributionLocalId: 'observer' },
      actionId: 'automation.event.sources.list', actionArgs: { transport: { kind: 'checkpointedPull' } }, summary: 'Read sources',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'plugin', serverId: serverIdB,
        serverIdentityId: 'srv_approval_home_b', machineId: machine.id, actionId: 'automation.event.sources.list', requestId: 'request',
        caller: { kind: 'plugin', pluginId: 'example.observer', contributionLocalId: 'observer',
          sourceCustody: { kind: 'development', registeredRootId: 'observer-root' } } } });
    const artifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    let commits = 0;
    const screen = await renderScreen(
      <React.Profiler id="card" onRender={() => { commits += 1; }}>
        <ApprovalInboxCard artifact={artifact} onPress={() => {}} />
      </React.Profiler>,
    );
    const settled = commits;
    // Heartbeats replace the Machine record without changing anything the card names.
    for (const activeAt of [2, 3, 4]) {
      await act(async () => {
        storage.setState({ machineListByServerId: { [serverIdB]: [{ ...machine, active: true, activeAt }] } });
      });
    }
    expect(commits).toBe(settled);
    expect(screen.getTextContent()).toContain('Build Mac');
  });

  it('localizes the first-party title in French and resolves its document through the shared reference reader', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');
    storage.setState({ settingsScope: { serverId: serverIdB, accountId: 'owner' } });
    storage.getState().applyArtifacts([{ id: 'release-notes', title: 'Notes de version',
      isDecrypted: true, header: { title: 'Notes de version' }, headerVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 }]);
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, actionId: 'artifact.public_link.create', summary: getActionSpec('artifact.public_link.create').title,
      actionArgs: { artifactId: 'release-notes' },
      executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'host' }, requestId: 'public-link-review',
        surface: 'cli', serverId: serverIdB, actionId: 'artifact.public_link.create' },
    });
    const screen = await renderScreen(<ApprovalInboxCard artifact={{ ...createApprovalArtifact(),
      header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }} onPress={() => {}} />);
    expect(screen.getTextContent()).toContain('Créer un lien public pour « Notes de version » ?');
    expect(screen.getTextContent()).not.toContain(getActionSpec('artifact.public_link.create').title);
  });
  it('names an install from its evaluated review rather than its generic summary or plugin id', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, actionId: 'plugins.install', summary: 'Install plugin',
      actionArgs: { path: '/tmp/review-helper', kind: 'path' },
      preview: { pluginInstall: { permissionsDisclosure: 'daemonEvaluated', pendingReview: {
        kind: 'reviewRequired', reviewKind: 'installation', pendingChangeId: 'install-review', reason: 'firstInstall',
        currentVersion: null, authorityExpansion: [],
        review: createPluginInstallationReviewFixture({ displayName: 'Review companion' }),
      } } },
      executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'host' }, requestId: 'install-review',
        surface: 'cli', serverId: serverIdB, actionId: 'plugins.install' },
    });
    const artifact: DecryptedArtifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} onPress={() => {}} />);
    expect(screen.getTextContent()).toContain('Review companion');
    expect(screen.getTextContent()).not.toContain('acme.example');
  });
  it('distinguishes an older saved-group approval by the name in its admitted body', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, actionId: 'widgets.fragment.update', summary: 'Update saved group',
      actionArgs: { account: { serverId: serverIdB, accountId: 'owner' }, artifactId: 'opaque-library-id', patch: { name: 'Capacity and PRs' } },
      executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'host' }, requestId: 'rename-group',
        surface: 'cli', serverId: serverIdB, actionId: 'widgets.fragment.update' } });
    const artifact: DecryptedArtifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} onPress={() => {}} />);
    expect(screen.getTextContent()).toContain('Capacity and PRs');
    expect(screen.getTextContent()).not.toContain('opaque-library-id');
  });
  it('shows the qualified plugin action without interpreting it as a built-in action', async () => {
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        title: 'Publish release notes',
        kind: 'target_action_approval.v1',
        qualifiedActionId: 'acme.publisher/actions/releases/publish',
      },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={artifact}
        onPress={() => {}}
      />,
    );
    // A plugin action is named by its request, never by its raw qualified id.
    expect(screen.getTextContent()).toContain('Publish release notes');
    expect(screen.getTextContent()).not.toContain(
      'acme.publisher/actions/releases/publish',
    );
    expect(screen.getTextContent()).toContain(t('inbox.work.rows.approvalNeeded'));
    expect(
      screen.findHostByTestId(`inbox.approval.${artifact.id}`)?.props,
    ).toMatchObject({
      role: 'button',
    });
    expect(
      String(
        screen.findByTestId(`inbox.approval.${artifact.id}`)?.props
          .accessibilityLabel,
      ),
    ).not.toContain('acme.publisher');
  });

  it('never repeats its title as the subtitle, and says what it needs instead', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        ...APPROVAL_ARTIFACT_HEADER,
        title: 'Answer the question',
      },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={artifact}
        onPress={() => {}}
      />,
    );
    const text = screen.getTextContent();
    expect(text.split('Answer the question')).toHaveLength(2);
    // The session that asked tells this row from its siblings; "needs your approval" is not repeated.
    expect(text).toContain('Repo session');
    expect(text).not.toContain(t('inbox.work.rows.approvalNeeded'));
    expect(
      String(
        screen.findByTestId(`inbox.approval.${artifact.id}`)?.props
          .accessibilityLabel,
      ),
    ).toContain(t('inbox.work.rows.approvalNeeded'));
  });

  it('drops the raw session id an older request stored after its title', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        title: 'Set Session lead — cmv06zc2b003itmv4tsr5fin7',
        actionId: 'session.user_action.answer',
        sessionId: 'cmv06zc2b003itmv4tsr5fin7',
      },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={artifact}
        onPress={() => {}}
      />,
    );
    const text = screen.getTextContent();
    expect(text).toContain('Set Session lead');
    expect(text).not.toContain('cmv06zc2b003itmv4tsr5fin7');
    expect(
      String(
        screen.findByTestId(`inbox.approval.${artifact.id}`)?.props
          .accessibilityLabel,
      ),
    ).not.toContain('cmv06zc2b003itmv4tsr5fin7');
  });

  it('names an approval whose stored title is only its raw Action id by what it is', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        title: 'widgets.definition.update',
        actionId: 'widgets.definition.update',
        sessionId: 'session-1',
      },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={artifact}
        onPress={() => {}}
      />,
    );
    // Titled by the Action's own name (or the plain fallback); the raw id is never copy.
    expect(screen.getTextContent()).not.toContain('widgets.definition.update');
    expect(
      String(screen.findByTestId(`inbox.approval.${artifact.id}`)?.props.accessibilityLabel ?? ''),
    ).not.toContain('widgets.definition.update');
  });

  it('answers a simple request from its row and leaves anything else behind Review', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli', sessionId: 'session-1' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' },
      summary: 'Change name', executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli',
        caller: { kind: 'host' }, serverId: serverIdB, actionId: 'account.name.set', requestId: 'request-a' } });
    const simple = { ...createApprovalArtifact(), header: { ...buildApprovalRequestArtifactHeaderV1(request), sessionId: 'session-1' },
      body: JSON.stringify(request) } satisfies DecryptedArtifact;
    const screen = await renderScreen(<ApprovalInboxCard artifact={simple} inlineActionLabel="Review" onPress={() => {}} />);
    expect(screen.findHostByTestId(`inbox.approval.${simple.id}.allow_once`)).toBeTruthy();
    expect(screen.findHostByTestId(`inbox.approval.${simple.id}.deny`)).toBeTruthy();
    expect(screen.findHostByTestId(`inbox.approval.${simple.id}.review`)).toBeFalsy();
    // Where it comes from leads the row, above the title.
    expect(screen.getTextContent()).toContain('Secondary Home session');

    const unreviewed = { ...simple, body: JSON.stringify({ ...request, actionArgs: { name: 'Captain', unreviewed: true } }) };
    const other = await renderScreen(<ApprovalInboxCard artifact={unreviewed} inlineActionLabel="Review" onPress={() => {}} />);
    expect(other.findHostByTestId(`inbox.approval.${simple.id}.allow_once`)).toBeFalsy();
    expect(other.findHostByTestId(`inbox.approval.${simple.id}.review`)).toBeTruthy();
  });
  it('opens the comparison before deciding a Keep Both Sync request', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const onPress = vi.fn();
    const source = { workspaceRefId: 'ref-studio', expected: { kind: 'file', digest: 'a'.repeat(40), executable: true, size: 12 } };
    const target = { workspaceRefId: 'ref-laptop', expected: { kind: 'file', digest: 'b'.repeat(40), executable: false, size: 29 } };
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli', sessionId: 'session-1' }, actionId: 'workspace.sync.conflict.resolve', summary: 'Keep both versions',
      actionArgs: { strategy: 'keep_both', controllerMachineId: 'machine-secondary', hubWorkspaceRefId: source.workspaceRefId,
        path: 'docs/note.txt', source, targets: [target], relationshipIds: ['link-1'],
        alternatives: [{ source: target, destination: { workspaceRefId: source.workspaceRefId,
          path: 'docs/note.happier-conflict.b.txt', expected: { kind: 'missing' } },
          consequence: { propagatingToWorkspaceRefIds: [target.workspaceRefId] } }] },
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
        serverId: serverIdB, machineId: 'machine-secondary', actionId: 'workspace.sync.conflict.resolve', requestId: 'keep-both' } });
    const artifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request),
      body: JSON.stringify(request) } satisfies DecryptedArtifact;
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} inlineActionLabel="Review" onPress={onPress} />);
    const prefix = `inbox.approval.${artifact.id}`;
    expect(screen.findHostByTestId(`${prefix}.allow_once`)).toBeFalsy();
    expect(screen.findHostByTestId(`${prefix}.deny`)).toBeFalsy();
    await screen.pressByTestIdAsync(`${prefix}.review`);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('opens Browser steps for review so the person can choose Session consent', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const onPress = vi.fn();
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'agent', sessionId: 'session-1' }, actionId: 'browser.navigate',
      actionArgs: { kind: 'navigate', browserSessionId: 'browser-session-1', viewId: 'view-1',
        commandId: 'command-1', url: 'https://shop.example.test/cart' },
      summary: 'Open the cart', executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli',
        caller: { kind: 'host' }, serverId: serverIdB, machineId: 'machine-1', actionId: 'browser.navigate', requestId: 'request-browser' } });
    const artifact = { ...createApprovalArtifact(), header: { ...buildApprovalRequestArtifactHeaderV1(request), sessionId: 'session-1' },
      body: JSON.stringify(request) } satisfies DecryptedArtifact;
    const { readActionApprovalReview } = await import('@/components/approvals/actionApprovalReview');
    expect(readActionApprovalReview(request).simple).toBe(true);
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} inlineActionLabel="Review" onPress={onPress} />);
    const prefix = `inbox.approval.${artifact.id}`;
    expect(screen.findHostByTestId(`${prefix}.allow_once`)).toBeFalsy();
    expect(screen.findHostByTestId(`${prefix}.deny`)).toBeFalsy();
    await screen.pressByTestIdAsync(`${prefix}.review`);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('reads a reply waiting for Post as the card in its Session does: its words and its first line', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const { createWorkflowPublicationApprovalArtifact } = await import('@/dev/testkit/fixtures/workflowPublicationApprovalFixture');
    const published = createWorkflowPublicationApprovalArtifact({ id: 'artifact-1', runId: 'run-1', scope: { serverId: serverIdB, accountId: 'alice' } });
    const base = JSON.parse(published.body);
    const request = ApprovalRequestV2Schema.parse({ ...base, actionArgs: { ...base.actionArgs,
      content: { ...base.actionArgs.content, parts: [
        { t: 'mention', participant: { kind: 'session', sessionId: 'session-1' } },
        { t: 'text', text: ' **Verdict: yes.**\n\nThe rest.' }] } } });
    const artifact = { ...published, body: JSON.stringify(request) } satisfies DecryptedArtifact;
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} inlineActionLabel="Review" onPress={() => {}} />);
    const text = screen.getTextContent();
    expect(text).toContain('@Secondary Home session Verdict: yes.');
    expect(text).not.toContain('**');
    expect(text).not.toContain('The rest.');
    expect(text).toContain(t('session.collaboration.discussion.draftReview.post'));
    expect(text).toContain(t('session.collaboration.discussion.draftReview.decline'));
  });
  it('withholds requester-bound quick decisions from the Bot owner', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    storage.setState({ profileScope: { serverId: serverIdB, accountId: 'alice' } });
    const artifact = buildDiscussionRequesterApprovalArtifact({
      id: 'artifact-1', serverId: serverIdB, serverIdentityId: 'srv_approval_home_b',
      botSessionId: 'session-1', executionAccountId: 'alice', requesterAccountId: 'bob',
      summary: 'Update document',
    });

    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} inlineActionLabel="Review" onPress={() => {}} />);

    expect(screen.findHostByTestId(`inbox.approval.${artifact.id}.allow_once`)).toBeFalsy();
    expect(screen.findHostByTestId(`inbox.approval.${artifact.id}.deny`)).toBeFalsy();
    expect(screen.findHostByTestId(`inbox.approval.${artifact.id}.review`)).toBeTruthy();
    expect(canShowApprovalQuickActions(readOpenApprovalInboxEntry(artifact), serverIdB, true)).toBe(true);
  });
  it('offers requester-bound quick decisions after the requester restores the Home under another local profile id', async () => {
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
      await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previousApplied = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    publishAppliedActiveServerSnapshot({ serverId: serverIdB, serverUrl: 'https://home-b.example.test', generation: 1 }, true);
    storage.setState({ profileScope: { serverId: serverIdB, accountId: 'bob' } });
    await TokenStorage.setCredentialsForServerUrl('https://home-b.example.test', { serverId: serverIdB }, {
      token: createAccountTokenForTests('bob', { currentAccount: true }),
    });
    const artifact = buildDiscussionRequesterApprovalArtifact({
      id: 'artifact-1', serverId: 'creator-local-home-profile', serverIdentityId: 'srv_approval_home_b',
      botSessionId: 'session-1', executionAccountId: 'alice', requesterAccountId: 'bob', summary: 'Update document',
    });
    try {
      const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
      const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} inlineActionLabel="Review" onPress={() => {}} />);

      await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId(`inbox.approval.${artifact.id}.allow_once`)).toBeTruthy();
        expect(screen.findHostByTestId(`inbox.approval.${artifact.id}.deny`)).toBeTruthy();
        expect(screen.findHostByTestId(`inbox.approval.${artifact.id}.review`)).toBeFalsy();
      });
    } finally {
      await TokenStorage.removeCredentialsForServerUrl('https://home-b.example.test', { serverId: serverIdB });
      publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    }
  });
  it('keeps an agent\'s request to remember a Project setup behind Review and says so on its row', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const workspace = { serverId: serverIdB, machineId: 'machine-a', workspaceId: 'checkout', rootPath: '/src/happier' };
    const rowFor = (actionArgs: Record<string, unknown>) => {
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli', sessionId: 'session-1' }, actionId: 'projects.prepare', actionArgs,
        summary: 'Prepare project', executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli',
          caller: { kind: 'host' }, serverId: serverIdB, actionId: 'projects.prepare', requestId: 'request-a' } });
      return { ...createApprovalArtifact(), header: { ...buildApprovalRequestArtifactHeaderV1(request), sessionId: 'session-1' },
        body: JSON.stringify(request) } satisfies DecryptedArtifact;
    };
    const remembered = rowFor({ workspace, phase: 'setup', heldOperationId: 'operation-1', expectedEffectDigest: 'reviewed', consentScope: 'untilChanged' });
    const asked = await renderScreen(<ApprovalInboxCard artifact={remembered} inlineActionLabel="Review" onPress={() => {}} />);
    expect(asked.findHostByTestId(`inbox.approval.${remembered.id}.allow_once`)).toBeFalsy();
    expect(asked.findHostByTestId(`inbox.approval.${remembered.id}.review`)).toBeTruthy();
    expect(asked.getTextContent()).toContain(t('projects.scripts.setup.agentAsksRememberedRow'));

    const ordinary = rowFor({ workspace, phase: 'setup', expectedEffectDigest: 'reviewed', consentScope: 'thisTime' });
    const plain = await renderScreen(<ApprovalInboxCard artifact={ordinary} inlineActionLabel="Review" onPress={() => {}} />);
    expect(plain.getTextContent()).not.toContain(t('projects.scripts.setup.agentAsksRememberedRow'));
  });
  it.each([
    { requester: 'viewer', label: 'Cancel request', offered: 'cancel', absent: 'deny' },
    { requester: 'another', label: 'Decline', offered: 'deny', absent: 'cancel' },
  ])('shows Needs your approval with the available actions for $requester on a phone', async ({ requester, label, offered, absent }) => {
    const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
      await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
    const previousApplied = getAppliedActiveServerSnapshot();
    const previousAvailable = isAppliedActiveServerRuntimeAvailable();
    const serverUrl = 'https://home-b.example.test';
    publishAppliedActiveServerSnapshot({ serverId: serverIdB, serverUrl, generation: 1 }, true);
    storage.setState({ profileScope: { serverId: serverIdB, accountId: 'viewer' } });
    try {
      await TokenStorage.setCredentialsForServerUrl(serverUrl, { serverId: serverIdB }, {
        token: createAccountTokenForTests('viewer', { currentAccount: true }),
      });
      const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'cli', sessionId: 'session-1' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' },
        summary: 'Change name', executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli',
          caller: { kind: 'host' }, serverId: serverIdB, accountId: requester, actionId: 'account.name.set', requestId: 'request-a' } });
      const artifact = { ...createApprovalArtifact(), header: { ...buildApprovalRequestArtifactHeaderV1(request), sessionId: 'session-1' },
        body: JSON.stringify(request) } satisfies DecryptedArtifact;
      const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} decideBelow narrow onPress={() => {}} />);
      const rowId = `inbox.approval.${artifact.id}`;
      await waitForHomeGovernance(() => {
        expect(screen.findHostByTestId(`${rowId}.${offered}`)).not.toBeNull();
      });
      const rowLabel = String(screen.findByTestId(rowId)?.props.accessibilityLabel);
      expect(rowLabel).toContain('Needs your approval');
      expect(screen.getTextContent()).toContain(t('approvals.approve'));
      expect(screen.getTextContent()).toContain(label);
      expect(screen.findHostByTestId(`${rowId}.${absent}`)).toBeNull();
      await screen.unmount();
    } finally {
      await TokenStorage.removeCredentialsForServerUrl(serverUrl, { serverId: serverIdB });
      publishAppliedActiveServerSnapshot(previousApplied, previousAvailable);
    }
  });

  it('keeps Decline available when the placed computer was deleted', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli', sessionId: 'session-1' }, actionId: 'session.stop',
      actionArgs: { sessionId: 'session-1' }, summary: 'Stop the Session',
      executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', caller: { kind: 'host' },
        serverId: serverIdB, serverIdentityId: 'srv_approval_home_b', machineId: 'machine-exact',
        actionId: 'session.stop', requestId: 'request-a' } });
    const artifact = { ...createApprovalArtifact(), header: buildApprovalRequestArtifactHeaderV1(request),
      body: JSON.stringify(request) } satisfies DecryptedArtifact;
    const publish = (revokedAt?: number) => {
      const machine = createMachineFixture({ id: 'machine-exact', active: false, revokedAt });
      storage.setState({ machineListByServerId: { [serverIdB]: [machine] },
        machineRecordsByServerId: { [serverIdB]: { [machine.id]: machine } } });
    };
    publish();
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} decideBelow narrow onPress={() => {}} />);
    const rowId = `inbox.approval.${artifact.id}`;
    expect(screen.findHostByTestId(`${rowId}.allow_once`)).not.toBeNull();
    await act(async () => { publish(2); });
    expect(Boolean(screen.findHostByTestId(`${rowId}.allow_once`))).toBe(false);
    expect(screen.findHostByTestId(`${rowId}.deny`)).not.toBeNull();
    expect(screen.getTextContent()).toContain(t('approvals.executorComputerDeleted'));
    await screen.unmount();
  });

  it('sets a simple request\'s decisions beneath the row on a phone, outside the row button', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli', sessionId: 'session-1' }, actionId: 'account.name.set', actionArgs: { name: 'Captain' },
      summary: 'Change name', executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli',
        caller: { kind: 'host' }, serverId: serverIdB, actionId: 'account.name.set', requestId: 'request-a' } });
    const simple = { ...createApprovalArtifact(), header: { ...buildApprovalRequestArtifactHeaderV1(request), sessionId: 'session-1' },
      body: JSON.stringify(request) } satisfies DecryptedArtifact;
    const screen = await renderScreen(<ApprovalInboxCard artifact={simple} decideBelow narrow onPress={() => {}} />);
    const below = screen.findHostByTestId(`inbox.approval.${simple.id}:below`);
    expect(below).toBeTruthy();
    expect(below?.findAllByProps({ testID: `inbox.approval.${simple.id}.allow_once` }).length).toBeGreaterThan(0);
    expect(below?.findAllByProps({ testID: `inbox.approval.${simple.id}.deny` }).length).toBeGreaterThan(0);

    // Anything the row cannot decide whole is opened by the row itself: no button beneath it.
    const unreviewed = { ...simple, body: JSON.stringify({ ...request, actionArgs: { name: 'Captain', unreviewed: true } }) };
    const other = await renderScreen(<ApprovalInboxCard artifact={unreviewed} decideBelow narrow onPress={() => {}} />);
    expect(other.findHostByTestId(`inbox.approval.${simple.id}:below`)).toBeFalsy();
    expect(other.findHostByTestId(`inbox.approval.${simple.id}.allow_once`)).toBeFalsy();
  });
  it('says who asked on one line, without the machine, the folder or the Home address', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: { ...APPROVAL_ARTIFACT_HEADER, serverId: serverIdB },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard artifact={artifact} onPress={() => {}} />,
    );

    const text = screen.getTextContent();
    expect(text).toContain('Secondary Home session');
    expect(text).not.toContain('Secondary workstation');
    expect(text).not.toContain('repo');
    expect(text).not.toContain('home-b.example.test');
    // One Home: naming it on every row would only repeat it.
    expect(text).not.toContain('Home B');
    expect(
      screen.findHostByTestId(`inbox.approval.${artifact.id}.summary:facts`)?.props.numberOfLines,
    ).toBe(1);
  });

  it('names the Home when the Inbox spans several', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={
          {
            ...createApprovalArtifact(),
            header: { ...APPROVAL_ARTIFACT_HEADER, serverId: serverIdB },
          } satisfies DecryptedArtifact
        }
        onPress={() => {}}
        showHome
      />,
    );

    expect(screen.getTextContent()).toContain('Home B');
  });

  it.each([true, false])('distinguishes identical Workflow approvals by Home, including accessible names (named peer: %s)', async (named) => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const serverUrl = 'https://home-a.example.test';
    await upsertServerProfile({ serverUrl, name: named ? 'Home A' : serverUrl });
    const profile = await setServerProfileIdentityForUrl('https://home-a.example.test', 'srv_approval_home_a');
    if (!profile) throw new Error('Expected the second approval Home profile');
    try {
      const row = (serverId: string) => {
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
          createdBy: { surface: 'system' }, actionId: 'machines.command.run', summary: getActionSpec('machines.command.run').title,
          actionArgs: { command: 'list-files' },
          executionOriginV1: { v: 1, authority: 'account_automation', surface: 'cli', serverId,
            requestId: 'step-1', actionId: 'machines.command.run', caller: { kind: 'workflowRun',
              runId: '00000000-0000-4000-8000-000000000001',
              authorization: { principal: { kind: 'api', accountId: 'account', principalId: 'account', credentialId: 'workflow-pat' },
                admittedPermissionCeiling: 'default' } } } });
        return <ApprovalInboxCard artifact={{ ...createApprovalArtifact(), id: serverId,
          header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }} onPress={() => {}} showHome />;
      };
      const screen = await renderScreen(<>{row(profile.id)}{row(serverIdB)}</>);
      // An unnamed Home by its address without the scheme, which a phone row would otherwise spend its width on.
      const peerLabel = named ? 'Home A' : 'home-a.example.test';
      for (const [serverId, name, other] of [[profile.id, peerLabel, 'Home B'], [serverIdB, 'Home B', peerLabel]]) {
        const rowId = `inbox.approval.${serverId}`;
        const factsNode = screen.findHostByTestId(`${rowId}.summary:facts`);
        expect(factsNode).not.toBeNull();
        const facts = factsNode ? screen.getTextContent(factsNode) : '';
        const label = screen.findByTestId(rowId)?.props.accessibilityLabel;
        expect.soft(facts).toContain(name);
        expect.soft(label).toContain(name);
        expect.soft(facts).not.toContain(other);
        expect.soft(facts).not.toContain('https://');
        expect.soft(label).not.toContain(other);
      }
    } finally { await removeServerProfile(profile.id); }
  });

  it('says which file a Sync conflict answer replaces, on which machine, and which program asks', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
    const scope = { serverId: serverIdB, accountId: 'account' };
    const active = await activateStorageAccountScope(scope);
    try {
      const machine = (id: string, displayName: string) => createMachineFixture({ id, metadata: {
        ...createMachineFixture().metadata!, displayName } });
      const folder = (id: string, machineId: string, rootPath: string) => ({ id, serverId: serverIdB, machineId, rootPath, label: null, createdAtMs: 1 });
      storage.setState({ machineListByServerId: { [serverIdB]: [machine('machine-studio', 'Studio'), machine('machine-laptop', 'Laptop')] },
        projectAccountRows: { scope, status: 'ready', coverage: 'complete', organizations: [], revisionsByPhysicalKey: {}, relationships: [],
          workspaceRefs: [folder('ref-studio', 'machine-studio', '/work/app'), folder('ref-laptop', 'machine-laptop', '/me/app'),
            folder('ref-laptop-copy', 'machine-laptop', '/me/app-copy')] } });
      const file = (digit: string) => ({ kind: 'file', digest: digit.repeat(40), executable: false, size: 7 });
      const rowText = async (source: string, target: string, expected: ReturnType<typeof file> | { kind: 'missing' } = file('a')) => {
        const actionArgs = { strategy: 'use_source', controllerMachineId: 'machine-studio', hubWorkspaceRefId: 'ref-studio', path: 'docs/note.txt',
          source: { workspaceRefId: source, expected }, targets: [{ workspaceRefId: target, expected: file('b') }], relationshipIds: ['link-1'] };
        const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
          createdBy: { surface: 'mcp', sessionId: 'cli-global' }, requestedSurface: 'mcp', actionId: 'workspace.sync.conflict.resolve', actionArgs,
          summary: getActionSpec('workspace.sync.conflict.resolve').title,
          executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'host' }, requestId: `settle-${source}-${target}`,
            surface: 'mcp', serverId: serverIdB, sessionId: 'cli-global', actionId: 'workspace.sync.conflict.resolve' } });
        const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}} artifact={{ ...createApprovalArtifact(),
          header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }} />);
        return screen.getTextContent();
      };

      const named = await rowText('ref-studio', 'ref-laptop');
      expect(named).toContain('docs/note.txt');
      expect(named).toContain(t('workspaceSync.resolve.approvalConsequence', { source: 'Studio', targets: 'Laptop' }));
      expect(named).toContain(t('detailPages.approval.origin.mcp'));
      expect(named).not.toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
      const removal = await rowText('ref-studio', 'ref-laptop', { kind: 'missing' });
      expect(removal).toContain('The file on Laptop will be removed.');
      expect(removal).not.toContain('The version from Studio replaces');
      // A folder this device doesn't know is never read by its id.
      const unknown = await rowText('ref-unknown', 'ref-laptop');
      expect(unknown).toContain(t('workspaceSync.resolve.approvalConsequence', { source: null, targets: 'Laptop' }));
      expect(unknown).not.toContain('ref-unknown');
      // Two folders on one machine are told apart by their own names.
      expect(await rowText('ref-laptop-copy', 'ref-laptop')).toContain(
        t('workspaceSync.resolve.approvalConsequence', { source: joinHappierFacts('app-copy', 'Laptop'), targets: joinHappierFacts('app', 'Laptop') }));
    } finally { await active.dispose(); }
  });

  it('says where a session lives when this device does not have it, never its id', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        ...APPROVAL_ARTIFACT_HEADER,
        serverId: serverIdB,
        sessionId: 'cmv06zc2b003itmv4tsr5fin7',
      },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard artifact={artifact} onPress={() => {}} showHome />,
    );

    const text = screen.getTextContent();
    expect(text).toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
    expect(text.split('Home B')).toHaveLength(2);
    const label = String(screen.findByTestId(`inbox.approval.${artifact.id}`)?.props.accessibilityLabel);
    expect(label).toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
    expect(label.split('Home B')).toHaveLength(2);
    expect(text).not.toContain('cmv06zc2b003itmv4tsr5fin7');
    expect(text).not.toContain('home-b.example.test');
    expect(text).not.toContain(t('inbox.work.rows.approvalNeeded'));
  });

  it('names the person, not a session, when the person made the request themselves from the app', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const cardTextFor = async (surface: 'ui' | 'agent') => {
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'cmv06zc2b003itmv4tsr5fin7' }, actionId: 'session.list', actionArgs: {}, summary: 'List sessions',
        executionOriginV1: { v: 1, authority: surface === 'ui' ? 'present_user' : 'account_automation', caller: { kind: 'host' },
          requestId: `own-${surface}`, surface, serverId: serverIdB, sessionId: 'cmv06zc2b003itmv4tsr5fin7', actionId: 'session.list',
          sessionListAccess: 'current_session' } });
      const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}} artifact={{ ...createApprovalArtifact(),
        header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }} />);
      return screen.getTextContent();
    };

    const own = await cardTextFor('ui');
    expect(own).toContain(t('detailPages.approval.requesterYou'));
    expect(own).not.toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
    expect(await cardTextFor('agent')).toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
  });

  it('names the Home of a session this device cannot list when that Home has no name of its own', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    // A saved Home known only by its address, while another Home is in front: "this Home" would name the wrong one.
    await upsertServerProfile({ serverUrl: 'https://home-c.example.test', name: 'home-c.example.test' });
    const profile = await setServerProfileIdentityForUrl('https://home-c.example.test', 'srv_approval_home_c');
    if (!profile) throw new Error('Expected the unnamed Home profile');
    storage.setState({ concurrentSessionListCacheByServerId: { [profile.id]: { serverName: null,
      listObservation: { phase: 'ready', lastSuccessAt: 1 } } } });
    try {
      const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}} artifact={{ ...createApprovalArtifact(),
        header: { ...APPROVAL_ARTIFACT_HEADER, serverId: profile.id, sessionId: 'cmv06zc2b003itmv4tsr5fin7' },
      } satisfies DecryptedArtifact} />);
      const text = screen.getTextContent();
      expect(text).toContain('home-c.example.test');
      expect(text).not.toContain(t('settingsAccount.thisHome'));
      expect(text).not.toContain(t('detailPages.approval.sessionElsewhere'));
    } finally {
      await removeServerProfile(profile.id);
    }
  });

  it('claims nothing about where a session lives while its Home list is still being read', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    storage.setState({ concurrentSessionListCacheByServerId: {} });
    const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}} artifact={{ ...createApprovalArtifact(),
      header: { ...APPROVAL_ARTIFACT_HEADER, serverId: serverIdB, sessionId: 'cmv06zc2b003itmv4tsr5fin7' },
    } satisfies DecryptedArtifact} />);
    const text = screen.getTextContent();
    expect(text).not.toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
    expect(text).not.toContain(t('detailPages.approval.sessionElsewhere'));
  });

  it('names the Workflow that asks and the start of the command it would run', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const { createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
    const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
    const { activateStorageAccountScope } = await import('@/dev/testkit/runtime/storageRuntime');
    const scope = { serverId: serverIdB, accountId: 'account' };
    const active = await activateStorageAccountScope(scope);
    try {
      const runId = '00000000-0000-4000-8000-000000000001';
      storage.setState({ machineListByServerId: { [serverIdB]: [createMachineFixture({ id: 'cloud-machine', metadata: {
        ...createMachineFixture().metadata!, displayName: 'cloud.local', host: 'cloud.local' } })] } });
      storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(createWorkflowRunSummaryFixture({ id: runId }),
        { kind: 'available', value: { title: 'Nightly release' } })], scope);
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'system' }, actionId: 'machines.command.run', summary: getActionSpec('machines.command.run').title,
        actionArgs: { command: 'npm run release -- --dry-run\necho done' },
        executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'workflowRun', runId,
          authorization: { principal: { kind: 'api', accountId: 'account', principalId: 'account', credentialId: 'workflow-pat' }, admittedPermissionCeiling: 'default' } },
        requestId: 'step-1', surface: 'cli', serverId: serverIdB, accountId: 'account', machineId: 'cloud-machine', actionId: 'machines.command.run' } });
      const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}} artifact={{ ...createApprovalArtifact(),
        header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }} />);
      const label = String(screen.findByTestId('inbox.approval.artifact-1')?.props.accessibilityLabel);
      expect(label).toContain('Nightly release');
      expect(label).toContain('npm run release -- --dry-run');
      expect(label).not.toContain('echo done');
      expect(label).not.toContain('cloud.local');
    } finally { await active.dispose(); }
  });

  describe('several requests of one Session', () => {
    const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.opencode', localId: 'opencode' } };
    const readRow = async (actionId: string, actionArgs: unknown) => {
      const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
      const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent', sessionId: 'session-1' }, actionId, actionArgs, summary: getActionSpec(actionId as ActionId).title,
        executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 }, requestId: 'ask',
          surface: 'agent', serverId: serverIdB, actionId, sessionId: 'session-1' } });
      const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}} artifact={{ ...createApprovalArtifact(),
        header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) }} />);
      return { text: screen.getTextContent(), label: String(screen.findByTestId('inbox.approval.artifact-1')?.props.accessibilityLabel) };
    };

    it('tells new Sessions apart by their title, else the start of their first message', async () => {
      const start = (extra: object) => readRow('session.spawn_new', { executionTarget: { serverId: serverIdB, machineId: 'machine-1' },
        directory: { kind: 'path', path: '/work/app' }, agentTarget, ...extra });
      const titled = await start({ title: 'Repair sign-in', initialInput: { text: 'Read the log first' } });
      const untitled = await start({ initialInput: { text: '\n## Write the *release* notes\nThen stop.' } });
      const bare = await start({});

      expect(titled.text).toContain('Repair sign-in');
      expect(titled.label).toContain('Repair sign-in');
      expect(titled.text).not.toContain('Read the log first');
      expect(untitled.text).toContain('Write the release notes');
      expect(untitled.text).not.toContain('Then stop.');
      // Nothing of its own to say: the row reads as it does without either.
      expect(bare.text).toContain('Secondary Home session');
      expect(new Set([titled.text, untitled.text, bare.text]).size).toBe(3);
    });

    it.each([
      ['session.message.send', { sessionId: 'session-1', message: 'Stop the build\nplease' }, 'Stop the build'],
      ['session.input.handoff', { v: 1, sessionChoice: { kind: 'existing', session: 'session-1' }, delivery: 'send',
        input: { text: 'Build the relay page\nplease' }, idempotencyKey: 'build-1' }, 'Build the relay page'],
      ['execution.run.start', { sessionId: 'session-1', intent: 'delegate', backendTarget: agentTarget, instructions: 'Find the slow query',
        permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded', ioMode: 'request_response' }, 'Find the slow query'],
      ['execution.run.start', { sessionId: 'session-1', intent: 'delegate', backendTarget: agentTarget, instructions: 'Find the slow query',
        display: { title: 'Query hunt' }, permissionMode: 'read_only', retentionPolicy: 'ephemeral', runClass: 'bounded',
        ioMode: 'request_response' }, 'Query hunt'],
      ['execution.run.send', { sessionId: 'session-1', runId: 'run-1', message: 'Look at the index too' }, 'Look at the index too'],
      ['subagents.delegate.start', { sessionId: 'session-1', backendTargetKeys: ['agent:opencode'], instructions: 'Sort the imports' }, 'Sort the imports'],
      ['review.start', { sessionId: 'session-1', reviewers: [], instructions: 'Read the sign-in change', changeType: 'uncommitted',
        base: { kind: 'none' } }, 'Read the sign-in change'],
      ['workflow.run.start', { runId: '00000000-0000-4000-8000-000000000001', source: { kind: 'saved', definitionId: 'fix-issue', revision: 1 },
        inputs: { repository: 'acme/app', issue: 123 } }, 'acme/app · 123'],
      ['workflow.run.start', { runId: '00000000-0000-4000-8000-000000000001', metadata: { title: 'Nightly check' },
        source: { kind: 'inline', definition: { blocks: [{ id: 'a', kind: 'prompt', prompt: 'Hello' }] } } }, 'Nightly check'],
    ])('says what a %s request is about', async (actionId, actionArgs, lead) => {
      const row = await readRow(actionId, actionArgs);
      expect(row.text).toContain(lead);
      expect(row.label).toContain(lead);
      expect(row.text).not.toContain('please');
    });
  });

  it('says the asking Session once when the title already names it', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, actionId: 'session.manager.set', summary: 'Set Session lead',
      actionArgs: { sessionId: 'session-1', leadSessionId: null, expectedLeadSessionId: null },
      executionOriginV1: { v: 1, authority: 'account_automation', caller: { kind: 'host' }, requestId: 'lead-once',
        surface: 'cli', serverId: serverIdB, actionId: 'session.manager.set', sessionId: 'session-1' } });
    const artifact: DecryptedArtifact = { ...createApprovalArtifact(),
      header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) };
    const screen = await renderScreen(<ApprovalInboxCard artifact={artifact} onPress={() => {}} />);
    // The session is the request's own subject (its title) and also the one that asked: one mention.
    expect(screen.getTextContent().split('Secondary Home session')).toHaveLength(2);
    expect(String(screen.findByTestId(`inbox.approval.${artifact.id}`)?.props.accessibilityLabel))
      .toContain(t('inbox.work.rows.approvalNeeded'));
  });

  it('uses the approval Home when another Home has the same Session id', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        ...APPROVAL_ARTIFACT_HEADER,
        serverId: serverIdB,
      },
    } satisfies DecryptedArtifact;

    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={artifact}
        onPress={() => {}}
      />,
    );

    expect(screen.getTextContent()).toContain('Secondary Home session');
    expect(screen.getTextContent()).not.toContain('Repo session');
    expect(screen.getTextContent()).not.toContain('/Users/secondary/repo');
  });

  it('finds the asking session through the Home identity when the request recorded another device’s Home id', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const artifact = {
      ...createApprovalArtifact(),
      header: {
        ...APPROVAL_ARTIFACT_HEADER,
        // The asking device's own profile id for the Home, unknown on this device.
        serverId: 'creator-local-home',
        serverIdentityId: 'srv_approval_home_b',
      },
    } satisfies DecryptedArtifact;
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={artifact}
        onPress={() => {}}
      />,
    );

    expect(screen.getTextContent()).toContain('Secondary Home session');
    expect(screen.getTextContent()).not.toContain(
      'inbox.work.rows.approvalNeeded',
    );
  });

  it('does not synthesize Home-wide freshness in approval context', async () => {
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const screen = await renderScreen(
      <ApprovalInboxCard
        artifact={
          {
            ...createApprovalArtifact(),
            header: { ...APPROVAL_ARTIFACT_HEADER, serverId: serverIdB },
          } satisfies DecryptedArtifact
        }
        onPress={() => {}}
        nowMs={1_081_000}
      />,
    );

    expect(screen.getTextContent()).not.toContain('Offline');
    expect(screen.getTextContent()).not.toContain('Last updated');
  });

  it('names a locked qualified Session by where it lives without exposing cached private metadata', async () => {
    const previous = storage.getState().sessionListRowsByServerId;
    const locked = createSessionFixture({
      id: 'session-1',
      serverId: serverIdB,
      encryptionMode: 'e2ee',
      encryptedContentAvailability: 'encrypted_access_pending',
      metadata: {
        name: 'Private cached Inbox title',
        path: '/Users/private/inbox-secret',
        host: 'secondary.local',
        homeDir: '/Users/private',
        machineId: 'machine-secondary',
      },
    });
    storage.setState({ sessionListRowsByServerId: { [serverIdB]: {
      [locked.id]: buildSessionListRenderableFromSession(locked),
    } } });
    try {
      const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
      const screen = await renderScreen(
        <ApprovalInboxCard
          artifact={
            {
              ...createApprovalArtifact(),
              header: { ...APPROVAL_ARTIFACT_HEADER, serverId: serverIdB },
            } satisfies DecryptedArtifact
          }
          onPress={() => {}}
        />,
      );

      expect(screen.getTextContent()).not.toContain(
        'Private cached Inbox title',
      );
      expect(screen.getTextContent()).not.toContain('inbox-secret');
      // A locked session reads by where it lives.
      expect(screen.getTextContent()).toContain(t('detailPages.approval.sessionOnHome', { home: 'Home B' }));
    } finally {
      storage.setState({ sessionListRowsByServerId: previous });
    }
  });

  it('never says a second opinion it can post again has not started', async () => {
    const approval = createApprovedSecondOpinionFixture();
    const header = buildApprovalRequestArtifactHeaderV1(approval);
    const { ApprovalInboxCard } = await import('./ApprovalInboxCard');
    const screen = await renderScreen(<ApprovalInboxCard onPress={() => {}}
      artifact={{ ...createApprovalArtifact(), header, rawHeader: header, body: JSON.stringify(approval) } satisfies DecryptedArtifact} />);
    expect(screen.getTextContent()).not.toContain(t('approvals.approvedNotStarted'));
    expect(screen.getTextContent()).toContain(t('errors.scmOutcomeUnknown'));
  });
});
