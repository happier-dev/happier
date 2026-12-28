import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TeamGroupsListInputV1Schema } from '@happier-dev/protocol/teams/group';
import { TeamsListInputV1Schema } from '@happier-dev/protocol/teams/projections';

import { collectRenderedTestIds, createDeferred, renderScreen } from '@/dev/testkit';
import { buildShareSheetSelectionStep, ShareSheet, type ShareGrantRowModel } from '@happier-dev/plugin-ui/components';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { createDocumentShareAdapter } from '@/components/sharing/documents/documentShareAdapter';
import { SelectionList } from '@/components/ui/selectionList';
import { teamGroupFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { listTeamGroups } from '@/sync/ops/teams/teamGroupOperations';
import { runTeamAction } from '@/sync/ops/teams/teamActionClient';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { setReducedMotionPreferenceOverride } from '@/hooks/ui/useReducedMotionPreference';
import { useTeamGroups } from '@/hooks/teams/useTeamGroups';
import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';

import type { SessionAccessCandidateRowModel, SessionAccessGrantOperationModel } from './sessionAccessEditorTypes';
import { useSessionAccessDirectory, type SessionAccessDirectory } from './useSessionAccessDirectory';

vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ renderItems: true });
});

vi.mock('@/sync/ops/teams/teamActionClient', () => ({ runTeamAction: vi.fn() }));
vi.mock('@/sync/ops/teams/teamGroupOperations', () => ({ listTeamGroups: vi.fn() }));
vi.mock('@/hooks/teams/useTeamGroups', () => ({ useTeamGroups: vi.fn(() => ({
    rows: [], status: 'ready', error: null, hasMore: false, loadMore: vi.fn(), reload: vi.fn(), isCurrent: true,
})) }));
vi.mock('@/hooks/teams/useTeamMembersRoster', () => ({ useTeamMembersRoster: vi.fn(() => ({
    rows: [], status: 'ready', error: null, hasMore: false, loadMore: vi.fn(), reload: vi.fn(),
})) }));

const scope = { serverId: 'home-one', accountId: 'owner' };

const NO_OPERATIONS: Readonly<Record<string, SessionAccessGrantOperationModel>> = {};

function Probe(props: Readonly<{
    onValue: (value: SessionAccessDirectory) => void;
    operations?: Readonly<Record<string, SessionAccessGrantOperationModel>>;
    teamId?: string;
    serverId?: string;
    principalKinds?: Parameters<typeof useSessionAccessDirectory>[0]['principalKinds'];
}>) {
    const value = useSessionAccessDirectory({
        scope: props.serverId ? { ...scope, serverId: props.serverId } : scope,
        availability: 'available',
        contextTeams: [],
        operations: props.operations ?? NO_OPERATIONS,
        revision: 1,
        enabled: true,
        principalKinds: props.principalKinds,
        ...(props.teamId ? { teamAddress: { serverId: scope.serverId, teamId: props.teamId } } : {}),
    });
    props.onValue(value);
    return null;
}

async function serveAccountSearch(total: number, serverUrl = 'https://session-access-directory.example.test', failThirdPage = false) {
    const home = await upsertServerProfile({ serverUrl });
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
        token: `e30.${Buffer.from(JSON.stringify({ sub: scope.accountId })).toString('base64url')}.signature`,
    });
    const searches: Array<{ query: string | null; cursor: string | null }> = [];
    setRuntimeFetch(async (input) => {
        const url = new URL(String(input));
        if (url.origin !== home.serverUrl) return Response.json({ error: 'not_found' }, { status: 404 });
        if (url.pathname === '/v1/auth/ping' || url.pathname === '/health') return Response.json({});
        if (url.pathname !== '/v1/user/search') return Response.json({ error: 'not_found' }, { status: 404 });
        const cursor = url.searchParams.get('cursor');
        const query = url.searchParams.get('query');
        searches.push({ query, cursor });
        if (failThirdPage && cursor === 'account-page-3') {
            failThirdPage = false;
            return Response.json({ error: 'unavailable' }, { status: 503 });
        }
        const start = cursor === 'account-page-3' ? 20 : cursor === 'account-page-2' ? 10 : 0;
        const users = Array.from({ length: query === 'different' ? 1 : Math.min(10, total - start) }, (_, offset) => {
            const index = start + offset;
            return {
                id: query === 'different' ? 'different-account' : `account-${index}`,
                username: query === 'different' ? 'different' : `candidate_${String(index).padStart(2, '0')}`,
                firstName: 'Candidate', lastName: null, avatar: null, bio: null,
                status: 'none', publicKey: null,
            };
        });
        return Response.json({ users, nextCursor: query !== 'different' && total > start + 10
            ? `account-page-${start / 10 + 2}` : null });
    });
    return { serverId: home.id, searches };
}

