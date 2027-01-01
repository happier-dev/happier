import { beforeEach, describe, expect, it, vi } from 'vitest';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import { createPackageAssetArchiveV1, openPackageAssetArchiveV1, PluginAccountAvailabilityIntentReadResponseV1Schema } from '@happier-dev/protocol/plugins/availability';
import { encodeBase64 } from '@/encryption/base64';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { PluginSurfaceResourceReadTransport } from '@/components/plugins/surfaces/pluginSurfaceResourceRead';
import { EMPTY_PLUGIN_UI_PROJECTION, type PluginUiProjectionModel } from '../ui/projection';
import { createPluginUiTranslationResourceByteReader } from './translationResourceBytes';
import { createPluginLocalizedTextResolver, createPluginUiTranslationRuntime } from '../ui/i18n';
import { createInstalledPluginUiProjectionPublication } from '../ui/projectionUnion';
import { createPluginAccountAvailabilityReader, createPluginAccountAvailabilityReaderStore } from './reader';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability/v1';
import { projectPluginPortableUiDeclarationsV1 } from '@happier-dev/protocol/plugins/contributions/ui';
import { resolvePluginPages, selectPluginPagePlacements } from '@/components/plugins/pages/pluginPages';

const expo = vi.hoisted(() => ({ fromModule: vi.fn() }));
vi.mock('expo-asset', () => ({ Asset: { fromModule: expo.fromModule } }));
// The transport imports the host locale/device environment. Translation policy
// is not part of this adapter; its Resource and Package Asset owners stay real.
vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

const pluginId = 'com.acme.locale';
const bytes = new TextEncoder().encode('{"label":"Hello"}');
const digest = computePluginUiArtifactSha256DigestV1(bytes);
const scope = { serverId: 'server-a', accountId: 'account-a' };
const selectedExecutionOrigin = {
    serverIdentityId: 'srv_selected_home',
    sourceRef: { pluginId, machineId: 'machine-selected', sourceCustody: { kind: 'development' as const, registeredRootId: 'locale' } },
};

function lifetime() {
    let current = true;
    const listeners = new Set<() => void>();
    const accountLifetime: ActiveServerAccountScopeLifetime = {
        scope, isCurrent: () => current,
        onRetire: listener => { listeners.add(listener); return { dispose: () => { listeners.delete(listener); } }; },
    };
    return { accountLifetime, retire: () => { current = false; for (const listener of listeners) listener(); } };
}

function projection(bundled = false): PluginUiProjectionModel {
    return {
        ...EMPTY_PLUGIN_UI_PROJECTION,
        installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Locale', version: '1.2.3', enabled: true,
            occurrenceId: 'occurrence-1', source: bundled ? { kind: 'bundled', locator: '@acme/locale' } : { kind: 'localPath', locator: '/plugins/locale' } } },
        resourcesById: { [`${pluginId}/locale-en`]: { id: 'locale-en', pluginId, occurrenceId: 'occurrence-1',
            resourceKind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json', digest,
            ...(bundled ? { hostAccountOrigin: { ...scope, custodyId: 'occurrence-1', sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@acme/locale' } } } }
                : { hostOrigin: { machineId: 'machine-a', serverId: scope.serverId, interactionEnabled: true, phase: 'current', executionOrigin: null } }),
        } },
    };
}

function machineResult(): Awaited<ReturnType<PluginSurfaceResourceReadTransport>> {
    return { supported: true, result: {
        ok: true, resource: { pluginId, localId: 'locale-en' }, kind: 'asset',
        contentType: 'application/json', digest, bytesBase64: encodeBase64(bytes, 'base64'),
    } };
}

function machineRead() {
    return vi.fn<PluginSurfaceResourceReadTransport>(async () => machineResult());
}

