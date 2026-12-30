import * as React from 'react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { act, createDeferred, flushHookEffects, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { StoreInstalledInput } from './storeKinds';
import type { ManagedInventoryView } from '../inventory/useManagedInventory';
import { serverAccountScopedResourceKey } from '@/sync/domains/scope/serverAccountScope';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { useInstalledScope } = await import('./storeAccountAdmission');
const { useInstalledApps } = await import('./storeApps');
const { ManagedInventorySections } = await import('../inventory/ManagedInventorySections');
const { ManagedInventoryDirectory } = await import('../inventory/ManagedInventoryDirectory');
const { ItemList } = await import('@/components/ui/lists/ItemList');

beforeEach(() => homes.reset());
afterEach(async () => { standardCleanup(); await homes.reset(); });

it('preserves native All and exact-Machine pages, runtime membership and explicit navigation without membership gets', async () => {
    const serverId = await homes.addHome({ name: 'Applications', serverUrl: 'https://store-apps.test', accountId: 'alice' });
    const account = await captureLazyActionAccountContext(serverId);
    const first = createDeploymentEnvironmentHeaderV1({ serverId, owner: { kind: 'account', accountId: 'alice' } });
    const later = createDeploymentEnvironmentHeaderV1({ ...first, id: 'later-app', contentArtifactId: 'later-label', projectSourceId: 'other-source' });
    const runtime = createDeploymentTargetLinkHeaderV1({ machines: ['runtime'], members: [{ machineId: 'runtime', installationId: 'runtime-installation', state: 'active' }] });
    for (const environment of [first, later]) await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
        header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.id },
        body: JSON.stringify(createDeploymentEnvironmentDetailV1({ environment }).content) });
    homes.answer(serverId, '/v1/deployments/environments', { select: (_input, request) => {
        const url = new URL(request.url);
        const machine = url.searchParams.get('machineId');
        const cursor = url.searchParams.get('cursor');
        return { body: { ok: true, items: machine === 'absent' ? [] : [cursor ? later : first],
            runtimeTargetLinks: cursor || machine === 'absent' ? [] : [runtime],
            nextCursor: cursor || machine ? null : 'later-page', coverage: 'complete' } };
    } });
    let input: StoreInstalledInput = { scope: account.accountLifetime.scope, machine: null, projectKey: null };
    const hook = await renderHook(() => useInstalledApps(input, { presented: true }, useInstalledScope(input)));
    const reads = () => homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments');
    try {
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows).toHaveLength(1));
        expect(hook.getCurrent().rows[0]).toMatchObject({ kind: 'app', scope: input.scope, native: { environment: first, runtimeTargetLink: runtime } });
        expect(hook.getCurrent().coverage).toHaveProperty('partial');
        await flushHookEffects();
        expect(reads()).toHaveLength(1);
        expect(reads()[0]!.path).not.toContain('machineId');
        expect(reads()[0]!.path).not.toContain('projectSourceId');
        await act(async () => { hook.getCurrent().continuation?.(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows[0]?.native.environment.id).toBe(later.id));
        expect(reads()).toHaveLength(2);
        expect(reads()[1]!.path).toContain('cursor=later-page');
        input = { ...input, machine: { serverIdentityId: serverId, machineId: 'runtime' } };
        await hook.rerender();
        await waitForHomeGovernance(() => expect(hook.getCurrent().rows[0]?.native.environment.id).toBe(first.id));
        expect(reads()).toHaveLength(3);
        expect(reads()[2]!.path).toContain('machineId=runtime');
        expect(reads()[2]!.path).not.toContain('cursor=');
        expect(hook.getCurrent().coverage).toBe('available');
        expect(homes.requests.filter(request => request.path.startsWith('/v1/deployments/environments/'))).toHaveLength(0);
        input = { ...input, machine: { serverIdentityId: 'foreign-home', machineId: 'runtime' } };
        await hook.rerender();
        expect(hook.getCurrent()).toMatchObject({ rows: [], coverage: { unavailable: 'scope-retired' } });
        expect(reads()).toHaveLength(3);
    } finally { await hook.unmount(); account.dispose(); }
});

