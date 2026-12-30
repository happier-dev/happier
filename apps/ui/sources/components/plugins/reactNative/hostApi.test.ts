import { readFileSync } from 'node:fs';
import { ExternalActionRequestIdV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { DaemonPluginUiResourceWatchOpenRequestSchema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { fileURLToPath } from 'node:url';
import {
    PluginUiArtifactDigestV1Schema,
    PLUGIN_UI_HOST_API_VERSION_V1,
    PLUGIN_UI_HOST_METHODS_V1,
    PluginUiActionControlRequestV1Schema,
    PluginUiResourceSubscriptionRequestV1Schema,
    PluginUiWatchPresenceRequestV1Schema,
    type PluginUiActionControlEventV1,
    type ComposerContentHandleV1,
    type PluginUiHostApiRequestEnvelopeV1,
    type PluginUiJsonValueV1,
    type PluginUiPresenceSnapshotV1,
    type PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import { isPluginError, PluginError, type PluginReference } from '@happier-dev/plugin-sdk';
import type { SessionServerStartSpawnDraftV1 } from '@happier-dev/protocol/sessions';
import type {
    PluginUiHostApi,
    PluginUiHostMethodV1,
    ResourceSubscriptionEvent,
    SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import { describe, expect, it, vi } from 'vitest';

import { createPluginSurfaceContextFixture } from '@/dev/testkit/fixtures/pluginSurfaceContextFixture';
import { createPluginSurfaceContext } from '@/components/plugins/surfaces/pluginSurfaceContext';
import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { resolveThemeProfile } from '@/theme/profiles/resolveThemeProfile';
import { resolveThemeStyleScales } from '@/theme/themeStyleScales';
import type { Theme } from '@/theme';
import type { SurfaceFinishGradient } from '@/theme/raisedEdge';
import { PLUGIN_UI_INSTALLED_HOST_METHODS_V1, PluginUiHostApiSurfaceContextV1Schema } from '@happier-dev/protocol/plugins/ui/client';
import {
    createPluginSurfaceHostApi,
    type PluginSurfaceHostApiHandlers,
    type PluginSurfaceHostApiRequestOptions,
} from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import {
    createPluginSurfaceOpenableContentHandlers,
    type PluginSurfaceOpenableContentBinding,
} from '@/components/plugins/surfaces/pluginSurfaceOpenableContent';
import { createPluginSurfaceStoredImageOwner } from '@/components/plugins/surfaces/pluginSurfaceStoredImage';

import {
    createCanonicalPluginReactNativeHostApiAdapter,
} from './hostApi';

const surface: PluginUiSurfaceContextV1 = {
    pluginId: 'acme.preview',
    contributionId: 'native-preview',
    surfaceId: 'surface_1',
    sessionId: 'session-1',
    placement: 'sessionPane',
    platform: 'ios',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

const canonicalRightPaneMount = {
    kind: 'destination',
    destination: { pluginId: 'acme.preview', localId: 'native-preview' },
    container: 'rightPane',
} as const satisfies SurfaceContext['mount'];

function readProductionSource(relativePath: string): string {
    return readFileSync(fileURLToPath(new URL(relativePath, import.meta.url)), 'utf8');
}

describe('canonical React Native plugin Host API adapter', () => {
    it('preserves the host request id with a pre-dispatch Action projection refusal', async () => {
        const { createPluginSurfaceHostApiError } = await import('../surfaces/createPluginSurfaceHostApi');
        let requestId = '';
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }), requestSurface: surface,
            installedMethods: ['executeAction'], handleRequest: request => {
                requestId = request.requestId;
                return createPluginSurfaceHostApiError('unavailable', ['plugin_surface_action_projection_unavailable']);
            },
        });
        try {
            await expect(adapter.api.executeAction({ pluginId: 'happier.channels', localId: 'session-pull-request-binding-v1' }, {}))
                .rejects.toMatchObject({ code: 'unavailable', details: { requestId: expect.any(String) },
                    diagnostics: [{ code: 'plugin_surface_action_projection_unavailable', severity: 'error' }] });
            expect(requestId).not.toBe('');
        } finally { adapter.dispose(); }
    });
    it('carries an authority-only exact-purpose watch without snapshot bytes or a digest', async () => {
        const resource = { readAuthority: { consumer: { pluginId: 'acme.preview', localId: 'read-ci' }, purpose: 'github', input: {} } };
        let subscriptionId = '';
        const events: ResourceSubscriptionEvent[] = [];
        // The real native caller formerly supplied its complete mount/artifact/
        // target identity here, which is valid but larger than a wire watch id.
        const params = {
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }), requestSurface: surface,
            requestIdPrefix: `rn-v2:${'mount-artifact-target/'.repeat(40)}`, installedMethods: ['watchResource'] as const,
            handleRequest: async (request: PluginUiHostApiRequestEnvelopeV1): Promise<PluginUiJsonValueV1> => {
                if (request.method === 'disposeHostResource') return {};
                expect(request.method).toBe('watchResource');
                const payload = request.payload as { subscriptionId: string; resource: typeof resource };
                expect(payload.resource).toEqual(resource);
                // Exercise the exact next consumer, not a second local id bound.
                DaemonPluginUiResourceWatchOpenRequestSchema.parse({
                    machineId: 'machine-1', expectedCallerOccurrenceId: 'occurrence-1',
                    callerPluginId: 'acme.preview', ...payload,
                });
                subscriptionId = payload.subscriptionId;
                return { subscriptionId };
            },
        };
        const adapter = createCanonicalPluginReactNativeHostApiAdapter(params);
        try {
            const subscription = await adapter.api.watchResource(resource, event => events.push(event));
            expect(subscription).not.toHaveProperty('admittedDigest');
            expect(adapter.publishResourceSubscriptionEvent({ version: 1, subscriptionId, kind: 'error',
                code: 'expired_resource', diagnostics: [] })).toBe(true);
            expect(events).toEqual([{ version: 1, subscriptionId, kind: 'error', code: 'expired_resource', diagnostics: [] }]);
            await subscription.dispose();
            expect(adapter.publishResourceSubscriptionEvent({ version: 1, subscriptionId, kind: 'error',
                code: 'expired_resource', diagnostics: [] })).toBe(false);
        } finally { adapter.dispose(); }
    });
    it('keeps contributed download input and canonical outcomes identical to the hosted client', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        let result: PluginUiJsonValueV1 = { success: false, status: 'unknown', error: 'ACK unavailable', errorCode: 'indeterminate' };
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            requestSurface: surface, installedMethods: ['downloadFile'],
            handleRequest: async request => { requests.push(request); return result; } });
        try {
            const download = { action: { pluginId: 'acme.files', localId: 'download' }, input: { artifactId: 'exact' } };
            await expect(adapter.api.downloadFile(download)).resolves.toEqual(result);
            expect(requests).toEqual([expect.objectContaining({ method: 'downloadFile', payload: download })]);
            await expect(adapter.api.downloadFile({ ...download, input: { destination: { destinationId: 'forged' } } }))
                .rejects.toMatchObject({ code: 'invalid_payload' });
            result = { success: true, status: 'completed', url: 'https://not-a-receipt.test' };
            await expect(adapter.api.downloadFile(download)).rejects.toMatchObject({ code: 'invalid_payload' });
        } finally { adapter.dispose(); }
    });
    it('routes Discussion Composer reads through the advertised optional operation', async () => {
        const methods: string[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            requestSurface: surface,
            installedMethods: ['readComposer', 'readDiscussionComposer'],
            handleRequest: async request => {
                methods.push(request.method);
                return { status: 'unavailable', reason: 'scopeClosed' };
            },
        });
        const ref = { kind: 'discussion', discussionId: 'discussion-1' } as const;
        try {
            await expect(adapter.api.readComposer(ref)).resolves.toMatchObject({ status: 'unavailable' });
            await expect(adapter.api.readDiscussionComposer(ref)).resolves.toMatchObject({ status: 'unavailable' });
            expect(methods).toEqual(['readDiscussionComposer', 'readDiscussionComposer']);
        } finally { adapter.dispose(); }
    });

    it('refuses Discussion operations before dispatch on an older native host while Session reads still work', async () => {
        const methods: string[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            requestSurface: surface,
            installedMethods: ['readComposer', 'applyComposer'],
            handleRequest: async request => {
                methods.push(request.method);
                return { status: 'unavailable', reason: 'scopeClosed' };
            },
        });
        const ref = { kind: 'discussion', discussionId: 'discussion-1' } as const;
        try {
            await expect(adapter.api.readComposer(ref)).rejects.toMatchObject({ code: 'unsupported_method' });
            await expect(adapter.api.applyComposer(ref, { expectedRevision: 0, operations: [{ kind: 'text.clear' }] }))
                .rejects.toMatchObject({ code: 'unsupported_method' });
            await expect(adapter.api.readComposer({ kind: 'session', sessionId: 'session-1' }))
                .resolves.toMatchObject({ status: 'unavailable' });
            expect(methods).toEqual(['readComposer']);
        } finally { adapter.dispose(); }
    });

    it('transports host reads through the same mounted read ceiling without dropping their identity', async () => {
        const reference = { hostRead: 'usage.query' as const, input: { queries: [] } };
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: {
            readResource: (request): PluginUiJsonValueV1 => request.payload && typeof request.payload === 'object'
                && 'resource' in request.payload && JSON.stringify(request.payload.resource) === JSON.stringify(reference)
                ? { contentType: 'application/json', digest: `sha256:${'a'.repeat(64)}`, bytesBase64: 'Nw==' }
                : { code: 'denied', diagnostics: [] },
        } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }), requestSurface: surface,
            handleRequest: owner.handleRequest, installedMethods: owner.installedMethods });
        await expect(adapter.api.readResource(reference)).resolves.toMatchObject({ bytes: new Uint8Array([55]) });
        adapter.dispose();
        await expect(adapter.api.readResource(reference)).rejects.toMatchObject({ code: 'stale_surface' });
    });
    it('preserves an acknowledged area mutation when the carrier retires after the mounted edit', async () => {
        let retire = () => {};
        const result = { ok: true, result: { ref: { surface: { serverId: 'home', accountId: 'viewer',
            owner: { kind: 'pluginArea', pluginId: surface.pluginId, pageId: surface.contributionId, area: 'pinned' } }, instanceId: 'copy' }, instance: null } };
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: { widgetArea: () => { retire(); return result; } } });
        let current = true;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }), requestSurface: surface,
            handleRequest: owner.handleRequest, installedMethods: owner.installedMethods, isCurrent: () => current });
        retire = () => { current = false; };
        await expect(adapter.api.widgetArea({ area: 'pinned', operation: { actionId: 'widgets.item.remove', instanceId: 'copy' } })).resolves.toEqual(result);
        adapter.dispose();
    });
    it('transports declared-area operations through the mounted host and refuses author authority', async () => {
        const requests: unknown[] = [];
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface,
            handlers: { widgetArea: request => { requests.push(request.payload); return { ok: false, errorCode: 'unavailable', error: 'area_not_available' }; } } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }), requestSurface: surface,
            handleRequest: owner.handleRequest, installedMethods: owner.installedMethods });
        const request = { area: 'pinned', operation: { actionId: 'widgets.item.list' as const } };
        await expect(adapter.api.widgetArea(request)).resolves.toMatchObject({ ok: false, errorCode: 'unavailable' });
        await expect(adapter.api.widgetArea({ ...request, accountId: 'other' } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(requests).toEqual([request]);
        adapter.dispose();
        await expect(adapter.api.widgetArea(request)).rejects.toMatchObject({ code: 'stale_surface' });
    });
    it('uses negotiated mounted entity methods and rejects authority-bearing source commands', async () => {
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface,
            handlers: { readEntityDragItem: () => null, updateEntityDragDrop: () => ({ accepted: true }) } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }), requestSurface: surface,
            handleRequest: owner.handleRequest, installedMethods: owner.installedMethods });
        await expect(adapter.api.readEntityDragItem({ kind: 'session' })).resolves.toBeNull();
        await expect(adapter.api.updateEntityDragDrop({ kind: 'cancel' })).resolves.toEqual({ accepted: true });
        await expect(adapter.api.updateEntityDragDrop({ kind: 'cancel', scope: { accountId: 'other' } } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
        adapter.dispose();
    });
    it('reads stored images through the mounted owner and rejects malformed references and responses', async () => {
        const image = { bytesBase64: 'aW1hZ2U=', mimeType: 'image/png' as const, width: 2, height: 3 };
        let deliveredImage = image;
        const mediaOwner = createPluginSurfaceStoredImageOwner({
            pluginId: surface.pluginId, occurrenceId: 'occurrence-1', machineId: 'machine-1', serverId: 'server-1',
            lifetimeSignal: new AbortController().signal, isCurrent: () => true,
            // Only daemon transport is substituted; mounted admission stays real.
            read: async () => ({ ok: true, image: deliveredImage }),
        });
        const reference = { mediaId: 'media-1', mediaKind: 'image' as const, width: 2, height: 3, sizeBytes: 5,
            file: { sessionId: 'session-1', storage: 'daemon' as const, path: '.happier/uploads/artifacts/session-1/image.png',
                sha256: 'a'.repeat(64), mimeType: 'image/png' as const } };
        const owner = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: { readStoredImage: mediaOwner.readStoredImage },
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            requestSurface: surface,
            handleRequest: owner.handleRequest,
            installedMethods: owner.installedMethods,
        });
        await expect(adapter.api.readStoredImage(reference)).resolves.toEqual(image);
        await expect(adapter.api.readStoredImage({ ...reference, path: '/private/image.png' } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        deliveredImage = { ...image, width: 0 };
        await expect(adapter.api.readStoredImage(reference)).rejects.toMatchObject({ code: 'invalid_payload' });
        adapter.dispose();
        mediaOwner.dispose();
    });

    it('keeps Action request correlation root-compatible with a long mounted identity', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: {
            // Substitute the Action delivery boundary, keeping mounted request
            // parsing, admission and public result normalization real.
            executeAction: request => { requests.push(request); return { plugins: [] }; },
            openNewSession: request => { requests.push(request); return null; },
        } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            // Mounted identities are authority, not request correlation ids.
            requestSurface: { ...surface, surfaceId: `mounted:${'target-artifact/'.repeat(40)}` },
            handleRequest: owner.handleRequest,
            installedMethods: owner.installedMethods,
        });
        try {
            await adapter.api.executeAction('plugins.list', {});
            await adapter.api.executeAction('plugins.list', {});
            await adapter.api.executeAction('plugins.list', {}, { requestId: 'bulk-action-request' });
            await adapter.api.openNewSession({ prompt: 'Review changes' }, { requestId: 'bulk-composer-request' });
            expect(requests).toHaveLength(4);
            for (const request of requests) expect(ExternalActionRequestIdV1Schema.safeParse(request.requestId).success).toBe(true);
            expect(requests[0]!.requestId).not.toBe(requests[1]!.requestId);
            expect(requests[2]!.requestId).toBe('bulk-action-request');
            expect(requests[3]!.requestId).toBe('bulk-composer-request');
        } finally { adapter.dispose(); }
    });

    it('omits an absent optional Action input from the strict mounted request', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                return { ok: true };
            },
            installedMethods: ['executeAction'],
        });

        await expect(adapter.api.executeAction('self-check')).resolves.toEqual({ ok: true });
        expect(requests).toHaveLength(1);
        expect(requests[0]?.payload).toEqual({ action: 'self-check' });
    });

    it('applies the same strict Resource and clipboard result contract as hosted clients', async () => {
        const canonicalSurface = createPluginSurfaceContextFixture({
            mount: canonicalRightPaneMount,
            target: { kind: 'session', sessionId: 'session-1' },
        });
        const createAdapter = (method: 'readResource' | 'readClipboard', result: PluginUiJsonValueV1) => (
            createCanonicalPluginReactNativeHostApiAdapter({
                surface: canonicalSurface,
                requestSurface: surface,
                handleRequest: async () => result,
                installedMethods: [method],
            })
        );

        await expect(createAdapter('readResource', {
            contentType: 'text/plain',
            digest: 'sha256:not-a-canonical-digest',
            bytesBase64: 'aGVsbG8=',
        }).api.readResource('plugin.preview.resource')).rejects.toMatchObject({
            code: 'invalid_payload',
        });
        await expect(createAdapter('readClipboard', 'legacy bare string').api.readClipboard())
            .rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('has no predecessor public adapter or render-context branch', () => {
        // This is an API/removal contract, not a type-only assertion: keeping
        // any one of these paths would let a mounted RN bundle bypass the
        // canonical RenderContext owner. The host-private Protocol request
        // envelope remains intentionally outside this census.
        const hostApiSource = readProductionSource('./hostApi.ts');
        const surfaceSource = readProductionSource('./PluginReactNativeSurface.tsx');
        const hostSource = readProductionSource('../surfaces/PluginSurfaceHost.tsx');

        expect(hostApiSource).not.toContain('PluginReactNativeHostApiV1');
        expect(hostApiSource).not.toContain('createPluginReactNativeHostApiAdapter');
        expect(hostApiSource).not.toContain('createPluginReactNativeSurfaceRenderContext');
        expect(hostApiSource).not.toContain('legacySurface');
        expect(surfaceSource).not.toContain('PluginReactNativeSurfaceRenderContext');
        expect(surfaceSource).not.toContain('isPluginReactNativeHostApi');
        expect(surfaceSource).not.toContain('legacyRenderContext');
        expect(hostSource).not.toContain('createPluginReactNativeHostApiAdapter');
        expect(hostSource).not.toContain('legacyHostApiAdapter');
    });

    it('preserves settled one-shot side effects when generation retirement races result delivery', async () => {
        const canonicalSurface = createPluginSurfaceContextFixture({
            mount: canonicalRightPaneMount,
            target: { kind: 'session', sessionId: 'session-1' },
        });
        const operations = [
            {
                expected: { token: 'known-success' },
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.executeAction('plugin.preview.open', null),
            },
            {
                expected: undefined,
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.openSurface('plugin.preview.details'),
            },
            {
                expected: undefined,
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.writeClipboard('known output'),
            },
            {
                expected: undefined,
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.openExternalLink('https://docs.example.test/plugin'),
            },
        ];

        for (const operation of operations) {
            let current = true;
            const adapter = createCanonicalPluginReactNativeHostApiAdapter({
                surface: canonicalSurface,
                requestSurface: surface,
                isCurrent: () => current,
                handleRequest: async () => {
                    current = false;
                    return { token: 'known-success' };
                },
                installedMethods: PLUGIN_UI_HOST_METHODS_V1,
            });

            await expect(operation.invoke(adapter)).resolves.toEqual(operation.expected);
            adapter.dispose();
        }
    });

    it('serializes openSurface with its canonical destination identity', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                return {};
            },
            installedMethods: ['openSurface'],
        });

        await adapter.api.openSurface(
            { pluginId: 'acme.preview', localId: 'details' },
            { itemId: 'item-7' },
            { subPath: 'review/item-7', instanceKey: 'review-7' },
        );

        // `view` was the retired local transport spelling. This must prove the
        // actual mounted request carries the one Protocol-owned destination
        // identity, including every supported launch selector.
        expect(requests).toHaveLength(1);
        expect(requests[0]?.method).toBe('openSurface');
        expect(requests[0]?.payload).toEqual({
            destination: { pluginId: 'acme.preview', localId: 'details' },
            input: { itemId: 'item-7' },
            subPath: 'review/item-7',
            instanceKey: 'review-7',
        });
    });

    it('forwards Composer media through the one bounded host request transport', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handle = {
            v: 1,
            id: 'stage-1',
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            owner: { pluginId: 'acme.preview', localId: 'issue' },
            mediaKind: 'image' as const,
            mimeType: 'image/png' as const,
            name: 'issue.png',
            sizeBytes: 3,
            sha256: 'a'.repeat(64),
        } satisfies ComposerContentHandleV1;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                if (request.method === 'pickComposerMedia') return handle;
                if (request.method === 'inspectComposerContent') {
                    return { offset: 0, bytesBase64: 'AQID', eof: true };
                }
                return null;
            },
            installedMethods: [
                'pickComposerMedia',
                'inspectComposerContent',
                'releaseComposerContent',
            ],
        });

        await expect(adapter.api.pickComposerMedia(
            { kind: 'session', sessionId: 'session-1' },
            { attachmentLocalId: 'issue', kinds: ['image'] },
        )).resolves.toEqual(handle);
        await expect(adapter.api.inspectComposerContent(handle, {
            offset: 0,
            maxBytes: 3,
        })).resolves.toEqual({
            offset: 0,
            bytes: new Uint8Array([1, 2, 3]),
            eof: true,
        });
        await expect(adapter.api.releaseComposerContent(handle)).resolves.toBeUndefined();

        expect(requests.map((request) => ({ method: request.method, payload: request.payload }))).toEqual([
            {
                method: 'pickComposerMedia',
                payload: {
                    ref: { kind: 'session', sessionId: 'session-1' },
                    request: { attachmentLocalId: 'issue', kinds: ['image'] },
                },
            },
            {
                method: 'inspectComposerContent',
                payload: {
                    handle,
                    request: { offset: 0, maxBytes: 3 },
                },
            },
            {
                method: 'releaseComposerContent',
                payload: { handle },
            },
        ]);
    });

    it('delivers an exact Composer snapshot through the mounted subscription transport', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                return null;
            },
            installedMethods: ['watchComposer'],
        });
        const observed = vi.fn();
        const subscription = await adapter.api.watchComposer(
            { kind: 'session', sessionId: 'session-1' },
            observed,
        );
        const subscriptionId = (requests[0]?.payload as { subscriptionId?: string })?.subscriptionId;

        expect(subscriptionId).toEqual(expect.any(String));
        expect(adapter.publishComposerSubscriptionEvent({
            subscriptionId: subscriptionId!,
            snapshot: {
                revision: 4,
                ref: { kind: 'session', sessionId: 'session-1' },
                text: 'changed',
                references: [],
                attachments: [],
                layout: 'wrap',
                capabilities: { text: true, references: true, attachments: true, submit: true },
                state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
            },
        })).toBe(true);
        expect(observed).toHaveBeenCalledWith(expect.objectContaining({ text: 'changed', revision: 4 }));
        subscription.dispose();
    });

    it('delivers Artifact presence withdrawal through the mounted subscription and releases it on dispose', async () => {
        const release = vi.fn();
        let publish: ((snapshot: PluginUiPresenceSnapshotV1) => void) | undefined;
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: {
            // Substitute only the Home socket watch.
            watchPresence: (request, options) => {
                if (!options?.presenceSubscription) throw new Error('Expected the mounted subscription');
                publish = options.presenceSubscription.publish;
                options.presenceSubscription.retain(release);
                return { subscriptionId: PluginUiWatchPresenceRequestV1Schema.parse(request.payload).subscriptionId };
            },
        } });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            requestSurface: surface,
            handleRequest: owner.handleRequest,
            installedMethods: owner.installedMethods,
        });
        try {
            const location = { kind: 'artifact' as const, artifactId: 'design-a' };
            const observed = vi.fn();
            const subscription = await adapter.api.watchPresence(location, observed);
            const withdrawal: PluginUiPresenceSnapshotV1 = { v: 1, artifactId: location.artifactId, state: 'withdrawn', observedAt: 1, viewers: [] };
            publish?.(withdrawal);
            expect(observed).toHaveBeenCalledWith(withdrawal);
            subscription.dispose();
            await vi.waitFor(() => expect(release).toHaveBeenCalledTimes(1));
            publish?.(null);
            expect(observed).toHaveBeenCalledTimes(1);
        } finally {
            adapter.dispose();
        }
    });

    it.each([
        {
            name: 'Composer watch',
            method: 'watchComposer' as const,
            establish: (
                adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>,
                signal: AbortSignal,
            ) => adapter.api.watchComposer(
                { kind: 'session', sessionId: 'session-1' },
                () => undefined,
                { signal },
            ),
        },
        {
            name: 'Composer input lock',
            method: 'acquireComposerInputLock' as const,
            establish: (
                adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>,
                signal: AbortSignal,
            ) => adapter.api.acquireComposerInputLock(
                { kind: 'session', sessionId: 'session-1' },
                { reason: 'Saving attachment', mode: 'submit' },
                { signal },
            ),
        },
    ])('cancels a parked $name establishment and retires its late acknowledgement', async ({ method, establish }) => {
        const controller = new AbortController();
        let subscriptionId: string | undefined;
        let requestSignal: AbortSignal | undefined;
        let resolveEstablishment: ((value: PluginUiJsonValueV1) => void) | undefined;
        const disposedSubscriptionIds: string[] = [];
        const hostLeaseEvents: string[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request, options) => {
                if (request.method === method) {
                    const candidate = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
                        ?.subscriptionId;
                    if (typeof candidate !== 'string') throw new Error('expected_composer_subscription_id');
                    subscriptionId = candidate;
                    requestSignal = options?.signal;
                    return await new Promise<PluginUiJsonValueV1>((resolve) => {
                        resolveEstablishment = (value) => {
                            hostLeaseEvents.push(`admitted:${candidate}`);
                            resolve(value);
                        };
                    });
                }
                if (request.method === 'disposeHostResource') {
                    const candidate = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
                        ?.subscriptionId;
                    if (typeof candidate !== 'string') throw new Error('expected_composer_subscription_id');
                    hostLeaseEvents.push(`disposed:${candidate}`);
                    disposedSubscriptionIds.push(candidate);
                }
                return null;
            },
            installedMethods: [method],
        });
        const establishment = establish(adapter, controller.signal);

        try {
            await vi.waitFor(() => {
                expect(subscriptionId).toEqual(expect.any(String));
                expect(requestSignal).toBe(controller.signal);
            });

            controller.abort();

            await expect(establishment).rejects.toMatchObject({
                code: 'unavailable',
                diagnostics: [{ code: 'aborted', severity: 'error' }],
            });
            expect(disposedSubscriptionIds).toEqual([]);
            resolveEstablishment?.(null);
            await vi.waitFor(() => {
                expect(disposedSubscriptionIds).toContain(subscriptionId);
            });
            expect(hostLeaseEvents).toEqual([
                `admitted:${subscriptionId}`,
                `disposed:${subscriptionId}`,
            ]);
        } finally {
            controller.abort();
            resolveEstablishment?.(null);
            await establishment.catch(() => undefined);
            adapter.dispose();
        }
    });

    it('retires an established Composer input lock when the mounted adapter disposes', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                return null;
            },
            installedMethods: ['acquireComposerInputLock'],
        });

        await adapter.api.acquireComposerInputLock(
            { kind: 'session', sessionId: 'session-1' },
            { reason: 'Saving attachment', mode: 'submit' },
        );
        const subscriptionId = (requests[0]?.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
            ?.subscriptionId;
        if (typeof subscriptionId !== 'string') throw new Error('expected_composer_lock_subscription_id');

        adapter.dispose();

        await vi.waitFor(() => {
            expect(requests).toContainEqual(expect.objectContaining({
                method: 'disposeHostResource',
                payload: { subscriptionId },
            }));
        });
    });

    it('binds bare openSurface destinations to the caller and preserves qualified foreign targets', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                return {};
            },
            installedMethods: ['openSurface'],
        });

        await adapter.api.openSurface('details');
        await adapter.api.openSurface({ pluginId: 'acme.provider', localId: 'repair-account' });

        expect(requests.map((request) => request.payload)).toEqual([
            { destination: { pluginId: surface.pluginId, localId: 'details' } },
            { destination: { pluginId: 'acme.provider', localId: 'repair-account' } },
        ]);
    });

    it('carries only semantic Connected Accounts identity through the native adapter', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const result = { kind: 'connected', account: {
            service: { pluginId: 'acme.provider', localId: 'account' }, accountId: 'work',
        } } as const;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({ mount: canonicalRightPaneMount }),
            requestSurface: surface,
            handleRequest: async (request) => {
                requests.push(request);
                return result;
            },
            installedMethods: ['openConnectedAccounts'],
        });

        await expect(adapter.api.openConnectedAccounts({
            service: { pluginId: 'acme.provider', localId: 'account' },
            accountId: 'work',
        })).resolves.toEqual(result);

        expect(requests).toContainEqual(expect.objectContaining({
            method: 'openConnectedAccounts',
            payload: {
                service: { pluginId: 'acme.provider', localId: 'account' },
                accountId: 'work',
            },
        }));
    });

    it('rejects settled reads when generation retirement races result delivery', async () => {
        const canonicalSurface = createPluginSurfaceContextFixture({
            mount: canonicalRightPaneMount,
            target: { kind: 'session', sessionId: 'session-1' },
        });
        const operations: readonly Readonly<{
            result: PluginUiJsonValueV1;
            invoke: (
                adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>,
            ) => Promise<unknown>;
        }>[] = [
            {
                result: {
                    contentType: 'text/plain',
                    digest: `sha256:${'a'.repeat(64)}`,
                    bytesBase64: 'aGVsbG8=',
                },
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.readResource('plugin.preview.resource'),
            },
            {
                result: {
                    status: 'ready',
                    contentClass: 'text',
                    mimeType: 'text/plain',
                    sizeBytes: 5,
                    revision: 'workspace-file:5:1',
                },
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.statOpenableContent({ kind: 'workspaceFile', handle: 'workspaceFile_retired' }),
            },
            {
                result: {
                    status: 'ready',
                    content: { kind: 'utf8', text: 'hello' },
                    revision: 'workspace-file:5:1',
                },
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.readOpenableContent({
                        ref: { kind: 'workspaceFile', handle: 'workspaceFile_retired' },
                        expectedRevision: 'workspace-file:5:1',
                        maxBytes: 1024,
                    }),
            },
            {
                result: { value: 'stale clipboard' },
                invoke: (adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>) =>
                    adapter.api.readClipboard(),
            },
        ];

        for (const operation of operations) {
            let adapter: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>;
            adapter = createCanonicalPluginReactNativeHostApiAdapter({
                surface: canonicalSurface,
                requestSurface: surface,
                handleRequest: async () => {
                    adapter.dispose();
                    return operation.result;
                },
                installedMethods: PLUGIN_UI_HOST_METHODS_V1,
            });

            await expect(operation.invoke(adapter)).rejects.toMatchObject({ code: 'stale_surface' });
        }
    });

    it('rejects a deferred active Composer result after the mounted surface retires', async () => {
        let settleActiveComposer: ((value: PluginUiJsonValueV1) => void) | undefined;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                if (request.method !== 'activeComposer') throw new Error('expected_active_composer_request');
                return await new Promise<PluginUiJsonValueV1>((resolve) => {
                    settleActiveComposer = resolve;
                });
            },
            installedMethods: ['activeComposer'],
        });

        const activeComposer = adapter.api.activeComposer();
        await vi.waitFor(() => {
            expect(settleActiveComposer).toEqual(expect.any(Function));
        });

        adapter.dispose();
        settleActiveComposer?.(null);

        await expect(activeComposer).rejects.toMatchObject({ code: 'stale_surface' });
    });

    it('retires a resource watch only after its in-flight subscribe settles', async () => {
        let settleSubscribe: (() => void) | undefined;
        let subscribeSettled = false;
        let hostSubscriptionActive = false;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                if (request.method === 'watchResource') {
                    await new Promise<void>((resolve) => {
                        settleSubscribe = resolve;
                    });
                    hostSubscriptionActive = true;
                    subscribeSettled = true;
                }
                if (request.method === 'disposeHostResource') {
                    hostSubscriptionActive = false;
                }
                return { accepted: true };
            },
            installedMethods: ['watchResource'],
        });

        void adapter.api.watchResource(
            { pluginId: 'acme.preview', localId: 'live-status' },
            () => undefined,
        ).catch(() => undefined);
        await vi.waitFor(() => {
            expect(settleSubscribe).toBeTypeOf('function');
        });
        adapter.dispose();
        settleSubscribe?.();

        await vi.waitFor(() => {
            expect(subscribeSettled).toBe(true);
        });
        await vi.waitFor(() => {
            expect(hostSubscriptionActive).toBe(false);
        });
    });

    it('cancels a parked resource watch establishment, retires its late acknowledgement, and keeps a successor live', async () => {
        const controller = new AbortController();
        const firstDigest = PluginUiArtifactDigestV1Schema.parse(`sha256:${'a'.repeat(64)}`);
        const successorDigest = PluginUiArtifactDigestV1Schema.parse(`sha256:${'b'.repeat(64)}`);
        const invalidatedDigest = PluginUiArtifactDigestV1Schema.parse(`sha256:${'c'.repeat(64)}`);
        const disposedSubscriptionIds: string[] = [];
        const firstLeaseEvents: string[] = [];
        const successorEvents: ResourceSubscriptionEvent[] = [];
        let firstSubscriptionId: string | undefined;
        let successorSubscriptionId: string | undefined;
        let firstSignal: AbortSignal | undefined;
        let resolveFirstWatch: ((value: PluginUiJsonValueV1) => void) | undefined;
        let watchCount = 0;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request, options) => {
                if (request.method === 'watchResource') {
                    const subscriptionId = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
                        ?.subscriptionId;
                    if (typeof subscriptionId !== 'string') throw new Error('expected_resource_subscription_id');
                    watchCount += 1;
                    if (watchCount === 1) {
                        firstSubscriptionId = subscriptionId;
                        firstSignal = options?.signal;
                        return await new Promise<PluginUiJsonValueV1>((resolve) => {
                            resolveFirstWatch = (value) => {
                                firstLeaseEvents.push(`admitted:${subscriptionId}`);
                                resolve(value);
                            };
                        });
                    }
                    successorSubscriptionId = subscriptionId;
                    return { subscriptionId, digest: successorDigest };
                }
                if (request.method === 'disposeHostResource') {
                    const subscriptionId = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
                        ?.subscriptionId;
                    if (typeof subscriptionId !== 'string') throw new Error('expected_resource_subscription_id');
                    if (subscriptionId === firstSubscriptionId) {
                        firstLeaseEvents.push(`disposed:${subscriptionId}`);
                    }
                    disposedSubscriptionIds.push(subscriptionId);
                }
                return null;
            },
            installedMethods: ['watchResource'],
        });

        const firstEstablishment = adapter.api.watchResource(
            'live-status',
            () => undefined,
            { signal: controller.signal },
        );

        try {
            await vi.waitFor(() => {
                expect(firstSubscriptionId).toBeTypeOf('string');
                expect(firstSignal).toBe(controller.signal);
            });

            controller.abort();

            await expect(firstEstablishment).rejects.toMatchObject({
                code: 'unavailable',
                diagnostics: [{ code: 'aborted', severity: 'error' }],
            });
            expect(disposedSubscriptionIds).not.toContain(firstSubscriptionId);
            expect(adapter.publishResourceSubscriptionEvent({
                version: 1,
                subscriptionId: firstSubscriptionId!,
                kind: 'invalidated',
                digest: invalidatedDigest,
            })).toBe(false);

            const successor = await adapter.api.watchResource(
                'live-status',
                (event) => { successorEvents.push(event); },
            );
            expect(successorSubscriptionId).toBeTypeOf('string');
            expect(adapter.publishResourceSubscriptionEvent({
                version: 1,
                subscriptionId: successorSubscriptionId!,
                kind: 'invalidated',
                digest: successorDigest,
            })).toBe(true);

            resolveFirstWatch?.({ subscriptionId: firstSubscriptionId!, digest: firstDigest });
            await vi.waitFor(() => {
                expect(disposedSubscriptionIds).toContain(firstSubscriptionId!);
                expect(disposedSubscriptionIds).not.toContain(successorSubscriptionId!);
            });
            expect(firstLeaseEvents).toEqual([
                `admitted:${firstSubscriptionId}`,
                `disposed:${firstSubscriptionId}`,
            ]);
            expect(adapter.publishResourceSubscriptionEvent({
                version: 1,
                subscriptionId: successorSubscriptionId!,
                kind: 'invalidated',
                digest: invalidatedDigest,
            })).toBe(true);
            expect(successorEvents).toEqual([
                expect.objectContaining({ digest: successorDigest }),
                expect.objectContaining({ digest: invalidatedDigest }),
            ]);

            successor.dispose();
        } finally {
            adapter.dispose();
            resolveFirstWatch?.({ subscriptionId: firstSubscriptionId ?? 'rn-resource-abort:resource:1', digest: firstDigest });
            await firstEstablishment.catch(() => undefined);
        }
    });

    it('preserves the mounted watch admission snapshot for the shared Resource owner', async () => {
        const digest = 'sha256:44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a';
        const initialContent = { contentType: 'application/json', digest, bytesBase64: 'e30=' };
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                if (request.method !== 'watchResource') return null;
                const subscriptionId = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
                    ?.subscriptionId;
                if (typeof subscriptionId !== 'string') throw new Error('expected_resource_subscription_id');
                return { subscriptionId, digest, initialContent };
            },
            installedMethods: ['watchResource'],
        });

        const subscription = await adapter.api.watchResource('live-status', () => undefined);

        expect(subscription).toMatchObject({
            admittedDigest: digest,
            initialSnapshot: { contentType: 'application/json', digest, bytes: Uint8Array.of(123, 125) },
        });
        subscription.dispose();
    });

    it('delivers an invalidation published before watch establishment returns', async () => {
        const admittedDigest = `sha256:${'a'.repeat(64)}`;
        const invalidatedDigest = PluginUiArtifactDigestV1Schema.parse(`sha256:${'b'.repeat(64)}`);
        const events: Array<Readonly<{ kind: string; digest?: string }>> = [];
        let deliveredDuringEstablishment: boolean | undefined;
        let adapter!: ReturnType<typeof createCanonicalPluginReactNativeHostApiAdapter>;
        adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                if (request.method !== 'watchResource') return null;
                const subscriptionId = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)
                    ?.subscriptionId;
                if (typeof subscriptionId !== 'string') throw new Error('expected_resource_subscription_id');
                deliveredDuringEstablishment = adapter.publishResourceSubscriptionEvent({
                    version: 1,
                    subscriptionId,
                    kind: 'invalidated',
                    digest: invalidatedDigest,
                });
                return { subscriptionId, digest: admittedDigest };
            },
            installedMethods: ['watchResource'],
        });

        const subscription = await adapter.api.watchResource(
            'live-status',
            (event) => { events.push(event); },
        );

        await vi.waitFor(() => {
            expect(deliveredDuringEstablishment).toBe(true);
            expect(events).toEqual([
                expect.objectContaining({ kind: 'invalidated', digest: invalidatedDigest }),
            ]);
        });
        subscription.dispose();
    });

    it('delivers watched Resource pages to the author as decoded bytes', async () => {
        const digest = PluginUiArtifactDigestV1Schema.parse(`sha256:${'c'.repeat(64)}`);
        const events: unknown[] = [];
        let subscriptionId: string | undefined;
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: createPluginSurfaceContextFixture({
                mount: canonicalRightPaneMount,
                target: { kind: 'session', sessionId: 'session-1' },
            }),
            requestSurface: surface,
            handleRequest: async (request) => {
                if (request.method !== 'watchResource') return null;
                const id = (request.payload as Readonly<{ subscriptionId?: unknown }> | undefined)?.subscriptionId;
                if (typeof id !== 'string') throw new Error('expected_resource_subscription_id');
                subscriptionId = id;
                return { subscriptionId: id };
            },
            installedMethods: ['watchResource'],
        });

        const subscription = await adapter.api.watchResource('live-status', (event) => { events.push(event); });
        expect(adapter.publishResourceSubscriptionEvent({
            version: 1, subscriptionId: subscriptionId!, kind: 'pages',
            pages: [{ contentType: 'text/plain', digest, bytesBase64: 'aGk=' }],
        })).toBe(true);

        expect(events).toEqual([{
            version: 1, subscriptionId, kind: 'pages',
            pages: [{ contentType: 'text/plain', digest, bytes: new Uint8Array([104, 105]) }],
        }]);
        subscription.dispose();
    });
});

