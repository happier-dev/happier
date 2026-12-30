import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { SessionAccessCreationRefusalV1Schema, type SessionAccessCreationRefusalV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import type { SessionInitialAccessDraftV1 } from '@happier-dev/protocol/sessions/access/sessionInitialAccessDraftV1';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit';
import { resetTeamsSnapshotsForTests } from '@/sync/store/teams/teamsSnapshots';
import { resetTeamsDirectoryEngineForTests } from '@/sync/engine/teams/teamsDirectoryEngine';
import { teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { t } from '@/text';
import { reconcileSessionAccessDraftForHome } from '@/sync/domains/session/access/sessionAccessDraftReconciliation';

import { useNewSessionAccessDraftController } from './useNewSessionAccessDraftController';
import { useNewSessionAccessDraft, type NewSessionAccessDraftState } from './useNewSessionAccessDraft';
import type { SessionCollaborationAvailability } from '@/hooks/session/useSessionCollaborationAvailability';
import type { SessionAccessCandidateRowModel } from './sessionAccessEditorTypes';
import { sessionAccessSubjectKey } from './projectSessionAccessEditorSnapshot';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resolveTeamSignInDestination } from '@/components/teams/entry/teamSignInHome';
import { completeTeamSignInBrowserReturn, readTeamSignInContinuationOrigin } from '@/components/teams/entry/teamSignInPath';
import { getTempData } from '@/utils/sessions/tempDataStore';

const routerPush = vi.hoisted(() => vi.fn());
const routeParams = vi.hoisted(() => ({ current: {} as Record<string, string> }));

vi.mock('expo-router', async (importOriginal) => {
    const original = await importOriginal<Record<string, unknown>>();
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return { ...original, ...createExpoRouterMock({ params: () => routeParams.current, router: { push: routerPush } }).module };
});

afterEach(() => {
    standardCleanup();
    // The Teams directory keeps its rows for the Account across screens.
    resetTeamsDirectoryEngineForTests();
    resetTeamsSnapshotsForTests();
    creationDecisionNetworkMode.enabled = false;
    resetRuntimeFetch();
    routerPush.mockClear();
    routeParams.current = {};
    vi.restoreAllMocks();
});

vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

// Directory sources are the network boundary; the draft owner below stays real.
const runTeamActionMock = vi.hoisted(() => vi.fn(
    async (_request: Readonly<{ input: Record<string, unknown> }>) => ({
        kind: 'failed' as const,
        failure: { kind: 'unreachable' as const, retryable: true, code: null },
    }),
));
const creationDecisionNetworkMode = vi.hoisted(() => ({ enabled: false }));
vi.mock('@/sync/api/session/sessionAccessApi', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/sync/api/session/sessionAccessApi')>();
    return {
        ...actual,
        resolveSessionAccessCreationDecision: (options: Parameters<typeof actual.resolveSessionAccessCreationDecision>[0]) => creationDecisionNetworkMode.enabled
            ? actual.resolveSessionAccessCreationDecision(options)
            : Promise.resolve({
                v: 1 as const,
                teamId: options.teamId,
                teamName: options.teamId,
                requiredByPolicy: options.teamId === 'team-required',
                defaultGrant: options.teamId === 'team-default' ? { accessLevel: 'edit' as const, canApprovePermissions: false } : null,
                externalSharingPolicy: options.teamId === 'team-required' ? 'team_admins_only' as const : 'allowed' as const,
            }),
    };
});
vi.mock('@/sync/ops/teams/teamActionClient', () => ({
    runTeamAction: runTeamActionMock,
}));
vi.mock('@/sync/domains/scope/useServerCredentialAccountScopes', () => ({
    useServerCredentialAccountScopeResolution: (serverId: string | null) => serverId
        ? { kind: 'bound', scope: { serverId, accountId: 'creator' } }
        : { kind: 'unbound' },
    useServerCredentialAccountScopeBinding: () => ({ binding: null, resolution: { kind: 'resolving' } }),
}));
vi.mock('@/hooks/session/useSessionCollaborationAvailability', () => ({
    useSessionCollaborationAvailability: () => 'available',
}));
// This suite exercises the real draft/currentness and editor-controller
// owners. Keep their presentation leaf inert so unrelated Markdown/plugin
// renderer graphs are not part of this owner-level test.
vi.mock('./SessionAccessEditor', () => ({ SessionAccessEditor: 'SessionAccessEditor' }));

const scope = { serverId: 'home-one', accountId: 'creator' };
const draftId = '88945c12-15d4-427f-b7c0-d37cd1c31a21';

describe('reconcileSessionAccessDraftForHome', () => {
    const access: SessionInitialAccessDraftV1 = {
        grants: [{ subject: { kind: 'account', accountId: 'alice' }, accessLevel: 'view', canApprovePermissions: false }],
    };

    it('keeps the draft while the target Home is unchanged', () => {
        expect(reconcileSessionAccessDraftForHome({ access, previousServerId: 'home-one', nextServerId: 'home-one' }))
            .toEqual({ access, removedCount: 0, changed: false });
    });

    it('drops Home-local principals the new Home cannot address and reports the change', () => {
        expect(reconcileSessionAccessDraftForHome({ access, previousServerId: 'home-one', nextServerId: 'home-two' }))
            .toEqual({ access: null, removedCount: 1, changed: true });
    });
});

type Controller = ReturnType<typeof useNewSessionAccessDraftController>;

function Probe(props: Readonly<{
    initial: SessionInitialAccessDraftV1 | null;
    initialPrimaryTeamId?: string | null;
    homeReconciled?: boolean;
    availability: SessionCollaborationAvailability;
    /** Mirrors an open editor presentation; the composer's closed chip does not demand candidates. */
    demanded?: boolean;
    scope?: typeof scope;
    onReady: (controller: Controller, access: SessionInitialAccessDraftV1 | null, primaryTeamId: string | null) => void;
}>) {
    const [access, setAccess] = React.useState(props.initial);
    const [primaryTeamId, setPrimaryTeamId] = React.useState<string | null>(props.initialPrimaryTeamId ?? null);
    const controller = useNewSessionAccessDraftController({
        scope: props.scope ?? scope, draftId, draftScope: props.scope ?? scope, access, primaryTeamId, availability: props.availability,
        homeReconciled: props.homeReconciled === true,
        enteredContextTeamId: React.useRef(props.initialPrimaryTeamId ?? null),
        demanded: props.demanded !== false,
        onChange: setAccess, onPrimaryTeamIdChange: setPrimaryTeamId,
    });
    props.onReady(controller, access, primaryTeamId);
    return null;
}

