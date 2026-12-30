import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createDefaultWorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { readScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectAccountWorkspaceRefKeyV1 } from '@happier-dev/protocol/projects/workspaceRefKeyV1';
import { act } from 'react-test-renderer';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';

const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
const { storage } = await import('@/sync/domains/state/storage');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { useAddressedWorkspaceRefResolutionById } = await import('./useWorkspaceRefById');
const { useWorkspaceSyncRelationshipSummaries } = await import('@/sync/domains/sessionHandoff/useWorkspaceSyncRelationshipSummaries');
const { ProjectOpenResolutionPage } = await import('../ProjectOpenResolution');
const { useServerCredentialAccountScopeBinding } = await import('@/sync/domains/scope/useServerCredentialAccountScopes');
const { ProjectSourceWorkspaceChoice, useProjectSourceWorkspaceChoice } = await import('../sources/ProjectSourceWorkspaceChoice');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { installRealActionExecutorModuleLoader } = await import('@/dev/testkit/harness/actionHomesHttpHarness');

afterEach(() => { standardCleanup(); });

type Resolution = ReturnType<typeof useAddressedWorkspaceRefResolutionById>;

function Probe(props: Readonly<{ workspaceRefId: string; serverId: string; seen: { current: Resolution | null } }>) {
    props.seen.current = useAddressedWorkspaceRefResolutionById(props.workspaceRefId, props.serverId);
    return null;
}

/** An active Home with no checkouts, and a second signed-in Home whose census lists `listed`. */
async function addHomes(listed: readonly WorkspaceRefV1[],
    addressedAccountId: string | null = 'account') {
    const home = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(home);
    onTestFinished(() => home.reset());
    const activeServerId = resolveServerProfileScopeIdForIdentifier(await home.addHome({ name: 'Current Home',
        serverUrl: 'https://current-addressed.test', serverIdentityId: 'srv_current_addressed', accountId: 'account', currentAccount: true }));
    const serverId = resolveServerProfileScopeIdForIdentifier(await home.addHome({ name: 'Other Home',
        serverUrl: 'https://other-addressed.test', serverIdentityId: 'srv_other_addressed', accountId: addressedAccountId }));
    storage.setState({ profileScope: { serverId: activeServerId, accountId: 'account' } });
    storage.getState().activateProjectAccountRowsScope({ serverId: activeServerId, accountId: 'account' });
    storage.getState().applyProjectAccountRowsForScope({ serverId: activeServerId, accountId: 'account' }, {
        scope: { serverId: activeServerId, accountId: 'account' }, status: 'ready', coverage: 'complete',
        workspaceRefs: [], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
    home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: createPlainProjectAccountRowListFixture({ workspaceRefs: listed.map(ref => ({ ...ref, serverId })) }) });
    return { home, serverId, activeServerId };
}

