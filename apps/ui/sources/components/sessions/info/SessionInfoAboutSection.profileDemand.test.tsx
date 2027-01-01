import * as React from 'react';
import 'fake-indexeddb/auto';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createProfileCatalogHttpResponse, installNewSessionScreenModelCommonModuleMocks } from '@/components/sessions/new/hooks/newSessionScreenModelTestHelpers';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionStartProvenanceV1, SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';
import type { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import type { ConnectedServiceBindingSelectionV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { PROFILE_ROWS_ROUTE_V1 } from '@happier-dev/protocol/profiles/profileRecordV1';

installNewSessionScreenModelCommonModuleMocks();
const network = await installSessionOpsNetworkBoundary();
await loadSyncSingletonForTests();
const { storage } = await import('@/sync/domains/state/storage');
const { upsertAndActivateServer } = await import('@/sync/domains/server/serverRuntime');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { getProfileCatalogSnapshot } = await import('@/sync/store/settings/profileCatalogSnapshot');
const { t } = await import('@/text');
const { AuthProvider } = await import('@/auth/context/AuthContext');
const { profileDefaults } = await import('@/sync/domains/profiles/profile');
const { SessionInfoAboutSection } = await import('./SessionInfoAboutSection');
const { joinHappierFacts } = await import('@happier-dev/plugin-ui/presentation');
const { SessionInfoStartedWithSection } = await import('./SessionInfoStartedWithSection');

afterEach(async () => { standardCleanup(); await disconnectActiveServerConnection(); });
afterAll(() => network.dispose());

it('reads Profiles only when About displays an addressed profile, and resumes on demand', async () => {
    storage.setState(storage.getInitialState(), true);
    const home = await network.addHome('https://info-profile-demand.test', 'owner');
    network.setHttpResponder(async input => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        // The real catalog reader discovers shared profile Artifacts through this HTTP boundary.
        if (path === '/v1/artifacts') return Response.json({ items: [], hasUnclassified: false,
            coverage: { status: 'complete', unclassifiedCount: 0 } });
        const profile = { id: 'my-profile', name: 'My profile' };
        return createProfileCatalogHttpResponse(path, { profiles: [profile], profileEnabledById: {} });
    });
    await upsertAndActivateServer({ serverUrl: home.serverUrl });
    await restoreConnectionToActiveServer({ token: home.token });
    const scope = { serverId: home.id, accountId: 'owner' };
    await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual(scope));
    const session = createSessionFixture({ id: 'info-profile-demand', serverId: home.id });
    const tree = (profileId?: string | null) => <SessionInfoAboutSection
        session={session} metadata={{ ...session.metadata!, profileId }} serverId={home.id}
        agentId={null} agentTitle={null} providerDisplayName="Agent" isConnected={false} isCliOutdated={false}
        vendorResumeId={null} vendorResumeLabel={null} executionMachineId={null} executionMachineLabel={null}
        showUsage={false} />;
    const reads = () => network.httpRequests.filter(({ url, method }) => method === 'GET'
        && new URL(url).pathname === PROFILE_ROWS_ROUTE_V1).length;
    const screen = await renderScreen(tree('my-profile'));
    expect(reads()).toBe(0);
    await screen.update(tree());
    await screen.update(tree(null));
    await screen.update(tree(''));
    expect(reads()).toBe(0);
    await screen.update(tree('my-profile'));
    expect(reads()).toBe(0);
    await screen.pressByTestIdAsync('session-info-about-more');
    await vi.waitFor(() => expect(getProfileCatalogSnapshot(scope)?.catalog,
        JSON.stringify(network.httpRequests.map(({ method, url }) => ({ method, path: new URL(url).pathname }))))
        .toMatchObject({ status: 'ready' }));
    // Active transfer fixtures also run the catalog owner's source-cleanup readback.
    // The displayed name proves real acquisition; the zero counts above enforce demand.
    expect(screen.getTextContent()).toContain('My profile');
    await screen.unmount();
});