describe('useNewSessionAccessDraftController', () => {
    it('resolves restored off-page selected identities only when demanded and rejects late Home results', async () => {
        const first = await upsertServerProfile({ name: 'Draft first', serverUrl: 'https://draft-first.example.test' });
        const second = await upsertServerProfile({ name: 'Draft second', serverUrl: 'https://draft-second.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        const requested: Array<{ origin: string; body: unknown }> = [];
        let releaseFirst!: (response: Response) => void;
        const firstResponse = new Promise<Response>((resolve) => { releaseFirst = resolve; });
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                requested.push({ origin: parsed.origin, body: JSON.parse(String(init?.body)) });
                if (parsed.origin === 'https://draft-first.example.test') return firstResponse;
                return new Response(JSON.stringify({ v: 1, principals: [
                    { kind: 'account', accountId: 'off-page-alice', username: 'second-alice', firstName: 'Alice', lastName: 'Second', avatarUrl: null },
                    { kind: 'account', accountId: 'off-page-bob', username: 'second-bob', firstName: 'Bob', lastName: 'Second', avatarUrl: null },
                ] }));
            }
            return new Response('{}', { status: 404 });
        });
        const initial: SessionInitialAccessDraftV1 = { grants: [
            { subject: { kind: 'account', accountId: 'off-page-alice' }, accessLevel: 'edit', canApprovePermissions: false },
            { subject: { kind: 'account', accountId: 'off-page-bob' }, accessLevel: 'admin', canApprovePermissions: true },
        ] };
        let latest!: Controller;
        const element = (serverId: string, demanded: boolean) => <Probe initial={initial}
            scope={{ serverId, accountId: 'creator' }} demanded={demanded} availability="available"
            onReady={(controller) => { latest = controller; }} />;
        const screen = await renderScreen(element(first.id, false));
        expect(requested).toEqual([]);
        await screen.update(element(first.id, true));
        await vi.waitFor(() => expect(requested).toHaveLength(1));
        await screen.update(element(second.id, true));
        await vi.waitFor(() => expect(latest.model.grants.map((row) => row.principal.displayName)).toEqual(['Alice Second', 'Bob Second']));
        expect(latest.model.grants.map((row) => row.principal.accessibilityLabel)).toEqual([
            'Alice Second, @second-alice', 'Bob Second, @second-bob',
        ]);
        expect(latest.query.read()).toBe('');
        expect(requested[1]).toEqual({ origin: 'https://draft-second.example.test', body: {
            v: 1, subjects: initial.grants.map((grant) => grant.subject),
        } });
        await act(async () => { releaseFirst(new Response(JSON.stringify({ v: 1, principals: [
            { kind: 'account', accountId: 'off-page-alice', username: 'wrong-home', firstName: 'Wrong', lastName: 'Home', avatarUrl: null },
        ] }))); });
        expect(latest.model.grants.map((row) => row.principal.displayName)).toEqual(['Alice Second', 'Bob Second']);
    });

    it('leaves the typed search to the sheet when a person is added', async () => {
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={{ grants: [] }} availability="available" onReady={(controller) => { latest = controller; }} />);
        await act(async () => { latest!.actions.setQuery('alice'); });
        await act(async () => { latest!.actions.addPrincipal({ kind: 'account', accountId: 'off-page-alice' }); });
        expect(latest!.model.grants).toHaveLength(1);
        expect(latest!.query.read()).toBe('alice');
    });

    it('keeps restored selected Accounts distinguishable without a directory search', async () => {
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={{ grants: [
            { subject: { kind: 'account', accountId: 'off-page-alice' }, accessLevel: 'edit', canApprovePermissions: false },
            { subject: { kind: 'account', accountId: 'off-page-bob' }, accessLevel: 'admin', canApprovePermissions: true },
        ] }} availability="available" onReady={(controller) => { latest = controller; }} />);

        // Selected recipients must remain identifiable even when they are not in
        // the currently loaded search page (or the directory is unavailable).
        expect(new Set(latest!.model.grants.map((row) => row.principal.displayName)).size).toBe(2);
        expect(new Set(latest!.model.grants.map((row) => row.principal.accessibilityLabel)).size).toBe(2);
        expect(latest!.query.read()).toBe('');
        expect(latest!.model.grants.map((row) => row.grant)).toEqual([
            { kind: 'account', accountId: 'off-page-alice' },
            { kind: 'account', accountId: 'off-page-bob' },
        ]);
    });

    it('surfaces a Home-change reconciliation instead of silently dropping access choices', async () => {
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} availability="available" homeReconciled
            onReady={(controller) => { latest = controller; }} />);

        expect(latest!.model.notice).toMatchObject({
            reason: { code: 'session_access_home_reconciled' },
        });
    });

    it('edits only the synchronized creation draft and removes a draft row without acknowledgement', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'acme', name: 'Acme',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        // Read through a typed accessor so the assertions keep the draft's real
        // union instead of the `null` its initializer narrows to.
        const readDraft = (): SessionInitialAccessDraftV1 | null => draft;
        await renderScreen(<Probe initial={null} availability="available" onReady={(controller, access) => { latest = controller; draft = access; }} />);

        await act(async () => { latest!.actions.addPrincipal({ kind: 'account', accountId: 'alice' }); });
        expect(draft).toEqual({
            grants: [{ subject: { kind: 'account', accountId: 'alice' }, accessLevel: 'view', canApprovePermissions: false }],
        });
        expect(latest!.model.grants).toHaveLength(1);
        expect(latest!.model.accessMode).toBe('editable');

        await vi.waitFor(() => expect(latest!.model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'acme' }),
        ])));
        await act(async () => { latest!.actions.setContext('acme'); });
        expect(latest!.model.context?.primaryTeamId).toBe('acme');

        await act(async () => { latest!.actions.setAccessLevel({ kind: 'account', accountId: 'alice' }, 'admin'); });
        expect(readDraft()?.grants[0]?.accessLevel).toBe('admin');

        await act(async () => { latest!.actions.setPermissionDelegation({ kind: 'account', accountId: 'alice' }, true); });
        expect(readDraft()?.grants[0]?.canApprovePermissions).toBe(true);

        // Selecting View clears delegation through the same draft projection.
        await act(async () => { latest!.actions.setAccessLevel({ kind: 'account', accountId: 'alice' }, 'view'); });
        expect(readDraft()?.grants[0]).toEqual({
            subject: { kind: 'account', accountId: 'alice' }, accessLevel: 'view', canApprovePermissions: false,
        });

        // A draft row is local, so removal is immediate rather than two-step.
        await act(async () => { latest!.actions.requestRemove({ kind: 'account', accountId: 'alice' }); });
        expect(draft).toBeNull();
        expect(latest!.model.grants).toHaveLength(0);
    });

    it('refuses to author access on a Home that does not share Sessions and explains why', async () => {
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        const seeded: SessionInitialAccessDraftV1 = {
            grants: [{ subject: { kind: 'team', teamId: 'acme' }, accessLevel: 'view', canApprovePermissions: false }],
        };
        await renderScreen(<Probe initial={seeded} availability="unavailable" onReady={(controller, access) => { latest = controller; draft = access; }} />);

        expect(latest!.model.accessMode).toBe('read_only');
        expect(latest!.model.notice).toMatchObject({ message: t('session.collaboration.accessUnavailableReason'), action: 'clear_access' });
        expect(latest!.model.directory.sections).toHaveLength(0);

        await act(async () => { latest!.actions.addPrincipal({ kind: 'account', accountId: 'alice' }); });
        expect(draft).toEqual(seeded);

        await act(async () => { latest!.actions.clearAccess(); });
        expect(draft).toBeNull();
        expect(latest!.model.context?.primaryTeamId).toBeNull();
    });

    it('discovers Groups from member Teams that are not already present in the access draft', async () => {
        runTeamActionMock
            .mockResolvedValueOnce({
                kind: 'succeeded', value: { items: [teamSummaryFixture({
                    id: 'team-new', name: 'New Team',
                    policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }),
                })], nextCursor: null },
            } as never)
            .mockResolvedValueOnce({
                kind: 'succeeded',
                value: { items: [{ id: 'group-new', teamId: 'team-new', name: { kind: 'available', label: {
                    content: { t: 'plain', v: 'New Group' }, recipientEnvelope: null, legacyPlaintext: true,
                } } }], nextCursor: null },
            } as never);
        let latest: Controller | null = null;
        await renderScreen(<Probe
            initial={null}
            availability="available"
            onReady={(controller) => { latest = controller; }}
        />);
        const groups = latest!.model.directory.sections.find((section) => section.kind === 'group');
        expect(groups).toBeDefined();
        let candidates: readonly SessionAccessCandidateRowModel[] = [];
        await act(async () => {
            candidates = await groups!.resolveCandidates!('', new AbortController().signal);
        });
        expect(candidates.map((candidate) => candidate.principal.ref)).toEqual([
            { kind: 'group', teamId: 'team-new', groupId: 'group-new' },
        ]);
        await act(async () => { latest!.actions.addPrincipal(candidates[0]!.principal.ref); });
        await vi.waitFor(() => expect(latest!.model.grants[0]?.principal.displayName).toBe('New Group'));
    });

    it('offers an ungranted Team and applies its required floor only after reviewed confirmation', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-required', name: 'Required Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_required', externalSharingPolicy: 'team_admins_only' }),
            })], nextCursor: null },
        } as never);
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        await renderScreen(<Probe initial={null} availability="available" onReady={(controller, access) => {
            latest = controller;
            draft = access;
        }} />);

        await vi.waitFor(() => expect(latest!.model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-required', label: 'Required Team' }),
        ])));
        await act(async () => { latest!.actions.setContext('team-required'); });
        expect(latest!.model.context?.confirmation?.consequences).toHaveLength(2);
        expect(latest!.model.context?.primaryTeamId).toBeNull();
        expect(draft).toBeNull();

        await act(async () => { latest!.actions.confirmContext(); });
        expect(latest!.model.context?.primaryTeamId).toBe('team-required');
        expect(draft).toEqual({ grants: [{
            subject: { kind: 'team', teamId: 'team-required' },
            accessLevel: 'edit',
            canApprovePermissions: false,
        }] });
    });

    it('derives the required Team floor for a restored context, not only an in-editor change', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-required', name: 'Required Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_required', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        // A restored draft carries the Team context without ever passing through
        // the in-editor context change that used to be the only seed.
        await renderScreen(<Probe initial={null} initialPrimaryTeamId="team-required" availability="available"
            onReady={(controller, access) => { latest = controller; draft = access; }} />);

        await vi.waitFor(() => expect(latest!.model.grants).toHaveLength(1));
        expect(draft).toEqual({ grants: [{
            subject: { kind: 'team', teamId: 'team-required' }, accessLevel: 'edit', canApprovePermissions: false,
        }] });
        expect(latest!.model.grants[0]).toMatchObject({
            requiredByTeamPolicy: true, removal: { kind: 'blocked' },
        });
    });

    it('raises a Team-credential visibility grant to the required Edit floor instead of locking View', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-required', name: 'Required Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_required', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        const credentialSeeded: SessionInitialAccessDraftV1 = { grants: [{
            subject: { kind: 'team', teamId: 'team-required' }, accessLevel: 'view', canApprovePermissions: false,
        }] };
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = credentialSeeded;
        await renderScreen(<Probe initial={credentialSeeded} initialPrimaryTeamId="team-required" availability="available"
            onReady={(controller, access) => { latest = controller; draft = access; }} />);

        await vi.waitFor(() => expect(draft?.grants[0]?.accessLevel).toBe('edit'));
        expect(latest!.model.grants[0]).toMatchObject({ requiredByTeamPolicy: true });
        expect(latest!.model.grants[0]?.level.value).toBe('edit');
    });

    it('does not revive a removed team_default row when the same draft is restored', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-default', name: 'Default Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        await renderScreen(<Probe initial={null} initialPrimaryTeamId="team-default" availability="available"
            onReady={(controller, access) => { latest = controller; draft = access; }} />);

        await vi.waitFor(() => expect(latest!.model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-default' }),
        ])));
        expect(draft).toBeNull();
        expect(latest!.model.grants).toHaveLength(0);
    });

    it('proposes Edit access for a team_default context but preserves an explicit private override', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-default', name: 'Default Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_default', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        let primaryTeamId: string | null = null;
        await renderScreen(<Probe initial={null} availability="available" onReady={(controller, access, teamId) => {
            latest = controller;
            draft = access;
            primaryTeamId = teamId;
        }} />);

        await vi.waitFor(() => expect(latest!.model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-default', label: 'Default Team' }),
        ])));
        await act(async () => { latest!.actions.setContext('team-default'); });

        expect(primaryTeamId).toBe('team-default');
        expect(draft).toEqual({ grants: [{
            subject: { kind: 'team', teamId: 'team-default' },
            accessLevel: 'edit',
            canApprovePermissions: false,
        }] });
        expect(latest!.model.grants[0]?.removal.kind).toBe('allowed');
        expect(latest!.placementPending).toBe(false);

        await act(async () => { latest!.actions.requestRemove({ kind: 'team', teamId: 'team-default' }); });
        expect(draft).toBeNull();
        expect(primaryTeamId).toBe('team-default');
        expect(latest!.model.context?.primaryTeamId).toBe('team-default');
        expect(latest!.placementPending).toBe(true);
    });

    it.each([
        ['team-default', 'team-private'], ['team-private', 'team-default'],
    ])('gives the newly chosen Team only what its own policy says (%s, then %s)', async (first, second) => {
        let latest: Controller | null = null;
        let draft: SessionInitialAccessDraftV1 | null = null;
        let primaryTeamId: string | null = null;
        await renderScreen(<Probe initial={null} availability="available" onReady={(controller, access, teamId) => {
            latest = controller;
            draft = access;
            primaryTeamId = teamId;
        }} />);
        for (const teamId of [first, second]) {
            await act(async () => { latest!.actions.setContext(teamId); });
            if (latest!.model.context?.confirmation) await act(async () => { latest!.actions.confirmContext(); });
            expect(primaryTeamId).toBe(teamId);
        }
        // Only the Team whose Sessions start shared has a row. Nobody chose one for the private Team.
        expect(draft).toEqual({ grants: [{
            subject: { kind: 'team', teamId: 'team-default' }, accessLevel: 'edit', canApprovePermissions: false,
        }] });
    });

    it('labels the absence of a primary Team without implying retained recipients are removed', async () => {
        const initial: SessionInitialAccessDraftV1 = { grants: [{
            subject: { kind: 'account', accountId: 'account-recipient' },
            accessLevel: 'view',
            canApprovePermissions: false,
        }] };
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={initial} availability="available"
            onReady={(controller) => { latest = controller; }} />);

        expect(latest!.model.grants).toHaveLength(1);
        expect(latest!.model.context?.options.find((option) => option.teamId === null)?.label)
            .toBe(t('session.access.noPrimaryTeam'));
    });

    it('keeps Team context choices on the canonical Team cursor as more candidates load', async () => {
        runTeamActionMock
            .mockResolvedValueOnce({
                kind: 'succeeded', value: { items: [teamSummaryFixture({
                    id: 'team-first', name: 'First Team',
                    policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }),
                })], nextCursor: 'team-page-two' },
            } as never)
            .mockResolvedValueOnce({
                kind: 'succeeded', value: { items: [teamSummaryFixture({
                    id: 'team-second', name: 'Second Team',
                    policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }),
                })], nextCursor: null },
            } as never);
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} availability="available" onReady={(controller) => { latest = controller; }} />);
        await vi.waitFor(() => expect(latest!.model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-first' }),
        ])));

        await act(async () => { latest!.actions.loadMore('team'); });
        await vi.waitFor(() => expect(latest!.model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-second' }),
        ])));
        expect(runTeamActionMock.mock.calls.at(-1)?.[0].input).toMatchObject({ cursor: 'team-page-two' });
    });

    it('surfaces a blocked draft choice instead of leaving its explanation control inert', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-required', name: 'Required Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_required', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        const seeded: SessionInitialAccessDraftV1 = { grants: [{
            subject: { kind: 'team', teamId: 'team-required' }, accessLevel: 'edit', canApprovePermissions: false,
        }] };
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={seeded} initialPrimaryTeamId="team-required" availability="available"
            onReady={(controller) => { latest = controller; }} />);
        await vi.waitFor(() => expect(latest!.model.context?.options[0]?.blockedReason).toBeDefined());

        const reason = latest!.model.context!.options[0]!.blockedReason!;
        act(() => { latest!.actions.explain(reason); });

        expect(latest!.model.notice).toMatchObject({ message: reason.message, reason });
    });
});

