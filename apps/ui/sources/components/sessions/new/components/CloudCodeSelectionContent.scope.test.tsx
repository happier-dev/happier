import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storage';
import { profileDefaults } from '@/sync/domains/profiles/profile';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { CONNECTED_PRESENTATION_ROWS_ROUTE_V1 } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { setWorkflowProjectFilesSource } from '@/sync/domains/workflows/workflowProjectTarget';
import { githubRepositorySelector } from '@/components/projects/sources/githubRepositoryDirectory';
import { pushRuntimeFetchOverlay } from '@/utils/system/runtimeFetch';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';

installNewSessionComponentsCommonModuleMocks();
const { CloudCodeSelectionContent } = await import('./CloudCodeSelectionContent');
const { SelectionList } = await import('@/components/ui/selectionList');
const { TextInput } = await import('@/components/ui/text/Text');

afterEach(async () => { await standardCleanup(); storage.setState({ profileScope: null, profile: profileDefaults }); });

it('does not show the active Home repositories when the target Home has no resolved Account scope', async () => {
    storage.setState({ profileScope: { serverId: 'active-home', accountId: 'account-a' }, profile: {
        ...profileDefaults, id: 'account-a', connectedAccountsV4: [{
            ref: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'personal' },
            displayName: 'Personal GitHub', status: 'connected',
            authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv', scopes: [],
        }],
    } });
    const screen = await renderScreen(<CloudCodeSelectionContent scope={null} projects={[]} selected={null}
        onSelectRepository={() => {}} onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
    const picker = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker');
    expect(picker?.props.rootStep.sections.map((section: { id: string }) => section.id))
        .toEqual(['projects', 'other-code']);
    await screen.unmount();
});