describe('Project destination on the Home its route names', () => {
    it('shows the signed-out Home action even before the active Home lists its own checkouts', async () => {
        const { home, serverId, activeServerId } = await addHomes([], null);
        storage.getState().applyProjectAccountRowsForScope({ serverId: activeServerId, accountId: 'account' }, {
            scope: { serverId: activeServerId, accountId: 'account' }, status: 'error', coverage: 'unknown',
            workspaceRefs: [], relationships: [], organizations: [], revisionsByPhysicalKey: {} });
        function Page() {
            return <ProjectOpenResolutionPage resolution={useAddressedWorkspaceRefResolutionById('other-checkout', serverId)} />;
        }
        const screen = await renderScreen(<Page />);
        await vi.waitFor(() => expect(screen.findByTestId('project-open-signed-out')).toBeTruthy());
        expect(home.requests.some(request => request.path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`)).toBe(false);
        await screen.unmount();
    });

    it('retries the failed Home from the Project link without refreshing the active Home', async () => {
        const { home, serverId, activeServerId } = await addHomes([]);
        const path = `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`;
        const ref = { id: 'retry-checkout', serverId, machineId: 'machine', rootPath: '/other/recovered', createdAtMs: 1 };
        let reads = 0;
        home.answer(serverId, `POST ${path}`, { select: () => ++reads === 1 ? { status: 503 } :
            { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [ref] }) } });
        function Page() {
            const resolution = useAddressedWorkspaceRefResolutionById(ref.id, serverId);
            return resolution.kind === 'resolved' ? <ResolvedPath path={resolution.ref.rootPath} />
                : <ProjectOpenResolutionPage resolution={resolution} />;
        }
        function ResolvedPath(_props: { path: string }) { return null; }
        const screen = await renderScreen(<Page />);
        try {
            await vi.waitFor(() => expect(screen.findByTestId('project-open-resolution-retry')).toBeTruthy());
            await screen.pressByTestIdAsync('project-open-resolution-retry');
            await vi.waitFor(() => expect(screen.tree.root.findByType(ResolvedPath).props.path).toBe(ref.rootPath));
            expect(storage.getState().profileScope?.serverId).toBe(activeServerId);
            expect(home.requestsFor(path).map(request => new URL(request.serverUrl).host))
                .toEqual(['other-addressed.test', 'other-addressed.test']);
        } finally { await screen.unmount(); }
    });

    it('resolves a checkout from the addressed Home census while another Home is active', async () => {
        const { serverId, activeServerId } = await addHomes([{ id: 'other-checkout', serverId: 'unused', machineId: 'machine',
            rootPath: '/Users/tester/other', createdAtMs: 1 }]);
        const seen = { current: null as Resolution | null };
        const screen = await renderScreen(<Probe workspaceRefId="other-checkout" serverId={serverId} seen={seen} />);
        await vi.waitFor(() => expect(seen.current).toMatchObject({ kind: 'resolved', ref: { id: 'other-checkout', serverId } }));
        expect(storage.getState().profileScope?.serverId).toBe(activeServerId);
        await screen.unmount();
    });

    it.each([true, false])('selects B’s exact checkout in the repository picker (new repository: %s)', async destination => {
        onTestFinished(await installRealActionExecutorModuleLoader());
        const { home, serverId, activeServerId } = await addHomes([]);
        const source = {
            id: 'source', revision: 1, name: 'Repository', owner: { kind: 'account', accountId: 'account' },
            createdByAccountId: 'account', audience: [],
            repository: { provider: { id: 'github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
                repository: { nameWithOwner: 'team/repo', visibility: 'private' }, protocol: 'https' },
        } as const;
        const repositoryIdentity = readScmHostingRepositoryIdentity({ ...source.repository.provider,
            nameWithOwner: source.repository.repository.nameWithOwner })!;
        const checkout = { id: 'same-id', serverId, machineId: 'same-machine', rootPath: '/other/repository', createdAtMs: 1,
            source: { sourceId: source.id, revision: source.revision }, repositoryIdentity };
        const release = createDeferred<void>();
        home.answer(serverId, 'GET /v1/projects/sources/source', { body: { ok: true, source, canManage: true } });
        home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { select: async () => {
            await release.promise;
            return { body: createPlainProjectAccountRowListFixture({ workspaceRefs: [checkout] }) };
        } });
        const scope = { serverId: activeServerId, accountId: 'account' };
        storage.getState().applyProjectAccountRowsForScope(scope, {
            scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [{ ...checkout, serverId: activeServerId, rootPath: '/current/repository' }],
            relationships: [], organizations: [], revisionsByPhysicalKey: {},
        });

        function Picker({ lifetime }: { lifetime: NonNullable<ReturnType<typeof useServerCredentialAccountScopeBinding>['binding']> }) {
            const [value, onChange] = React.useState<ProjectAccountWorkspaceRefKeyV1 | null>(null);
            const model = useProjectSourceWorkspaceChoice({ lifetime, sourceId: source.id, value, destination });
            return <ProjectSourceWorkspaceChoice model={model} value={value} onChange={onChange} testID="checkout-picker" />;
        }
        function Page() {
            const { binding } = useServerCredentialAccountScopeBinding(serverId);
            return binding ? <Picker lifetime={binding} /> : null;
        }
        const screen = await renderScreen(<Page />);
        try {
            await vi.waitFor(() => {
                expect(screen.findAllByType(SurfaceStateCard).some(card =>
                    card.props.testID === 'checkout-picker.loading' && card.props.kind === 'loading')).toBe(true);
                expect(screen.findByType(DropdownMenu).props.items).toEqual([]);
            });
            await act(async () => release.resolve());
            const id = `${serverId}:${checkout.id}`;
            await vi.waitFor(() => expect(screen.findByType(DropdownMenu).props.items).toEqual([
                expect.objectContaining({ id, subtitle: checkout.rootPath }),
            ]));
            await act(async () => screen.findByType(DropdownMenu).props.onSelect(id));
            expect(screen.findByType(DropdownMenu).props.selectedId).toBe(id);
            expect(storage.getState().profileScope?.serverId).toBe(activeServerId);
        } finally {
            release.resolve();
            await screen.unmount();
        }
    });

    it('lists the addressed checkout’s sync links while another Home remains active', async () => {
        const { home, serverId, activeServerId } = await addHomes([]);
        const alpha = { id: 'alpha', serverId, machineId: 'machine-a', rootPath: '/other/alpha', createdAtMs: 1 };
        const beta = { id: 'beta', serverId, machineId: 'machine-b', rootPath: '/other/beta', createdAtMs: 1 };
        const relationship = {
            v: 1 as const, relationshipId: 'other-link', controllerMachineId: alpha.machineId,
            alphaWorkspaceRefId: alpha.id, betaWorkspaceRefId: beta.id, mode: 'keep_both_in_sync' as const,
            contentPolicy: createDefaultWorkspaceContentPolicyV1(),
            enabled: false, createdAtMs: 1, updatedAtMs: 2,
        };
        home.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
            body: createPlainProjectAccountRowListFixture({ workspaceRefs: [alpha, beta], relationships: [relationship] }),
        });
        const scope = { serverId: activeServerId, accountId: 'account' };
        storage.getState().applyProjectAccountRowsForScope(scope, {
            scope, status: 'ready', coverage: 'complete',
            workspaceRefs: [alpha, beta].map(ref => ({ ...ref, serverId: activeServerId, rootPath: `/current/${ref.id}` })),
            relationships: [{ ...relationship, relationshipId: 'current-link' }], organizations: [], revisionsByPhysicalKey: {},
        });
        let links: ReturnType<typeof useWorkspaceSyncRelationshipSummaries> = [];
        function AvailableOn() {
            links = useWorkspaceSyncRelationshipSummaries(alpha.id, serverId);
            return null;
        }
        const screen = await renderScreen(<AvailableOn />);
        try {
            await vi.waitFor(() => expect(links).toEqual([expect.objectContaining({
                relationshipId: 'other-link',
                alpha: expect.objectContaining({ workspaceRef: alpha }),
                beta: expect.objectContaining({ workspaceRef: beta }),
            })]));
            expect(storage.getState().profileScope?.serverId).toBe(activeServerId);
        } finally { await screen.unmount(); }
    });

    it('says missing, not unconfirmed, when the complete addressed census lacks the checkout', async () => {
        const { serverId } = await addHomes([]);
        const seen = { current: null as Resolution | null };
        const screen = await renderScreen(<Probe workspaceRefId="absent-checkout" serverId={serverId} seen={seen} />);
        await vi.waitFor(() => expect(seen.current?.kind).toBe('missing'));
        await screen.unmount();
    });

    it('names the unknown Home instead of refusing the Project when this device has not saved that Home', async () => {
        await addHomes([]);
        function Page() {
            return <ProjectOpenResolutionPage resolution={useAddressedWorkspaceRefResolutionById('some-checkout', 'srv_never_saved')} />;
        }
        const screen = await renderScreen(<Page />);
        await vi.waitFor(() => expect(screen.findByTestId('project-open-unknown-home')).toBeTruthy());
        expect(screen.findByTestId('project-open-resolution')).toBeNull();
        await screen.unmount();
    });
});
