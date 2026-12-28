import { describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { setActionApprovalOverride } from '@happier-dev/protocol/actions/actionSettings';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { usePluginUiPeopleDirectory } from '@/components/plugins/surfaces/usePluginUiPeopleDirectory';
import { installRealActionExecutorModuleLoader, serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { teamGroupFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { getStorage } from '@/sync/domains/state/storage';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { Modal } from '@/modal';
import { t } from '@/text';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { useSessionAccessDirectory } from './useSessionAccessDirectory';

// The person's answer comes from the modal host; Action policy and admission run for real.
vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ confirmResult: false }).module;
});

// Navigation is the boundary a press crosses; the testkit's router module records where it leads.
const routerPush = vi.hoisted(() => vi.fn());
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ router: { push: routerPush } }).module;
});
import type { SessionAccessCandidateRowModel } from './sessionAccessEditorTypes';

describe('shared directory viewer presentation', () => {
    it('keeps the active people search and continues its page after a superseded response', async () => {
        const oldSearch = createDeferred<Response>();
        const user = (id: string, name: string) => ({
            id, firstName: name, lastName: null, username: id, avatar: null, bio: null, status: 'friend', publicKey: null,
        });
        const page = (users: readonly ReturnType<typeof user>[], nextCursor: string | null = null) =>
            Response.json({ users, nextCursor });
        const home = await serveAccountHomes({
            homes: [{ key: 'people', serverUrl: 'https://people-directory.test', accountId: 'owner' }],
            route: request => {
                if (request.path !== '/v1/user/search') return undefined;
                const query = request.url.searchParams.get('query');
                if (query === 'ada') return oldSearch.promise;
                if (query === 'grace') return request.url.searchParams.has('cursor')
                    ? page([user('grace-hopper', 'Grace Hopper')])
                    : page([user('grace-jones', 'Grace Jones')], 'next-page');
                return page(Array.from({ length: 10 }, (_, index) => user(`person-${index}`, `Person ${index}`)), 'first-page');
            },
        });
        const scope = { serverId: home.homes.people!.id, accountId: 'owner' };
        const hook = await renderHook(({ query }: { query: string }) => usePluginUiPeopleDirectory({ scope, enabled: true, query }),
            { initialProps: { query: '' } });
        try {
            await vi.waitFor(() => expect(hook.getCurrent().people.some(person => person.accountId === 'person-9')).toBe(true));
            await hook.rerender({ query: 'ada' });
            await vi.waitFor(() => expect(home.requests.some(request => request.url.searchParams.get('query') === 'ada')).toBe(true));
            await hook.rerender({ query: 'grace' });
            await vi.waitFor(() => expect(hook.getCurrent().people.some(person => person.accountId === 'grace-jones')).toBe(true));
            await act(async () => { oldSearch.resolve(page([user('ada-lovelace', 'Ada Lovelace')])); });
            expect(hook.getCurrent().people.some(person => person.accountId === 'ada-lovelace')).toBe(false);
            await act(async () => { hook.getCurrent().continuation?.load(); });
            await vi.waitFor(() => expect(hook.getCurrent().people.map(person => person.accountId))
                .toEqual(['grace-jones', 'grace-hopper']));
            expect(hook.getCurrent().continuation).toBeUndefined();
        } finally {
            oldSearch.resolve(page([]));
            await hook.unmount();
            await home.dispose();
        }
    });

    it('keeps the viewer in searches by name or handle', async () => {
        const home = await serveAccountHomes({
            homes: [{ key: 'people', serverUrl: 'https://people-directory.test', accountId: 'owner',
                profile: { firstName: 'Avery', lastName: 'Owner', username: 'avery-builds' } }],
            route: request => request.path === '/v1/user/search' ? Response.json({ users: [], nextCursor: null }) : undefined,
        });
        const scope = { serverId: home.homes.people!.id, accountId: 'owner' };
        const { profileScope, profile } = getStorage().getState();
        const hook = await renderHook(({ query }: { query: string }) => usePluginUiPeopleDirectory({ scope, enabled: true, query }),
            { initialProps: { query: '' } });
        try {
            const viewer = { accountId: 'owner', name: 'Avery Owner' };
            await vi.waitFor(() => expect(hook.getCurrent().people).toEqual([expect.objectContaining(viewer)]));
            for (const [query, matches] of [['OWN', true], ['@avery-b', true], ['avery-b', true], ['wner', false], ['ann', false]] as const) {
                await hook.rerender({ query });
                await vi.waitFor(() => {
                    expect(hook.getCurrent().status).toBe('ready');
                    expect(hook.getCurrent().people).toEqual(matches ? [expect.objectContaining(viewer)] : []);
                });
            }
        } finally {
            await hook.unmount();
            getStorage().setState({ profileScope, profile });
            await home.dispose();
        }
    });

    it('discovers Teams and Groups for a newly opened draft through the real Action front door', async () => {
        const releaseLoader = await installRealActionExecutorModuleLoader();
        const team = teamSummaryFixture();
        const group = teamGroupFixture();
        const home = await serveAccountHomes({ homes: [{ key: 'draft', serverUrl: 'https://draft-directory.test', accountId: 'owner' }],
            route: request => request.path === '/v1/teams/list'
                ? Response.json({ items: [team], nextCursor: null })
                : request.path === '/v1/teams/groups/list'
                    ? Response.json({ items: [group], nextCursor: null }) : undefined,
        });
        try {
            const scope = { serverId: home.homes.draft!.id, accountId: 'owner' };
            const hook = await renderHook(({ enabled }: { enabled: boolean }) => useSessionAccessDirectory({ scope, enabled,
                availability: 'available', operations: {}, revision: 0, contextTeams: [] }), { initialProps: { enabled: false } });
            expect(home.requests.filter(request => request.path === '/v1/teams/list')).toHaveLength(0);
            await hook.rerender({ enabled: true });
            await vi.waitFor(() => expect(hook.getCurrent().activeTeamContexts).toEqual([expect.objectContaining({ teamId: team.id })]));
            let groups: readonly SessionAccessCandidateRowModel[] = [];
            await act(async () => {
                groups = await hook.getCurrent().sections.find(section => section.kind === 'group')!.resolveCandidates!('', new AbortController().signal);
            });
            expect(hook.getCurrent().sections.find(section => section.kind === 'team')!.candidates.map(row => row.principal.ref))
                .toEqual([{ kind: 'team', teamId: team.id }]);
            expect(groups.map(row => row.principal.ref)).toEqual([{ kind: 'group', teamId: team.id, groupId: group.id }]);
            expect(home.requests.filter(request => request.path === '/v1/teams/list')).toHaveLength(1);
            await hook.unmount();
        } finally { await home.dispose(); releaseLoader(); }
    });
    it.each([
        // Exactly what a Home sends when a released 0.2 sign-in reaches a Team route.
        // The way forward is one control: signing in again, through the Home's own sign-out and its confirmation.
        { name: 'a Team refusal of the released sign-in', response: () => Response.json(
            { error: 'team_forbidden', details: { reason: 'legacy_home_credential' } }, { status: 403 }),
        message: () => t('teams.errors.signInOutdated'), retryable: false, action: () => t('teams.errors.signInAgainAction') },
        // A failed read names what could not be loaded: the Teams, which the Groups are found through.
        { name: 'a Home failure', response: () => Response.json({ error: 'internal' }, { status: 500 }),
            message: () => t('teams.errors.teamsLoadFailed'), retryable: true, action: () => undefined },
    ])('carries $name to the Team and Group pickers with its own words', async ({ response, message, retryable, action }) => {
        const releaseLoader = await installRealActionExecutorModuleLoader();
        const home = await serveAccountHomes({ homes: [{ key: 'legacy', serverUrl: 'https://legacy-directory.test', accountId: 'owner' }],
            route: request => request.path === '/v1/teams/list' ? response() : undefined,
        });
        try {
            const scope = { serverId: home.homes.legacy!.id, accountId: 'owner' };
            const hook = await renderHook(() => useSessionAccessDirectory({ scope, enabled: true,
                availability: 'available', operations: {}, revision: 0, contextTeams: [] }));
            await act(async () => {
                await hook.getCurrent().sections.find(section => section.kind === 'group')!
                    .resolveCandidates!('', new AbortController().signal).catch(() => []);
            });
            await vi.waitFor(() => {
                for (const kind of ['team', 'group'] as const) {
                    expect(hook.getCurrent().sections.find(section => section.kind === kind)).toMatchObject({
                        status: 'error', error: { message: message(), retryable },
                    });
                    expect(hook.getCurrent().sections.find(section => section.kind === kind)!.error?.action?.label).toBe(action());
                    // Signing in again leads to the Home's own sign-out and its stated consequence; it never signs out here.
                    if (action()) {
                        hook.getCurrent().sections.find(section => section.kind === kind)!.error!.action!.onPress();
                        expect(routerPush).toHaveBeenLastCalledWith('/settings/account');
                    }
                }
            });
            expect(hook.getCurrent().sections.find(section => section.kind === 'account')!.status).toBe('idle');
            await hook.unmount();
        } finally { await home.dispose(); releaseLoader(); }
    });
    it.each([
        { name: 'current rows', openQualified: true, restrictedQualified: true, fallbackCalls: 0 },
        { name: 'older rows', openQualified: false, restrictedQualified: false, fallbackCalls: 2 },
        { name: 'mixed rows', openQualified: true, restrictedQualified: false, fallbackCalls: 1 },
    ])('keeps the other Teams\' Groups when one Team refuses this sign-in ($name)', async ({
        openQualified, restrictedQualified, fallbackCalls,
    }) => {
        const releaseLoader = await installRealActionExecutorModuleLoader();
        const open = teamSummaryFixture({ id: 'team-open', name: 'Open Team' });
        const restricted = teamSummaryFixture({ id: 'team-restricted', name: 'Willow Design Studio' });
        const group = teamGroupFixture({ teamId: open.id });
        const home = await serveAccountHomes({ homes: [{ key: 'mixed', serverUrl: 'https://mixed-directory.test', accountId: 'owner' }],
            route: request => {
                if (request.path === '/v1/teams/list') return Response.json({ items: [
                    { ...open, ...(openQualified ? { authenticationQualification: { ok: true } } : {}) },
                    { ...restricted, ...(restrictedQualified ? {
                        authenticationQualification: { ok: false, error: 'team_authentication_required' },
                    } : {}) },
                ], nextCursor: null });
                if (request.path !== '/v1/teams/groups/list') return undefined;
                return JSON.stringify(request.body ?? '').includes(restricted.id)
                    ? Response.json({ error: 'team_authentication_required' }, { status: 403 })
                    : Response.json({ items: [group], nextCursor: null });
            },
        });
        try {
            const scope = { serverId: home.homes.mixed!.id, accountId: 'owner' };
            const hook = await renderHook(() => useSessionAccessDirectory({ scope, enabled: true,
                availability: 'available', operations: {}, revision: 0, contextTeams: [] }));
            // The Team rows are the first thing the person sees: the refused Team says why there, from its first
            // paint, and offers its sign-in in place of Add, which could only be refused.
            let teams: readonly SessionAccessCandidateRowModel[] = [];
            await act(async () => {
                teams = await hook.getCurrent().sections.find(section => section.kind === 'team')!
                    .resolveCandidates!('', new AbortController().signal);
            });
            const groupRequests = () => home.requests.filter(request => request.path === '/v1/teams/groups/list');
            expect(groupRequests()).toHaveLength(fallbackCalls);
            const refusedTeam = teams.find(row => row.principal.ref.kind === 'team' && row.principal.ref.teamId === restricted.id);
            expect(refusedTeam?.addition).toMatchObject({ kind: 'blocked', reason: {
                message: t('session.access.authenticationRequired'), action: { label: t('teams.errors.signInRequiredAction') },
            } });
            expect(teams.find(row => row.principal.ref.kind === 'team' && row.principal.ref.teamId === open.id)?.addition)
                .toEqual({ kind: 'allowed' });
            expect(hook.getCurrent().sections.find(section => section.kind === 'team')?.candidates)
                .toMatchObject([
                    { addition: { kind: 'allowed' } },
                    { addition: { kind: 'blocked', reason: { code: 'team_authentication_required' } } },
                ]);
            let groups: readonly SessionAccessCandidateRowModel[] = [];
            await act(async () => {
                groups = await hook.getCurrent().sections.find(section => section.kind === 'group')!
                    .resolveCandidates!('', new AbortController().signal);
            });
            expect(groups.map(row => row.principal.ref)).toEqual([{ kind: 'group', teamId: open.id, groupId: group.id }]);
            expect(groupRequests()).toHaveLength(2);
            expect(hook.getCurrent().sections.find(section => section.kind === 'group')!.status).not.toBe('error');
            await hook.unmount();
        } finally { await home.dispose(); releaseLoader(); }
    });
    it('says a Team\'s sign-in rule on that Team\'s row only, never as an anonymous Groups line', async () => {
        const releaseLoader = await installRealActionExecutorModuleLoader();
        const restricted = teamSummaryFixture({ id: 'team-only-restricted', name: 'Willow Design Studio' });
        const home = await serveAccountHomes({ homes: [{ key: 'only', serverUrl: 'https://only-restricted.test', accountId: 'owner' }],
            route: request => request.path === '/v1/teams/list'
                ? Response.json({ items: [restricted], nextCursor: null })
                : request.path === '/v1/teams/groups/list'
                    ? Response.json({ error: 'team_authentication_required' }, { status: 403 }) : undefined,
        });
        try {
            const scope = { serverId: home.homes.only!.id, accountId: 'owner' };
            const hook = await renderHook(() => useSessionAccessDirectory({ scope, enabled: true,
                availability: 'available', operations: {}, revision: 0, contextTeams: [] }));
            await act(async () => {
                await hook.getCurrent().sections.find(section => section.kind === 'group')!
                    .resolveCandidates!('', new AbortController().signal);
            });
            const groups = hook.getCurrent().sections.find(section => section.kind === 'group')!;
            expect(groups.status).not.toBe('error');
            expect(groups.error).toBeUndefined();
            await hook.unmount();
        } finally { await home.dispose(); releaseLoader(); }
    });
    it('prefers the scoped viewer profile to a generic audience name for that same person', () => {
        const principal = presentSharePrincipal({ ref: { kind: 'account', accountId: 'owner' }, viewerAccountId: 'owner', name: 'Person',
            profile: { name: 'Avery Owner', firstName: 'Avery', lastName: 'Owner', username: null, avatarUrl: null } });
        expect(principal.displayName).toBe('Avery Owner');
        expect(principal.secondaryLabel).toBe(t('shareSheet.you'));
    });
    it('uses the safe display profile avatar when no separate audience avatar is supplied', () => {
        const principal = presentSharePrincipal({ ref: { kind: 'account', accountId: 'owner' }, viewerAccountId: 'owner',
            profile: { name: 'Avery Owner', firstName: 'Avery', lastName: 'Owner', username: null, avatarUrl: 'https://directory-viewer.test/avery.png' } });
        expect(principal.avatar?.imageUrl).toBe('https://directory-viewer.test/avery.png');
    });
    it('names the viewer through the captured Home profile and never borrows another Home profile', async () => {
        const home = await serveAccountHomes({ homes: [{ key: 'captured', serverUrl: 'https://directory-viewer.test', accountId: 'owner' },
            { key: 'other', serverUrl: 'https://directory-other-viewer.test', accountId: 'other-owner' }],
            route: request => request.path === '/v1/user/search' ? Response.json({ users: [{ id: 'owner', firstName: 'Remote',
                lastName: 'Owner', username: 'owner', avatar: null, bio: null, status: 'none', publicKey: null }], nextCursor: null }) : undefined,
        });
        try {
            const scope = { serverId: home.homes.captured!.id, accountId: 'owner' };
            getStorage().setState({ profileScope: { serverId: home.homes.other!.id, accountId: 'other-owner' },
                profile: AccountProfileSchema.parse({ id: 'other-owner', firstName: 'Wrong', lastName: 'Person' }) });
            const hook = await renderHook(() => useSessionAccessDirectory({ scope, enabled: true, availability: 'unavailable',
                operations: {}, revision: 0, contextTeams: [], principalKinds: ['account'] }));
            const resolve = async () => {
                let rows: readonly SessionAccessCandidateRowModel[] = [];
                await act(async () => { rows = await hook.getCurrent().sections[0].resolveCandidates!('owner', new AbortController().signal); });
                return rows;
            };
            expect((await resolve())[0].principal).toMatchObject({ displayName: 'Remote Owner', secondaryLabel: t('shareSheet.you') });
            await act(async () => { getStorage().setState({ profileScope: scope,
                profile: AccountProfileSchema.parse({ id: 'owner' }) }); });
            expect((await resolve())[0].principal).toMatchObject({ displayName: 'Remote Owner', secondaryLabel: t('shareSheet.you') });
            await act(async () => { getStorage().setState({ profileScope: scope,
                profile: AccountProfileSchema.parse({ id: 'owner', firstName: 'Avery', lastName: 'Owner',
                    avatar: { path: '/avery.png', url: 'https://directory-viewer.test/avery.png' } }) }); });
            expect((await resolve())[0].principal).toMatchObject({ displayName: 'Avery Owner', secondaryLabel: t('shareSheet.you'),
                avatar: { imageUrl: 'https://directory-viewer.test/avery.png' } });
            await act(async () => { getStorage().setState({ profileScope: scope,
                profile: AccountProfileSchema.parse({ id: 'owner' }) }); });
            expect((await resolve())[0].principal).toMatchObject({ displayName: 'Remote Owner', secondaryLabel: t('shareSheet.you') });
            expect(home.requests.filter(request => request.path === '/v1/user/search')).toHaveLength(1);
            expect(home.requests.filter(request => request.path === '/v1/user/search').every(request => request.home === 'captured')).toBe(true);
            await hook.unmount();
        } finally { await home.dispose(); }
    });
    it.each([
        { name: 'batches ten allowed Team Group reads into one request', ask: false },
        { name: 'sends no Team Group reads when Ask first is declined', ask: true },
    ])('$name', async ({ ask }) => {
        const releaseLoader = await installRealActionExecutorModuleLoader();
        const teams = Array.from({ length: 10 }, (_, index) =>
            ({
                ...teamSummaryFixture({ id: `team-batch-${index + 1}`, name: `Batch Team ${index + 1}` }),
                authenticationQualification: { ok: true },
            }));
        const features = createRootLayoutFeaturesResponse();
        features.features.teams.enabled = true;
        features.capabilities.teams = {
            summariesReadBatchVersion: 1,
            groupsListBatchVersion: 1,
            credentialResources: { externalApi: { available: false, reason: 'feature_disabled' } },
        } as typeof features.capabilities.teams;
        const home = await serveAccountHomes({
            homes: [{
                key: 'batch', serverUrl: 'https://batch-groups.test', accountId: 'owner', currentAccount: true,
                settings: ask ? { actionsSettingsV1: setActionApprovalOverride({
                    settings: { v: 1, actions: {} }, actionId: 'teams.groups.list', surface: 'ui', approvalRequired: true,
                }) } : {},
            }],
            route: request => {
                if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
                if (request.path === '/v1/teams/list') return Response.json({ items: teams, nextCursor: null });
                if (request.path === '/v1/teams/groups/list-batch') {
                    const body = request.body as { items: readonly { teamId: string }[] };
                    return Response.json({
                        v: 1,
                        results: body.items.map(item => ({
                            teamId: item.teamId,
                            ok: true,
                            items: [teamGroupFixture({ id: `group-${item.teamId}`, teamId: item.teamId, name: `Group ${item.teamId}` })],
                            nextCursor: null,
                        })),
                    });
                }
                if (request.path === '/v1/teams/groups/list') {
                    const body = request.body as { teamId: string };
                    return Response.json({
                        items: [teamGroupFixture({ id: `group-${body.teamId}`, teamId: body.teamId, name: `Group ${body.teamId}` })],
                        nextCursor: null,
                    });
                }
                return undefined;
            },
        });
        try {
            const serverId = home.homes.batch!.id;
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
            const scope = { serverId, accountId: 'owner' };
            const hook = await renderHook(() => useSessionAccessDirectory({
                scope, enabled: true, availability: 'available', operations: {}, revision: 0, contextTeams: [],
            }));
            await vi.waitFor(() => expect(hook.getCurrent().activeTeamContexts).toHaveLength(10));
            let groups: readonly SessionAccessCandidateRowModel[] = [];
            vi.mocked(Modal.confirm).mockClear();
            const groupsSection = () => hook.getCurrent().sections.find(section => section.kind === 'group')!;
            const groupReads = () => home.httpRequests.filter(request =>
                request.path === '/v1/teams/groups/list' || request.path === '/v1/teams/groups/list-batch');
            try {
                await act(async () => {
                    groups = await groupsSection().resolveCandidates!('', new AbortController().signal);
                });
                if (ask) {
                    expect(groupReads().map(request => request.path)).toEqual([]);
                    expect(Modal.confirm).toHaveBeenCalled();
                    expect(groups).toEqual([]);
                    expect(groupsSection()).toMatchObject({
                        status: 'error', error: { code: 'approval_canceled', retryable: false },
                    });
                } else {
                    expect(Modal.confirm).not.toHaveBeenCalled();
                    expect(groupReads().map(request => request.path)).toEqual(['/v1/teams/groups/list-batch']);
                    expect(groups.map(row => row.principal.ref)).toEqual(teams.map(team => ({
                        kind: 'group', teamId: team.id, groupId: `group-${team.id}`,
                    })));
                }
            } finally { await hook.unmount(); }
        } finally { await home.dispose(); releaseLoader(); }
    });
});