/**
 * Advertised method set vs. what the mounted host can actually serve (UI-D02).
 *
 * Both ends are production: the real canonical RN adapter over the real
 * `createPluginSurfaceHostApi` — the exact shape of the app-shell mount at
 * `PluginSurfaceHost.tsx`. Nothing here hand-builds the neighbour's envelope.
 */
describe('canonical React Native Host API advertised methods (UI-D02)', () => {
    const canonicalSurface = createPluginSurfaceContextFixture({
        mount: canonicalRightPaneMount,
        target: { kind: 'session', sessionId: 'session-1' },
    });
    const targetedSurface: SurfaceContext = {
        ...canonicalSurface,
        targetedContributions: {
            target: {
                pluginId: 'acme.preview',
                occurrenceId: 'target-occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'preview-root-a' },
            },
            points: [],
        },
    };

    function createAdapterOverHost(handlers: PluginSurfaceHostApiHandlers) {
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers,
        });
        return createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
        });
    }

    it('exposes saving only on the writable mount', async () => {
        const viewer = createAdapterOverHost({});
        const save = vi.fn(async () => ({ status: 'saved', revision: 'new' } as const));
        const editor = createAdapterOverHost({ saveOpenableContent: save });
        try {
            expect(viewer.api.saveOpenableContent).toBeUndefined();
            const copy = {
                ref: { kind: 'workspaceFile', handle: 'opened' }, expectedRevision: 'old', base64: '',
                as: 'copy', copyNameSuffix: ', with changes',
            } as const;
            await expect(editor.api.saveOpenableContent?.(copy)).resolves.toEqual({ status: 'saved', revision: 'new' });
            expect(save).toHaveBeenCalledWith(expect.objectContaining({ payload: copy }), undefined);
        } finally {
            viewer.dispose();
            editor.dispose();
        }
    });

    it('tells the owner to stop an admitted Action control and settles once with the result the owner reports', async () => {
        const stop = new AbortController();
        const settled = vi.fn();
        let publish: ((event: PluginUiActionControlEventV1) => void) | undefined;
        let finish: ((value: PluginUiJsonValueV1) => void) | undefined;
        let executionSignal: AbortSignal | undefined;
        const adapter = createAdapterOverHost({ actionControl: async (request, options) => {
            const payload = PluginUiActionControlRequestV1Schema.parse(request.payload);
            if (payload.kind === 'bind') {
                publish = options?.actionControlSubscription?.publish;
                options?.actionControlSubscription?.retain(() => {});
                return null;
            }
            if (payload.kind === 'update') return null;
            executionSignal = options?.signal;
            return await new Promise<PluginUiJsonValueV1>(resolve => { finish = resolve; });
        } });
        try {
            const control = await adapter.api.actionControl({ action: 'projects.compute.exec', presentation: { title: 'Run' } },
                { prepare: () => ({ input: {} }), onSettled: settled }, { signal: stop.signal });
            publish?.({ kind: 'prepare', requestId: 'physical-run' });
            await vi.waitFor(() => expect(executionSignal).toBeDefined());
            stop.abort();
            expect(executionSignal?.aborted).toBe(true);
            // The work may already have happened, so Stop alone reports nothing: the owner's answer is the result.
            await Promise.resolve();
            expect(settled).not.toHaveBeenCalled();
            finish?.({ ok: true, result: { operationId: 'late' } });
            await vi.waitFor(() => expect(settled).toHaveBeenCalledExactlyOnceWith({ ok: true, result: { operationId: 'late' } }));
            await control.dispose();
        } finally { finish?.(null); adapter.dispose(); }
    });

    it('forwards every public cancellation signal through the mounted Host API request seam', async () => {
        const controller = new AbortController();
        const seen: Array<Readonly<{ method: string; signal: AbortSignal | undefined }>> = [];
        const adapter = createAdapterOverHost({
            readResource: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return {
                    contentType: 'text/plain',
                    digest: `sha256:${'a'.repeat(64)}`,
                    bytesBase64: 'aGVsbG8=',
                };
            },
            openSurface: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return null;
            },
            openNewSession: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return null;
            },
            notify: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return null;
            },
            readClipboard: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return { value: 'copied text' };
            },
            writeClipboard: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return null;
            },
            openExternalLink: async (request, options) => {
                seen.push({ method: request.method, signal: options?.signal });
                return null;
            },
        });

        await adapter.api.readResource('plugin.preview.resource', { signal: controller.signal });
        await adapter.api.openSurface('plugin.preview.details', undefined, { signal: controller.signal });
        await adapter.api.openNewSession({ prompt: 'Repair CI' }, { signal: controller.signal });
        await adapter.api.notify('Saved', { signal: controller.signal });
        await adapter.api.readClipboard({ signal: controller.signal });
        await adapter.api.writeClipboard('copied text', { signal: controller.signal });
        await adapter.api.openExternalLink('https://docs.example.test/plugin', { signal: controller.signal });

        expect(seen).toEqual([
            { method: 'readResource', signal: controller.signal },
            { method: 'openSurface', signal: controller.signal },
            { method: 'openNewSession', signal: controller.signal },
            { method: 'notify', signal: controller.signal },
            { method: 'readClipboard', signal: controller.signal },
            { method: 'writeClipboard', signal: controller.signal },
            { method: 'openExternalLink', signal: controller.signal },
        ]);
    });

    it.each([[true, true], [true, false], [false, true], [false, false]])('carries a complete or partial strict Event seed through the installed native handler and refuses malformed nested identity: %s/%s', async (knownAccount, knownMachine) => {
        const seed = { eventRef: { pluginId: 'com.acme.source', localId: 'review' }, ...(knownMachine ? { monitoringMachineId: 'monitor' } : {}), ...(knownAccount ? {
            connectedAccount: { service: { pluginId: 'com.acme.source', localId: 'account' }, accountId: 'work' },
        } : {}), setupInput: { repository: 'acme/widgets' } };
        const opened = vi.fn(async (request: PluginUiHostApiRequestEnvelopeV1) => {
            expect(request.payload).toEqual(seed);
            return null;
        });
        const adapter = createAdapterOverHost({ openAutomationEvent: opened });
        await expect(adapter.api.openAutomationEvent({ ...seed, eventRef: { ...seed.eventRef, href: '/wrong' } } as never))
            .rejects.toMatchObject({ code: 'invalid_payload' });
        expect(opened).not.toHaveBeenCalled();
        await expect(adapter.api.openAutomationEvent(seed)).resolves.toBeUndefined();
        expect(opened).toHaveBeenCalledTimes(1);
        adapter.dispose();
    });

    it('rejects malformed New Session input before the RN transport boundary', async () => {
        const openNewSession = vi.fn(async () => null);
        const adapter = createAdapterOverHost({ openNewSession });

        await expect(adapter.api.openNewSession({
            prompt: { text: 'retired shape', mode: 'append' },
        } as never)).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(openNewSession).not.toHaveBeenCalled();
    });

    it('rejects a parked Resource read promptly at caller cancellation and fences its late response', async () => {
        const controller = new AbortController();
        let resolveRead: ((value: PluginUiJsonValueV1) => void) | undefined;
        let seenSignal: AbortSignal | undefined;
        const adapter = createAdapterOverHost({
            readResource: async (_request, options) => {
                seenSignal = options?.signal;
                return await new Promise<PluginUiJsonValueV1>((resolve) => {
                    resolveRead = resolve;
                });
            },
        });
        const settlements: unknown[] = [];
        const read = adapter.api.readResource('plugin.preview.resource', { signal: controller.signal });
        void read.then(
            (value) => settlements.push({ kind: 'result', value }),
            (error: unknown) => settlements.push({ kind: 'error', error }),
        );

        try {
            await vi.waitFor(() => expect(seenSignal).toBe(controller.signal));
            controller.abort();

            await vi.waitFor(() => expect(settlements).toHaveLength(1), { timeout: 250 });
            expect(settlements[0]).toMatchObject({
                kind: 'error',
                error: {
                    code: 'unavailable',
                    diagnostics: [{ code: 'aborted', severity: 'error' }],
                },
            });

            resolveRead?.({
                contentType: 'text/plain',
                digest: `sha256:${'a'.repeat(64)}`,
                bytesBase64: 'aGVsbG8=',
            });
            await vi.waitFor(() => expect(settlements).toHaveLength(1));
            expect(settlements[0]).toMatchObject({ kind: 'error' });
        } finally {
            resolveRead?.(null);
            await read.catch(() => undefined);
        }
    });

    it('rejects a parked outward effect promptly at caller cancellation and ignores its late response', async () => {
        const controller = new AbortController();
        let resolveNavigation: ((value: PluginUiJsonValueV1) => void) | undefined;
        let seenSignal: AbortSignal | undefined;
        const adapter = createAdapterOverHost({
            openSurface: async (_request, options) => {
                seenSignal = options?.signal;
                return await new Promise<PluginUiJsonValueV1>((resolve) => {
                    resolveNavigation = resolve;
                });
            },
        });
        const settlements: unknown[] = [];
        const navigation = adapter.api.openSurface(
            'plugin.preview.details',
            undefined,
            { signal: controller.signal },
        );
        void navigation.then(
            () => settlements.push({ kind: 'result' }),
            (error: unknown) => settlements.push({ kind: 'error', error }),
        );

        try {
            await vi.waitFor(() => expect(seenSignal).toBe(controller.signal));
            controller.abort();

            await vi.waitFor(() => expect(settlements).toHaveLength(1), { timeout: 250 });
            expect(settlements[0]).toMatchObject({
                kind: 'error',
                error: {
                    code: 'unavailable',
                    diagnostics: [{ code: 'aborted', severity: 'error' }],
                },
            });

            resolveNavigation?.(null);
            await vi.waitFor(() => expect(settlements).toHaveLength(1));
            expect(settlements[0]).toMatchObject({ kind: 'error' });
        } finally {
            resolveNavigation?.(null);
            await navigation.catch(() => undefined);
        }
    });

    it('preserves an outward effect that completed before caller cancellation', async () => {
        const controller = new AbortController();
        const openSurface = vi.fn(async () => null);
        const adapter = createAdapterOverHost({ openSurface });

        await expect(adapter.api.openSurface(
            'plugin.preview.details',
            undefined,
            { signal: controller.signal },
        )).resolves.toBeUndefined();

        controller.abort();
        expect(openSurface).toHaveBeenCalledTimes(1);
    });

    // The withdrawal policy is GENERIC at the request carrier: every probe —
    // spanning effects, decisions, reads and Composer work — gets the same
    // prompt settlement, with no per-method allowlist.
    describe('caller-withdrawal policy across method families (UI-D02)', () => {
        const composerRef = { kind: 'session', sessionId: 'session-1' } as const;

        function probeAdapter(
            method: PluginUiHostMethodV1,
            handle: (signal: AbortSignal | undefined) => Promise<PluginUiJsonValueV1>,
        ) {
            const host = createPluginSurfaceHostApi({
                surfaceContext: surface,
                handlers: {
                    [method]: async (
                        _request: PluginUiHostApiRequestEnvelopeV1,
                        options?: PluginSurfaceHostApiRequestOptions,
                    ) => handle(options?.signal),
                },
            });
            return createCanonicalPluginReactNativeHostApiAdapter({
                surface: canonicalSurface,
                requestSurface: surface,
                handleRequest: host.handleRequest,
                installedMethods: host.installedMethods,
            });
        }

        const withdrawalProbes = [
            {
                method: 'openNewSession',
                invoke: (api: PluginUiHostApi, signal: AbortSignal) =>
                    api.openNewSession({ prompt: 'Repair CI' }, { signal }),
                winning: null,
            },
            {
                method: 'executeAction',
                invoke: (api: PluginUiHostApi, signal: AbortSignal) =>
                    api.executeAction('plugin.preview.op', null, { signal }),
                winning: { applied: true },
            },
            {
                method: 'applyComposer',
                invoke: (api: PluginUiHostApi, signal: AbortSignal) =>
                    api.applyComposer(
                        composerRef,
                        { expectedRevision: 3, operations: [{ kind: 'text.clear' }] },
                        { signal },
                    ),
                winning: { status: 'applied', revision: 4 },
            },
            {
                method: 'confirm',
                invoke: (api: PluginUiHostApi, signal: AbortSignal) =>
                    api.confirm('Delete the preview?', { signal }),
                winning: { confirmed: true },
            },
            {
                method: 'readResource',
                invoke: (api: PluginUiHostApi, signal: AbortSignal) =>
                    api.readResource('plugin.preview.resource', { signal }),
                winning: {
                    contentType: 'text/plain',
                    digest: `sha256:${'a'.repeat(64)}`,
                    bytesBase64: 'aGVsbG8=',
                },
            },
            {
                method: 'openSurface',
                invoke: (api: PluginUiHostApi, signal: AbortSignal) =>
                    api.openSurface('plugin.preview.details', undefined, { signal }),
                winning: null,
            },
        ] as const satisfies readonly {
            method: PluginUiHostMethodV1;
            invoke: (api: PluginUiHostApi, signal: AbortSignal) => Promise<unknown>;
            winning: PluginUiJsonValueV1;
        }[];

        it.each(withdrawalProbes)(
            'settles caller withdrawal promptly for $method and fences its late response',
            async ({ method, invoke }) => {
                const controller = new AbortController();
                let seenSignal: AbortSignal | undefined;
                let settleHandler: ((value: PluginUiJsonValueV1) => void) | undefined;
                const adapter = probeAdapter(method, async (signal) => {
                    seenSignal = signal;
                    return await new Promise<PluginUiJsonValueV1>((resolve) => {
                        settleHandler = () => resolve(null);
                    });
                });
                const settlements: unknown[] = [];
                const pending = invoke(adapter.api, controller.signal);
                void pending.then(
                    (value) => settlements.push({ kind: 'result', value }),
                    (error: unknown) => settlements.push({ kind: 'error', error }),
                );

                try {
                    await vi.waitFor(() => expect(seenSignal).toBeTypeOf('object'));
                    controller.abort();

                    await vi.waitFor(() => expect(settlements).toHaveLength(1), { timeout: 250 });
                    expect(settlements[0]).toMatchObject({
                        kind: 'error',
                        error: {
                            code: 'unavailable',
                            retryable: false,
                            details: { layer: 'transport', phase: 'settlement' },
                            diagnostics: [{ code: 'aborted', severity: 'error' }],
                        },
                    });

                    settleHandler?.(null);
                    await vi.waitFor(() => expect(settlements).toHaveLength(1));
                    expect(settlements[0]).toMatchObject({ kind: 'error' });
                } finally {
                    settleHandler?.(null);
                    await pending.catch(() => undefined);
                }
            },
        );

        it.each(withdrawalProbes)(
            'preserves a $method settlement that won before caller withdrawal',
            async ({ method, invoke, winning }) => {
                const controller = new AbortController();
                const handle = vi.fn(async () => winning);
                const adapter = probeAdapter(method, handle);
                const settlements: unknown[] = [];
                const pending = invoke(adapter.api, controller.signal);
                void pending.then(
                    (value) => settlements.push({ kind: 'result', value }),
                    (error: unknown) => settlements.push({ kind: 'error', error }),
                );
                await vi.waitFor(() => expect(settlements).toHaveLength(1));
                expect(settlements[0]).toMatchObject({ kind: 'result' });

                // A withdrawal that arrives after the owner settled cannot
                // un-settle an accepted outward effect or re-dispatch it.
                controller.abort();
                await new Promise((resolve) => setTimeout(resolve, 0));
                expect(settlements).toHaveLength(1);
                expect(settlements[0]).toMatchObject({ kind: 'result' });
                expect(handle).toHaveBeenCalledTimes(1);
            },
        );
    });

    it('routes target-scoped selection through the sole 1.0 contract', async () => {
        const selectActionInput = vi.fn(async () => ({ kind: 'cancelled' as const }));
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: { selectActionInput },
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: targetedSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
        });

        const version = adapter.api.version();
        expect(version).toMatchObject({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            methods: ['presentActionFailure', 'context', 'watchContext', 'selectActionInput'],
        });
        // The RN direct consumer observes the one Protocol-owned semantic version.
        expect(version.apiVersion).toBe(PLUGIN_UI_HOST_API_VERSION_V1);
        await expect(adapter.api.selectActionInput({
            operation: {
                point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
                contributor: {
                    pluginId: 'acme.provider',
                    contributionId: 'provider',
                    occurrenceId: 'provider-occurrence-a',
                    sourceCustody: { kind: 'development', registeredRootId: 'provider-root-a' },
                },
                role: 'setup',
                action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
            },
        })).resolves.toEqual({ kind: 'cancelled' });
        expect(selectActionInput).toHaveBeenCalledOnce();
    });

    it('projects the literal no-invoke Session draft without an Action result', async () => {
        const serverStartDraft = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: { kind: 'path', path: '/workspace' },
            agentTarget: {
                kind: 'agent' as const,
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
        } satisfies SessionServerStartSpawnDraftV1;
        const adapter = createAdapterOverHost({
            selectActionInput: async () => ({ kind: 'serverStartDraft', draft: serverStartDraft }),
        });

        const selected = await adapter.api.selectActionInput({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
            draft: { directory: '/workspace' },
        });

        expect(selected).toEqual({ kind: 'serverStartDraft', draft: serverStartDraft });
        expect('action' in selected).toBe(false);
    });

    it('identifies a malformed draft and correlates the refusal before RN dispatch', async () => {
        const selectActionInput = vi.fn(() => ({ kind: 'cancelled' as const }));
        const adapter = createAdapterOverHost({ selectActionInput });
        const hostAction = { action: 'session.spawn_new', projection: 'serverStartDraft' } as const;
        await expect(adapter.api.selectActionInput({ hostAction, draft: {} })).resolves.toEqual({ kind: 'cancelled' });
        selectActionInput.mockClear();

        // Unchecked JavaScript author input can reach the typed host API at runtime.
        // @ts-expect-error Array drafts are malformed.
        await expect(adapter.api.selectActionInput({ hostAction, draft: [] }))
            .rejects.toMatchObject({ code: 'invalid_payload', details: { field: 'draft', requestId: expect.any(String) } });
        expect(selectActionInput).not.toHaveBeenCalled();
    });

    it('terminally carries one active prepared-workspace selection into openNewSession', async () => {
        const operation = {
            point: { pointId: 'review-sources', protocol: { id: 'review-sources', version: 1 } },
            contributor: {
                pluginId: 'acme.scm',
                contributionId: 'github',
                occurrenceId: 'scm-occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'scm-root-a' },
            },
            role: 'prepareReviewWorkspace',
            action: { pluginId: 'acme.scm', localId: 'prepare-review-workspace' },
        } as const;
        let seenOptions: PluginSurfaceHostApiRequestOptions | undefined;
        const result = {
            kind: 'submitted' as const,
            action: operation.action,
            input: { repository: 'happier-dev/happier', pullRequestNumber: 42 },
            selection: {
                target: {
                    pluginId: targetedSurface.targetedContributions!.target.pluginId,
                    sourceCustody: targetedSurface.targetedContributions!.target.sourceCustody,
                },
                point: operation.point,
                contributor: {
                    pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId,
                    sourceCustody: operation.contributor.sourceCustody,
                },
            },
            connectedAccount: { kind: 'none' as const },
            presentation: { connectedAccountLabel: null, machineDisplayName: null },
        };
        const adapter = createAdapterOverHost({
            selectActionInput: async () => result,
            openNewSession: async (_request, options) => {
                seenOptions = options;
                return null;
            },
        });

        const selected = await adapter.api.selectActionInput({ operation });
        if (selected.kind !== 'submitted') throw new Error('expected submitted preparation');
        const selectedCarrier = { operation, result: selected } as const;
        await adapter.api.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace', prompt: 'Review PR 42' },
            { preparedReviewWorkspace: selectedCarrier },
        );

        expect(seenOptions).toMatchObject({
            targetedOperation: operation,
            selectedActionInput: result,
        });
        await expect(adapter.api.openNewSession(
            { checkoutIntent: 'preparedReviewWorkspace' },
            { preparedReviewWorkspace: selectedCarrier },
        )).rejects.toMatchObject({ code: 'invalid_payload' });
    });

    it('serializes an exact Session address separately from strict Action input', async () => {
        const requests: unknown[] = [];
        const adapter = createAdapterOverHost({ executeAction: request => { requests.push(request.payload); return null; } });
        const input = { sessionId: 'reviewed', message: 'Repair', idempotencyKey: 'reviewed-message' };
        const sessionAddress = { serverId: 'reviewed-home', sessionId: 'reviewed' };
        await adapter.api.executeAction('session.message.send', input, { sessionAddress });
        expect(requests).toEqual([{ action: 'session.message.send', input, sessionAddress }]);
    });

    it('never carries immediate-execute provenance from a host request', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'provider',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'provider-root-a' },
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        let seenTargetedOperation: unknown;
        let seenSelectedActionInput: unknown;
        const adapter = createAdapterOverHost({
            // This result is structurally valid but mismatched with its request.
            // The RN adapter must use the request arm, not just the result kind,
            // when deciding whether an immediate Action association is allowed.
            selectActionInput: async () => ({
                kind: 'submitted',
                action: operation.action,
                input: { repository: 'happier-dev/happier' },
                selection: {
                    target: {
                        pluginId: targetedSurface.targetedContributions!.target.pluginId,
                        sourceCustody: targetedSurface.targetedContributions!.target.sourceCustody,
                    },
                    point: operation.point,
                    contributor: {
                        pluginId: operation.contributor.pluginId,
                        contributionId: operation.contributor.contributionId,
                        sourceCustody: operation.contributor.sourceCustody,
                    },
                },
                connectedAccount: { kind: 'none' },
                presentation: { connectedAccountLabel: null, machineDisplayName: null },
            }),
            executeAction: async (_request, options) => {
                seenTargetedOperation = options?.targetedOperation;
                seenSelectedActionInput = options?.selectedActionInput;
                return null;
            },
        });

        const selected = await adapter.api.selectActionInput({
            hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
        });
        if (selected.kind !== 'submitted') throw new Error('expected structurally submitted result');
        await adapter.api.executeAction(selected.action, selected.input);

        expect(seenTargetedOperation).toBeUndefined();
        expect(seenSelectedActionInput).toBeUndefined();
    });

    it('projects target-scoped context through the sole 1.0 React Native surface', async () => {
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: targetedSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
        });
        await expect(adapter.api.context()).resolves.toMatchObject({
            targetedContributions: targetedSurface.targetedContributions,
        });
    });

    it('preserves exact selected custody for Action execution and non-consuming Resource watches', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'provider',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'provider-root-a' },
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const retainedOperation = {
            point: {
                pointId: operation.point.pointId,
                protocol: { ...operation.point.protocol },
            },
            contributor: { ...operation.contributor },
            role: operation.role,
            action: { ...operation.action },
        } as const;
        let seenTargetedOperation: unknown;
        let seenSelectedActionInput: unknown;
        const sourceWatches: unknown[] = [];
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: {
                selectActionInput: async () => ({
                    kind: 'submitted',
                    action: retainedOperation.action,
                    input: { repository: 'happier-dev/happier' },
                    selection: {
                        target: {
                            pluginId: targetedSurface.targetedContributions!.target.pluginId,
                            sourceCustody: targetedSurface.targetedContributions!.target.sourceCustody,
                        },
                        point: retainedOperation.point,
                        contributor: {
                            pluginId: retainedOperation.contributor.pluginId,
                            contributionId: retainedOperation.contributor.contributionId,
                            sourceCustody: retainedOperation.contributor.sourceCustody,
                        },
                    },
                    connectedAccount: { kind: 'none' },
                    presentation: { connectedAccountLabel: null, machineDisplayName: null },
                }),
                executeAction: async (_request, options) => {
                    seenTargetedOperation = options?.targetedOperation;
                    seenSelectedActionInput = options?.selectedActionInput;
                    return null;
                },
                watchResource: async (request, options) => {
                    sourceWatches.push(options);
                    return { subscriptionId: PluginUiResourceSubscriptionRequestV1Schema.parse(request.payload).subscriptionId,
                        digest: `sha256:${'a'.repeat(64)}`, initialActionResult: { findings: [] } };
                },
            },
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: targetedSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
        });

        const requestedOperation = structuredClone(operation);
        const selected = await adapter.api.selectActionInput({
            operation: requestedOperation,
        });
        if (selected.kind !== 'submitted') throw new Error('expected submitted selection');
        const resource = { pluginId: 'acme.provider', localId: 'changes' } as const;
        const selectedCarrier = { operation, result: structuredClone(selected) };
        const sourceWatch = await adapter.api.watchResource(resource, () => undefined, {
            input: selected.input, selectedActionInput: selectedCarrier,
        });
        expect(sourceWatches).toMatchObject([{ targetedOperation: retainedOperation,
            selectedActionInput: selected }]);
        expect(sourceWatch.initialActionResult).toEqual({ findings: [] });
        await expect(adapter.api.watchResource(resource, () => undefined, {
            selectedActionInput: { operation, result: { ...selected, input: { repository: 'tampered' } } },
        })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(sourceWatches).toHaveLength(1);
        sourceWatch.dispose();
        await adapter.api.executeAction(selected.action, selected.input);
        expect(seenTargetedOperation).toEqual(retainedOperation);
        expect(seenSelectedActionInput).toMatchObject({
            input: { repository: 'happier-dev/happier' },
        });

        // `Readonly` is a TypeScript affordance, not a runtime ownership
        // boundary. A plugin can mutate the returned JSON object, but that
        // must not mutate the host-private selection retained for immediate
        // execution.
        const guestSelected = structuredClone(selected);
        const preservedInput: PluginUiJsonValueV1 = { ...guestSelected.input };
        Object.defineProperty(guestSelected.input, 'repository', {
            value: 'mutated-after-selection',
        });
        Object.defineProperty(requestedOperation.contributor, 'occurrenceId', {
            value: 'mutated-after-selection',
        });
        await adapter.api.executeAction(selected.action, preservedInput);
        expect(seenTargetedOperation).toEqual(retainedOperation);
        expect(seenSelectedActionInput).toMatchObject({
            input: { repository: 'happier-dev/happier' },
        });

        await adapter.api.executeAction({ ...selected.action }, selected.input);
        expect(seenTargetedOperation).toBeUndefined();
    });

    it('refuses a superseded selected Action even when its replacement has equal settlement values', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'provider',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'provider-root-a' },
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const requestHandler = vi.fn(async (request: PluginUiHostApiRequestEnvelopeV1): Promise<PluginUiJsonValueV1> => {
            if (request.method === 'selectActionInput') {
                // Each answer deliberately has a new Action identity while all
                // semantic selection values remain equal.
                return {
                    kind: 'submitted',
                    action: { ...operation.action },
                    input: { repository: 'happier-dev/happier' },
                    selection: {
                        target: {
                            pluginId: targetedSurface.targetedContributions!.target.pluginId,
                            sourceCustody: targetedSurface.targetedContributions!.target.sourceCustody,
                        },
                        point: operation.point,
                        contributor: {
                            pluginId: operation.contributor.pluginId,
                            contributionId: operation.contributor.contributionId,
                            sourceCustody: operation.contributor.sourceCustody,
                        },
                    },
                    connectedAccount: { kind: 'none' },
                    presentation: { connectedAccountLabel: null, machineDisplayName: null },
                };
            }
            if (request.method === 'executeAction') return { applied: true };
            throw new Error('unexpected_request');
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: targetedSurface,
            requestSurface: surface,
            handleRequest: requestHandler,
            installedMethods: ['selectActionInput', 'executeAction'],
        });

        const first = await adapter.api.selectActionInput({ operation });
        const replacement = await adapter.api.selectActionInput({ operation });
        if (first.kind !== 'submitted' || replacement.kind !== 'submitted') {
            throw new Error('expected submitted selections');
        }
        expect(first.action).not.toBe(replacement.action);

        await expect(adapter.api.executeAction(first.action, first.input)).rejects.toMatchObject({
            code: 'invalid_payload',
        });
        expect(requestHandler).toHaveBeenCalledTimes(2);

        await expect(adapter.api.executeAction(replacement.action, replacement.input)).resolves.toEqual({ applied: true });
        expect(requestHandler).toHaveBeenCalledTimes(3);
    });

    it('retires exact selected settlements before terminal dispatch, without letting stale cancellation retire a replacement', async () => {
        const operation = {
            point: { pointId: 'connection', protocol: { id: 'provider', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'provider',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: { kind: 'development', registeredRootId: 'provider-root-a' },
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        let selectionOrdinal = 0;
        let executionOutcome: 'success' | 'failure' | 'cancelled' = 'success';
        let cancellationSeen: AbortSignal | undefined;
        const executeAction = vi.fn(async (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: Readonly<{ signal?: AbortSignal }>,
        ): Promise<PluginUiJsonValueV1> => {
            if (request.method === 'selectActionInput') {
                selectionOrdinal += 1;
                return {
                    kind: 'submitted',
                    action: operation.action,
                    input: { repository: `happier-${selectionOrdinal}` },
                    selection: {
                        target: {
                            pluginId: targetedSurface.targetedContributions!.target.pluginId,
                            sourceCustody: targetedSurface.targetedContributions!.target.sourceCustody,
                        },
                        point: operation.point,
                        contributor: {
                            pluginId: operation.contributor.pluginId,
                            contributionId: operation.contributor.contributionId,
                            sourceCustody: operation.contributor.sourceCustody,
                        },
                    },
                    connectedAccount: { kind: 'none' },
                    presentation: { connectedAccountLabel: null, machineDisplayName: null },
                };
            }
            if (request.method !== 'executeAction') throw new Error('unexpected_request');
            if (executionOutcome === 'failure') throw new Error('terminal_dispatch_failed');
            if (executionOutcome === 'cancelled') {
                return await new Promise((resolve) => {
                    options?.signal?.addEventListener('abort', () => {
                        cancellationSeen = options.signal;
                        resolve({ cancelled: true });
                    }, { once: true });
                });
            }
            return { applied: true };
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: targetedSurface,
            requestSurface: surface,
            handleRequest: executeAction,
            installedMethods: ['selectActionInput', 'executeAction'],
        });
        const outerAction = { pluginId: 'acme.preview', localId: 'connection/create' } as const;
        const outerInput = { providerSetupInput: { repository: 'safe' } } as const;
        const select = async (signal?: AbortSignal) => {
            const selected = await adapter.api.selectActionInput(
                { operation },
                signal === undefined ? undefined : { signal },
            );
            if (selected.kind !== 'submitted') throw new Error('expected submitted selection');
            return selected;
        };
        const carrier = (selected: Awaited<ReturnType<typeof select>>) => ({ operation, result: selected });
        const terminalOptions = (
            selected: Awaited<ReturnType<typeof select>>,
            signal?: AbortSignal,
        ) => ({
            ...(signal === undefined ? {} : { signal }),
            selectedActionInput: carrier(selected),
            // This closed mounted execution fact is intentionally absent from
            // PluginUiActionExecutionOptions: it is not a plugin author API.
            consumeSelectedActionInput: true as const,
        });

        const supersededLifetime = new AbortController();
        const superseded = await select(supersededLifetime.signal);
        const current = await select();
        supersededLifetime.abort('superseded_selection_retired');

        // An old selection signal cannot retire the newer exact settlement.
        await expect(adapter.api.executeAction(outerAction, outerInput, {
            selectedActionInput: carrier(current),
        })).resolves.toEqual({ applied: true });
        expect(executeAction).toHaveBeenCalledTimes(3);

        // Terminal success consumes before the external dispatcher sees the
        // request, so an exact raw replay has no second dispatch.
        await expect(adapter.api.executeAction(
            outerAction,
            outerInput,
            terminalOptions(current),
        )).resolves.toEqual({ applied: true });
        await expect(adapter.api.executeAction(outerAction, outerInput, {
            selectedActionInput: carrier(current),
        })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(executeAction).toHaveBeenCalledTimes(4);

        // The deletion precedes both an error and a caller cancellation; neither
        // outcome leaves a usable settlement behind.
        const failed = await select();
        executionOutcome = 'failure';
        const failure = await adapter.api.executeAction(
            outerAction,
            outerInput,
            terminalOptions(failed),
        ).catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(PluginError);
        expect(isPluginError(failure)).toBe(true);
        expect(failure).toMatchObject({
            name: 'PluginError',
            code: 'internal_error',
            retryable: false,
            diagnostics: [{ code: 'host_api_handler_failed', severity: 'error' }],
        });
        await expect(adapter.api.executeAction(outerAction, outerInput, {
            selectedActionInput: carrier(failed),
        })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(executeAction).toHaveBeenCalledTimes(6);

        const cancelled = await select();
        executionOutcome = 'cancelled';
        const terminalLifetime = new AbortController();
        const pending = adapter.api.executeAction(
            outerAction,
            outerInput,
            terminalOptions(cancelled, terminalLifetime.signal),
        );
        await vi.waitFor(() => expect(executeAction).toHaveBeenCalledTimes(8));
        terminalLifetime.abort('terminal_dispatch_abandoned');
        // Caller withdrawal settles promptly at the request carrier — even for a
        // terminal dispatch whose mounted dispatcher would cooperatively answer
        // `{ cancelled: true }`. The signal still reaches the dispatcher so it
        // can retire its work, and its late cooperative answer is inert; the
        // one-shot consumption below is unchanged by the withdrawal.
        await expect(pending).rejects.toMatchObject({
            code: 'unavailable',
            diagnostics: [{ code: 'aborted', severity: 'error' }],
        });
        expect(cancellationSeen).toBe(terminalLifetime.signal);
        await expect(adapter.api.executeAction(outerAction, outerInput, {
            selectedActionInput: carrier(cancelled),
        })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(executeAction).toHaveBeenCalledTimes(8);

        const selectionLifetime = new AbortController();
        const abandoned = await select(selectionLifetime.signal);
        selectionLifetime.abort('selection_lifetime_retired');
        await expect(adapter.api.executeAction(outerAction, outerInput, {
            selectedActionInput: carrier(abandoned),
        })).rejects.toMatchObject({ code: 'invalid_payload' });
        expect(executeAction).toHaveBeenCalledTimes(9);
    });

    it('advertises only what the mounted host installs', () => {
        // A handlerless mount serves local failure presentation plus the two
        // methods answered from its validated snapshot: `context` (the read)
        // and `watchContext` (the push producer, UI-D03). A constant full-vocabulary advertisement, or any hand-written
        // list, fails here.
        expect(createAdapterOverHost({}).api.version()).toEqual({
            apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
            wireVersion: 1,
            methods: ['presentActionFailure', 'context', 'watchContext'],
        });

        // Negative control against "advertise everything the adapter can call":
        // a mount installing one side-effecting handler grows the set by exactly
        // that method, in canonical order.
        expect(createAdapterOverHost({
            executeAction: async () => ({ accepted: true }),
        }).api.version().methods).toEqual(['presentActionFailure', 'context', 'watchContext', 'executeAction']);
    });

    it('derives the advertised set from the canonical vocabulary, not a local list', () => {
        // Closure, not membership: a mount installing every canonical method
        // advertises exactly Protocol's installed-surface projection of the tuple:
        // proposing an answer belongs to the framed question page alone.
        // Adding a member to the canonical owner therefore flows through without
        // editing this adapter, and a stale local copy diverges immediately.
        const handlers = Object.fromEntries(
            PLUGIN_UI_HOST_METHODS_V1
                .filter((method) => method !== 'context')
                .map((method) => [method, async () => ({ accepted: true })]),
        ) as PluginSurfaceHostApiHandlers;

        expect(createAdapterOverHost(handlers).api.version().methods)
            .toEqual([...PLUGIN_UI_INSTALLED_HOST_METHODS_V1]);
        // `watchResource` is part of the initial semantic tuple, so a mount
        // that installed the handler advertises it without a second projection.
        expect(createAdapterOverHost(handlers).api.version().methods)
            .toContain('watchResource');
        // Negative control: a mount that installed NO watch handler still does
        // not advertise it, so the claim stays factual rather than constant.
        expect(createAdapterOverHost({ executeAction: async () => ({ accepted: true }) })
            .api.version().methods).not.toContain('watchResource');
    });

    it('never answers a confirmation the author withdrew, even from a host that ignored the cancellation', async () => {
        // The mount is told to cancel, but this one answers anyway. The adapter
        // still owes the author a typed failure: resolving the boolean would be
        // a user decision delivered for a question that was withdrawn, and a
        // `false` would read as a decline nobody made.
        const controller = new AbortController();
        const adapter = createAdapterOverHost({
            confirm: async () => {
                controller.abort();
                return { confirmed: true };
            },
        });

        const failure = await adapter.api.confirm('Delete the preview?', { signal: controller.signal })
            .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(PluginError);
        expect(isPluginError(failure)).toBe(true);
        expect(failure).toMatchObject({
            name: 'PluginError',
            code: 'unavailable',
            retryable: false,
            details: { layer: 'transport', phase: 'settlement' },
            diagnostics: [{ code: 'aborted', severity: 'error' }],
        });
    });

    it('uses the shared exact confirmation decoder used by the hosted carrier', async () => {
        const adapter = createAdapterOverHost({
            confirm: async () => ({ confirmed: true, extra: 'not part of the Host API result' }),
        });

        await expect(adapter.api.confirm('Delete the preview?')).rejects.toMatchObject({
            name: 'PluginError',
            code: 'invalid_payload',
            diagnostics: [{ code: 'confirm_response_invalid', severity: 'error' }],
        });
    });

    it('refuses an uninstalled method with a typed diagnostic instead of dispatching it', async () => {
        const adapter = createAdapterOverHost({});

        await expect(adapter.api.executeAction('plugin.preview.open', null)).rejects.toMatchObject({
            name: 'PluginError',
            code: 'unsupported_method',
            retryable: false,
            diagnostics: [{ code: 'host_api_method_not_installed:executeAction', severity: 'error' }],
        });
        await expect(adapter.api.readClipboard()).rejects.toMatchObject({
            name: 'PluginError',
            code: 'unsupported_method',
            retryable: false,
            diagnostics: [{ code: 'host_api_method_not_installed:readClipboard', severity: 'error' }],
        });
        // The public SDK shape always exposes this mount-bound method. A host
        // outside the AppShell current-UI registry must therefore reject it
        // through the incumbent negotiated-method boundary, never turn it
        // into a silent no-op or synthesize a fallback context owner.
        expect(() => adapter.api.publishCurrentUiContext(null)).toThrow(expect.objectContaining({
            name: 'PluginError',
            code: 'unsupported_method',
            retryable: false,
            diagnostics: [{ code: 'host_api_method_not_installed:publishCurrentUiContext', severity: 'error' }],
        }));
        // UI-D03: a mount with no valid surface fact installs nothing, so
        // `watchContext` cannot pretend to be a live subscription that delivers
        // one snapshot and retires nothing.
        const withoutSurfaceFact = createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: async () => ({ accepted: true }),
            installedMethods: [],
        });
        await expect(withoutSurfaceFact.api.watchContext(() => undefined)).rejects.toMatchObject({
            code: 'unsupported_method',
        });
    });

    it('refuses a transiently narrowed method as retryable rather than unsupported', async () => {
        // The adapter deliberately outlives a daemon reconnect, so its method
        // set is the stable structural admission. Answering a merely
        // unreachable daemon-owned method with `unsupported_method` tells the
        // author the mount can never serve it and turns an outage into a
        // permanent capability verdict.
        let daemonReachable = false;
        let targetReadTimedOut = false;
        const unavailableMessage = 'NLDW6-3-11-20 · f759 is unavailable for this operation.';
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: {
                readResource: async () => ({ ok: true }),
                watchResource: async () => ({ ok: true }),
            },
            isMethodAvailable: (method) => method === 'context' || daemonReachable,
            resolveUnavailableError: error => targetReadTimedOut
                ? { code: 'timeout', diagnostics: [...error.diagnostics, 'targeted_contributions_timeout'], message: 'Target read timed out',
                    layer: 'target', phase: 'admission', retryable: true }
                : { ...error, message: unavailableMessage, layer: 'transport', phase: 'admission', retryable: true },
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
            getInstalledMethods: () => host.installedMethods,
            getAdmissionMethods: () => host.admissionMethods,
        });

        // Structural negotiation is stable for the mount: transient daemon
        // reachability changes the per-call result, never version().methods.
        expect(adapter.api.version().methods).toContain('watchResource');
        await expect(adapter.api.watchResource(
            { pluginId: 'acme.preview', localId: 'review-summary' },
            () => undefined,
        )).rejects.toMatchObject({
            name: 'PluginError',
            code: 'unavailable',
            retryable: true,
            details: { layer: 'transport', phase: 'admission' },
            message: unavailableMessage,
            diagnostics: [{ code: 'host_api_method_unavailable:watchResource', severity: 'error' }],
        });

        // The real host producer and SDK consumer preserve a classified read
        // failure, without turning a settled timeout into absent capability.
        targetReadTimedOut = true;
        await expect(adapter.api.watchResource(
            { pluginId: 'acme.preview', localId: 'review-summary' },
            () => undefined,
        )).rejects.toMatchObject({
            name: 'PluginError', code: 'timeout', retryable: true,
            details: { layer: 'target', phase: 'admission' },
            diagnostics: expect.arrayContaining([{ code: 'targeted_contributions_timeout', severity: 'error' }]),
        });
        targetReadTimedOut = false;

        // A method this mount never installs stays permanently unsupported.
        await expect(adapter.api.readClipboard()).rejects.toMatchObject({
            name: 'PluginError',
            code: 'unsupported_method',
            retryable: false,
            diagnostics: [{ code: 'host_api_method_not_installed:readClipboard', severity: 'error' }],
        });

        daemonReachable = true;
        expect(adapter.api.version().methods).toContain('watchResource');

        // Control for the collapse this replaces: an adapter with no structural
        // source cannot tell the two apart, so every absence is reported as the
        // permanent verdict — which is exactly what the mounted surface used to
        // hand the Resource store for a merely unreachable daemon.
        daemonReachable = false;
        const withoutAdmissionSource = createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
            getInstalledMethods: () => host.installedMethods,
        });
        await expect(withoutAdmissionSource.api.watchResource(
            { pluginId: 'acme.preview', localId: 'review-summary' },
            () => undefined,
        )).rejects.toMatchObject({
            code: 'unsupported_method',
            retryable: false,
        });
    });

    it('serves an installed method through the real host handler', async () => {
        const seen: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createAdapterOverHost({
            executeAction: async (request) => {
                seen.push(request);
                return { actionId: 'opened' };
            },
        });

        await expect(adapter.api.executeAction('plugin.preview.open', null))
            .resolves.toEqual({ actionId: 'opened' });
        expect(seen.map((request) => request.method)).toEqual(['executeAction']);
    });

    it('forwards mount-bound current-UI replacement and clear data through the real host handler', async () => {
        const seen: PluginUiHostApiRequestEnvelopeV1[] = [];
        const adapter = createAdapterOverHost({
            publishCurrentUiContext: async (request) => {
                seen.push(request);
                return null;
            },
        });
        const enrichment = {
            entity: {
                kind: 'review',
                label: 'Current review',
            },
            commands: [{
                title: 'Open detail',
                command: {
                    kind: 'openSurface' as const,
                    destination: 'detail',
                },
            }],
        };

        adapter.api.publishCurrentUiContext(enrichment);
        adapter.api.publishCurrentUiContext(null);

        await vi.waitFor(() => expect(seen).toHaveLength(2));
        expect(seen.map((request) => ({ method: request.method, payload: request.payload }))).toEqual([
            {
                method: 'publishCurrentUiContext',
                payload: { enrichment },
            },
            {
                method: 'publishCurrentUiContext',
                payload: { enrichment: null },
            },
        ]);
    });

    it('drops fire-and-forget publications from a retired mount instead of throwing into the author', async () => {
        // A daemon restart retires the mount while its React tree is still
        // committed; the author's layout effects then publish or clear their
        // current-UI context, and a TargetedSurface may report a diagnostic.
        // These calls acknowledge nothing and the host already retired the
        // slot synchronously, so a synchronous `stale_surface` throw only
        // crashed the app through the author's effect.
        const seen: PluginUiHostApiRequestEnvelopeV1[] = [];
        let current = true;
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: {
                publishCurrentUiContext: async (request) => {
                    seen.push(request);
                    return null;
                },
            },
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
            isCurrent: () => current,
        });
        const enrichment = { entity: { kind: 'review', label: 'Current review' } };

        current = false;
        expect(() => adapter.api.publishCurrentUiContext(enrichment)).not.toThrow();
        adapter.dispose();
        expect(() => adapter.api.publishCurrentUiContext(null)).not.toThrow();
        expect(() => adapter.api.diagnostic({
            code: 'plugin_renderable_image_decode_failed',
            severity: 'warning',
            message: 'late decode',
        })).not.toThrow();

        await Promise.resolve();
        expect(seen).toEqual([]);
        // An author mistake is still loud: the payload grammar is not a
        // currentness question.
        expect(() => adapter.api.publishCurrentUiContext({ entity: 42 } as never)).toThrow(
            expect.objectContaining({ code: 'invalid_payload' }),
        );
    });

    it('preserves an Action result whose domain payload happens to carry a host error code', async () => {
        const adapter = createAdapterOverHost({
            executeAction: async () => ({
                code: 'timeout',
                outcome: 'domain-success',
            }),
        });

        await expect(adapter.api.executeAction('plugin.preview.report', null)).resolves.toEqual({
            code: 'timeout',
            outcome: 'domain-success',
        });
    });

    it('forwards the selected opaque openable-content binding through the real mounted host', async () => {
        const seen: PluginUiHostApiRequestEnvelopeV1[] = [];
        const signals: Array<AbortSignal | undefined> = [];
        const ref = { kind: 'workspaceFile' as const, handle: 'workspaceFile_opaque' };
        const revision = 'workspace-file:5:1';
        const controller = new AbortController();
        const adapter = createAdapterOverHost({
            statOpenableContent: async (request, options) => {
                seen.push(request);
                signals.push(options?.signal);
                return {
                    status: 'ready',
                    contentClass: 'text',
                    mimeType: 'text/plain',
                    extension: '.md',
                    sizeBytes: 5,
                    revision,
                };
            },
            readOpenableContent: async (request, options) => {
                seen.push(request);
                signals.push(options?.signal);
                return {
                    status: 'ready',
                    content: { kind: 'utf8', text: 'hello' },
                    revision,
                };
            },
        });

        await expect(adapter.api.statOpenableContent(ref, { signal: controller.signal })).resolves.toEqual({
            status: 'ready',
            contentClass: 'text',
            mimeType: 'text/plain',
            extension: '.md',
            sizeBytes: 5,
            revision,
        });
        await expect(adapter.api.readOpenableContent({
            ref,
            expectedRevision: revision,
            maxBytes: 1024,
        }, { signal: controller.signal })).resolves.toEqual({
            status: 'ready',
            content: { kind: 'utf8', text: 'hello' },
            revision,
        });

        expect(seen.map((request) => ({ method: request.method, payload: request.payload }))).toEqual([
            { method: 'statOpenableContent', payload: { ref } },
            {
                method: 'readOpenableContent',
                payload: { ref, expectedRevision: revision, maxBytes: 1024 },
            },
        ]);
        expect(signals).toEqual([controller.signal, controller.signal]);
    });

    it('composes the public stat envelope through the mounted openable-content binding', async () => {
        const ref = { kind: 'workspaceFile' as const, handle: 'workspaceFile_composed' };
        const stat = vi.fn(async () => ({
            status: 'ready' as const,
            contentClass: 'text' as const,
            mimeType: 'text/plain',
            extension: '.txt',
            sizeBytes: 4,
            revision: 'workspace-file:4:1',
        }));
        const binding = {
            ref,
            stat,
            read: async () => ({ status: 'unsupported' as const }),
        } satisfies PluginSurfaceOpenableContentBinding;
        const adapter = createAdapterOverHost(createPluginSurfaceOpenableContentHandlers({ binding }));

        await expect(adapter.api.statOpenableContent(ref)).resolves.toEqual({
            status: 'ready',
            contentClass: 'text',
            mimeType: 'text/plain',
            extension: '.txt',
            sizeBytes: 4,
            revision: 'workspace-file:4:1',
        });
        expect(stat).toHaveBeenCalledTimes(1);
    });

    it('rejects an openable-content read settled after author cancellation', async () => {
        const ref = { kind: 'workspaceFile' as const, handle: 'workspaceFile_cancelled' };
        const controller = new AbortController();
        const adapter = createAdapterOverHost({
            readOpenableContent: async (_request, options) => {
                expect(options?.signal).toBe(controller.signal);
                controller.abort();
                return { status: 'unavailable' };
            },
        });

        await expect(adapter.api.readOpenableContent({
            ref,
            expectedRevision: 'workspace-file:5:1',
            maxBytes: 1024,
        }, { signal: controller.signal }))
            .rejects.toMatchObject({
                code: 'unavailable',
                diagnostics: [{ code: 'aborted', severity: 'error' }],
            });
    });

    it('refuses a runtime Action reference outside the Protocol raw request grammar before forwarding', async () => {
        const handleRequest = vi.fn(async () => ({ accepted: true }));
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest,
            installedMethods: ['executeAction'],
        });
        // Plugin code crosses a runtime boundary; this deliberately malformed
        // value proves the adapter does not silently strip unknown action fields.
        const malformedAction = {
            pluginId: 'acme.preview',
            localId: 'refresh',
            unexpected: true,
        } as unknown as PluginReference;

        await expect(adapter.api.executeAction(malformedAction, null)).rejects.toMatchObject({
            code: 'invalid_payload',
        });
        expect(handleRequest).not.toHaveBeenCalled();
    });
});