it.each(['Started with', 'About'] as const)('shows the Session Home’s Preset in %s with another Home in front', async section => {
    storage.setState(storage.getInitialState(), true);
    network.resetRequests();
    const front = await network.addHome('https://info-profile-front.test', 'front-owner');
    const other = await network.addHome('https://info-profile-other.test', 'other-owner');
    const profileId = 'same-profile';
    network.setHttpResponder(async input => {
        const url = new URL(String(input));
        if (url.pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (url.pathname === '/v1/artifacts') return Response.json({ items: [], hasUnclassified: false,
            coverage: { status: 'complete', unclassifiedCount: 0 } });
        const profile = { id: profileId, name: url.origin === front.serverUrl ? 'Front Preset' : 'Session Preset' };
        return createProfileCatalogHttpResponse(url.pathname, { profiles: [profile], profileEnabledById: {} });
    });
    await upsertAndActivateServer({ serverUrl: front.serverUrl });
    await restoreConnectionToActiveServer({ token: front.token });
    await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual({ serverId: front.id, accountId: front.accountId }));

    const session = createSessionFixture({ id: 'info-profile-other-session', serverId: other.id });
    const metadata = { ...session.metadata!, profileId, sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'account', creationKey: 'info-profile-other-session' },
        recipe: { execution: { machineId: 'm1', directory: { kind: 'path', path: '/srv/code/repo' } },
            organization: { folderId: null, tagIds: [] },
            profileId,
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
    }) } as ReturnType<typeof readSessionOwnerMetadataView>;
    const screen = await renderScreen(section === 'Started with'
        ? <SessionInfoStartedWithSection session={session} metadata={metadata} serverId={other.id} />
        : <SessionInfoAboutSection
            session={session} metadata={metadata} serverId={other.id}
            agentId="codex" agentTitle="Codex" providerDisplayName="Codex" isConnected={false} isCliOutdated={false}
            vendorResumeId={null} vendorResumeLabel={null} executionMachineId={null} executionMachineLabel={null}
            showUsage={false} />);
    if (section === 'About') await screen.pressByTestIdAsync('session-info-about-more');

    await vi.waitFor(() => expect(screen.getTextContent()).toContain('Session Preset'));
    expect(screen.getTextContent()).not.toContain('Front Preset');
    await screen.unmount();
});

it.each([
    ['an earlier version', 2, true], ['today’s version', 3, false], ['no version', undefined, false],
] as const)('says that the Session started with an earlier version of its Preset only when it kept one: %s', async (_name, record, earlier) => {
    storage.setState(storage.getInitialState(), true);
    network.resetRequests();
    const home = await network.addHome(`https://info-profile-version-${record ?? 'none'}.test`, 'version-owner');
    const profileId = 'changed-profile';
    const preset = { id: profileId, name: 'Today' };
    network.setHttpResponder(async input => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/artifacts') return Response.json({ items: [], hasUnclassified: false,
            coverage: { status: 'complete', unclassifiedCount: 0 } });
        const answer = createProfileCatalogHttpResponse(path, { profiles: [preset], profileEnabledById: {} });
        if (answer === null || path !== PROFILE_ROWS_ROUTE_V1) return answer;
        // Somebody saved the Preset twice since its first version.
        const body = await answer.json();
        return Response.json({ ...body, rows: body.rows.map((row: object) => ({ ...row, revision: 3 })) });
    });
    await upsertAndActivateServer({ serverUrl: home.serverUrl });
    await restoreConnectionToActiveServer({ token: home.token });
    await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual({ serverId: home.id, accountId: home.accountId }));
    const session = createSessionFixture({ id: 'info-profile-version', serverId: home.id });
    const metadata = { ...session.metadata!, profileId,
        work: { sessionStartProvenanceV1: { target: 'preset', profileId, ...(record === undefined ? {} : { profileRevision: { record } }) } },
        sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'account', creationKey: 'info-profile-version' },
            recipe: { execution: { machineId: 'm1', directory: { kind: 'path', path: '/srv/code/repo' } },
                organization: { folderId: null, tagIds: [] }, profileId,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } },
        }) } as ReturnType<typeof readSessionOwnerMetadataView>;
    const screen = await renderScreen(<><SessionInfoStartedWithSection session={session} metadata={metadata} serverId={home.id} />
        <SessionInfoAboutSection
            session={session} metadata={metadata} serverId={home.id}
            agentId="codex" agentTitle="Codex" providerDisplayName="Codex" isConnected={false} isCliOutdated={false}
            vendorResumeId={null} vendorResumeLabel={null} executionMachineId={null} executionMachineLabel={null}
            showUsage={false} /></>);
    await screen.pressByTestIdAsync('session-info-about-more');
    const presetLine = () => screen.getTextContent(screen.findByTestId('session-info-started-with:preset')!);
    await vi.waitFor(() => expect(presetLine()).toContain('Today'));
    const words = t('sessionInfo.presetEarlierVersion', { name: 'Today' });
    expect(presetLine().includes(words)).toBe(earlier);
    // The Preset line, the Agent's source and About's own line: one sentence everywhere.
    expect(screen.getTextContent().split(words).length - 1).toBe(earlier ? 3 : 0);
    await screen.unmount();
});

