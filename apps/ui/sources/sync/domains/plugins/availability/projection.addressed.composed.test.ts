import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { DATABASE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { buildPluginDomainAccountChangeEntityId } from '@happier-dev/protocol/changes/pluginDomain';
import { createDatabaseDescriptorV1Fixture } from '@happier-dev/database-protocol/testing/v1';
import { PluginAvailabilityActionHttpPathsV1, PluginPortableReleaseManifestV1Schema, PluginReleaseFactsV1Schema } from '@happier-dev/protocol/plugins/availability';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { PluginUiArtifactsManifestEntryV2Schema } from '@happier-dev/protocol/plugins/ui';
import { openEnvironmentWorkbenchPage } from '@happier-dev/plugins-database-workbench/navigation';

import { createDeferred, flushHookEffects, renderHook } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

installDisconnectedServerSocketBoundary();

// The test runner has no packaged App asset inventory. Supply the Workbench's
// compiled declaration at that boundary, keeping its admission and routing real.
vi.mock('./generatedBundledPluginUiArtifacts', async importOriginal => {
    const manifest = PluginPortableReleaseManifestV1Schema.parse({
        schemaVersion: 2, id: DATABASE_PLUGIN_ID_V1, version: '1.0.0', displayName: 'Database',
        runtime: { apiVersion: 1 }, contributes: { ui: {
            renderers: [{ id: 'workbench', kind: 'reactNative', artifact: 'workbench', requiredHostMethods: [] }],
            views: [{ id: 'database-environment-workbench', title: 'Database', container: 'appPage',
                target: { kind: 'deploymentEnvironment' }, renderer: 'workbench' }],
        } },
    });
    const entry = 'react-native/workbench/entry.cjs.bundle';
    const digest = `sha256:${'a'.repeat(64)}`;
    const artifact = PluginUiArtifactsManifestEntryV2Schema.parse({
        artifactId: 'workbench', tier: 'reactNative', entry, digest,
        files: [{ relativePath: entry, digest, byteSize: 1 }],
        builtWith: { bundler: 'esbuild', version: '1.0.0' },
        executable: { exports: ['renderSurface'] }, hostUiApiRange: '^1.0.0',
    });
    return { ...await importOriginal<typeof import('./generatedBundledPluginUiArtifacts')>(),
        BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{
            pluginId: manifest.id, pluginVersion: manifest.version, displayName: manifest.displayName,
            packageName: '@happier-dev/plugins-database-workbench', normalizedManifest: manifest, artifactGraphs: [artifact],
            entriesById: projectPluginPortableUiDeclarationsV1(manifest, [artifact]),
        }],
    };
});

const pluginIds = [DATABASE_PLUGIN_ID_V1];
const otherPluginId = 'acme.other';
const focusedUrl = 'https://availability-focused.test';
const addressedUrl = 'https://availability-addressed.test';

