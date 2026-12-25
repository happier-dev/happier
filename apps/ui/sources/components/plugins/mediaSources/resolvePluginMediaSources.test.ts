import { expect, it, onTestFinished, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { renderHook } from '@/dev/testkit';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { pluginMediaSourcePresentationId } from '@happier-dev/protocol/plugins/contributions/media-source';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';

import type { PluginSurfaceContributedActionTransport } from '@/components/plugins/surfaces/pluginSurfaceActionDispatch';
import { widgetInstalledPackage } from '@/dev/testkit/fixtures/pluginWidgetProjectionFixtures';
import { normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { unionPluginUiProjections } from '@/sync/domains/plugins/ui/projectionUnion';
import { resolveLinkedGif, resolvePluginMediaSources } from './resolvePluginMediaSources';
import { usePluginMediaSourceReadiness } from './usePluginMediaSourceReadiness';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';

vi.mock('socket.io-client', async importOriginal => (
    await import('@/dev/testkit/harness/serverAccountConnectionHarness')
).createSocketIoClientBoundary(importOriginal));

it.each([
    { sourceKind: 'bundled', pluginId: 'acme.media-fixture' },
    { sourceKind: 'localPath', pluginId: 'acme.media-fixture' },
    { sourceKind: 'bundled', pluginId: 'happier.klipy' },
] as const)('filters $sourceKind $pluginId through search, acquire, and withdrawal', async ({ sourceKind, pluginId }) => {
    const serverId = `srv_media_${sourceKind}_${pluginId}`;
    const machineId = 'media-machine';
    const occurrenceId = 'media-1';
    const sourceId = pluginMediaSourcePresentationId(pluginId, 'visuals');
    const executionOrigin = { serverIdentityId: serverId, sourceRef: {
        machineId, pluginId, sourceCustody: { kind: 'development' as const, registeredRootId: '/tmp/media-fixture' },
    } };
    const action = {
        pluginId, occurrenceId, executionOrigin, title: 'Find visuals', scopes: ['global'], surfaces: ['ui'],
        placementBindings: [], execution: { target: 'daemon' }, dangerLevel: 'safe', available: true,
    };
    const daemon = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1,
        installedPackagesById: { [pluginId]: { ...widgetInstalledPackage(pluginId, 'Visuals'),
            source: { kind: sourceKind, locator: '/tmp/media-fixture' }, occurrenceId, executionOrigin } },
        actionsById: {
            [`${pluginId}/search`]: { ...action, id: 'search' },
            [`${pluginId}/acquire`]: { ...action, id: 'acquire' },
        },
        familiesById: { pluginUi: { family: 'pluginUi', entriesById: {
            [sourceId]: { id: sourceId, pluginId, occurrenceId, contributionKind: 'mediaSource',
                mediaSource: { id: 'visuals', kinds: ['gif', 'sticker'], search: 'search', acquire: 'acquire' } },
        } } },
    }));
    const initial = unionPluginUiProjections([{ machineId, serverId, serverIdentityId: serverId,
        projection: daemon, phase: 'current', interactionEnabled: true }], new Map([[pluginId, executionOrigin]])).pluginUiProjection;
    if (!initial) throw new Error('Expected the fixture contribution projection');
    let current = initial;
    const execute = vi.fn<PluginSurfaceContributedActionTransport>()
        .mockResolvedValueOnce({ supported: true, result: { ok: true, result: { kind: 'results', items: [{ itemRef: 'cat', label: 'Cat' }] } } })
        .mockResolvedValueOnce({ supported: true, result: { ok: true, result: { kind: 'bytes', mediaType: 'image/gif',
            contentBase64: 'R0lGODlh', rights: { label: 'Public domain' }, credit: null } } });
    let klipyConfigured = false;
    const scope = { readKlipyConfigured: () => klipyConfigured, readProjection: () => current, scopedLaunchFacts: { serverId, machineId, interactionEnabled: true }, execute };
    const publishBuiltInContentServices = (enabled: boolean) => primeServerFeaturesSnapshot({ serverId, snapshot: {
        status: 'ready', features: FeaturesResponseSchema.parse({ features: {
            happierCloud: { builtInContentServices: { enabled } },
        } }),
    } });
    onTestFinished(() => deleteServerFeaturesSnapshot({ serverId }));
    publishBuiltInContentServices(true);
    if (pluginId === 'happier.klipy') {
        expect(resolvePluginMediaSources({ ...scope, kind: 'gif' })).toEqual([]);
        expect(execute).not.toHaveBeenCalled();
        klipyConfigured = true;
    }
    expect(resolvePluginMediaSources({ ...scope, kind: 'photo' })).toEqual([]);
    expect(resolvePluginMediaSources({ ...scope, kind: 'gif', providerId: '__proto__' })).toEqual([]);
    expect(resolvePluginMediaSources({ ...scope, kind: 'sticker' })).toHaveLength(1);
    const [source] = resolvePluginMediaSources({ ...scope, kind: 'gif' });
    if (!source) throw new Error('Expected the projected GIF source');
    expect(await source.search({ query: 'Cat', filters: { animated: true } })).toEqual({
        ok: true, result: { kind: 'results', items: [{ itemRef: 'cat', label: 'Cat' }] },
    });
    expect(await source.acquire('cat')).toEqual({ ok: true, result: { kind: 'bytes', mediaType: 'image/gif',
        contentBase64: 'R0lGODlh', rights: { label: 'Public domain' }, credit: null } });
    expect(execute.mock.calls).toEqual([
        [machineId, expect.objectContaining({ serverId, expectedContributorOccurrenceId: occurrenceId,
            qualifiedActionId: `${pluginId}/search`, input: { kind: 'gif', query: 'Cat', filters: { animated: true } } })],
        [machineId, expect.objectContaining({ serverId, expectedContributorOccurrenceId: occurrenceId,
            qualifiedActionId: `${pluginId}/acquire`, input: { itemRef: 'cat' } })],
    ]);

    const expression = { kind: 'linked_gif', providerId: sourceId, vendorId: 'cat', label: 'Cat', attribution: 'Visuals' } as const;
    expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: true, consent: false }))
        .toEqual({ kind: 'consent_required', label: 'Cat' });
    expect(execute).toHaveBeenCalledTimes(2);

    execute.mockResolvedValueOnce({ supported: true, result: { ok: true, result: {
        kind: 'link', url: 'https://media.example/cat.gif', rights: { label: 'Example terms' }, credit: null,
    } } });
    expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: true, consent: true }))
        .toEqual({ kind: 'linked', label: 'Cat', attribution: 'Visuals', url: 'https://media.example/cat.gif' });

    if (pluginId === 'happier.klipy') {
        klipyConfigured = false;
        expect(resolvePluginMediaSources({ ...scope, kind: 'gif' })).toEqual([]);
        expect(await source.acquire('cat')).toMatchObject({ ok: false, code: 'unavailable', reason: 'plugin_media_source_not_configured' });
        expect(execute).toHaveBeenCalledTimes(3);
        klipyConfigured = true;
    }
    publishBuiltInContentServices(false);
    if (sourceKind === 'bundled') {
        expect(resolvePluginMediaSources({ ...scope, kind: 'gif' })).toEqual([]);
        expect(await source.acquire('cat')).toMatchObject({ ok: false, code: 'unavailable' });
        expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: true, consent: false }))
            .toEqual({ kind: 'unavailable', label: 'Cat' });
        expect(execute).toHaveBeenCalledTimes(3);
    } else {
        expect(resolvePluginMediaSources({ ...scope, kind: 'gif' })).toHaveLength(1);
    }
    if (sourceKind === 'bundled' && pluginId === 'acme.media-fixture') {
        const hook = await renderHook(() => usePluginMediaSourceReadiness(scope, current.mediaSourcesById));
        try {
            expect(resolvePluginMediaSources({ ...hook.getCurrent(), kind: 'gif' })).toEqual([]);
            await act(async () => { publishBuiltInContentServices(true); });
            expect(resolvePluginMediaSources({ ...hook.getCurrent(), kind: 'gif' })).toHaveLength(1);
            const context = hook.getCurrent();
            await act(async () => { publishBuiltInContentServices(false); });
            expect(hook.getCurrent()).not.toBe(context);
            expect(resolvePluginMediaSources({ ...hook.getCurrent(), kind: 'gif' })).toEqual([]);
        } finally {
            await hook.unmount();
        }
    }
    publishBuiltInContentServices(true);
    current = { ...current, mediaSourcesById: {} };
    expect(await source.acquire('cat')).toMatchObject({ ok: false, code: 'stale_surface' });
    expect(await resolveLinkedGif(scope, expression, { askBeforeLoadingExternalGifs: false, consent: true }))
        .toEqual({ kind: 'unavailable', label: 'Cat' });
    expect(execute).toHaveBeenCalledTimes(3);
});