/**
 * UI-D03: context subscriptions on the canonical React Native transport.
 *
 * The producer is the real mount fact — the adapter's own `pushSurfaceContext`,
 * which `PluginSurfaceHost` calls when locale/theme/accessibility change. No
 * stub stands in for it.
 */
describe('canonical React Native context subscriptions (UI-D03)', () => {
    const canonicalSurface = createPluginSurfaceContextFixture({
        mount: canonicalRightPaneMount,
        target: { kind: 'session', sessionId: 'session-1' },
    });

    function createAdapter() {
        const host = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: {},
        });
        return createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: host.handleRequest,
            installedMethods: host.installedMethods,
        });
    }

    it('keeps produced theme finishes immutable through public context reads while publishing real theme changes', async () => {
        const base = resolveThemeProfile({ mode: 'dark', profile: null });
        const original = base.colors.edge.finishGradient;
        if (!original) throw new Error('Expected the real theme finish fixture');
        const gradient: SurfaceFinishGradient = {
            colors: [...original.colors], locations: [...original.locations],
            start: { ...original.start }, end: { ...original.end },
            ...(original.band ? { band: { ...original.band } } : {}),
        };
        const theme: Theme = { ...base, ...resolveThemeStyleScales({ finish: 'soft' }), colors: { ...base.colors,
            edge: { ...base.colors.edge, finishGradient: gradient, primaryFinishGradient: gradient, secondaryFinishGradient: gradient },
        } };
        const project = (value: Theme = theme) => createPluginSurfaceContext({
            mount: canonicalSurface.mount, target: canonicalSurface.target,
            accountEncryptionMode: canonicalSurface.accountEncryptionMode, translations: canonicalSurface.translations,
            environment: { ...canonicalSurface, columnVisible: false, theme: projectPluginUiTheme(value) },
        });
        const initial = project();
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({ surface: initial,
            requestSurface: surface, installedMethods: ['context', 'watchContext'],
            handleRequest: async () => null,
        });
        const publications: SurfaceContext[] = [];
        const watch = await adapter.api.watchContext(context => publications.push(context));
        try {
            const published = await adapter.api.context();
            expect(published).toBe(initial);
            const expected = JSON.stringify(published.theme);
            const finishes = published.theme.surfaceFinish;
            if (!finishes) throw new Error('Expected projected surface finishes');
            const writes: boolean[] = [];
            for (const finish of Object.values(finishes)) {
                if (!finish) throw new Error('Expected each soft surface finish');
                writes.push(Reflect.set(finish.colors, '0', 'changed plugin ink'));
                if (finish.locations) writes.push(Reflect.set(finish.locations, '0', 0.25));
                if (finish.start) writes.push(Reflect.set(finish.start, 'x', 0.25));
                if (finish.end) writes.push(Reflect.set(finish.end, 'y', 0.75));
                if (finish.band) writes.push(Reflect.set(finish.band, 'height', 1));
                writes.push(Reflect.set(finish, 'colors', ['changed', 'changed']));
            }
            writes.push(Reflect.set(finishes, 'card', null));
            expect(writes.every(written => !written)).toBe(true);
            expect(JSON.stringify(published.theme)).toBe(expected);
            expect(publications).toEqual([]);

            // Projection owns its coordinates, not the app theme's mutable input graph.
            expect(Reflect.set(gradient.start, 'x', 0.125)).toBe(true);
            expect(JSON.stringify(published.theme)).toBe(expected);
            adapter.pushSurfaceContext(project({ ...theme, colors: { ...theme.colors,
                edge: { ...theme.colors.edge, finishGradient: { ...gradient, start: { ...gradient.start, x: 0.5 } },
                    primaryFinishGradient: { ...gradient, start: { ...gradient.start, x: 0.5 } },
                    secondaryFinishGradient: { ...gradient, start: { ...gradient.start, x: 0.5 } } },
            } }));
            expect(adapter.getSurfaceContext()).toBe(initial);
            adapter.pushSurfaceContext(project({ ...theme, space: { ...theme.space, s4: theme.space.s4 + 1 } }));
            expect(publications).toHaveLength(1);
            expect(publications[0]?.theme.spacing.xsmall).toBe(theme.space.s4 + 1);
            expect(JSON.stringify(initial.theme)).toBe(expected);
        } finally { watch.dispose(); adapter.dispose(); }
    });

    it('carries the canonical mount approval projection through the live context publisher and strict SDK consumer', async () => {
        const adapter = createAdapter();
        const observed: SurfaceContext['pendingApproval'][] = [];
        const project = (pendingApproval: SurfaceContext['pendingApproval']) => createPluginSurfaceContext({
            mount: canonicalSurface.mount, target: canonicalSurface.target,
            accountEncryptionMode: canonicalSurface.accountEncryptionMode, translations: canonicalSurface.translations,
            environment: { ...canonicalSurface, columnVisible: false }, pendingApproval,
        });
        const approval = { artifactId: 'approval-a', href: '/inbox/approvals/approval-a?serverId=home-a' };
        try {
            await adapter.api.watchContext(context => observed.push(context.pendingApproval));
            adapter.pushSurfaceContext(project(approval));
            const snapshot = PluginUiHostApiSurfaceContextV1Schema.parse(await adapter.api.context());
            expect(snapshot.pendingApproval).toEqual(approval);
            expect(observed).toEqual([approval]);
            expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...snapshot,
                pendingApproval: { ...approval, approve: true } }).success).toBe(false);
            adapter.pushSurfaceContext(project(null));
            expect(observed).toEqual([approval, null]);
        } finally { adapter.dispose(); }
    });

    it('advertises watchContext exactly when the mount owns a surface fact', () => {
        expect(createAdapter().api.version().methods).toEqual(['presentActionFailure', 'context', 'watchContext']);
        // Negative control: an invalid surface snapshot installs nothing at all,
        // so the transport must not advertise a subscription it cannot serve.
        const invalid = createPluginSurfaceHostApi({
            surfaceContext: { ...surface, pluginId: '' },
            handlers: {},
        });
        expect(createCanonicalPluginReactNativeHostApiAdapter({
            surface: canonicalSurface,
            requestSurface: surface,
            handleRequest: invalid.handleRequest,
            installedMethods: invalid.installedMethods,
        }).api.version().methods).toEqual([]);
    });

    it('establishes asynchronously, delivers pushed updates in order, and reads the current context', async () => {
        const adapter = createAdapter();
        const contexts: Array<Pick<SurfaceContext, 'locale' | 'accountEncryptionMode'>> = [];
        const establishing = adapter.api.watchContext((context) => contexts.push({
            locale: context.locale,
            accountEncryptionMode: context.accountEncryptionMode,
        }));
        expect(typeof (establishing as { then?: unknown }).then).toBe('function');
        const subscription = await establishing;

        adapter.pushSurfaceContext({ ...canonicalSurface, locale: 'fr' });
        adapter.pushSurfaceContext({
            ...canonicalSurface,
            locale: 'de',
            accountEncryptionMode: 'plain',
        });

        expect(contexts).toEqual([
            { locale: 'fr', accountEncryptionMode: 'e2ee' },
            { locale: 'de', accountEncryptionMode: 'plain' },
        ]);
        // `context()` answers the CURRENT fact, not the snapshot the adapter was
        // constructed with.
        await expect(adapter.api.context()).resolves.toMatchObject({
            locale: 'de',
            accountEncryptionMode: 'plain',
        });

        subscription.dispose();
        subscription.dispose();
        adapter.pushSurfaceContext({ ...canonicalSurface, locale: 'es' });
        expect(contexts).toHaveLength(2);
    });

    it('does not republish a freshly frozen but semantically unchanged surface context', async () => {
        const adapter = createAdapter();
        const contexts: SurfaceContext[] = [];
        await adapter.api.watchContext((context) => contexts.push(context));

        adapter.pushSurfaceContext(Object.freeze({ ...canonicalSurface }));

        expect(contexts).toEqual([]);
        await expect(adapter.api.context()).resolves.toBe(canonicalSurface);
    });

    it('publishes fresh changed host snapshots once while retaining equal context and subfield identities', async () => {
        const translations = Object.freeze({ title: 'Original' });
        const theme = canonicalSurface.theme;
        const raw = createPluginSurfaceContextFixture({
            mount: canonicalRightPaneMount,
            target: { kind: 'session', sessionId: 'session-1', agentId: undefined },
            translations,
            theme,
        });
        const adapter = createCanonicalPluginReactNativeHostApiAdapter({
            surface: raw,
            requestSurface: surface,
            installedMethods: ['context', 'watchContext'],
            handleRequest: async () => null,
        });
        const initial = adapter.getSurfaceContext();
        expect(initial).toBe(raw);
        expect(initial.translations).toBe(translations);
        expect(Object.isFrozen(initial.translations)).toBe(true);
        expect(Object.isFrozen(initial.theme.colors)).toBe(true);
        expect(Object.hasOwn(initial.target, 'agentId')).toBe(true);
        await expect(adapter.api.context()).resolves.toBe(initial);
        const events: SurfaceContext[] = [];
        const watch = await adapter.api.watchContext(context => events.push(context));
        let rendererChanges = 0;
        const detach = adapter.subscribeSurfaceContext(() => { rendererChanges += 1; });
        adapter.pushSurfaceContext({ ...raw, translations: { title: 'Original' } });
        expect(adapter.getSurfaceContext()).toBe(initial);
        expect(events).toEqual([]);
        const next = { ...raw, translations: Object.freeze({ title: 'Changed' }) };
        expect(initial.translations.title).toBe('Original');
        adapter.pushSurfaceContext(next);
        const changed = adapter.getSurfaceContext();
        expect(changed.translations.title).toBe('Changed');
        expect(changed.target).toBe(initial.target);
        expect(events).toEqual([changed]);
        expect(rendererChanges).toBe(1);
        const initialCanvas = initial.theme.colors.canvas;
        const nextTheme = { ...theme, colors: { ...theme.colors,
            canvas: initialCanvas === '#010203' ? '#030201' : '#010203' } };
        adapter.pushSurfaceContext({ ...next, theme: nextTheme });
        const nestedChange = adapter.getSurfaceContext();
        expect(nestedChange.theme.colors.canvas).toBe(nextTheme.colors.canvas);
        expect(initial.theme.colors.canvas).toBe(initialCanvas);
        expect(nestedChange.translations).toBe(changed.translations);
        expect(events).toEqual([changed, nestedChange]);
        expect(rendererChanges).toBe(2);
        adapter.pushSurfaceContext({ ...nestedChange, target: { kind: 'session', sessionId: 'session-1' } });
        expect(Object.hasOwn(adapter.getSurfaceContext().target, 'agentId')).toBe(false);
        expect(rendererChanges).toBe(3);
        detach();
        watch.dispose();
        adapter.dispose();
        adapter.pushSurfaceContext({ ...raw, locale: 'de' });
        expect(rendererChanges).toBe(3);
        await expect(adapter.api.context()).rejects.toMatchObject({ code: 'stale_surface' });
    });

    it('stops delivery when the surface generation is retired', async () => {
        const adapter = createAdapter();
        const locales: string[] = [];
        await adapter.api.watchContext((context) => locales.push(context.locale));
        adapter.pushSurfaceContext({ ...canonicalSurface, locale: 'fr' });
        adapter.dispose();
        adapter.pushSurfaceContext({ ...canonicalSurface, locale: 'de' });

        expect(locales).toEqual(['fr']);
        await expect(adapter.api.watchContext(() => undefined)).rejects.toMatchObject({
            code: 'stale_surface',
        });
    });

    it('isolates a listener that throws and keeps the other subscribers serialized', async () => {
        const adapter = createAdapter();
        const delivered: string[] = [];
        await adapter.api.watchContext(() => { throw new Error('author listener failed'); });
        await adapter.api.watchContext((context) => delivered.push(context.locale));

        expect(() => adapter.pushSurfaceContext({ ...canonicalSurface, locale: 'fr' })).not.toThrow();
        expect(delivered).toEqual(['fr']);
    });

    it('retires a subscription abandoned during establishment', async () => {
        const adapter = createAdapter();
        const controller = new AbortController();
        controller.abort();
        const locales: string[] = [];

        await expect(adapter.api.watchContext(
            (context) => locales.push(context.locale),
            { signal: controller.signal },
        )).rejects.toMatchObject({ code: 'unavailable' });
        adapter.pushSurfaceContext({ ...canonicalSurface, locale: 'fr' });
        expect(locales).toEqual([]);
    });
});