async function restoreTwoHomes(initialAddressedEnabled: boolean) {
    const bridge = await loadSyncSingletonForTests();
    const { clearPluginAccountAvailabilityProjection, ensureBundledPluginUiDeclarationsLoaded,
        readAddressedPluginAccountUiProjection, readPluginAccountAvailability, replacePluginAccountAvailabilityProjection, usePluginAccountUiProjectionInputs,
        usePluginSettingsAvailability } = await import('./projection');
    await ensureBundledPluginUiDeclarationsLoaded();
    const { getHomeAccountChangeDemandedServerIds, publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
    const { deleteServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
    const { storage } = await import('@/sync/domains/state/storage');
    const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
        await import('@/sync/domains/scope/serverCredentialAccountScope');

    let addressedEnabled = initialAddressedEnabled;
    let cursor = 1;
    let heldCensus: ReturnType<typeof createDeferred<void>> | undefined;
    const namedReads: Array<{ origin: string; pluginIds: string[]; addressedCredential: boolean }> = [];
    const readIntent = (enabled: boolean, pluginId: string = DATABASE_PLUGIN_ID_V1) => ({
        availabilityCursor: cursor, hostingCapability: { enabled: false },
        intent: { pluginId, enabled, desiredVersion: null, offlineUiHosting: 'disabled' as const,
            writableCollections: [], revision: String(cursor) },
        release: null, packageAssets: [], uiArtifacts: [],
    });
    let addressedToken: string | undefined;
    const request: NonNullable<Parameters<typeof restoreServerAccountForTest>[0]['request']> = async (url, init) => {
        const { origin, pathname } = new URL(String(url));
        const isAddressed = origin === addressedUrl;
        if (pathname === '/v1/features' || pathname === '/v1/features/authenticated') return Response.json(createRootLayoutFeaturesResponse({
            // Without Workflows the App prepares no automation list, which would keep its own demand on both Homes.
            features: { workflows: { enabled: false }, plugins: { enabled: true, ui: { enabled: true, reactNativeBundles: { enabled: true } } } },
            capabilities: { serverIdentity: { serverIdentityId: isAddressed
                ? 'srv_app_availability_addressed' : 'srv_app_availability_focused' } },
        }));
        if (pathname === '/v1/account/encryption/currentness') return Response.json(createPlainAccountEncryptionCurrentnessFixture());
        if (pathname === '/v1/account/encryption') return Response.json({ mode: 'plain', updatedAt: 1 });
        if (pathname === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
        if (pathname === '/v1/account/profile') return Response.json({ id: isAddressed ? 'availability-addressed' : 'availability-focused' });
        if (pathname === PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']) {
            return Response.json({ availabilityCursor: cursor, snapshots: [], releases: [], inventoryComplete: true });
        }
        if (pathname !== PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']) {
            return createEmptyAccountBootstrapHttpResponse(pathname, init);
        }
        const requested: { pluginIds?: string[] } = JSON.parse(String(init?.body));
        const addressedCredential = new Headers(init?.headers).get('authorization') === `Bearer ${addressedToken}`;
        if (requested.pluginIds && addressedToken) namedReads.push({ origin, pluginIds: requested.pluginIds, addressedCredential });
        if (isAddressed && addressedToken && !addressedCredential) return new Response(null, { status: 401 });
        if (isAddressed && !requested.pluginIds && heldCensus) await heldCensus.promise;
        const listed = requested.pluginIds ?? [otherPluginId, DATABASE_PLUGIN_ID_V1];
        return Response.json({
            availabilityCursor: cursor, pluginIds: listed, failedPluginIds: [], nextCursor: null,
            intentReads: listed.map(pluginId => ({ pluginId,
                response: readIntent(isAddressed ? addressedEnabled : !initialAddressedEnabled, pluginId) })),
        });
    };
    const addressed = await restoreServerAccountForTest({
        serverUrl: addressedUrl, serverIdentityId: 'srv_app_availability_addressed', accountId: 'availability-addressed', request,
    });
    addressedToken = addressed.credentials.token;
    onTestFinished(async () => {
        deleteServerFeaturesSnapshot({ serverId: addressed.serverId });
        await addressed.dispose();
        bridge.dispose();
    });
    const bound = await resolveServerCredentialAccountScope(addressed.serverId);
    if (bound.kind !== 'bound') throw new Error('Expected the addressed credential');
    const lifetime = captureServerCredentialAccountScopeLifetime(bound);
    const focused = await restoreServerAccountForTest({
        serverUrl: focusedUrl, serverIdentityId: 'srv_app_availability_focused', accountId: 'availability-focused',
        activation: 'switch', additionalRequestOrigins: [addressedUrl], request,
    });
    const focusedScope = { serverId: focused.serverId, accountId: 'availability-focused' };
    onTestFinished(async () => {
        clearPluginAccountAvailabilityProjection();
        deleteServerFeaturesSnapshot({ serverId: focused.serverId });
        await focused.dispose();
    });
    storage.setState({ profileScope: focusedScope });
    replacePluginAccountAvailabilityProjection({ scope: focusedScope, snapshot: {
        availabilityCursor: cursor, inventoryComplete: true, materializations: [], snapshots: [],
        intentReads: [{ pluginId: DATABASE_PLUGIN_ID_V1, response: readIntent(!initialAddressedEnabled) }],
    } });
    expect(lifetime.isCurrent()).toBe(true);
    return {
        lifetime, focusedScope, namedReads, readPluginAccountAvailability, usePluginAccountUiProjectionInputs, usePluginSettingsAvailability, getHomeAccountChangeDemandedServerIds,
        readAddressedPluginAccountUiProjection,
        replacePluginAccountAvailabilityProjection,
        holdAddressedCensus() {
            const hold = createDeferred<void>();
            heldCensus = hold;
            return () => { heldCensus = undefined; hold.resolve(); };
        },
        setAddressedEnabled(enabled: boolean, push = false) {
            addressedEnabled = enabled;
            cursor++;
            if (push) publishHomeAccountChange(lifetime.scope.serverId, [
                buildPluginDomainAccountChangeEntityId({ pluginDomain: 'availability', pluginId: DATABASE_PLUGIN_ID_V1 }),
            ], { changeKinds: ['pluginDomain'] });
        },
    };
}

describe('Availability outside the focused Home', () => {
    it('registers client Actions only for plugins asked to run a client Action on that Home', async () => {
        const fixture = await restoreTwoHomes(true);
        const { ensureAccountActionExecutable } = await import('@/components/plugins/reactNative/addressedAccountExecutables');
        const { resolvePluginUiClientActionRegistration } = await import('@/components/plugins/reactNative/clientExecutableContributions');
        const { lifetime } = fixture;
        const pluginA = 'acme.alpha';
        const pluginB = 'acme.beta';
        const intentReads = [pluginA, pluginB].map((pluginId, index) => {
            const digest = `sha256:${String(index + 1).repeat(64)}`;
            const client = { target: 'client', client: { artifactId: 'executable', exportName: 'activate' }, platforms: ['web'] };
            const account = { target: 'account', account: { artifactId: 'executable', exportName: 'activateAccount' } };
            const actions = (pluginId === pluginA ? [['account-run', account], ['client-run', client]] : [['client-run', client]])
                .map(([id, execution]) => ({ id, title: 'Run', scopes: ['global'], surfaces: ['ui'],
                    placementBindings: [], dangerLevel: 'safe', execution }));
            const manifest = PluginPortableReleaseManifestV1Schema.parse({
                schemaVersion: 2, id: pluginId, version: '1.0.0', displayName: pluginId,
                runtime: { apiVersion: 1 }, contributes: { actions },
            });
            const entry = 'react-native/executable/entry.cjs.bundle';
            const graph = PluginUiArtifactsManifestEntryV2Schema.parse({
                artifactId: 'executable', tier: 'reactNative', entry, digest,
                files: [{ relativePath: entry, digest, byteSize: 1 }],
                builtWith: { bundler: 'esbuild', version: '1.0.0' },
                executable: { exports: pluginId === pluginA ? ['activate', 'activateAccount'] : ['activate'] },
                hostUiApiRange: '^1.0.0',
            });
            const release = PluginReleaseFactsV1Schema.parse({
                ref: { pluginId, version: manifest.version }, archiveDigestSha256: digest,
                normalizedManifest: manifest, collectionContracts: [],
                packageAssetArchive: { archiveDigestSha256: digest, resources: [] },
                uiSlots: manifest.contributes.actions.map(action => ({
                    contributionId: action.id, artifactId: graph.artifactId, tier: 'reactNative', platform: 'web',
                    artifactDigest: graph.digest, hostUiApiRange: graph.hostUiApiRange, artifactGraph: graph,
                })),
            });
            return { pluginId, response: {
                availabilityCursor: 1, hostingCapability: { enabled: false },
                intent: { pluginId, enabled: true, desiredVersion: manifest.version, offlineUiHosting: 'disabled' as const,
                    writableCollections: [], revision: '1' },
                release, uiArtifacts: [], packageAssets: [],
            } };
        });
        fixture.replacePluginAccountAvailabilityProjection({ scope: lifetime.scope, snapshot: {
            availabilityCursor: 1, inventoryComplete: true, intentReads, materializations: [], snapshots: [],
        } });
        const projection = fixture.readPluginAccountAvailability(lifetime.scope).readAccountUiProjection();
        const actionFor = (pluginId: string, localId: string) => {
            const action = Object.values(projection?.actionsById ?? {}).find(entry => entry.pluginId === pluginId && entry.id === localId);
            if (!action) throw new Error(`Expected projected Action ${pluginId}/${localId}`);
            return action;
        };
        const ask = (action: ReturnType<typeof actionFor>) => ensureAccountActionExecutable({
            action, identity: { pluginId: action.pluginId, localId: action.id }, accountLifetime: lifetime,
            platform: 'web', isCurrent: lifetime.isCurrent,
        });
        const registration = (action: ReturnType<typeof actionFor>) =>
            resolvePluginUiClientActionRegistration({ action, platform: 'web' });
        const aAccount = actionFor(pluginA, 'account-run');
        const aClient = actionFor(pluginA, 'client-run');
        const bClient = actionFor(pluginB, 'client-run');

        await ask(aAccount);
        expect(registration(aAccount)).not.toBeNull();
        expect(registration(bClient)).toBeNull();

        await ask(bClient);
        expect(registration(bClient)).not.toBeNull();
        expect(registration(aClient)).toBeNull();

        await ask(aClient);
        expect(registration(aClient)).not.toBeNull();
        expect(registration(bClient)).not.toBeNull();
    });
    it('re-reads Workbench enablement on retry while its Environment page is unmounted', async () => {
        const fixture = await restoreTwoHomes(false);
        const { createDeploymentDatabaseWorkbenchDestinationHandler } =
            await import('@/components/projects/deployments/deploymentEnvironmentPluginPageNavigation');
        const { resolveRuntimeFeatureDecision } = await import('@/sync/domains/features/featureDecisionInputs');
        expect(await resolveRuntimeFeatureDecision({ featureId: 'plugins.ui.reactNativeBundles',
            scope: { scopeKind: 'spawn', serverId: fixture.lifetime.scope.serverId } })).toMatchObject({ state: 'enabled' });
        const navigate = vi.fn<(href: string) => void>();
        const open = createDeploymentDatabaseWorkbenchDestinationHandler({ host: { navigate, stageLaunchInput: () => false } });
        const environment = { serverId: fixture.lifetime.scope.serverId, projectSourceId: 'project/one', environmentId: 'environment-1' };
        const descriptor = { ...createDatabaseDescriptorV1Fixture(), access: { canRead: true, canWrite: false },
            target: { kind: 'deployment_service', environment, deploymentId: 'deployment-1',
                targetLinkId: 'visible-link', serviceId: 'postgres', database: 'selected' },
        } as const;
        const attempt = async (expected: boolean) => openEnvironmentWorkbenchPage({ async openSurface(view, _input, options) {
            if (typeof view !== 'string') throw new Error('Expected the Workbench destination');
            const result = await open({ destination: { pluginId: DATABASE_PLUGIN_ID_V1, localId: view }, subPath: options?.subPath },
                fixture.lifetime.scope);
            if (expected) expect(result).toEqual({ ok: true });
            else expect(result).toMatchObject({ ok: false });
        } }, descriptor, { mode: 'console' });

        await attempt(false);
        expect(navigate).not.toHaveBeenCalled();
        const namedRead = { origin: addressedUrl, pluginIds, addressedCredential: true };
        expect(fixture.namedReads).toEqual([namedRead]);
        expect(fixture.getHomeAccountChangeDemandedServerIds()).not.toContain(environment.serverId);

        fixture.setAddressedEnabled(true);
        await attempt(true);
        expect(fixture.namedReads).toEqual([namedRead, namedRead]);
        expect(navigate).toHaveBeenCalledOnce();
        expect(new URL(navigate.mock.calls[0]![0], addressedUrl).searchParams.get('serverId')).toBe(environment.serverId);
    });

    it('observes selected Machine enablement from its own Home and leaves focused demand shared', async () => {
        const fixture = await restoreTwoHomes(true);
        const selected = await renderHook(() => fixture.usePluginSettingsAvailability(fixture.lifetime.scope, pluginIds, true));
        const focused = await renderHook(() => fixture.usePluginSettingsAvailability(fixture.focusedScope, pluginIds, true));
        try {
            await expect.poll(() => focused.getCurrent()[1]).toBe(false);
            await expect.poll(() => selected.getCurrent()[1]).toBe(true);
            expect(fixture.getHomeAccountChangeDemandedServerIds()).toContain(fixture.lifetime.scope.serverId);
            expect(fixture.getHomeAccountChangeDemandedServerIds()).not.toContain(fixture.focusedScope.serverId);
            const namedRead = { origin: addressedUrl, pluginIds, addressedCredential: true };
            expect(fixture.namedReads).toEqual([namedRead]);

            await act(async () => { fixture.setAddressedEnabled(false, true); });
            await expect.poll(() => selected.getCurrent()[1]).toBe(false);
            expect(focused.getCurrent()[1]).toBe(false);
            expect(fixture.namedReads).toEqual([namedRead, namedRead]);
        } finally {
            await focused.unmount();
            await selected.unmount();
        }
        await flushHookEffects();
        expect(fixture.getHomeAccountChangeDemandedServerIds()).not.toContain(fixture.lifetime.scope.serverId);
    });

    it('settles the first off-Home catalogue read from the refreshed census after reopening', async () => {
        const fixture = await restoreTwoHomes(false);
        const { lifetime } = fixture;
        const open = () => renderHook(() => fixture.usePluginAccountUiProjectionInputs(lifetime.scope, { addressedCensus: true }));
        const containsWorkbench = (projection: Awaited<ReturnType<typeof fixture.readAddressedPluginAccountUiProjection>>) =>
            Object.values(projection?.surfacePlacementsById ?? {}).some(view => view.pluginId === DATABASE_PLUGIN_ID_V1);
        const first = await open();
        await expect.poll(() => fixture.readPluginAccountAvailability(lifetime.scope).readCurrentAccountEnablement(DATABASE_PLUGIN_ID_V1)).toBe(false);
        expect(containsWorkbench(await fixture.readAddressedPluginAccountUiProjection(lifetime))).toBe(false);
        await first.unmount();
        expect(fixture.getHomeAccountChangeDemandedServerIds()).not.toContain(lifetime.scope.serverId);

        fixture.setAddressedEnabled(true);
        const release = fixture.holdAddressedCensus();
        const reopened = await open();
        try {
            const catalogue = fixture.readAddressedPluginAccountUiProjection(lifetime);
            release();
            expect(containsWorkbench(await catalogue)).toBe(true);
        } finally {
            release();
            await reopened.unmount();
        }
    });

    it('reads again what changed while no page observed a kept complete list', async () => {
        const fixture = await restoreTwoHomes(true);
        const { scope } = fixture.lifetime;
        const enabled = (pluginId: string) => fixture.readPluginAccountAvailability(scope).readCurrentAccountEnablement(pluginId);
        const openSearch = () => renderHook(() => fixture.usePluginAccountUiProjectionInputs(scope, { addressedCensus: true }));
        const openSettings = () => renderHook(() => fixture.usePluginSettingsAvailability(scope, pluginIds, true));
        const search = await openSearch();
        await expect.poll(() => enabled(otherPluginId)).toBe(true);
        await search.unmount();

        fixture.setAddressedEnabled(false);
        const settings = await openSettings();
        await expect.poll(() => settings.getCurrent()[1]).toBe(false);
        await settings.unmount();

        // The closed Settings page leaves only its own plugin pending.
        const reopened = await openSearch();
        try {
            await expect.poll(() => enabled(DATABASE_PLUGIN_ID_V1)).toBe(false);
            await expect.poll(() => enabled(otherPluginId)).toBe(false);
        } finally { await reopened.unmount(); }
    });
});