it('distinguishes held loading, native unavailable and confirmed empty, and does not retry a settled failure', async () => {
    const serverId = await homes.addHome({ name: 'Empty applications', serverUrl: 'https://store-apps-empty.test', accountId: 'alice' });
    const account = await captureLazyActionAccountContext(serverId);
    const held = createDeferred<void>();
    homes.answer(serverId, '/v1/deployments/environments', {
        respondAfter: held.promise, body: { ok: false, error: 'deployment_access_denied' },
    });
    const input: StoreInstalledInput = { scope: account.accountLifetime.scope, machine: null, projectKey: null };
    const hook = await renderHook(() => useInstalledApps(input, { presented: true }, useInstalledScope(input)));
    try {
        await waitForHomeGovernance(() => expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments')).toHaveLength(1));
        expect(hook.getCurrent()).toMatchObject({ rows: [], coverage: 'loading' });
        await act(async () => { held.resolve(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent().coverage).toMatchObject({ unavailable: { code: 'deployment_access_denied', retryable: false } }));
        await flushHookEffects();
        expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/deployments/environments')).toHaveLength(1);
        homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], runtimeTargetLinks: [], coverage: 'complete', nextCursor: null } });
        await act(async () => { await hook.getCurrent().continuation?.(); });
        await waitForHomeGovernance(() => expect(hook.getCurrent()).toMatchObject({ rows: [], coverage: 'available' }));
    } finally { await hook.unmount(); account.dispose(); }
});

it.each([
    ['kind', true], ['kind', false], ['machine', false], ['project', false],
] as const)('pages installed Apps grouped by %s, also when a search matches none here (mixed section: %s)', async (groupBy, mixed) => {
    const serverId = await homes.addHome({ name: 'Machine apps', serverUrl: 'https://machine-apps.test', accountId: 'alice' });
    const account = await captureLazyActionAccountContext(serverId);
    const scope = account.accountLifetime.scope;
    const input: StoreInstalledInput = { scope, machine: { serverIdentityId: serverId, machineId: 'runtime' }, projectKey: null };
    const first = createDeploymentEnvironmentHeaderV1({ id: 'first-app', serverId, owner: { kind: 'account', accountId: 'alice' } });
    const later = createDeploymentEnvironmentHeaderV1({ ...first, id: 'later-app', contentArtifactId: 'later-label' });
    for (const environment of [first, later]) {
        const { content } = createDeploymentEnvironmentDetailV1({ environment });
        await account.createArtifactDocument({ artifactId: environment.contentArtifactId,
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: environment.id },
            body: JSON.stringify({ ...content, title: environment.id }) });
    }
    homes.answer(serverId, '/v1/deployments/environments', { select: (_input, request) => {
        const laterPage = new URL(request.url).searchParams.get('cursor') === 'later-page';
        return { body: { ok: true, items: [laterPage ? later : first], runtimeTargetLinks: [],
            nextCursor: laterPage ? null : 'later-page', coverage: 'complete' } };
    } });
    function Directory({ query = '' }: { query?: string }) {
        const app = useInstalledApps(input, { presented: true }, useInstalledScope(input));
        const empty = { rows: [], coverage: 'available' } as const;
        const inventory: ManagedInventoryView = {
            rows: app.rows, coverage: 'complete', loading: false, attention: [], noticeSource: null,
            families: { app, theme: { ...empty, appliesToScope: true }, asset: { ...empty, appliesToScope: true },
                browserExtension: empty, mcpServer: empty, skill: empty, agent: empty, provider: empty, plugin: empty, software: empty },
            operationalFamilies: { watchedService: empty, configuredCheck: empty, configuredBackup: { ...empty, navigation: {
                hasNextPage: false, hasPreviousPage: false, nextPage() {}, previousPage() {}, refresh: async () => {},
            } } },
        };
        return <ManagedInventorySections inventory={inventory} input={input} groupBy={groupBy} query={mixed ? '' : query}
            openKey={null} onOpenChange={() => {}}>
            {state => <ItemList><ManagedInventoryDirectory state={state} input={input} groupBy={groupBy} columns={1} preview={null}
                testIDPrefix="inventory" query={query}
                kindSections={mixed ? [{ key: 'app', title: 'Apps', kinds: ['app', 'plugin', 'browserExtension'] }] : undefined}
            /></ItemList>}
        </ManagedInventorySections>;
    }
    const screen = await renderScreen(<Directory />);
    const section = 'inventory.section.app';
    const row = (id: string) => screen.root.findAll(node => typeof node.type === 'string' && typeof node.props.testID === 'string'
        && node.props.testID.endsWith(`.row.${serverAccountScopedResourceKey(scope, 'app', id)}`))[0] ?? null;
    try {
        await waitForHomeGovernance(() => expect(row(first.id)).not.toBeNull());
        expect(screen.findAllHostsByTestId(`${section}.next`)).toHaveLength(1);
        await screen.update(<Directory query="no local match" />);
        expect(row(first.id)).toBeNull();
        await screen.pressByTestIdAsync(`${section}.next`);
        await screen.update(<Directory />);
        await waitForHomeGovernance(() => expect(row(later.id)).not.toBeNull());
        expect(homes.requests.some(request => request.path.includes('cursor=later-page') && request.path.includes('machineId=runtime'))).toBe(true);
        await screen.pressByTestIdAsync(`${section}.previous`);
        await waitForHomeGovernance(() => expect(row(first.id)).not.toBeNull());
    } finally { await screen.unmount(); account.dispose(); }
});