it('shows what the Session started with in the lines from before Send, and only the values when no source was recorded', async () => {
    storage.setState(storage.getInitialState(), true);
    const session = createSessionFixture({ id: 'started-with', serverId: 'started-with-home' });
    const settings: SessionStartSettingsV1 = { coordinationHelperQuietReport: { value: { afterMinutes: 30 }, source: 'request' } };
    const tree = (
        work?: Readonly<{ sessionStartProvenanceV1: SessionStartProvenanceV1; sessionStartSettingsV1?: SessionStartSettingsV1 }>,
        permission: string | null = 'read-only',
        currentAgent: 'codex' | 'claude' = 'codex',
    ) => <SessionInfoStartedWithSection
        session={session} metadata={{ ...session.metadata!, agent: currentAgent, ...(work ? { work } : {}), sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
            identity: { callerCreationNamespace: 'account', creationKey: 'started-with' },
            recipe: { execution: { machineId: 'm1', directory: { kind: 'path', path: '/srv/code/repo' } }, organization: { folderId: null, tagIds: [] },
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                requestedPermissionMode: permission },
        }) } as ReturnType<typeof readSessionOwnerMetadataView>} serverId="started-with-home" />;
    const screen = await renderScreen(tree({ sessionStartProvenanceV1: { target: 'project', permission: 'composer', directory: 'none' },
        sessionStartSettingsV1: settings }));
    // Read without opening anything: the section says since when the values counted.
    expect(screen.getTextContent()).toContain(t('newSession.startAs.startedWithHint'));
    // The settings of that start are rows of the same section.
    expect(screen.findByTestId('session-info-started-with-setting-coordinationHelperQuietReport')).toBeTruthy();
    expect(screen.getTextContent()).toContain(t('leveledSettings.place.request'));
    const line = (id: string) => screen.getTextContent(screen.findByTestId(`session-info-started-with:${id}`)!);
    expect(line('agent')).toContain(t('newSession.startAs.source.project'));
    expect(line('permission')).toContain(t('newSession.startAs.source.yours'));
    expect(line('folder')).toMatch(/repo$/);
    expect(line('folder')).not.toContain('/srv');
    expect(screen.findAllByProps({ accessibilityLabel: 'repo, /srv/code/repo' })).not.toHaveLength(0);
    const permission = line('permission').replace(t('newSession.startAs.source.yours'), '').trim();

    await screen.update(tree());
    expect(line('permission')).toBe(permission);
    expect(screen.getTextContent()).not.toContain(t('newSession.startAs.source.yours'));

    // A permission nobody set still shows what applied, as before Send.
    await screen.update(tree({ sessionStartProvenanceV1: { target: 'project', permission: 'none' } }, null));
    expect(line('permission')).toContain(t('agentInput.codexPermissionMode.default'));
    await screen.update(tree(undefined, 'read-only', 'claude'));
    expect(line('agent')).toContain('Codex');
    expect(line('agent')).not.toContain('Claude Code');
    await screen.unmount();

    // A Session that kept only its settings shows them.
    const settingsOnly = await renderScreen(<SessionInfoStartedWithSection session={session}
        metadata={{ ...session.metadata!, work: { sessionStartSettingsV1: settings } } as ReturnType<typeof readSessionOwnerMetadataView>}
        serverId="started-with-home" />);
    expect(settingsOnly.findByTestId('session-info-started-with-setting-coordinationHelperQuietReport')).toBeTruthy();
    expect(settingsOnly.findByTestId('session-info-started-with:agent')).toBeNull();
    await settingsOnly.unmount();

    const unrecorded = await renderScreen(<SessionInfoStartedWithSection session={session} metadata={session.metadata as ReturnType<typeof readSessionOwnerMetadataView>}
        serverId="started-with-home" />);
    expect(unrecorded.findByTestId('session-info-started-with.section')).toBeNull();
    await unrecorded.unmount();
});