function AccessDraftProbe(props: Readonly<{
    serverId: string;
    sourceRevision: number;
    sourceAccess: SessionInitialAccessDraftV1 | null;
    sourcePrimaryTeamId: string | null;
    sourceAccessConflict?: boolean;
    sourcePrimaryTeamConflict?: boolean;
    projectTeamId?: string;
    /** Mounts the composer popover exactly as the chip host does when it opens. */
    popoverOpen?: boolean;
    onReady: (state: NewSessionAccessDraftState) => void;
}>) {
    const state = useNewSessionAccessDraft({
        draftId,
        draftScope: { serverId: props.serverId, accountId: 'creator' },
        targetServerId: props.serverId,
        initialAccess: props.sourceAccess,
        initialPrimaryTeamId: props.sourcePrimaryTeamId,
        sourceRevision: props.sourceRevision,
        sourceAccessConflict: props.sourceAccessConflict ?? false,
        sourcePrimaryTeamConflict: props.sourcePrimaryTeamConflict ?? false,
        projectTeamId: React.useRef(props.projectTeamId ?? null),
    });
    props.onReady(state);
    const popoverContent = props.popoverOpen ? state.chip?.popoverContent : null;
    return typeof popoverContent === 'function'
        ? <>{popoverContent({ requestClose: () => {}, maxHeight: 420 })}</>
        : popoverContent ?? null;
}