it('copies a non-repository Project folder from a selected background Home through its scoped Project reader', async () => {
    const saved = vi.fn();
    let targetHomeId = '';
    const targetAccount = { ref: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
        accountId: 'target-github' }, displayName: 'Target GitHub', status: 'connected' as const,
        authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null, scopes: [],
        revisionSemantics: 'legacy_unfenced' as const, credentialRevision: null };
    const activeAccount = { ref: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' },
        accountId: 'active-github' }, displayName: 'Active GitHub', status: 'connected' as const,
        authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null, scopes: [],
        revisionSemantics: 'legacy_unfenced' as const, credentialRevision: null };
    const homes = await serveAccountHomes({ homes: [
        { key: 'target', serverUrl: 'https://code-target.test', accountId: 'target-account',
            profile: { connectedAccountsV4: [targetAccount] } },
        { key: 'active', serverUrl: 'https://code-active.test', accountId: 'active-account',
            profile: { connectedAccountsV4: [activeAccount] } },
    ], route: request => request.path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1 && request.home === 'target'
        ? Response.json({ status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [
            { v: 1, subject: { kind: 'account', account: targetAccount.ref }, label: 'My own name' }] } } })
        : request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`
        ? Response.json(createPlainProjectAccountRowListFixture({ workspaceRefs: request.home === 'target' ? [{
            id: 'target-notes', serverId: targetHomeId, machineId: 'target-machine', rootPath: '/srv/Notes',
            label: 'Notes', createdAtMs: 1,
        }] : [] })) : undefined });
    try {
        targetHomeId = homes.homes.target!.id;
        const scope = { serverId: homes.homes.target!.id, accountId: 'target-account' };
        storage.setState({ profileScope: { serverId: homes.homes.active!.id, accountId: 'active-account' },
            profile: { ...profileDefaults, id: 'active-account', connectedAccountsV4: [activeAccount] } });
        const current = { machineId: 'active-machine', directory: '/old', sessionPlacement: {
            kind: 'preset' as const, homeId: scope.serverId, presetId: 'cloud', projectFiles: { kind: 'none' as const },
        } };
        const screen = await renderScreen(<CloudCodeSelectionContent scope={scope} projects={[]} selected={null}
            onSelectRepository={() => {}} onSelectFolder={choice => saved(setWorkflowProjectFilesSource(current, choice.workspaceRef))}
            onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
        const picker = await vi.waitFor(() => {
            const current = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker');
            expect(current?.props.rootStep.sections.map((section: { id: string }) => section.id).join(',')).toContain('github:0:first');
            return current!;
        });
        const github = picker.props.rootStep.sections.find((candidate: { id: string }) => candidate.id === 'github:0:first');
        if (github?.kind !== 'dynamic') throw new Error('Expected selected Home GitHub account group');
        expect(github.resolverKey).toContain('target-github');
        expect(github.resolverKey).not.toContain('active-github');
        await vi.waitFor(() => expect(screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker')
            ?.props.rootStep.sections.find((candidate: { id: string }) => candidate.id === 'github:0:first').title).toContain('My own name'));
        expect(homes.httpRequests.filter(request => request.home === 'target' && request.path === CONNECTED_PRESENTATION_ROWS_ROUTE_V1)).toHaveLength(1);
        expect(homes.httpRequests.filter(request => request.home === 'target' && request.path === '/v1/account/profile')).toHaveLength(1);
        const section = picker?.props.rootStep.sections.find((candidate: { id: string }) => candidate.id === 'background-home-folders');
        expect(section?.kind).toBe('dynamic');
        const options = await section!.resolve('', new AbortController().signal);
        await act(async () => { options.options[0]?.onSelect?.(); });
        expect(saved).toHaveBeenLastCalledWith({ machineId: 'target-machine', directory: '/srv/Notes',
            workspaceRefId: 'target-notes', sessionPlacement: { kind: 'preset', homeId: scope.serverId, presetId: 'cloud',
                projectFiles: { kind: 'copy_once' }, projectFilesSource: {
                    target: { serverId: scope.serverId, machineId: 'target-machine' }, directory: '/srv/Notes',
                } } });
        await screen.unmount();
    } finally { await homes.dispose(); }
});

it('can choose a pasted public repository while the App directory is rate limited', async () => {
    const homes = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: 'https://code-public.test', accountId: 'person', serverIdentityId: 'srv_code_public' }],
        route: request => request.path === '/v1/identity/github-apps/clone-sources/list'
            ? Response.json({ error: 'github_rate_limited' }, { status: 429 })
            : request.path === '/v1/machines' ? Response.json([]) : undefined,
    });
    try {
        const scope = { serverId: homes.homes.home!.id, accountId: 'person' };
        storage.setState({ profileScope: scope, profile: { ...profileDefaults, id: 'person' } });
        await publishMachineInventoryForTest(scope, []);
        const selected = vi.fn();
        const screen = await renderScreen(<CloudCodeSelectionContent scope={scope} projects={[]} selected={null}
            onSelectRepository={selected} onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
        await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:paste-address');
        const field = (label: string) => screen.findAllByType(TextInput).find(node => node.props.accessibilityLabel === label);
        await act(async () => { field('projects.sources.address')!.props.onChangeText('https://github.com/acme/public'); });
        await act(async () => { field('projects.sources.address')!.props.onSubmitEditing(); });
        const id = 'address:acme/public';
        const publicId = `cloud-code-picker:project-account:${id}:option:project-public:${id}`;
        await vi.waitFor(() => {
            expect(screen.findByTestId(`cloud-code-picker:section:project-sources:${id}:error:retry`), JSON.stringify(screen.getTextContent())).not.toBeNull();
            expect(screen.findByTestId(publicId)).not.toBeNull();
        });
        expect(selected).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync(publicId);
        await act(async () => { field('projects.sources.defaultRef')!.props.onChangeText('main'); });
        await act(async () => { field('projects.sources.defaultRef')!.props.onSubmitEditing(); });
        expect(selected).toHaveBeenCalledWith(expect.objectContaining({
            source: expect.objectContaining({ repository: expect.objectContaining({ nameWithOwner: 'acme/public' }) }),
            branch: 'main',
        }));
        expect(selected.mock.lastCall?.[0]).not.toHaveProperty('gitAccount');
        expect(selected.mock.lastCall?.[0]).not.toHaveProperty('gitHubApp');
        await screen.unmount();
    } finally { await homes.dispose(); }
});

it('recovers the background Home Project repository through the child Retry', async () => {
    const targetUrl = 'https://code-retry-target.test';
    const appPath = '/v1/identity/github-apps/clone-sources/list';
    const homes = await serveAccountHomes({
        homes: [
            { key: 'target', serverUrl: targetUrl, accountId: 'target-person' },
            { key: 'active', serverUrl: 'https://code-retry-active.test', accountId: 'active-person' },
        ],
        route: request => request.path === appPath && request.home === 'target'
            ? Response.json(JSON.stringify(request.body).includes('installations')
                ? { kind: 'installations', installations: [{ id: 'target-app', owner: { kind: 'home' },
                    githubOrganizationLogin: 'Target', githubAppSlug: 'target' }] }
                : { kind: 'repositories', repositories: [{ id: 1, nameWithOwner: 'target/repo', defaultBranch: 'main', private: true }], nextPage: null })
            : undefined,
    });
    let targetProfileReads = 0;
    const firstProfile = createDeferred<Response>();
    const refreshedProfile = createDeferred<void>();
    const profileFailure = () => Response.json({ error: 'profile_unavailable' }, { status: 422 });
    let retryRequested = false;
    const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin === targetUrl && url.pathname === '/v1/account/profile') {
            targetProfileReads += 1;
            if (targetProfileReads === 1) return firstProfile.promise;
            if (!retryRequested) return profileFailure();
            await refreshedProfile.promise;
        }
        return next(input, init);
    });
    try {
        const scope = { serverId: homes.homes.target!.id, accountId: 'target-person' };
        storage.setState({
            profileScope: { serverId: homes.homes.active!.id, accountId: 'active-person' },
            profile: { ...profileDefaults, id: 'active-person', connectedAccountsV4: [{
                ref: { service: { pluginId: 'happier.scm.forge.github', localId: 'github-account' }, accountId: 'active-github' },
                displayName: 'Active GitHub', status: 'connected', authenticationModeId: 'oauth', configurationReady: true,
                configurationRevision: null, scopes: [], revisionSemantics: 'legacy_unfenced', credentialRevision: null,
            }] },
        });
        const selected = vi.fn();
        const close = vi.fn();
        const source = githubRepositorySelector('target/repo', 'main')!;
        const screen = await renderScreen(<CloudCodeSelectionContent scope={scope}
            projects={[{ id: 'retry-repo', label: 'Retry repository', source, branch: 'main' }]} selected={null}
            onSelectRepository={selected} onChangeBranch={() => {}} maxHeight={480} onRequestClose={close} />);
        const projectId = 'cloud-code-picker:cloud-code:option:project:retry-repo';
        await vi.waitFor(() => {
            expect(targetProfileReads).toBe(1);
            expect(screen.findByTestId(projectId)).not.toBeNull();
        });
        await screen.pressByTestIdAsync(projectId);
        const retryId = 'cloud-code-picker:section:project-sources:retry-repo:error:retry';
        await act(async () => { firstProfile.resolve(profileFailure()); });
        await vi.waitFor(() => expect(screen.findByTestId(retryId), JSON.stringify({ targetProfileReads, text: screen.getTextContent() })).not.toBeNull());
        expect(screen.findByTestId('cloud-code-picker:project-account:retry-repo:option:project-source:retry-repo:0')).not.toBeNull();
        expect(screen.findByTestId('cloud-code-picker:project-account:retry-repo:option:project-public:retry-repo')).not.toBeNull();
        expect(close).not.toHaveBeenCalled();
        const readsBeforeRetry = targetProfileReads;
        retryRequested = true;
        await screen.pressByTestIdAsync(retryId);
        await vi.waitFor(() => expect(targetProfileReads).toBeGreaterThan(readsBeforeRetry));
        expect(selected).not.toHaveBeenCalled();
        expect(homes.httpRequests.filter(request => request.path === appPath && JSON.stringify(request.body).includes('target/repo'))).toHaveLength(1);
        await act(async () => { refreshedProfile.resolve(); });
        await vi.waitFor(() => expect(selected, JSON.stringify(screen.getTextContent())).toHaveBeenCalledWith(expect.objectContaining({
            source, gitHubApp: { installationId: 'target-app', repositoryId: 1 },
        })));
        expect(homes.httpRequests.filter(request => request.path === appPath && JSON.stringify(request.body).includes('target/repo'))
            .map(request => [request.home, request.accountId])).toEqual([['target', 'target-person'], ['target', 'target-person']]);
        expect(close).toHaveBeenCalledTimes(1);
        await screen.unmount();
    } finally { restoreFetch(); await homes.dispose(); }
});

it('finds a private App repository by typing its full name from the installation', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://app-search-home.test', accountId: 'person' }],
        route: request => request.path === '/v1/identity/github-apps/clone-sources/list'
            ? Response.json(JSON.stringify(request.body).includes('installations')
                ? { kind: 'installations', installations: [{ id: 'acme', owner: { kind: 'home' }, githubOrganizationLogin: 'Acme', githubAppSlug: 'acme' }] }
                : { kind: 'repositories', nextPage: null, repositories: JSON.stringify(request.body).includes('Acme/secret')
                    ? [{ id: 17, nameWithOwner: 'Acme/secret', defaultBranch: 'main', private: true }] : [] })
            : undefined });
    try {
        const scope = { serverId: homes.homes.home!.id, accountId: 'person' };
        const selected = vi.fn();
        const screen = await renderScreen(<CloudCodeSelectionContent scope={scope} projects={[]} selected={null}
            onSelectRepository={selected} onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
        const installationId = 'cloud-code-picker:cloud-code:option:app-installation:acme';
        await vi.waitFor(() => expect(screen.findByTestId(installationId)).not.toBeNull());
        await screen.pressByTestIdAsync(installationId);
        const field = screen.findByTestId('cloud-code-picker:header:input');
        expect(field).not.toBeNull();
        await act(async () => { field!.props.onChangeText('Acme/secret'); });
        const repositoryId = 'cloud-code-picker:app-installation:acme:option:app:acme:17';
        await vi.waitFor(() => expect(screen.findByTestId(repositoryId)).not.toBeNull());
        await screen.pressByTestIdAsync(repositoryId);
        expect(selected).toHaveBeenCalledWith(expect.objectContaining({ gitHubApp: { installationId: 'acme', repositoryId: 17 } }));
        await screen.unmount();
    } finally { await homes.dispose(); }
});

it('says how to reach a private repository of a GitHub App when the Home lists none', async () => {
    const homes = await serveAccountHomes({ homes: [{ key: 'home', serverUrl: 'https://app-home.test', accountId: 'person' }],
        route: request => request.path === '/v1/identity/github-apps/clone-sources/list'
            ? Response.json(JSON.stringify(request.body ?? '').includes('installations')
                ? { kind: 'installations', installations: [{ id: 'acme', owner: { kind: 'home' }, githubOrganizationLogin: 'Acme', githubAppSlug: 'acme' }] }
                : { kind: 'repositories', repositories: [], nextPage: null }) : undefined });
    try {
        const scope = { serverId: homes.homes.home!.id, accountId: 'person' };
        const screen = await renderScreen(<CloudCodeSelectionContent scope={scope} projects={[]} selected={null}
            onSelectRepository={() => {}} onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
        const picker = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker')!;
        const signal = new AbortController().signal;
        const apps = picker.props.rootStep.sections.find((section: { id: string }) => section.id === 'github-app-installations');
        const installation = (await apps.resolve('', signal)).options[0].openStep.sections[0];
        expect(await installation.resolve('', signal)).toEqual({ options: [], emptyHint: 'projects.open.githubPrivateByName' });
        expect(await installation.resolve('secr', signal)).toEqual({ options: [], emptyHint: 'projects.open.githubPrivateByName' });
        expect(await installation.resolve('Acme/secret', signal)).toEqual({ options: [], emptyHint: 'projects.open.githubAccountNeeded' });
        await screen.unmount();
    } finally { await homes.dispose(); }
});

it.each([
    { failedDirectory: 'App', availableDirectory: 'connected Account' },
    { failedDirectory: 'connected Account', availableDirectory: 'App' },
])('can choose a saved Project from the $availableDirectory when the $failedDirectory fails', async ({ failedDirectory }) => {
    const { createProviderSettingsHarness, createProviderSettingsAccountHarness, installProviderSettingsRpcBoundary } =
        await import('@/dev/testkit/harness/providerSettingsHarness');
    const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
    const { createMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
    const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
    const { RPC_METHODS } = await import('@happier-dev/protocol/rpc/methods');
    const { definePlugin } = await import('@happier-dev/plugin-sdk');
    const { PluginProjectedActionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
    const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contributionKey');
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
    const { GITHUB_CONNECTED_ACCOUNT_SERVICE } = await import('@happier-dev/plugin-sdk/connected-accounts');
    const { GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1, GithubRepositoryDirectoryInputV1Schema, GithubRepositoryDirectoryResultV1Schema } =
        await import('@happier-dev/plugins-scm-github/repository-directory');
    const rpc = createProviderSettingsHarness({ machines: [] });
    installProviderSettingsRpcBoundary(rpc);
    const account = createProviderSettingsAccountHarness();
    await account.restore({ accountId: 'owner', machines: [], currentAccount: true, serverIdentityId: 'srv_code_connected' });
    const scope = storage.getState().profileScope!;
    const ref = { service: GITHUB_CONNECTED_ACCOUNT_SERVICE, accountId: 'connected-github' };
    const action = { pluginId: ref.service.pluginId, localId: GITHUB_REPOSITORY_DIRECTORY_ACTION_ID_V1 };
    const machineId = 'repository-account-machine';
    const execution = { artifactId: 'github-account-runtime', exportName: 'activate' };
    const plugin = definePlugin({ id: action.pluginId, version: '1.0.0', actions: {
        [action.localId]: { title: 'Repositories', surfaces: ['ui'], readOnly: true,
            execution: { target: 'account', account: execution }, inputSchema: GithubRepositoryDirectoryInputV1Schema,
            resultSchema: GithubRepositoryDirectoryResultV1Schema,
            run: async () => { throw new Error('Expected the remote Account directory'); },
        },
    } });
    const installed = await installPortableAccountPluginReleaseForTest({ manifest: plugin.manifest, publishProjection: false,
        accountLifetime: captureActiveServerAccountScopeLifetime()!, activate: api => plugin.activateAccount(api, execution) });
    try {
        account.home.answer(scope.serverId, 'POST /v1/identity/github-apps/clone-sources/list', failedDirectory === 'App'
            ? { status: 503, body: { error: 'github_credential_unavailable' } }
            : { select: input => ({ body: JSON.stringify(input).includes('installations')
                ? { kind: 'installations', installations: [{ id: 'acme-app', owner: { kind: 'home' }, githubOrganizationLogin: 'Acme', githubAppSlug: 'acme' }] }
                : { kind: 'repositories', nextPage: null, repositories: [{ id: 21, nameWithOwner: 'acme/private', defaultBranch: 'main', private: true }] } }) });
        const boundary = await answerExternalActionAccountForHome(account.home, scope.serverId, {
            actionId: ACTION_INVOKE_ACTION_ID_V1, machineId, tokenEpoch: 0,
            execute(input) {
                expect(input).toMatchObject({ action });
                const request = GithubRepositoryDirectoryInputV1Schema.parse(Reflect.get(Object(input), 'input'));
                expect(request.credentialRef).toEqual(ref);
                if (failedDirectory === 'connected Account') return { kind: 'failed', code: 'github_rate_limited' };
                return { kind: 'page', nextCursor: null, partial: false, repositories: [{
                    repositoryId: '19', repositoryKey: request.query === 'acme/private' ? 'acme/private' : 'acme/other', defaultBranch: 'main',
                }] };
            },
        });
        const key = buildQualifiedPluginContributionKey(action);
        const projected = installed.projection.actionsById[key]!;
        const machineAction = PluginProjectedActionV2Schema.parse(Object.fromEntries(Object.entries(projected)
            .filter(([name]) => Object.hasOwn(PluginProjectedActionV2Schema.shape, name))));
        rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, () => ({ protocolVersion: 1,
            projection: { v: 2, generation: 1, installedPackagesById: installed.projection.installedPackagesById,
                actionsById: { [key]: machineAction } } }));
        await account.publishMachines(scope.serverId, [createMachineFixture({ id: machineId, activeAt: Date.now(),
            access: boundary.machine.access, installationId: boundary.machine.installationId,
            installationMlDsa65PublicKey: boundary.machine.installationMlDsa65PublicKey })]);
        storage.setState({ profile: { ...profileDefaults, id: scope.accountId, connectedAccountsV4: [{
            ref, displayName: 'Connected GitHub', status: 'connected', authenticationModeId: 'oauth', configurationReady: true,
            configurationRevision: null, scopes: [], revisionSemantics: 'legacy_unfenced', credentialRevision: null,
        }] } });
        const source = githubRepositorySelector('acme/private', 'main')!;
        const selected = vi.fn();
        const screen = await renderScreen(<CloudCodeSelectionContent scope={scope}
            projects={[{ id: 'private-repo', label: 'Private repository', source, branch: 'main' }]} selected={null}
            onSelectRepository={selected} onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
        await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:project:private-repo');
        const match = 'cloud-code-picker:project-account:private-repo:option:project-source:private-repo:0';
        await vi.waitFor(() => {
            expect(screen.findByTestId('cloud-code-picker:section:project-sources:private-repo:error:retry')).not.toBeNull();
            expect(screen.findByTestId(match), JSON.stringify(screen.getTextContent())).not.toBeNull();
        });
        if (failedDirectory === 'connected Account') {
            expect(screen.getTextContent()).toContain('session.providerEndpointFailure.rateLimited');
        }
        expect(selected).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync(match);
        expect(selected).toHaveBeenCalledWith(expect.objectContaining(failedDirectory === 'App'
            ? { source, gitAccount: ref }
            : { source, gitHubApp: { installationId: 'acme-app', repositoryId: 21 } }));
        await screen.unmount();
    } finally { await installed.dispose(); await account.reset(); }
});