it('says at Folder that the start went on in an existing copy, with what was known of it then', async () => {
    storage.setState(storage.getInitialState(), true);
    const session = createSessionFixture({ id: 'started-in-copy', serverId: 'started-in-copy-home' });
    const workspace = (workspaceId: string) => ({ serverId: 'started-in-copy-home', workspaceId, machineId: 'm1', rootPath: `/srv/${workspaceId}` });
    const revision = 'a1b2c3d4e5f60718293a4b5c6d7e8f9001122334';
    const tree = (existingCopy?: Readonly<{ revision: string | null; localChangeCount: number | null }>) => <SessionInfoStartedWithSection
        session={session} serverId="started-in-copy-home" metadata={{ ...session.metadata!,
            work: { sessionStartProvenanceV1: { target: 'project', directory: 'composer' } },
            sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
                identity: { callerCreationNamespace: 'account', creationKey: 'started-in-copy' },
                recipe: { execution: { machineId: 'm1', directory: { kind: 'path', path: '/srv/repo' } }, organization: { folderId: null, tagIds: [] },
                    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
                    projectFilesOrigin: { sourceWorkspace: workspace('repo'), targetWorkspace: workspace('copy'), ...(existingCopy ? { existingCopy } : {}) } },
            }) } as ReturnType<typeof readSessionOwnerMetadataView>} />;
    const screen = await renderScreen(tree());
    const line = (id: string) => screen.getTextContent(screen.findByTestId(`session-info-started-with:${id}`)!);
    const words = t('sessionInfo.existingCopy');
    const source = t('newSession.startAs.source.yours');
    expect(line('folder')).toContain(source);
    expect(screen.getTextContent()).not.toContain(words);

    const commit = t('settingsPlugins.gitInstall.commit', { commit: 'a1b2c3d' });
    const files = (count: number) => t('projects.localChanges.filesNotCommitted', { count });
    const none = t('sessionInfo.existingCopyNoChanges');
    for (const [existingCopy, known] of [
        [{ revision, localChangeCount: 2 }, [files(2), commit]],
        [{ revision, localChangeCount: 0 }, [none, commit]],
        [{ revision, localChangeCount: null }, [commit]],
        [{ revision: null, localChangeCount: 1 }, [files(1)]],
    ] as const) {
        await screen.update(tree(existingCopy));
        expect(line('folder')).toContain(source);
        expect(line('folder').endsWith(joinHappierFacts(words,
            t('sessionInfo.existingCopyAtStart', { facts: joinHappierFacts(...known) })))).toBe(true);
    }
    // Nothing could be read of it: the line says that much and no more.
    await screen.update(tree({ revision: null, localChangeCount: null }));
    expect(line('folder').endsWith(words)).toBe(true);
    await screen.unmount();
});

it('names to the Session’s owner the connected account it started with, and has no line for the Agent’s own sign-in', async () => {
    storage.setState(storage.getInitialState(), true);
    network.resetRequests();
    const home = await network.addHome('https://started-account.test', 'started-account');
    const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
    const key = 'happier.agent.claude/anthropic';
    const profile = AccountProfileSchema.parse({ id: home.accountId, connectedAccountsV4: [{
        ref: { service, accountId: 'work' }, status: 'connected', authenticationModeId: 'oauth', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_0123456789abcdefghijkl', configurationReady: true, configurationRevision: null, scopes: [], displayName: 'Harbor work' }] });
    network.setHttpResponder(async input => {
        const path = new URL(String(input)).pathname;
        if (path === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/profile') return Response.json(profile);
        return createProfileCatalogHttpResponse(path, { profiles: [], profileEnabledById: {} });
    });
    await upsertAndActivateServer({ serverUrl: home.serverUrl });
    await restoreConnectionToActiveServer({ token: home.token });
    await vi.waitFor(() => expect(storage.getState().settingsScope).toEqual({ serverId: home.id, accountId: home.accountId }));
    await act(async () => storage.getState().applyProfile({ ...profileDefaults, ...profile }));
    const tree = (own: boolean, binding: ConnectedServiceBindingSelectionV2) => {
        const session = createSessionFixture({ id: 'started-account', serverId: home.id, ...(own ? {} : { accessLevel: 'view' as const }) });
        return <AuthProvider initialCredentials={{ token: home.token }}><SessionInfoStartedWithSection session={session} serverId={home.id}
            metadata={{ ...session.metadata!, work: { sessionStartProvenanceV1: { target: 'project', model: 'composer' } },
                sessionCreationCorrespondenceV1: buildSessionCreationCorrespondence({
                    identity: { callerCreationNamespace: 'account', creationKey: 'started-account' },
                    recipe: { execution: { machineId: 'm1', directory: { kind: 'path', path: '/srv/code/repo' } }, organization: { folderId: null, tagIds: [] },
                        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
                        connectedServices: { v: 2, bindingsByServiceId: { [key]: binding } } },
                }) } as ReturnType<typeof readSessionOwnerMetadataView>} /></AuthProvider>;
    };
    const connected = { source: 'connected', selection: 'profile', profileId: 'work' } as const;
    const screen = await renderScreen(tree(true, connected));
    const account = () => screen.findByTestId('session-info-started-with:account');
    await vi.waitFor(() => expect(account() && screen.getTextContent(account()!)).toContain('Harbor work'));
    // Nothing recorded who chose the account, so the line says nothing about that.
    expect(screen.getTextContent(account()!)).toMatch(/Harbor work$/);
    await screen.update(tree(true, { source: 'native' }));
    expect(account()).toBeNull();
    await screen.update(tree(false, connected));
    expect(account()).toBeNull();
    await screen.unmount();
});