describe('translation packaged Resource byte sources', () => {
    beforeEach(() => { vi.restoreAllMocks(); expo.fromModule.mockReset(); });

    it('recovers translation copy on explicit demand after transport recovery without replacing the admitted source', async () => {
        const current: PluginUiProjectionModel = { ...projection(), translationsByPluginId: {
            [pluginId]: { id: 'translations', pluginId, contributionKind: 'translations', locales: ['en'],
                resourceIdsByLocale: { en: 'locale-en' } },
        } };
        let available = false;
        const read = vi.fn<PluginSurfaceResourceReadTransport>(async () => {
            if (!available) throw new Error('Machine temporarily unreachable');
            return machineResult();
        });
        const runtime = createPluginUiTranslationRuntime({ projection: current,
            readResourceBytes: createPluginUiTranslationResourceByteReader({ ...lifetime(),
                readCurrentProjection: () => current, resourceRead: read }),
        });
        try {
            await Promise.all([runtime.demand(pluginId, 'en'), runtime.demand(pluginId, 'en')]);
            expect(runtime.getText(pluginId, 'label', 'en')).toBeNull();
            expect(read).toHaveBeenCalledTimes(1);
            available = true;
            runtime.setProjection({ ...current });
            expect(read).toHaveBeenCalledTimes(1);
            await runtime.demand(pluginId, 'en');
            expect(runtime.getText(pluginId, 'label', 'en')).toBe('Hello');
            await runtime.demand(pluginId, 'en');
            expect(read).toHaveBeenCalledTimes(2);
        } finally { runtime.dispose(); }
    });

    it('reads exactly the requested same-plugin packaged Resource through the real contextual RPC adapter', async () => {
        const current = projection();
        const read = machineRead();
        const readBytes = createPluginUiTranslationResourceByteReader({ ...lifetime(), readCurrentProjection: () => current, resourceRead: read });
        expect(read).not.toHaveBeenCalled();
        await expect(readBytes(current, pluginId, 'locale-en')).resolves.toEqual(bytes);
        expect(read).toHaveBeenCalledTimes(1);
        expect(read).toHaveBeenCalledWith('machine-a', expect.objectContaining({
            expectedCallerOccurrenceId: 'occurrence-1', callerPluginId: pluginId,
            resource: { pluginId, localId: 'locale-en' }, serverId: scope.serverId,
        }));
    });

    it('reads a locale asset from the direct Machine occurrence carried by a selected projection', async () => {
        const base = projection();
        const key = `${pluginId}/locale-en`;
        const { hostOrigin: _unionOrigin, ...asset } = base.resourcesById[key]!;
        const serverId = selectedExecutionOrigin.serverIdentityId;
        const current = { ...base, resourcesById: { [key]: { ...asset, executionOrigin: selectedExecutionOrigin } } };
        const accountLifetime = { ...lifetime().accountLifetime, scope: { ...scope, serverId } };
        const read = machineRead();
        const acquire = createPluginUiTranslationResourceByteReader({ accountLifetime, readCurrentProjection: () => current, resourceRead: read });
        await expect(acquire(current, pluginId, 'locale-en')).resolves.toEqual(bytes);
        expect(read).toHaveBeenCalledWith('machine-selected', expect.objectContaining({
            serverId, callerPluginId: pluginId, expectedCallerOccurrenceId: 'occurrence-1',
        }));
    });

    it('refuses invalid declaration, cross-plugin identity, disabled occurrence and wrong Home before IO', async () => {
        const base = projection();
        const resource = base.resourcesById[`${pluginId}/locale-en`]!;
        const { hostOrigin: _unionOrigin, ...directResource } = resource;
        const installed = base.installedPackagesById[pluginId]!;
        const read = machineRead();
        for (const bad of [
            { ...base, resourcesById: { [`${pluginId}/locale-en`]: { ...resource, pluginId: 'com.other.plugin' } } },
            { ...base, resourcesById: { [`${pluginId}/locale-en`]: { ...resource, contentType: 'text/plain' } } },
            { ...base, resourcesById: { [`${pluginId}/locale-en`]: { ...resource, path: undefined, scope: 'global' as const } } },
            { ...base, resourcesById: { [`${pluginId}/locale-en`]: { ...resource, occurrenceId: 'other' } } },
            { ...base, installedPackagesById: { [pluginId]: { ...installed, enabled: false } } },
            { ...base, resourcesById: { [`${pluginId}/locale-en`]: { ...resource, hostOrigin: { machineId: 'machine-a', serverId: 'other', phase: 'current', interactionEnabled: true } } } },
            { ...base, resourcesById: { [`${pluginId}/locale-en`]: { ...directResource, executionOrigin: selectedExecutionOrigin } } },
        ]) {
            const readBytes = createPluginUiTranslationResourceByteReader({ ...lifetime(), readCurrentProjection: () => bad, resourceRead: read });
            await expect(readBytes(bad, pluginId, 'locale-en')).resolves.toBeNull();
        }
        expect(read).not.toHaveBeenCalled();
    });

    it('cancels on Account retirement and rejects bytes delivered by a retired occurrence', async () => {
        let current = projection();
        const captured = current;
        const account = lifetime();
        let deliver!: (value: Awaited<ReturnType<PluginSurfaceResourceReadTransport>>) => void;
        let signal: AbortSignal | undefined;
        const read: PluginSurfaceResourceReadTransport = async (_machine, options) => {
            signal = options.signal;
            return new Promise(resolve => { deliver = resolve; });
        };
        const readBytes = createPluginUiTranslationResourceByteReader({ ...account, readCurrentProjection: () => current, resourceRead: read });
        const pending = readBytes(captured, pluginId, 'locale-en');
        account.retire();
        expect(signal?.aborted).toBe(true);
        current = EMPTY_PLUGIN_UI_PROJECTION;
        deliver(machineResult());
        await expect(pending).resolves.toBeNull();
    });

    it('rejects late Machine bytes when the occurrence is replaced while the Account remains current', async () => {
        let current = projection();
        const captured = current;
        let deliver!: (value: Awaited<ReturnType<PluginSurfaceResourceReadTransport>>) => void;
        const read: PluginSurfaceResourceReadTransport = async () => new Promise(resolve => { deliver = resolve; });
        const readBytes = createPluginUiTranslationResourceByteReader({ ...lifetime(), readCurrentProjection: () => current, resourceRead: read });
        const pending = readBytes(captured, pluginId, 'locale-en');
        current = EMPTY_PLUGIN_UI_PROJECTION;
        deliver(machineResult());
        await expect(pending).resolves.toBeNull();
    });

    it('reads a portable Resource through the real archive and selected lease owners', async () => {
        const manifest = { schemaVersion: 2, id: pluginId, version: '1.2.3', displayName: 'Locale',
            engines: { happier: '^1.0.0' }, runtime: { apiVersion: 1 },
            contributes: { resources: [{ id: 'locale-en', kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' }] } };
        const archive = createPackageAssetArchiveV1({ manifest, files: [{ path: 'assets/i18n/en.json', bytes }] });
        if (!archive) throw new Error('Missing archive fixture');
        const opened = openPackageAssetArchiveV1({ expectedDescriptor: archive.descriptor, header: archive.header, body: archive.body });
        if (!opened) throw new Error('Missing opened archive fixture');
        const response = PluginAccountAvailabilityIntentReadResponseV1Schema.parse({ availabilityCursor: 1,
            intent: { pluginId, desiredVersion: '1.2.3', enabled: true, offlineUiHosting: 'enabled', writableCollections: [], revision: 'intent-1' },
            release: { ref: { pluginId, version: '1.2.3' }, archiveDigestSha256: digest,
                normalizedManifest: manifest, collectionContracts: [], uiSlots: [], packageAssetArchive: archive.descriptor },
            packageAssets: [], uiArtifacts: [], hostingCapability: { enabled: true, maxArtifactBytes: 1024, maxAccountBytes: 2048 } });
        const store = createPluginAccountAvailabilityReaderStore();
        store.replace({ scope, snapshot: { availabilityCursor: 1, intentReads: [{ pluginId, response }], materializations: [], snapshots: [] } });
        const reader = store.bind(scope);
        const account = lifetime();
        // The protected Account byte source is an external transport boundary;
        // the real archive opener and selected lease validate its returned bytes.
        const request = vi.fn(async () => opened);
        const source = { readArchive: request };
        const readBytes = createPluginUiTranslationResourceByteReader({ ...account,
            readCurrentProjection: reader.readAccountUiProjection, packageAssets: { reader, source } });
        const current = reader.readAccountUiProjection();
        if (!current) throw new Error('Missing portable Resource projection');
        await expect(readBytes(current, pluginId, 'locale-en')).resolves.toEqual(bytes);
        expect(request).toHaveBeenCalledTimes(1);
        store.retire([pluginId]);
        await expect(readBytes(current, pluginId, 'locale-en')).resolves.toBeNull();
        expect(request).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['no Machine', undefined],
        ['a Machine that runs another copy of the plugin', { version: '1.2.2', occurrenceId: 'happier.fixture:92' }],
    ] as const)('renders a localized page title from the Account asset published through the AppShell union with %s', async (_case, machine) => {
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id: 'happier.fixture', version: '1.2.3', displayName: 'Fixture',
            runtime: { apiVersion: 1 },
            contributes: {
                resources: [{ id: 'locale-de', kind: 'asset', path: 'assets/i18n/de.json', contentType: 'application/json' }],
                ui: {
                    renderers: [{ id: 'page', kind: 'declarative', root: { kind: 'text', text: 'Fixture' } }],
                    views: [{ id: 'review', container: 'appPage', target: { kind: 'app' },
                        title: { key: 'review.title', fallback: 'Deployment review' }, renderer: 'page' }],
                    translations: [{ locale: 'de', resourceId: 'locale-de' }],
                },
            },
        });
        const reader = createPluginAccountAvailabilityReader({ scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] },
            hostBundledUi: [{ pluginId: manifest.id, pluginVersion: manifest.version,                 displayName: typeof manifest.displayName === 'string' ? manifest.displayName : manifest.displayName.fallback,
                packageName: '@happier-dev/plugins-fixture', normalizedManifest: manifest, artifactGraphs: [],
                entriesById: projectPluginPortableUiDeclarationsV1(manifest) }],
        });
        const installed = reader.readAccountUiProjection();
        if (!installed) throw new Error('Expected the Account declaration projection');
        const union = createInstalledPluginUiProjectionPublication().publish([installed], machine ? { ...EMPTY_PLUGIN_UI_PROJECTION,
            installedPackagesById: { [manifest.id]: { id: manifest.id, displayName: 'Fixture', enabled: true, ...machine,
                source: { kind: 'bundled', locator: '@happier-dev/plugins-fixture' } } } } : EMPTY_PLUGIN_UI_PROJECTION);
        if (!union) throw new Error('Expected the AppShell declaration union');
        const localizedBytes = new TextEncoder().encode('{"review.title":"Deployment-Prüfung"}');
        const asset = { pluginId: manifest.id, releaseVersion: manifest.version, resourceId: 'locale-de',
            digest: computePluginUiArtifactSha256DigestV1(localizedBytes), asset: 7 };
        expo.fromModule.mockReturnValue({ downloadAsync: async () => undefined, uri: 'https://assets.example/de.bundle' });
        vi.stubGlobal('fetch', vi.fn(async () => new Response(localizedBytes)));
        const runtime = createPluginUiTranslationRuntime({ projection: union,
            readResourceBytes: createPluginUiTranslationResourceByteReader({ ...lifetime(),
                readCurrentProjection: () => union, bundledResources: [asset] }),
        });
        try {
            await runtime.demand(manifest.id, 'de');
            const localize = createPluginLocalizedTextResolver({ projection: union, runtime, locale: 'de' });
            const pages = resolvePluginPages({ target: { kind: 'app' }, localize, placements: selectPluginPagePlacements(union,
                { container: 'appPage', targetKind: 'app' }) });
            expect(pages.map(page => page.label)).toEqual(['Deployment-Prüfung']);
        } finally {
            runtime.dispose();
            vi.unstubAllGlobals();
        }
    });

    it('verifies bundled plugin/resource/digest identity and bytes through Expo without evaluating JSON', async () => {
        const current = projection(true);
        const asset = 7;
        expo.fromModule.mockImplementation(() => ({ downloadAsync: async () => undefined, uri: 'https://assets.example/locale.bundle' }));
        const fetch = vi.fn(async () => new Response(bytes));
        vi.stubGlobal('fetch', fetch);
        try {
            const descriptor = { pluginId, releaseVersion: '1.2.3', resourceId: 'locale-en', digest, asset };
            const readBytes = createPluginUiTranslationResourceByteReader({ ...lifetime(), readCurrentProjection: () => current,
                bundledResources: [descriptor] });
            await expect(readBytes(current, pluginId, 'locale-en')).resolves.toEqual(bytes);
            expect(fetch).toHaveBeenCalledTimes(1);
            for (const wrong of [{ ...descriptor, pluginId: 'other' }, { ...descriptor, resourceId: 'locale-fr' }, { ...descriptor, digest: `sha256:${'f'.repeat(64)}` as const }]) {
                const readWrong = createPluginUiTranslationResourceByteReader({ ...lifetime(), readCurrentProjection: () => current, bundledResources: [wrong] });
                await expect(readWrong(current, pluginId, 'locale-en')).resolves.toBeNull();
            }
            expect(fetch).toHaveBeenCalledTimes(1);
            fetch.mockResolvedValueOnce(new Response(new Uint8Array([0])));
            await expect(readBytes(current, pluginId, 'locale-en')).resolves.toBeNull();
            expect(fetch).toHaveBeenCalledTimes(2);
        } finally { vi.unstubAllGlobals(); }
    });

    it('reads bundled first-party translation resources from the app locale bundle key-range index without duplicate packaged assets', async () => {
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        const knownPluginId = 'happier.channel.slack';
        const expectedMessages = JSON.parse(readFileSync(
            resolve(import.meta.dirname, '../../../../../../..', 'packages/plugins/channel-slack/assets/i18n/en.json'),
            'utf8',
        )) as Record<string, string>;
        const manifest = PluginPortableReleaseManifestV1Schema.parse({
            schemaVersion: 2, id: knownPluginId, version: '0.0.0', displayName: 'Slack',
            runtime: { apiVersion: 1 },
            contributes: {
                resources: [{ id: 'i18n-en', kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' }],
                ui: {
                    renderers: [{ id: 'page', kind: 'declarative', root: { kind: 'text', text: 'Slack' } }],
                    views: [{ id: 'home', container: 'appPage', target: { kind: 'app' },
                        title: 'Slack', renderer: 'page' }],
                    translations: [
                        { locale: 'en-GB', resourceId: 'i18n-en' },
                        { locale: 'en', resourceId: 'i18n-en' },
                    ],
                },
            },
        });
        const reader = createPluginAccountAvailabilityReader({ scope,
            snapshot: { availabilityCursor: 1, intentReads: [], materializations: [], snapshots: [] },
            hostBundledUi: [{ pluginId: manifest.id, pluginVersion: manifest.version,
                displayName: 'Slack', packageName: '@happier-dev/plugins-channel-slack',
                normalizedManifest: manifest, artifactGraphs: [],
                entriesById: projectPluginPortableUiDeclarationsV1(manifest) }],
        });
        const current = reader.readAccountUiProjection();
        if (!current) throw new Error('Expected bundled Account UI projection');
        const readBytes = createPluginUiTranslationResourceByteReader({
            ...lifetime(),
            readCurrentProjection: () => current,
        });
        const result = await readBytes(current, knownPluginId, 'i18n-en');
        expect(result).not.toBeNull();
        expect(JSON.parse(new TextDecoder().decode(result!))).toEqual(expectedMessages);
        // Unknown plugin or pinned digest still fails closed without falling back.
        await expect(readBytes(projection(true), pluginId, 'locale-en')).resolves.toBeNull();
    });
});