function accessDraftEditor(state: NewSessionAccessDraftState, requestClose: () => void = () => {}) {
    const content = state.chip?.popoverContent;
    // The popover is supplied in the host's render form so Escape reaches the editor.
    if (typeof content !== 'function') throw new Error('expected the New Session access popover render form');
    const element = content({ requestClose, maxHeight: 420 }) as React.ReactElement<{
        actions: ReturnType<typeof useNewSessionAccessDraftController>['actions'];
        model: ReturnType<typeof useNewSessionAccessDraftController>['model'];
        onRequestClose?: () => void;
    }> | undefined;
    if (!element) throw new Error('expected mounted New Session access editor');
    return element.props;
}

function accessDraftActions(state: NewSessionAccessDraftState) {
    return accessDraftEditor(state).actions;
}

describe('useNewSessionAccessDraft repository currentness', () => {
    const alice: SessionInitialAccessDraftV1 = { grants: [{
        subject: { kind: 'account', accountId: 'alice' }, accessLevel: 'view', canApprovePermissions: false,
    }] };
    const bob: SessionInitialAccessDraftV1 = { grants: [{
        subject: { kind: 'account', accountId: 'bob' }, accessLevel: 'edit', canApprovePermissions: false,
    }] };

    it('finds an eligible person on the selected Home without the social feed or Teams', async () => {
        const first = await upsertServerProfile({ name: 'First Home', serverUrl: 'https://candidate-first.example.test' });
        const second = await upsertServerProfile({ name: 'Second Home', serverUrl: 'https://candidate-second.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        const searches: string[] = [];
        setRuntimeFetch(async (url) => {
            const request = new URL(String(url));
            if (request.pathname === '/v1/auth/ping') return Response.json({});
            if (request.pathname === '/v1/user/search') {
                searches.push(request.href);
                const users = request.origin === second.serverUrl && request.searchParams.get('purpose') === 'collaboration'
                    ? [{ id: 'alice', firstName: 'Alice', lastName: null, username: 'alice', avatar: null, bio: null, status: 'friend', publicKey: null }]
                    : [];
                return Response.json({ users, nextCursor: null });
            }
            return Response.json({}, { status: 404 });
        });
        let latest!: NewSessionAccessDraftState;
        const probe = (serverId: string, open = false) => <AccessDraftProbe serverId={serverId} sourceRevision={1}
            sourceAccess={null} sourcePrimaryTeamId={null} popoverOpen={open} onReady={(state) => { latest = state; }} />;
        const screen = await renderScreen(probe(first.id));
        await screen.update(probe(second.id));

        expect(latest.chip).not.toBeNull();
        expect(latest.chip?.pending).toBe(false);
        expect(searches).toEqual([]);

        await screen.update(probe(second.id, true));
        const people = accessDraftEditor(latest).model.directory.sections.find((section) => section.kind === 'account');
        let candidates: readonly SessionAccessCandidateRowModel[] = [];
        await act(async () => { candidates = await people!.resolveCandidates!('alice', new AbortController().signal); });
        expect(candidates.map((candidate) => candidate.principal.ref)).toEqual([{ kind: 'account', accountId: 'alice' }]);
        expect(searches).toEqual([`${second.serverUrl}/v1/user/search?query=alice&purpose=collaboration`]);
    });

    it('adopts a newer synchronized access/team choice and exposes that same snapshot to the editor', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId="team-old" onReady={(state) => { latest = state; }} />);

        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={bob} sourcePrimaryTeamId="team-synced" onReady={(state) => { latest = state; }} />);

        expect(latest).toMatchObject({ access: bob, primaryTeamId: 'team-synced' });
    });

    const defaultTeamGrant = (accessLevel: 'view' | 'edit'): SessionInitialAccessDraftV1 => ({ grants: [{
        subject: { kind: 'team', teamId: 'team-default' }, accessLevel, canApprovePermissions: false,
    }] });
    const groupGrant: SessionInitialAccessDraftV1 = { grants: [{
        subject: { kind: 'group', teamId: 'team-default', groupId: 'group-one' }, accessLevel: 'view', canApprovePermissions: false,
    }] };
    it.each([
        ['keeps a row removed on another device removed', undefined, null, null],
        ['offers the row for the Team of the Project chosen here', 'team-default', null, defaultTeamGrant('edit')],
        ['keeps the View chosen by hand for the Team of that Project', 'team-default', defaultTeamGrant('view'), defaultTeamGrant('view')],
        ['keeps a Group of that Team the only one shared with', 'team-default', groupGrant, groupGrant],
    ])('%s when the stored draft arrives after opening', async (_name, projectTeamId, sourceAccess, expected) => {
        let latest: NewSessionAccessDraftState | null = null;
        const onReady = (state: NewSessionAccessDraftState) => { latest = state; };
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1} projectTeamId={projectTeamId}
            sourceAccess={null} sourcePrimaryTeamId={null} onReady={onReady} />);

        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2} projectTeamId={projectTeamId}
            sourceAccess={sourceAccess} sourcePrimaryTeamId="team-default" onReady={onReady} />);
        // The Team's policy has been read.
        await vi.waitFor(() => {
            const option = accessDraftEditor(latest!).model.context?.options.find(({ teamId }) => teamId === 'team-default');
            expect(option).toBeDefined();
            expect(option?.blockedReason).toBeUndefined();
        });

        expect(latest).toMatchObject({ access: expected, primaryTeamId: 'team-default' });
    });

    it('makes the first shared Team primary, and keeps a cleared primary Team cleared beside its row', async () => {
        const team = { kind: 'team' as const, teamId: 'team-default' };
        let latest: NewSessionAccessDraftState | null = null;
        const onReady = (state: NewSessionAccessDraftState) => { latest = state; };
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={onReady} />);
        await act(async () => { accessDraftActions(latest!).addPrincipal(team); });
        await vi.waitFor(() => {
            const context = accessDraftEditor(latest!).model.context;
            expect(context?.primaryTeamId).toBe(team.teamId);
            expect(context?.options.find(({ teamId }) => teamId === null)?.blockedReason).toBeUndefined();
            expect(context?.options.find(({ teamId }) => teamId === team.teamId)?.blockedReason).toBeUndefined();
        });
        // Sharing keeps the View it was added with.
        expect(latest!.access?.grants.at(-1)).toEqual({ subject: team, accessLevel: 'view', canApprovePermissions: false });

        await act(async () => { accessDraftActions(latest!).setContext(null); });
        if (accessDraftEditor(latest!).model.context?.confirmation) await act(async () => { accessDraftActions(latest!).confirmContext(); });
        expect(latest!.primaryTeamId).toBeNull();
        await act(async () => { accessDraftActions(latest!).setAccessLevel(team, 'edit'); });
        expect(latest).toMatchObject({ primaryTeamId: null, access: { grants: [{}, { subject: team, accessLevel: 'edit' }] } });
        await screen.unmount();
    });

    const team = (teamId: string) => ({ kind: 'team' as const, teamId });
    it.each([
        ['goes with its row', ['+team-default', '-team-default'], null],
        ['changes from one Team to the other', ['+team-default', '-team-default', '+team-other'], 'team-other'],
        ['goes over to the Team that is left', ['+team-default', '+team-other', '-team-default'], 'team-other'],
        ['stays with the first Team while its row stays', ['+team-default', '+team-other', '-team-other'], 'team-default'],
    ])('a primary Team that sharing wrote %s', async (_name, steps, expected) => {
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={null} sourcePrimaryTeamId={null} onReady={state => { latest = state; }} />);
        for (const step of steps) await act(async () => {
            const { addPrincipal, requestRemove } = accessDraftActions(latest!);
            (step.startsWith('+') ? addPrincipal : requestRemove)(team(step.slice(1)));
        });
        expect(latest!.primaryTeamId).toBe(expected);
        expect(latest!.access?.grants.map(({ subject }) => subject) ?? []).toEqual(expected ? [team(expected)] : []);
    });

    it.each(['by hand', 'with one of its shared accounts'])('keeps a primary Team chosen %s when its row is removed', async (way) => {
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={null} sourcePrimaryTeamId={null} onReady={state => { latest = state; }} />);
        await act(async () => {
            if (way === 'by hand') accessDraftActions(latest!).setContext('team-default');
            else latest!.applyTeamCredentialPolicy('team-default', true);
        });
        if (accessDraftEditor(latest!).model.context?.confirmation) await act(async () => { accessDraftActions(latest!).confirmContext(); });
        await vi.waitFor(() => expect(latest!.access?.grants).toHaveLength(1));
        await act(async () => { accessDraftActions(latest!).requestRemove(team('team-default')); });
        expect(latest).toMatchObject({ access: null, primaryTeamId: 'team-default' });
    });

    it('leaves the primary Team to the Project when another Team is shared with', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1} projectTeamId="team-project"
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={state => { latest = state; }} />);
        await act(async () => { accessDraftActions(latest!).addPrincipal({ kind: 'team', teamId: 'team-default' }); });
        expect(latest!.primaryTeamId).toBeNull();
    });

    it('does not overwrite a newer device edit when an unrelated repository revision arrives', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newer' });
        });
        const locallyEdited = latest!.access;

        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        expect(latest!.access).toEqual(locallyEdited);
        expect(latest!.access?.grants.map((grant) => grant.subject)).toContainEqual({
            kind: 'account', accountId: 'local-newer',
        });
    });

    it('stops treating a field as locally newer when the user returns it to the observed source value', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newer' });
        });
        await act(async () => {
            accessDraftActions(latest!).requestRemove({ kind: 'account', accountId: 'local-newer' });
        });
        expect(latest!.access).toEqual(alice);

        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={bob} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        expect(latest!.access).toEqual(bob);
    });

    it('tracks Team-context currentness independently from access currentness', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-local', name: 'Local Team',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }),
            })], nextCursor: null },
        } as never);
        let latest: NewSessionAccessDraftState | null = null;
        // Team candidates are picker detail, so this case drives the open
        // presentation the person picks a context in.
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1} popoverOpen
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);
        await vi.waitFor(() => expect(accessDraftEditor(latest!).model.context?.options).toEqual(expect.arrayContaining([
            expect.objectContaining({ teamId: 'team-local' }),
        ])));
        await act(async () => { accessDraftActions(latest!).setContext('team-local'); });
        expect(latest!.primaryTeamId).toBe('team-local');

        // An unrelated repository revision still carries the previous Team
        // context. It must not erase this newer device edit.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2} popoverOpen
            sourceAccess={bob} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);
        expect(latest!.access).toEqual(bob);
        expect(latest!.primaryTeamId).toBe('team-local');

        // Once its exact echo is observed, a later Use-synced choice may replace it.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={3} popoverOpen
            sourceAccess={bob} sourcePrimaryTeamId="team-local" onReady={(state) => { latest = state; }} />);
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={4} popoverOpen
            sourceAccess={bob} sourcePrimaryTeamId="team-synced" onReady={(state) => { latest = state; }} />);
        expect(latest!.primaryTeamId).toBe('team-synced');
    });

    it('does not let a stale Use-synced resolution overwrite a newer access edit on this device', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newer' });
        });
        const persistedFirst = latest!.access;
        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newest' });
        });
        const deviceEdited = latest!.access;
        expect(deviceEdited).not.toEqual(persistedFirst);

        // The repository persisted the first edit and flagged a same-field
        // conflict. The editor observes it without losing the newer device edit.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={persistedFirst} sourcePrimaryTeamId={null} sourceAccessConflict
            onReady={(state) => { latest = state; }} />);
        expect(latest!.access).toEqual(deviceEdited);

        // Resolving the older conflict to its synchronized value must not
        // overwrite the edit made after that conflict snapshot was shown.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={3}
            sourceAccess={bob} sourcePrimaryTeamId={null}
            onReady={(state) => { latest = state; }} />);
        expect(latest!.access).toEqual(deviceEdited);
    });

    it('preserves a newer device edit when Keep-device resolves without changing the field value', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newer' });
        });
        const persistedFirst = latest!.access;
        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newest' });
        });
        const deviceEdited = latest!.access;

        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={persistedFirst} sourcePrimaryTeamId={null} sourceAccessConflict
            onReady={(state) => { latest = state; }} />);
        expect(latest!.access).toEqual(deviceEdited);

        // Keep-device re-mints the persisted value without changing it, so the
        // newer unpersisted device edit must survive instead of being replaced
        // by the older persisted echo.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={3}
            sourceAccess={persistedFirst} sourcePrimaryTeamId={null}
            onReady={(state) => { latest = state; }} />);
        expect(latest!.access).toEqual(deviceEdited);
    });

    it('does not let a stale Use-synced resolution overwrite a newer Team context on this device', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => { latest!.applyTeamCredentialPolicy('team-local', false); });
        await act(async () => { latest!.applyTeamCredentialPolicy('team-newer', false); });
        expect(latest!.primaryTeamId).toBe('team-newer');

        // The repository persisted the first context choice and flagged its
        // conflict; the newer device choice is preserved.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={alice} sourcePrimaryTeamId="team-local" sourcePrimaryTeamConflict
            onReady={(state) => { latest = state; }} />);
        expect(latest!.primaryTeamId).toBe('team-newer');
        expect(latest!.access).toEqual(alice);

        // The older conflict can be resolved, but it cannot replace the
        // subsequently selected context still held by this mounted editor.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={3}
            sourceAccess={alice} sourcePrimaryTeamId="team-synced"
            onReady={(state) => { latest = state; }} />);
        expect(latest!.primaryTeamId).toBe('team-newer');
        expect(latest!.access).toEqual(alice);
    });

    it('adds Team visibility for a Team credential without reducing an explicit stronger grant', async () => {
        const acmeAdmin: SessionInitialAccessDraftV1 = { grants: [{
            subject: { kind: 'team', teamId: 'acme' }, accessLevel: 'admin', canApprovePermissions: true,
        }] };
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={acmeAdmin} sourcePrimaryTeamId="acme" onReady={(state) => { latest = state; }} />);

        // The credential only requires that the Team can see the Session. It is
        // not a level decision, so it must not silently reduce the audience the
        // creator already chose (and that a required Team policy may lock).
        await act(async () => { latest!.applyTeamCredentialPolicy('acme', true); });

        expect(latest!.primaryTeamId).toBe('acme');
        expect(latest!.access).toEqual(acmeAdmin);
    });

    it('hands the draft editor the popover host real close instead of a no-op', async () => {
        const requestClose = vi.fn();
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        accessDraftEditor(latest!, requestClose).onRequestClose?.();
        expect(requestClose).toHaveBeenCalledTimes(1);
    });

    it('keeps edits made in the composer popover editor across close and reopen', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const probe = (popoverOpen: boolean) => (
            <AccessDraftProbe serverId="home-one" sourceRevision={1} sourceAccess={alice} sourcePrimaryTeamId={null}
                popoverOpen={popoverOpen} onReady={(state) => { latest = state; }} />
        );
        const screen = await renderScreen(probe(true));
        // One presentation on every layout: the chip opens nothing else.
        expect(latest!.chip!.onOpen).toBeUndefined();
        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'popover-added' });
        });
        await screen.update(probe(false));
        await screen.update(probe(true));
        expect(latest!.access?.grants.map((grant) => grant.subject)).toContainEqual({
            kind: 'account', accountId: 'popover-added',
        });
    });

    it('adds the safe default Team visibility grant when the Team has none yet', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => { latest!.applyTeamCredentialPolicy('acme', true); });

        expect(latest!.primaryTeamId).toBe('acme');
        expect(latest!.access?.grants).toEqual([
            ...alice.grants,
            { subject: { kind: 'team', teamId: 'acme' }, accessLevel: 'view', canApprovePermissions: false },
        ]);
    });

    it('keeps a newer access edit while adopting an unrelated synchronized Team context', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);

        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newer' });
        });
        const deviceEdited = latest!.access;

        // Only the Team context changed on the repository; the unrelated
        // access edit must survive while the context is adopted.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={alice} sourcePrimaryTeamId="team-synced"
            onReady={(state) => { latest = state; }} />);
        expect(latest!.access).toEqual(deviceEdited);
        expect(latest!.primaryTeamId).toBe('team-synced');
    });

    it('accepts its persisted echo, then adopts a later Use-synced result without reviving another Home', async () => {
        let latest: NewSessionAccessDraftState | null = null;
        const screen = await renderScreen(<AccessDraftProbe serverId="home-one" sourceRevision={1}
            sourceAccess={alice} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);
        await act(async () => {
            accessDraftActions(latest!).addPrincipal({ kind: 'account', accountId: 'local-newer' });
        });
        const locallyEdited = latest!.access;

        // The synchronized repository acknowledges this hook's exact local value.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={2}
            sourceAccess={locallyEdited} sourcePrimaryTeamId={null} onReady={(state) => { latest = state; }} />);
        // A later conflict resolution chooses the synchronized value.
        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={3}
            sourceAccess={bob} sourcePrimaryTeamId="team-synced" onReady={(state) => { latest = state; }} />);
        expect(latest).toMatchObject({ access: bob, primaryTeamId: 'team-synced' });

        await screen.update(<AccessDraftProbe serverId="home-two" sourceRevision={3}
            sourceAccess={bob} sourcePrimaryTeamId="team-synced" onReady={(state) => { latest = state; }} />);
        expect(latest).toMatchObject({ access: null, primaryTeamId: null });

        await screen.update(<AccessDraftProbe serverId="home-one" sourceRevision={3}
            sourceAccess={bob} sourcePrimaryTeamId="team-synced" onReady={(state) => { latest = state; }} />);
        expect(latest).toMatchObject({ access: null, primaryTeamId: null });
    });

    it('reaches the Home directory only once an editor presentation is open', async () => {
        runTeamActionMock.mockClear();
        let latest: NewSessionAccessDraftState | null = null;
        const probe = (popoverOpen: boolean) => (
            <AccessDraftProbe serverId="home-one" sourceRevision={1} sourceAccess={null}
                sourcePrimaryTeamId={null} popoverOpen={popoverOpen}
                onReady={(state) => { latest = state; }} />
        );
        const screen = await renderScreen(probe(false));
        await act(async () => {});

        // The collapsed chip must not load a directory page for an unopened picker.
        expect(latest!.chip).not.toBeNull();
        expect(runTeamActionMock).not.toHaveBeenCalled();

        await screen.update(probe(true));
        await vi.waitFor(() => expect(runTeamActionMock).toHaveBeenCalled());
        const teamPageCalls = () => runTeamActionMock.mock.calls
            .filter(([request]) => (request as unknown as { actionId?: string }).actionId === 'teams.list').length;
        expect(teamPageCalls()).toBe(1);

        // Closing releases the demand without discarding the acquired page, and
        // reopening does not buy a second one.
        await screen.update(probe(false));
        await act(async () => {});
        await screen.update(probe(true));
        await act(async () => {});
        expect(teamPageCalls()).toBe(1);
    });

    it('still resolves the create-time Team policy for a draft that already names a context', async () => {
        // The required-grant floor a named Team imposes is carried into
        // creation whether or not a picker is ever opened, so deferring
        // candidate discovery must not defer the policy that decides it.
        runTeamActionMock.mockClear();
        const profile = await upsertServerProfile({ name: 'Creation decision Home', serverUrl: 'https://creation-decision.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        const requests: unknown[] = [];
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                requests.push(JSON.parse(String(init?.body)));
                return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: {
                    v: 1, teamId: 'team-local', teamName: 'Local Team', requiredByPolicy: true,
                    defaultGrant: { accessLevel: 'edit', canApprovePermissions: false }, externalSharingPolicy: 'allowed',
                } }));
            }
            return new Response('{}', { status: 404 });
        });
        let latest: NewSessionAccessDraftState | null = null;
        await renderScreen(<AccessDraftProbe serverId={profile.id} sourceRevision={1} sourceAccess={null}
            sourcePrimaryTeamId="team-local" popoverOpen={false}
            onReady={(state) => { latest = state; }} />);
        await vi.waitFor(() => expect(requests).toEqual([{ v: 1, subjects: [], creationTeamId: 'team-local' }]));
        expect(latest!.primaryTeamId).toBe('team-local');
    });

    it('uses the server creation decision instead of a conflicting directory policy', async () => {
        runTeamActionMock.mockResolvedValue({
            kind: 'succeeded', value: { items: [teamSummaryFixture({
                id: 'team-local', name: 'Directory Required',
                policy: teamPolicyFixture({ sessionCreationPolicy: 'team_required', externalSharingPolicy: 'team_admins_only' }),
            })], nextCursor: null },
        } as never);
        const profile = await upsertServerProfile({ name: 'Decision authority Home', serverUrl: 'https://decision-authority.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: {
                    v: 1, teamId: 'team-local', teamName: 'Server Private', requiredByPolicy: false,
                    defaultGrant: null, externalSharingPolicy: 'allowed',
                } }));
            }
            return new Response('{}', { status: 404 });
        });
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} initialPrimaryTeamId="team-local" availability="available" demanded
            scope={{ serverId: profile.id, accountId: 'creator' }} onReady={(controller) => { latest = controller; }} />);

        await vi.waitFor(() => expect(latest!.model.context?.primaryTeamId).toBe('team-local'));
        expect(latest!.model.grants).toHaveLength(0);
        expect(latest!.model.grants[0]?.requiredByTeamPolicy).not.toBe(true);
        expect(latest!.model.context?.options.find((option) => option.teamId === 'team-local')?.blockedReason).toBeUndefined();
    });

    it.each(['selected', 'attempted'])('resumes a %s Team choice after the required sign-in, with Private still a choice', async (choice) => {
        const profile = await upsertServerProfile({ name: 'Restricted decision Home', serverUrl: 'https://restricted-decision.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        let signedIn = false;
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                const body = JSON.parse(String(init?.body ?? '{}')) as { creationTeamId?: string };
                if (!body.creationTeamId) return new Response(JSON.stringify({ v: 1, principals: [] }));
                if (signedIn) return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: {
                    v: 1, teamId: 'team-willow', teamName: 'Willow Design Studio', requiredByPolicy: false,
                    defaultGrant: null, externalSharingPolicy: 'allowed',
                } }));
                // Exactly what the Home answers a member whose current sign-in this Team does not accept.
                return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: null, creationRefusal: {
                    v: 1, teamId: 'team-willow', teamName: 'Willow Design Studio',
                    code: 'session_access_authentication_required', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
                } }));
            }
            return new Response('{}', { status: 404 });
        });
        let latest: Controller | null = null;
        const initialPrimaryTeamId = choice === 'selected' ? 'team-willow' : null;
        const mountDraft = () => renderScreen(<Probe initial={null} initialPrimaryTeamId={initialPrimaryTeamId} availability="available"
            scope={{ serverId: profile.id, accountId: 'creator' }} onReady={(controller) => { latest = controller; }} />);
        const before = await mountDraft();
        if (choice === 'attempted') await act(async () => latest!.actions.setContext('team-willow'));
        const expected = t('teams.errors.signInRequired', { methods: t('teams.errors.signInMethodRecoveryKey') });
        await vi.waitFor(() => expect(latest!.model.context?.options.find((option) => option.teamId === 'team-willow')
            ?.blockedReason?.message).toBe(expected));
        const context = latest!.model.context!;
        // Said once, by the refused choice itself, with the step that meets the rule: no second notice under the context.
        const signIn = context.options.find((option) => option.teamId === 'team-willow')?.blockedReason?.action;
        expect(signIn?.label).toBe(t('teams.errors.signInRequiredAction'));
        // The composer may be docked over Home, so the window's route is not its re-entry point.
        vi.stubGlobal('window', { location: { pathname: '/', search: '?unrelated=1' } });
        try {
            signIn!.onPress();
        } finally {
            vi.unstubAllGlobals();
        }
        const url = new URL(String(routerPush.mock.lastCall?.[0]), 'https://app.test');
        expect(url.pathname).toBe('/teams/team-willow/sign-in');
        let returnTo = url.searchParams.get('returnTo');
        if (choice === 'attempted') {
            const origin = readTeamSignInContinuationOrigin('team-willow', url.pathname + url.search);
            expect(origin.draftIntent?.teamId).toBe('team-willow');
            const originalIntentId = new URL(returnTo!, 'https://app.test').searchParams.get('teamSignInIntentId')!;
            expect(getTempData(originalIntentId)).toEqual(origin.draftIntent);
            const browserReturnPath = completeTeamSignInBrowserReturn({
                ...origin, teamId: 'team-willow', homeServerIdentityId: profile.id,
            }, { postAuthInvitation: false, transferDraftIntent: true });
            returnTo = new URL(browserReturnPath, 'https://app.test').searchParams.get('returnTo');
        }
        const destination = new URL(resolveTeamSignInDestination({ teamId: 'team-willow', serverId: profile.id,
            returnTo }), 'https://app.test');
        expect(destination.pathname).toBe('/new');
        expect(destination.searchParams.get('draftId')).toBe(draftId);
        expect(destination.searchParams.get('draftServerId')).toBe(profile.id);
        expect(destination.searchParams.get('draftAccountId')).toBe('creator');
        expect(destination.searchParams.get('spawnServerId')).toBe(profile.id);
        expect(context.unavailableReason).toBeUndefined();
        expect(latest!.model.notice).toBeUndefined();
        expect(context.options.find((option) => option.teamId === null)?.blockedReason).toBeUndefined();
        expect(JSON.stringify(context)).not.toContain(t('session.access.contextPolicyUnavailable'));

        await before.unmount();
        signedIn = true;
        routeParams.current = Object.fromEntries(destination.searchParams);
        const after = await mountDraft();
        await vi.waitFor(() => expect(latest!.model.context?.primaryTeamId).toBe('team-willow'));
        await vi.waitFor(() => expect(latest!.model.context?.options.find((option) => option.teamId === 'team-willow')
            ?.blockedReason).toBeUndefined());
        await after.unmount();
    });

    const creationRefusalPresentation = {
        session_access_authentication_required: {
            action: () => t('teams.errors.signInRequiredAction'),
            message: () => t('teams.errors.signInRequired', { methods: t('teams.errors.signInMethodRecoveryKey') }),
        },
        session_access_authentication_unavailable: {
            action: () => undefined,
            message: () => t('session.access.authenticationUnavailable'),
        },
    } satisfies Record<SessionAccessCreationRefusalV1['code'], { action: () => string | undefined; message: () => string }>;

    it.each(SessionAccessCreationRefusalV1Schema.shape.code.options.flatMap((code) =>
        (['selected', 'attempted'] as const).map((choice) => ({ code, choice, expected: creationRefusalPresentation[code] })),
    ))('shows $code once for a $choice Team and offers only applicable recovery', async ({ choice, code, expected }) => {
        runTeamActionMock.mockImplementation(async (request) => {
            if ((request as unknown as { actionId?: string }).actionId !== 'teams.list') {
                return { kind: 'failed' as const, failure: { kind: 'unreachable' as const, retryable: true, code: null } };
            }
            return { kind: 'succeeded', value: { items: [
                teamSummaryFixture({ id: 'team-willow', name: 'Willow Design Studio',
                    policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }) }),
                teamSummaryFixture({ id: 'team-northwind', name: 'Northwind Field Survey',
                    policy: teamPolicyFixture({ sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed' }) }),
            ], nextCursor: null } } as never;
        });
        const profile = await upsertServerProfile({ name: 'Refused Team Home', serverUrl: 'https://refused-team-once.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                const body = JSON.parse(String(init?.body ?? '{}')) as { creationTeamId?: string };
                if (!body.creationTeamId) return new Response(JSON.stringify({ v: 1, principals: [] }));
                return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: null, creationRefusal: {
                    v: 1, teamId: 'team-willow', teamName: 'Willow Design Studio',
                    code, accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
                } }));
            }
            return new Response('{}', { status: 404 });
        });
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} initialPrimaryTeamId={choice === 'selected' ? 'team-willow' : null} availability="available" demanded
            scope={{ serverId: profile.id, accountId: 'creator' }} onReady={(controller) => { latest = controller; }} />);
        if (choice === 'attempted') await act(async () => latest!.actions.setContext('team-willow'));
        const refusedChoice = () => latest!.model.context?.options.find((option) => option.teamId === 'team-willow')?.blockedReason;
        await vi.waitFor(() => expect(refusedChoice()?.code).toBe(code));
        expect(refusedChoice()?.action?.label).toBe(expected.action());
        expect(refusedChoice()?.message).toBe(expected.message());
        // The context choice already shows the explanation. Pressing it must not repeat the notice.
        await act(async () => latest!.actions.explain(refusedChoice()!));
        expect(latest!.model.context?.unavailableReason).toBeUndefined();
        expect(latest!.model.context?.error).toBeUndefined();
        expect(latest!.model.content.issue).toBeUndefined();
        expect(latest!.model.notice).toBeUndefined();
        expect(latest!.model.context?.options.find((option) => option.teamId === null)?.blockedReason).toBeUndefined();
        const teams = () => latest!.model.directory.sections.find((section) => section.kind === 'team')!;
        await vi.waitFor(() => expect(teams().resolved).toBe(true));
        const willowKey = sessionAccessSubjectKey({ kind: 'team', teamId: 'team-willow' });
        const northwindKey = sessionAccessSubjectKey({ kind: 'team', teamId: 'team-northwind' });
        expect(teams().candidates.map((row) => row.principal.key)).toEqual([northwindKey]);
        let found: readonly SessionAccessCandidateRowModel[] = [];
        await act(async () => { found = await teams().resolveCandidates!('', new AbortController().signal); });
        expect(found.map((row) => row.principal.key)).toEqual([northwindKey]);
        expect(found.map((row) => row.principal.key)).not.toContain(willowKey);
        if (choice === 'selected') {
            await act(async () => latest!.actions.setContext(null));
            expect(latest!.model.context?.primaryTeamId).toBeNull();
        }
    });

    it.each(['Private', 'Retry'] as const)('handles a failed Team choice when the person chooses %s', async (choice) => {
        const profile = await upsertServerProfile({ name: 'Team choice Home', serverUrl: 'https://team-choice.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        let teamReads = 0;
        setRuntimeFetch(async (url, init) => {
            const { pathname } = new URL(String(url));
            if (pathname === '/v1/auth/ping') return new Response('{}');
            if (pathname !== '/v1/session-access/principals/resolve') return new Response('{}', { status: 404 });
            const { creationTeamId } = JSON.parse(String(init?.body ?? '{}')) as { creationTeamId?: string };
            if (!creationTeamId) return new Response(JSON.stringify({ v: 1, principals: [] }));
            if (creationTeamId === 'team-b' && ++teamReads === 1) return new Response('{}', { status: 503 });
            return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: {
                v: 1, teamId: creationTeamId, teamName: creationTeamId, requiredByPolicy: false,
                defaultGrant: creationTeamId === 'team-b' ? { accessLevel: 'edit', canApprovePermissions: false } : null,
                externalSharingPolicy: 'allowed',
            } }));
        });
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} initialPrimaryTeamId="team-a" availability="available"
            scope={{ serverId: profile.id, accountId: 'creator' }} onReady={(controller) => { latest = controller; }} />);
        await vi.waitFor(() => expect(latest?.model.context?.options.some((option) => option.teamId === 'team-a')).toBe(true));
        await act(async () => { latest!.actions.setContext('team-b'); });
        await vi.waitFor(() => expect(latest?.model.context?.unavailableReason?.action?.label).toBe(t('common.retry')));

        if (choice === 'Private') {
            await act(async () => { latest!.actions.setContext(null); });
            expect(latest!.model.context?.primaryTeamId).toBeNull();
            expect(latest!.model.context?.confirmation).toBeUndefined();
            expect(latest!.model.grants).toEqual([]);
            expect(teamReads).toBe(1);
        } else {
            await act(async () => { latest!.model.context?.unavailableReason?.action?.onPress(); });
            expect(teamReads).toBe(2);
            await vi.waitFor(() => expect(latest!.model.context?.primaryTeamId).toBe('team-b'));
            expect(latest!.model.grants[0]?.level.value).toBe('edit');
        }
    });

    it('offers Retry on a transient creation decision and reconciles the Team policy', async () => {
        const profile = await upsertServerProfile({ name: 'Retry decision Home', serverUrl: 'https://retry-decision.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        let attempts = 0;
        setRuntimeFetch(async (url, init) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                const body = JSON.parse(String(init?.body ?? '{}')) as { creationTeamId?: string };
                if (!body.creationTeamId) return new Response(JSON.stringify({ v: 1, principals: [] }));
                attempts += 1;
                if (attempts === 1) return new Response('{}', { status: 503 });
                return new Response(JSON.stringify({ v: 1, principals: [], creationDecision: {
                    v: 1, teamId: 'team-retry', teamName: 'Retry Team', requiredByPolicy: true,
                    defaultGrant: { accessLevel: 'edit', canApprovePermissions: false }, externalSharingPolicy: 'allowed',
                } }));
            }
            return new Response('{}', { status: 404 });
        });
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} initialPrimaryTeamId="team-retry" availability="available"
            scope={{ serverId: profile.id, accountId: 'creator' }} onReady={(controller) => { latest = controller; }} />);
        await vi.waitFor(() => expect(latest?.model.context?.unavailableReason?.action?.label).toBe(t('common.retry')));
        expect(attempts).toBe(1);
        expect(latest!.model.context?.unavailableReason?.message).toBe(t('session.access.contextPolicyUnavailable'));
        expect(latest!.model.context?.error).toBeUndefined();
        expect(latest!.model.notice).toBeUndefined();
        await act(async () => { latest!.model.context?.unavailableReason?.action?.onPress(); });
        await vi.waitFor(() => expect(attempts).toBe(2));
        await vi.waitFor(() => expect(latest!.model.grants[0]?.requiredByTeamPolicy).toBe(true));
    });

    it('leaves an opaque creation decision private without offering Retry', async () => {
        const profile = await upsertServerProfile({ name: 'Selected Home', serverUrl: 'https://unavailable-team.example.test' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({
            token: `e30.${Buffer.from(JSON.stringify({ sub: 'creator' })).toString('base64url')}.signature`,
        });
        creationDecisionNetworkMode.enabled = true;
        setRuntimeFetch(async (url) => {
            const parsed = new URL(String(url));
            if (parsed.pathname === '/v1/auth/ping') return new Response('{}');
            if (parsed.pathname === '/v1/session-access/principals/resolve') {
                return Response.json({ v: 1, principals: [], creationDecision: null });
            }
            return new Response('{}', { status: 404 });
        });
        let latest: Controller | null = null;
        await renderScreen(<Probe initial={null} initialPrimaryTeamId="unavailable-team" availability="available"
            scope={{ serverId: profile.id, accountId: 'creator' }} onReady={(controller) => { latest = controller; }} />);

        await vi.waitFor(() => expect(latest?.model.context?.unavailableReason?.message).toBe(t('teams.errors.notFound')));
        expect(latest!.model.context?.unavailableReason?.action).toBeUndefined();
        expect(latest!.model.context?.options.find((option) => option.teamId === null)?.blockedReason).toBeUndefined();
        await act(async () => { latest!.actions.setContext(null); });
        expect(latest!.model.context?.primaryTeamId).toBeNull();
    });
});