function team(id: string) {
    return {
        id,
        name: id,
        policy: { sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' },
        viewerRole: null,
        capabilities: {},
        counts: null,
    };
}

function group(teamId: string, id: string) {
    return {
        id,
        teamId,
        name: { kind: 'available' as const, label: { content: { t: 'plain' as const, v: id }, recipientEnvelope: null } },
    };
}

function membership(id: string, accountId: string, firstName: string, status: 'active' | 'suspended') {
    return {
        v: 1, id, teamId: 'team-a', accountId,
        account: { accountId, name: firstName, firstName, lastName: null, username: null, avatarUrl: null },
        role: 'member', status, historyAccess: 'from_join', management: { kind: 'native' },
        capabilities: {}, joinedAt: 1,
    };
}

describe('useSessionAccessDirectory', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('keeps the Account search cursor and reaches the eleventh matching Account', async () => {
        vi.mocked(runTeamAction).mockResolvedValue({ kind: 'succeeded', value: { items: [], nextCursor: null } } as never);
        const { serverId, searches } = await serveAccountSearch(11);

        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe serverId={serverId} onValue={(value) => { latest = value; }} />);
        const firstSource = latest.sections.find((section) => section.kind === 'account')!;
        await act(async () => { await firstSource.resolveCandidates!('candidate_', new AbortController().signal); });

        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'account'))
            .toMatchObject({ cursor: 'account-page-2', hasMore: true }));
        await act(async () => { latest.loadMore('account'); });
        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'account'))
            .toMatchObject({ loadingMore: false, hasMore: false }));

        const finalSource = latest.sections.find((section) => section.kind === 'account')!;
        const rows = await finalSource.resolveCandidates!('candidate_', new AbortController().signal);
        expect(rows.map((row) => row.principal.ref)).toContainEqual({ kind: 'account', accountId: 'account-10' });
        expect(rows).toHaveLength(11);
        expect(finalSource.hasMore).toBe(false);
        expect(searches).toEqual([
            { query: 'candidate_', cursor: null },
            { query: 'candidate_', cursor: 'account-page-2' },
        ]);
    });

    /** The real sheet over the real directory; the Home answers a second page only when the test lets it. */
    async function renderPagedPeopleSheet(serverUrl: string) {
        const { serverId } = await serveAccountSearch(1, serverUrl);
        const nextPages = [createDeferred<Response>(), createDeferred<Response>()];
        const requests: Array<string | null> = [];
        const person = (id: string) => ({
            id, username: id, firstName: 'Alex', lastName: null, avatar: null, bio: null, status: 'none', publicKey: null,
        });
        const firstPage = [person('alex-one')];
        const secondPage = () => Response.json({ users: [...firstPage, person('alex-two')], nextCursor: null });
        setRuntimeFetch(async (input) => {
            const url = new URL(String(input));
            if (url.pathname !== '/v1/user/search') return Response.json({});
            requests.push(url.searchParams.get('cursor'));
            if (url.searchParams.get('cursor') !== 'page-two') return Response.json({ users: firstPage, nextCursor: 'page-two' });
            return nextPages[requests.filter(cursor => cursor === 'page-two').length - 1]!.promise;
        });
        const noop = () => {};
        const addPrincipal = vi.fn();
        let confirmAdd!: (accountId: string) => void;
        const adapter = { ...createDocumentShareAdapter({ artifactId: 'visual', kind: 'html',
            grants: [], loading: false, readOnly: false, retryContent: noop }), composition: 'people' as const };
        function DirectorySheet() {
            const [query, setQuery] = React.useState('Alex');
            const [grants, setGrants] = React.useState<ShareGrantRowModel[]>([]);
            const [operations, setOperations] = React.useState(NO_OPERATIONS);
            confirmAdd = (accountId) => {
                const principal = presentSharePrincipal({ ref: { kind: 'account', accountId }, name: 'Alex' });
                setOperations(NO_OPERATIONS);
                setGrants(current => [...current, { grant: principal.ref, principal, operation: { kind: 'idle' },
                    level: { kind: 'editable', value: 'view', options: ['view'] }, removal: { kind: 'allowed' } }]);
            };
            const directory = useSessionAccessDirectory({ scope: { ...scope, serverId }, availability: 'available',
                contextTeams: [], operations, revision: 1 + grants.length, enabled: true, principalKinds: ['account'] });
            return <ShareSheet host={SHARE_SHEET_HOST} adapter={adapter} presentation="full" testID="document-share-editor"
                model={{ revision: 1 + grants.length, editable: true, stale: false, owner: null, grants,
                    directory: { query, sections: directory.sections } }}
                actions={{ setQuery, retryDirectory: directory.retry, loadMore: directory.loadMore,
                    addPrincipal: (ref) => {
                        addPrincipal(ref);
                        if (ref.kind === 'account') setOperations({ [`account:${ref.accountId}`]: { kind: 'saving' } });
                    },
                    retryMutation: noop, setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop }} />;
        }
        const screen = await renderScreen(<DirectorySheet />);
        return { screen, addPrincipal, nextPages, requests, secondPage, confirmAdd: (id: string) => act(async () => confirmAdd(id)),
            candidate: (id: string) => screen.findHostByTestId(`document-share-candidate-account:${id}`) };
    }
    const pagination = 'document-share-editor:list:pagination';

    it('keeps the first page usable while Browse loads, fails, and retries the next page', async ({ onTestFinished }) => {
        setReducedMotionPreferenceOverride(true);
        onTestFinished(async () => { await act(() => setReducedMotionPreferenceOverride(null)); });
        const { screen, addPrincipal, nextPages, requests, secondPage, candidate } =
            await renderPagedPeopleSheet('https://directory-browse.example.test');
        await vi.waitFor(() => expect(candidate('alex-one')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-browse:account');
        await vi.waitFor(() => expect(candidate('alex-one')).not.toBeNull());
        await screen.pressByTestIdAsync(`${pagination}:more`);
        await vi.waitFor(() => expect(screen.findByTestId(`${pagination}:loading`)).not.toBeNull());
        expect(candidate('alex-one')).not.toBeNull();
        await screen.pressByTestIdAsync('document-share-add:account:alex-one');
        expect(addPrincipal).toHaveBeenCalledExactlyOnceWith({ kind: 'account', accountId: 'alex-one' });

        await act(async () => nextPages[0]!.resolve(Response.json({ error: 'server_error' }, { status: 500 })));
        await vi.waitFor(() => expect(screen.findByTestId(`${pagination}:retry`)).not.toBeNull());
        // Said once, at the end of the rows: a row above them would move the person away from it.
        expect(screen.findByTestId('document-share-directory-retry:account')).toBeNull();
        expect(candidate('alex-one')).not.toBeNull();
        expect(candidate('alex-two')).toBeNull();

        await screen.pressByTestIdAsync(`${pagination}:retry`);
        await vi.waitFor(() => expect(screen.findByTestId(`${pagination}:loading`)).not.toBeNull());
        expect(candidate('alex-one')).not.toBeNull();
        await act(async () => nextPages[1]!.resolve(secondPage()));
        expect(candidate('alex-one')).not.toBeNull();
        await vi.waitFor(() => expect(candidate('alex-two')).not.toBeNull());
        expect(collectRenderedTestIds(screen.tree.toJSON()).filter((id) => id.startsWith('document-share-candidate-account:')))
            .toEqual(['document-share-candidate-account:alex-one', 'document-share-candidate-account:alex-two']);
        expect(requests).toEqual([null, 'page-two', 'page-two']);
    });

    it('keeps every loaded page in Browse while a person is added from it', async ({ onTestFinished }) => {
        setReducedMotionPreferenceOverride(true);
        onTestFinished(async () => { await act(() => setReducedMotionPreferenceOverride(null)); });
        const { screen, nextPages, requests, secondPage, candidate, confirmAdd } =
            await renderPagedPeopleSheet('https://directory-add.example.test');
        await vi.waitFor(() => expect(candidate('alex-one')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-browse:account');
        await vi.waitFor(() => expect(candidate('alex-one')).not.toBeNull());
        await screen.pressByTestIdAsync(`${pagination}:more`);
        await act(async () => nextPages[0]!.resolve(secondPage()));
        await vi.waitFor(() => expect(candidate('alex-two')).not.toBeNull());

        await screen.pressByTestIdAsync('document-share-add:account:alex-one');
        expect(candidate('alex-two')).not.toBeNull();
        await confirmAdd('alex-one');
        expect(candidate('alex-two')).not.toBeNull();
        await vi.waitFor(() => expect(candidate('alex-one')).toBeNull());
        expect(candidate('alex-two')).not.toBeNull();
        expect(requests).toEqual([null, 'page-two']);
    });

    it('opens Browse on the typed name when Invite cannot see every match', async () => {
        const { screen, addPrincipal, candidate } = await renderPagedPeopleSheet('https://directory-invite.example.test');
        await vi.waitFor(() => expect(candidate('alex-one')).not.toBeNull());
        await screen.pressByTestIdAsync('document-share-invite');
        await vi.waitFor(() => expect(screen.findByTestId(`${pagination}:more`)).not.toBeNull());
        await vi.waitFor(() => expect(candidate('alex-one')).not.toBeNull());
        expect(addPrincipal).not.toHaveBeenCalled();
    });

    it('keeps searched people after page three fails and retries that page until the query changes', async () => {
        const { serverId, searches } = await serveAccountSearch(21, 'https://directory-retry.example.test', true);
        const noop = () => {};
        const adapter = createDocumentShareAdapter({ artifactId: 'visual', kind: 'html',
            grants: [], loading: false, readOnly: false, retryContent: noop });
        let latest!: SessionAccessDirectory;
        function DirectorySheet({ query }: { query: string }) {
            const directory = useSessionAccessDirectory({ scope: { ...scope, serverId }, availability: 'available',
                contextTeams: [], operations: NO_OPERATIONS, revision: 1, enabled: true, principalKinds: ['account'] });
            latest = directory;
            return <SelectionList testID="document-share-editor" inputValue={query} onSelect={noop} onRequestClose={noop}
                rootStep={buildShareSheetSelectionStep({ host: SHARE_SHEET_HOST, adapter, presentation: 'full',
                    idPrefix: '', directoryKind: 'account', onExpand: noop,
                    model: { revision: 1, editable: true, stale: false, owner: null, grants: [], directory: { query, sections: directory.sections } },
                    actions: { setQuery: noop, retryDirectory: directory.retry, loadMore: directory.loadMore, addPrincipal: noop,
                        retryMutation: noop, setAccessLevel: noop, requestRemove: noop, confirmRemove: noop, cancelRemove: noop, explain: noop },
                })} />;
        }
        const screen = await renderScreen(<DirectorySheet query="candidate_" />);
        const candidate = (id: string) => screen.findByTestId(`document-share-candidate-account:${id}`);
        const section = () => latest.sections.find(section => section.kind === 'account');
        try {
            await vi.waitFor(() => expect(candidate('account-0')).not.toBeNull());
            expect(section()?.cursor).toBe('account-page-2');
            await act(async () => latest.loadMore('account'));
            await vi.waitFor(() => expect(section()?.cursor).toBe('account-page-3'));
            await vi.waitFor(() => expect(candidate('account-19')).not.toBeNull());
            await act(async () => latest.loadMore('account'));
            await vi.waitFor(() => expect(section()?.status).toBe('error'));
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
            expect(searches.map(search => search.cursor)).toEqual([null, 'account-page-2', 'account-page-3']);
            expect(candidate('account-19')).not.toBeNull();
            await act(async () => latest.retry('account'));
            await vi.waitFor(() => expect(candidate('account-20')).not.toBeNull());
            expect(searches.filter(search => search.query === 'candidate_').map(search => search.cursor))
                .toEqual([null, 'account-page-2', 'account-page-3', 'account-page-3']);
            await screen.update(<DirectorySheet query="different" />);
            await vi.waitFor(() => expect(candidate('different-account')).not.toBeNull());
            expect(candidate('account-19')).toBeNull();
            expect(searches.at(-1)).toEqual({ query: 'different', cursor: null });
        } finally { await screen.unmount(); }
    });

    it('republishes a candidate row with the current add operation while the query is retained', async () => {
        vi.mocked(runTeamAction).mockResolvedValue({ kind: 'succeeded', value: { items: [], nextCursor: null } } as never);
        const { serverId, searches } = await serveAccountSearch(2);

        let latest!: SessionAccessDirectory;
        const screen = await renderScreen(<Probe serverId={serverId} onValue={(value) => { latest = value; }} />);
        const idleSource = latest.sections.find((section) => section.kind === 'account')!;
        let idleRows: readonly SessionAccessCandidateRowModel[] = [];
        await act(async () => {
            idleRows = await idleSource.resolveCandidates!('candidate_', new AbortController().signal);
        });
        expect(idleRows.map((row) => row.operation.kind)).toEqual(['idle', 'idle']);
        const settledSource = latest.sections.find((section) => section.kind === 'account')!;

        // The owner dispatches the add keyed by subject before any grant row exists,
        // so the pending state can only reach the user through this candidate row.
        await screen.update(<Probe serverId={serverId} onValue={(value) => { latest = value; }}
            operations={{ 'account:account-0': { kind: 'saving' } }} />);
        const pendingSource = latest.sections.find((section) => section.kind === 'account')!;
        // The list re-reads a dynamic section when its refresh key changes and keeps its rows meanwhile;
        // the operation is the only thing that changed since the settled page.
        expect(pendingSource.refreshKey).not.toBe(settledSource.refreshKey);
        expect(pendingSource.resolverKey).toBe(settledSource.resolverKey);
        const pendingRows = await pendingSource.resolveCandidates!('candidate_', new AbortController().signal);
        expect(searches).toEqual([{ query: 'candidate_', cursor: null }]);
        expect(pendingRows[0]?.operation).toEqual({ kind: 'saving' });
        // An unaffected candidate keeps its identity so the list does not rebuild it.
        expect(pendingRows[1]).toBe(idleRows[1]);
    });

    it.each(['searchable', 'strict older'] as const)('finds a Team beyond the first page with a %s Home', async (home) => {
        const firstPage = Array.from({ length: 50 }, (_, index) => team(`Ahead ${index}`));
        const match = team('Yellow Horizon');
        vi.mocked(runTeamAction).mockImplementation(async ({ input }) => {
            const request = input as { query?: string; cursor?: string | null };
            if (request.query && home === 'strict older') {
                return { kind: 'failed', failure: { kind: 'invalid', code: 'invalid_team_input', retryable: false } };
            }
            const later = Boolean(request.query || request.cursor);
            return { kind: 'succeeded', value: { items: later ? [match] : firstPage, nextCursor: later ? null : 'next' } } as never;
        });
        let latest!: SessionAccessDirectory;
        const screen = await renderScreen(<Probe serverId={`team-search-${home}`} principalKinds={['team']}
            onValue={(value) => { latest = value; }} />);
        const source = () => latest.sections.find(section => section.kind === 'team')!;
        const resolve = () => source().resolveCandidates!('Horizon', new AbortController().signal);
        try {
            await vi.waitFor(() => expect(source().candidates).toHaveLength(50));
            let matches: readonly SessionAccessCandidateRowModel[] = [];
            await act(async () => { matches = await resolve(); });
            if (home === 'strict older') {
                expect(matches).toEqual([]);
                expect(source()).toMatchObject({ status: 'idle', hasMore: true });
                await act(async () => latest.loadMore('team'));
                await vi.waitFor(() => expect(source()).toMatchObject({ status: 'idle', hasMore: false }));
                await act(async () => { matches = await resolve(); });
            }
            expect(matches.map(row => row.principal.displayName)).toEqual(['Yellow Horizon']);
            expect(source().hasMore).toBe(false);
        } finally {
            await screen.unmount();
        }
    });

    it('continues past a Team that requires sign-in and reads its Groups on return', async () => {
        const { id: serverId } = await upsertServerProfile({ serverUrl: 'https://groups-sign-in.example.test' });
        const { listTeamGroups: realListTeamGroups } = await vi.importActual<typeof import('@/sync/ops/teams/teamGroupOperations')>(
            '@/sync/ops/teams/teamGroupOperations',
        );
        vi.mocked(listTeamGroups).mockImplementation(realListTeamGroups);
        let signedIn = false;
        const groupReads: string[] = [];
        vi.mocked(runTeamAction).mockImplementation(async (request) => {
            if (request.actionId === 'teams.list') {
                return { kind: 'succeeded', value: TeamsListInputV1Schema.parse(request.input).cursor
                    ? { items: [team('team-later')], nextCursor: null }
                    : { items: [team('team-locked')], nextCursor: 'teams-next' },
                } as never;
            }
            if (request.actionId !== 'teams.groups.list') throw new Error('unexpected action');
            const { teamId } = TeamGroupsListInputV1Schema.parse(request.input);
            groupReads.push(teamId);
            if (teamId === 'team-locked' && !signedIn) {
                return { kind: 'failed', failure: { kind: 'auth', code: 'team_authentication_required', retryable: false } } as never;
            }
            return { kind: 'succeeded', value: {
                items: [teamGroupFixture({ teamId, id: `${teamId}-group` })], nextCursor: null,
            } } as never;
        });

        let latest!: SessionAccessDirectory;
        const probe = (key: string) => <Probe key={key} serverId={serverId} onValue={(value) => { latest = value; }} />;
        const groups = () => latest.sections.find((section) => section.kind === 'group')!;
        const teamRow = () => latest.sections.find((section) => section.kind === 'team')!.candidates
            .find((row) => row.principal.key === 'team:team-locked');
        const screen = await renderScreen(probe('before sign-in'));
        await vi.waitFor(() => expect(latest.teamDirectoryStatus).toBe('ready'));
        await act(async () => { await groups().resolveCandidates!('', new AbortController().signal); });
        expect(teamRow()?.addition).toMatchObject({
            kind: 'blocked', reason: { code: 'team_authentication_required', action: { onPress: expect.any(Function) } },
        });
        expect(groups().hasMore).toBe(true);

        await act(async () => { latest.loadMore('group'); });
        await vi.waitFor(() => expect(groups().candidates.map((row) => row.principal.ref))
            .toContainEqual({ kind: 'group', teamId: 'team-later', groupId: 'team-later-group' }));
        expect(groupReads).toEqual(['team-locked', 'team-later']);
        expect(groups().hasMore).toBe(false);

        signedIn = true;
        await screen.update(probe('return from sign-in'));
        await vi.waitFor(() => expect(latest.teamDirectoryStatus).toBe('ready'));
        await act(async () => { await groups().resolveCandidates!('', new AbortController().signal); });
        expect(groups().candidates.map((row) => row.principal.ref))
            .toContainEqual({ kind: 'group', teamId: 'team-locked', groupId: 'team-locked-group' });
        expect(teamRow()?.addition.kind).toBe('allowed');
    });

    it('keeps usable Groups when one Team fails, then retries that Team and loads another Group page', async () => {
        vi.mocked(runTeamAction).mockResolvedValue({
            kind: 'succeeded', value: { items: [team('team-a'), team('team-b')], nextCursor: null },
        } as never);
        vi.mocked(listTeamGroups).mockImplementation(async ({ address, cursor }) => {
            if (address.teamId === 'team-a' && !cursor) {
                return { kind: 'succeeded', value: { items: [group('team-a', 'group-a1')], nextCursor: 'groups-a-2' } } as never;
            }
            if (address.teamId === 'team-a' && cursor === 'groups-a-2') {
                return { kind: 'succeeded', value: { items: [group('team-a', 'group-a2')], nextCursor: null } } as never;
            }
            const priorTeamBCalls = vi.mocked(listTeamGroups).mock.calls.filter(([input]) => input.address.teamId === 'team-b').length;
            if (priorTeamBCalls === 1) {
                return { kind: 'failed', failure: { kind: 'unreachable', retryable: true, code: null } } as never;
            }
            return { kind: 'succeeded', value: { items: [group('team-b', 'group-b1')], nextCursor: null } } as never;
        });

        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe onValue={(value) => { latest = value; }} />);
        await vi.waitFor(() => expect(latest.teamDirectoryStatus).toBe('ready'));
        const source = latest.sections.find((section) => section.kind === 'group')!;
        let partial: readonly SessionAccessCandidateRowModel[] = [];
        await act(async () => {
            partial = await source.resolveCandidates!('', new AbortController().signal);
        });
        expect(partial.map((row) => row.principal.ref)).toContainEqual({ kind: 'group', teamId: 'team-a', groupId: 'group-a1' });
        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'group'))
            .toMatchObject({ status: 'error', hasMore: true }));

        await act(async () => {
            latest.retry('group');
            await vi.waitFor(() => expect(listTeamGroups).toHaveBeenCalledWith(expect.objectContaining({
                address: { serverId: 'home-one', teamId: 'team-b' },
            })));
        });
        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'group'))
            .toMatchObject({ status: 'idle', hasMore: true }));

        await act(async () => {
            latest.loadMore('group');
            await vi.waitFor(() => expect(listTeamGroups).toHaveBeenCalledWith(expect.objectContaining({
                address: { serverId: 'home-one', teamId: 'team-a' }, cursor: 'groups-a-2',
            })));
        });
        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'group'))
            .toMatchObject({ loadingMore: false, hasMore: false }));
        const finalSource = latest.sections.find((section) => section.kind === 'group')!;
        const finalRows = await finalSource.resolveCandidates!('', new AbortController().signal);
        expect(finalRows.map((row) => row.principal.ref)).toEqual(expect.arrayContaining([
            { kind: 'group', teamId: 'team-a', groupId: 'group-a1' },
            { kind: 'group', teamId: 'team-a', groupId: 'group-a2' },
            { kind: 'group', teamId: 'team-b', groupId: 'group-b1' },
        ]));
        expect(finalSource.hasMore).toBe(false);
    });

    it('names an outage alike for People and Teams, and asks both again when the Home reconnects', async () => {
        const { serverId } = await serveAccountSearch(1, 'https://session-access-outage.example.test');
        const online = vi.mocked(runTeamAction);
        online.mockResolvedValue({ kind: 'failed', failure: { kind: 'unreachable', code: null, retryable: true } } as never);
        setRuntimeFetch(async (input) => {
            if (new URL(String(input)).pathname === '/v1/user/search') throw new TypeError('Failed to fetch');
            return Response.json({});
        });
        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe serverId={serverId} onValue={(value) => { latest = value; }} />);
        const section = (kind: 'account' | 'team') => latest.sections.find((candidate) => candidate.kind === kind)!;
        const reportIncomplete = vi.fn();
        await act(async () => {
            await expect(section('account').resolveCandidates!('candidate_', new AbortController().signal, reportIncomplete)).resolves.toEqual([]);
        });
        expect(reportIncomplete).toHaveBeenCalled();
        const outage = { status: 'error', error: { message: t('teams.unavailable.offline'), retryable: true } };
        await vi.waitFor(() => expect(section('team')).toMatchObject(outage));
        expect(section('account')).toMatchObject(outage);

        online.mockResolvedValue({ kind: 'succeeded', value: { items: [team('team-a')], nextCursor: null } } as never);
        await act(async () => { publishHomeAccountChange(serverId, undefined, { source: 'connected', changesCatchUp: true }); });
        await vi.waitFor(() => expect(section('team').status).toBe('idle'));
        expect(section('account')).toMatchObject({ status: 'idle' });
    });

    it('keeps a partial Team page and retries its exact continuation', async () => {
        vi.mocked(runTeamAction)
            .mockResolvedValueOnce({
                kind: 'succeeded', value: { items: [team('team-a')], nextCursor: 'teams-page-2' },
            } as never)
            .mockRejectedValueOnce(new Error('temporary Team directory failure'))
            .mockResolvedValueOnce({
                kind: 'succeeded', value: { items: [team('team-b')], nextCursor: null },
            } as never);

        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe serverId="team-page-retry-home" onValue={(value) => { latest = value; }} />);
        await vi.waitFor(() => expect(latest.teamDirectoryStatus).toBe('ready'));

        await act(async () => {
            latest.loadMore('team');
            await vi.waitFor(() => expect(runTeamAction).toHaveBeenCalledTimes(2));
        });
        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'team'))
            .toMatchObject({ status: 'error', cursor: 'teams-page-2', hasMore: true }));
        const partialSource = latest.sections.find((section) => section.kind === 'team')!;
        await expect(partialSource.resolveCandidates!('', new AbortController().signal))
            .resolves.toHaveLength(1);

        await act(async () => {
            latest.retry('team');
            await vi.waitFor(() => expect(runTeamAction).toHaveBeenLastCalledWith(expect.objectContaining({
                input: expect.objectContaining({ cursor: 'teams-page-2' }),
            })));
        });
        await vi.waitFor(() => expect(latest.sections.find((section) => section.kind === 'team'))
            .toMatchObject({ status: 'idle', cursor: null, hasMore: false }));
        const completeSource = latest.sections.find((section) => section.kind === 'team')!;
        await expect(completeSource.resolveCandidates!('', new AbortController().signal))
            .resolves.toHaveLength(2);
    });

    it("says how many people a Team has and the viewer's standing on its row", async () => {
        vi.mocked(runTeamAction).mockResolvedValueOnce({ kind: 'succeeded', value: { items: [{
            ...team('studio'), name: 'Studio', viewerRole: 'member',
            capabilities: { viewTeam: true, leave: true },
            counts: { members: 6, suspendedMembers: 0, groups: null, waitingInvitations: null },
        }], nextCursor: null } } as never);
        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe serverId="team-row-summary-home" onValue={(value) => { latest = value; }} />);
        await vi.waitFor(() => expect(latest.teamDirectoryStatus).toBe('ready'));
        const rows = await latest.sections.find((section) => section.kind === 'team')!
            .resolveCandidates!('', new AbortController().signal);
        expect(rows[0]!.principal.displayName).toBe('Studio');
        expect(rows[0]!.principal.secondaryLabel).toMatch(/6/);
        expect(rows[0]!.principal.secondaryLabel).toMatch(/member/i);
    });

    it('projects exact Team membership and Group identities through the canonical directory', async () => {
        const memberLoadMore = vi.fn();
        const groupRetry = vi.fn();
        vi.mocked(useTeamMembersRoster).mockReturnValue({
            rows: [{
                v: 1, id: 'membership-11', teamId: 'team-a', accountId: 'account-11',
                account: { accountId: 'account-11', name: 'Chosen Name', firstName: 'Beyond', lastName: 'Page', username: null, avatarUrl: null },
                role: 'member', status: 'active', historyAccess: 'from_join', management: { kind: 'native' },
                capabilities: {}, joinedAt: 1,
            }, {
                v: 1, id: 'membership-suspended', teamId: 'team-a', accountId: 'account-suspended',
                account: { accountId: 'account-suspended', name: 'Suspended', firstName: 'Suspended', lastName: null, username: null, avatarUrl: null },
                role: 'member', status: 'suspended', historyAccess: 'from_join', management: { kind: 'native' },
                capabilities: {}, joinedAt: 1,
            }],
            status: 'ready', error: null, hasMore: true, loadMore: memberLoadMore, reload: vi.fn(),
        } as never);
        vi.mocked(useTeamGroups).mockReturnValue({
            rows: [{ v: 1, id: 'group-7', teamId: 'team-a', name: {
                kind: 'available', label: { content: { t: 'plain', v: 'Platform' }, recipientEnvelope: null },
            }, memberCount: 3 }],
            status: 'error', error: { kind: 'unreachable', retryable: true, code: null }, hasMore: false,
            loadMore: vi.fn(), reload: groupRetry, isCurrent: false,
        } as never);

        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe teamId="team-a" onValue={(value) => { latest = value; }} />);

        const people = latest.sections.find((section) => section.kind === 'account')!;
        const peopleRows = await people.resolveCandidates!('', new AbortController().signal);
        expect(peopleRows[0]).toMatchObject({
            principal: { ref: { kind: 'account', accountId: 'account-11' }, displayName: 'Chosen Name' },
            teamMembership: { teamId: 'team-a', teamMembershipId: 'membership-11', accountId: 'account-11' },
        });
        expect(peopleRows.map((row) => row.principal.ref)).not.toContainEqual({ kind: 'account', accountId: 'account-suspended' });
        expect(people.hasMore).toBe(true);
        latest.loadMore('account');
        expect(memberLoadMore).toHaveBeenCalledOnce();

        await vi.waitFor(async () => {
            const groupRows = await latest.sections.find((section) => section.kind === 'group')!
                .resolveCandidates!('', new AbortController().signal);
            expect(groupRows[0]).toMatchObject({
                principal: {
                    ref: { kind: 'group', teamId: 'team-a', groupId: 'group-7' },
                    displayName: 'Platform',
                },
                teamGroup: { teamId: 'team-a', teamGroupId: 'group-7' },
            });
        });
        const groups = latest.sections.find((section) => section.kind === 'group')!;
        expect(groups.status).toBe('error');
        latest.retry('group');
        expect(groupRetry).toHaveBeenCalledOnce();
        // An empty lookup is not a lookup: it leaves the roster on its unqueried sequence
        // instead of restarting it, so the pages already read still answer.
        expect(vi.mocked(useTeamMembersRoster).mock.calls.every(([params]) => !params.query)).toBe(true);
    });

    it('asks the Home for a Team member no loaded roster page contains', async () => {
        // Rows the Home answered with for this lookup. Nothing about them matches the typed
        // text locally, which is the point: the Home's matcher decides, not this editor.
        vi.mocked(useTeamMembersRoster).mockReturnValue({
            rows: [
                membership('membership-99', 'account-99', 'Beyond', 'active'),
                membership('membership-98', 'account-98', 'Beyond', 'suspended'),
            ],
            status: 'ready', error: null, hasMore: true, loadMore: vi.fn(), reload: vi.fn(),
        } as never);

        let latest!: SessionAccessDirectory;
        await renderScreen(<Probe teamId="team-a" onValue={(value) => { latest = value; }} />);

        const people = latest.sections.find((section) => section.kind === 'account')!;
        let rows: readonly SessionAccessCandidateRowModel[] = [];
        await act(async () => { rows = await people.resolveCandidates!('Seventh', new AbortController().signal); });

        await vi.waitFor(() => expect(useTeamMembersRoster).toHaveBeenLastCalledWith(expect.objectContaining({
            address: { serverId: 'home-one', teamId: 'team-a' },
            filter: 'all',
            query: 'Seventh',
        })));
        // A member outside the loaded pages is still found, and a suspended membership is
        // still not a collaboration principal.
        expect(rows.map((row) => row.principal.ref)).toEqual([{ kind: 'account', accountId: 'account-99' }]);
        expect(rows[0]).toMatchObject({
            teamMembership: { teamId: 'team-a', teamMembershipId: 'membership-99', accountId: 'account-99' },
        });
    });
});
