import type {
    ComposerSnapshotV1,
    PluginHostedWebAccountDataBridgeChangeV1,
    PluginHostedWebAccountDataBridgeOperationV1,
    PluginHostedWebAccountDataBridgeResponseV1,
    PluginHostedWebBridgeEnvelopeV1,
    PluginUiHostApiRequestEnvelopeV1,
    PluginUiJsonValueV1,
    PluginUiSurfaceContextV1,
} from '@happier-dev/protocol/plugins/ui';
import {
    PLUGIN_UI_HOST_API_BASE_VERSION_V1,
    PLUGIN_UI_HOST_METHODS_V1,
    PluginUiHostApiWireEnvelopeV1Schema,
    PluginUiSelectActionInputResultV1Schema,
    PluginUiWatchPresenceRequestV1Schema,
} from '@happier-dev/protocol/plugins/ui';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit/fixtures/actionExecutorBoundary';
import { createPluginWidgetAreaHostPortV1, PluginUiJsonValueV1Schema } from '@happier-dev/protocol/plugins/ui';
import { createWidgetAreaActionPortV1, createWidgetSurfaceArtifactPortV1 } from '@happier-dev/protocol/widgets';

import { createPluginHostedWebHostApiBridgeHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import { createPluginSurfaceHostApi } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';
import { installedPluginUiSdk1 } from '@/dev/testkit/fixtures/pluginUiInstalledSdk1';
import { createHostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactDocumentV1Schema, type ArtifactActionInputV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactBlobStoredContentV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { projectNativeJsonValueForTransport } from '@happier-dev/protocol/json/strictJsonValue';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { encodeBase64 } from '@/encryption/base64';
import { Encryption } from '@/sync/encryption/encryption';
import type { Artifact, DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { createHostedWebArtifactBinary } from '@/sync/api/plugins/data/hostedWebArtifactBinary';
import { retainOpenedArtifactBinaryRead, type ArtifactBinaryReadContinuation } from '@/sync/engine/artifacts/syncArtifacts';
import { makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createHostedWebAccountDataBridge } from '@/sync/api/plugins/data/hostedWebAccountDataBridge';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { createUiArtifactAction } from '@/sync/ops/actions/artifactActionDeps';
import { validatePluginHostedWebBridgeMessage } from './bridge';

// Load the genuine composed host graph during collection. Its cold transform
// is setup, not part of the per-test targeted-execution behavior budget.
const { createAppPageActionHostApi: createPluginSurfaceActionHostApi } = await import('@/dev/testkit/harness/appPluginPage');

const surface: PluginUiSurfaceContextV1 = {
    pluginId: 'acme.preview',
    contributionId: 'preview-web',
    surfaceId: 'sessionSurface:acme.preview:preview-pane',
    sessionId: 'session-1',
    placement: 'sessionPane',
    platform: 'web',
    channel: 'internal',
    resourceScope: [],
    diagnostics: [],
};

const canonicalIdentity = {
    instanceId: 'instance-1',
    mountNonce: 'nonce-1',
} as const;

const targetSourceCustody = {
    kind: 'managed',
    immutableGenerationId: 'target-generation-a',
    installSource: 'archive',
} as const;
const providerSourceCustody = {
    kind: 'managed',
    immutableGenerationId: 'provider-generation-a',
    installSource: 'archive',
} as const;
const scmSourceCustody = {
    kind: 'managed',
    immutableGenerationId: 'scm-generation-a',
    installSource: 'archive',
} as const;

const canonicalSurface = {
    mount: {
        kind: 'destination',
        destination: { pluginId: 'acme.preview', localId: 'preview-web' },
        container: 'rightPane',
    },
    target: { kind: 'session', sessionId: 'session-1' },
    platform: 'web',
    locale: 'en',
    direction: 'ltr',
    colorScheme: 'light',
    contrast: 'normal',
    textScale: 1,
    reducedMotion: false,
    screenReaderEnabled: false,
    safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
    translations: {},
    targetedContributions: {
        target: {
            pluginId: 'acme.preview',
            occurrenceId: 'target-occurrence-a',
            sourceCustody: targetSourceCustody,
        },
        points: [],
    },
} as const;

function createEnvelope(
    kind: PluginHostedWebBridgeEnvelopeV1['kind'],
    payload: PluginHostedWebBridgeEnvelopeV1['payload'],
): PluginHostedWebBridgeEnvelopeV1 {
    return {
        version: 1,
        identity: canonicalIdentity,
        sequence: 7,
        kind,
        payload,
    };
}

describe('hosted web plugin host API adapter', () => {
    it.each(['e2ee', 'plain'] as const)('opens, edits and reloads a retained Design package through a mounted %s guest', async mode => {
        const { createArtifactWithHeaderViaApi, fetchArtifactWithBodyFromApi, updateArtifactWithHeaderViaApi }
            = await import('@/sync/engine/artifacts/syncArtifacts');
        // The wire carries opaque package bytes. Use a V1 fixture so the host
        // test remains runnable when the optional Design plugin is absent.
        const packageMime = 'application/vnd.happier.design-package.v1';
        const image = Uint8Array.of(137, 80, 78, 71, 0, 255);
        const font = Uint8Array.of(119, 79, 70, 50, 0, 255);
        const fontAssetId = 'asset-3c7f87e008eb4d3765ca152edc484e730a459c0429891ebdd1c719189fc14885';
        const imageAssetId = 'asset-b6be9cf05da9ecffb0b4540cacd7d8831dbc10e4b607f9cdf38296e891f5f5a8';
        const manifest = new TextEncoder().encode(JSON.stringify({
            v: 1, snapshot: '{"title":"initial"}', assets: [
                { assetId: imageAssetId, path: `assets/${imageAssetId}`, mime: 'image/png', sizeBytes: image.length,
                    sha256: 'ffdb519b788f33bddc8647611c3a24cc5e1a9ef5780c1f6f828a637c309ad8f1' },
                { assetId: fontAssetId, path: `assets/${fontAssetId}`, mime: 'font/woff2', sizeBytes: font.length,
                    sha256: '75da2ddcdab880fd8ab5f263df74921b113428b070acda81ec06b50d01ba3dbc' },
            ], fontFaces: [{ assetId: fontAssetId, family: 'Fixture' }],
        }) + '\n');
        const initialPackage = Uint8Array.from([...manifest, ...image, ...font]);
        const ownerAccountId = 'independent-account';
        const homeId = 'srv_independent_home';
        const seed = new Uint8Array(32).fill(93);
        const encryption = mode === 'e2ee' ? await Encryption.create(seed) : null;
        // E2EE creation seals the content key to the owner's signed Account recipient.
        const recipient = mode === 'e2ee'
            ? await makeSignedAccountResourceRecipient({ homeId, accountId: ownerAccountId, recoverySecret: seed }) : null;
        const principalToken = `header.${encodeBase64(new TextEncoder().encode(JSON.stringify({ sub: ownerAccountId })), 'base64url')}.signature`;
        const credentials = { token: principalToken, ...(mode === 'e2ee' ? { secret: encodeBase64(seed) } : {}) };
        // Binary reads borrow the signed-in Account transport, so the Account is a real saved Home.
        const network = await installSessionOpsNetworkBoundary();
        onTestFinished(() => network.dispose());
        const home = await network.addHome('https://design-package.test', ownerAccountId, { encryptionMode: mode, credentials });
        const serverId = home.id;
        const accountDataKeys = new Map();
        const artifactDataKeys = new Map();
        let current: DecryptedArtifact | undefined;
        let row: Artifact | undefined;
        let access: 'owner' | 'view' | 'revoked' = 'owner';
        const blobs = new Map<string, ArtifactBlobStoredContentV1>();
        const request = vi.fn(async (path: string, init?: RequestInit) => {
            if ((path === ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 || path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) && recipient) return Response.json({ mode, version: 1, updatedAt: 1,
                signingKeyFingerprint: null, contentKeyFingerprint: null, ...recipient.projection });
            if (path === '/v1/account/encryption') return Response.json({ mode, updatedAt: 0 });
            if (access === 'revoked') return Response.json({ error: 'not_found' }, { status: 404 });
            if (path === ARTIFACT_UPLOAD_PATH_V1) {
                if (access === 'view') return Response.json({ error: 'forbidden' }, { status: 403 });
                const body = init?.body;
                const frame = body && typeof body === 'object' && 'uri' in body && typeof body.uri === 'string'
                    ? await new (await import('expo-file-system')).File(body.uri).bytes()
                    : new Uint8Array(await new Response(body).arrayBuffer());
                const separator = frame.indexOf(10);
                const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, separator));
                if (metadata.kind !== 'create' && metadata.kind !== 'update') throw new Error('Unexpected fixture upload');
                const content = encodeBase64(frame.subarray(separator + 1), 'base64');
                const blob = metadata.t === 'plain' ? { t: 'plain' as const, v: content } : { t: 'encrypted' as const, c: content };
                if (metadata.kind === 'create') {
                    row = { id: metadata.artifactId, header: metadata.header, body: metadata.body,
                        encryptionMode: mode, dataEncryptionKey: metadata.dataEncryptionKey,
                        ownerAccountId, access, publicAudience: 'none', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1 };
                } else {
                    if (!row || typeof row.bodyVersion !== 'number'
                        || metadata.expectedHeaderVersion !== row.headerVersion || metadata.expectedBodyVersion !== row.bodyVersion)
                        return Response.json({ success: false, error: 'version-mismatch' }, { status: 409 });
                    row = { ...row, header: metadata.header ?? row.header, body: metadata.body,
                        headerVersion: row.headerVersion + 1, bodyVersion: row.bodyVersion + 1, seq: row.seq + 1 };
                }
                blobs.set(metadata.blobId, blob);
                return Response.json(metadata.kind === 'create' ? row : { success: true, headerVersion: row.headerVersion, bodyVersion: row.bodyVersion });
            }
            if (!row) throw new Error('Artifact fixture has no row yet');
            const census = { artifactId: row.id, ownerAccountId, access, encryptionMode: mode, dataEncryptionKey: row.dataEncryptionKey,
                callerDataEncryptionKey: row.dataEncryptionKey, recipients: [] };
            if (path === '/v1/artifacts/read') return Response.json({ items: [{ artifactId: row.id, ok: true, artifact: { ...row, access },
                recipientCensus: mode === 'e2ee' ? census : null }] });
            if (path.endsWith('/recipients')) return Response.json(census);
            if (path.includes('/blobs/')) {
                const blobId = path.slice(path.lastIndexOf('/') + 1);
                return Response.json({ blobId, content: blobs.get(blobId) });
            }
            if (path === `/v1/artifacts/${row.id}`) return Response.json({ ...row, access });
            throw new Error(`Unexpected Home boundary request: ${path}`);
        });
        network.setHttpResponder(async (input, init) => {
            const path = new URL(String(input)).pathname;
            return path.startsWith('/v1/artifacts') || path.startsWith('/v1/account/encryption') ? await request(path, init) : null;
        });
        const header = { kind: 'design_work.v1', title: 'Draft' };
        const logout = new AbortController();
        const base = { credentials, request, encryption, serverId, accountId: ownerAccountId, homeId,
            isCurrent: () => !logout.signal.aborted };
        const artifactId = await createArtifactWithHeaderViaApi({ ...base, header, artifactDataKeys,
            body: { bytes: initialPackage, mime: packageMime }, savedBy: null, addArtifact: () => {} });
        const initialStorage = [...blobs.values()][0];
        if (mode === 'e2ee') expect(initialStorage).toMatchObject({ t: 'encrypted' });
        const reader = { ...base, artifactDataKeys: accountDataKeys };
        const accountLifetime = {
            scope: { serverId, accountId: ownerAccountId },
            isCurrent: () => !logout.signal.aborted,
            onRetire(listener: () => void) {
                logout.signal.addEventListener('abort', listener, { once: true });
                return { dispose() { logout.signal.removeEventListener('abort', listener); } };
            },
        };
        const port = createHostedWebArtifactBinary({
            accountLifetime, pluginId: surface.pluginId,
        });
        const caller = { surface: 'plugin' as const, serverId, runtimeAccountId: ownerAccountId,
            actionCaller: { kind: 'plugin' as const, pluginId: surface.pluginId, occurrenceId: 'independent-install', contributionLocalId: 'preview-web' } };
        const readArtifact = async (id: string, options?: { signal?: AbortSignal }) => {
            current = (await fetchArtifactWithBodyFromApi({ ...reader, artifactId: id, signal: options?.signal })) ?? undefined;
            return current ?? null;
        };
        // The in-memory ports here model Account currentness and the HTTP
        // persistence boundary. All Artifact, bridge and wire code runs normally.
        const account = {
            ...reader, accountId: ownerAccountId, endpointUrl: 'https://home.invalid',
            assertCurrent: () => logout.signal.throwIfAborted(),
            readArtifact,
            retainArtifactBinaryRead: (artifact: DecryptedArtifact) => {
                logout.signal.throwIfAborted();
                return retainOpenedArtifactBinaryRead(artifact, accountDataKeys);
            },
            readCapturedArtifactBinary: (read: ArtifactBinaryReadContinuation, signal?: AbortSignal) => read({ ...reader, signal }),
            updateArtifactDocument: async ({ artifactId: id, header: nextHeader, body, expectedRevision, signal }:
                Parameters<LazyActionAccountContext['updateArtifactDocument']>[0]) => {
                await updateArtifactWithHeaderViaApi({ ...reader, artifactId: id, header: nextHeader, body, expectedRevision,
                    signal, savedBy: null, getArtifact: () => current, updateArtifact: artifact => { current = artifact; } });
                if (!current?.bodyVersion) throw new Error('Missing update receipt');
                return { ok: true, revision: { headerVersion: current.headerVersion, bodyVersion: current.bodyVersion } };
            },
        } as unknown as LazyActionAccountContext;
        const artifactAction = createUiArtifactAction(account, { hostedArtifactBinary: port });
        function mountedGuest() {
            let sequence = 0;
            let unexpectedEffectFailure: unknown;
            const handler = createPluginHostedWebHostApiBridgeHandler({
                surface, requestIdPrefix: `package-${mode}`, identity: canonicalIdentity,
                canonicalHostApi: { identity: canonicalIdentity, surface: canonicalSurface, methods: ['context', 'executeAction'] },
                // This surface invokes Artifact Actions exclusively.
                createAccountDataBridge: ({ publish }) => createHostedWebAccountDataBridge({
                    artifactBinary: port.mount(), dataClient: {} as Parameters<typeof createHostedWebAccountDataBridge>[0]['dataClient'], publish,
                }),
                async handleRequest(message) {
                    if (message.method !== 'executeAction') throw new Error('Expected Artifact Action');
                    const payload = message.payload as { action: string; input: PluginUiJsonValueV1 };
                    const base = { context: caller, input: payload.input };
                    let result: unknown;
                    try {
                        result = payload.action === 'artifact.get' ? await artifactAction({ ...base, actionId: 'artifact.get' })
                            : await artifactAction({ ...base, actionId: 'artifact.update' });
                    } catch (error) {
                        unexpectedEffectFailure = error;
                        throw error;
                    }
                    if (result && typeof result === 'object' && 'ok' in result && result.ok === false) {
                        throw new PluginError({ code: String(Reflect.get(result, 'errorCode')) });
                    }
                    return projectNativeJsonValueForTransport(result);
                },
            });
            async function send(envelope: PluginHostedWebBridgeEnvelopeV1, origin = 'https://frame.invalid') {
                // Serialize at the actual JSON/native boundary and apply the production origin/nonce check.
                const checked = validatePluginHostedWebBridgeMessage({ message: JSON.parse(JSON.stringify(envelope)),
                    origin, expectedOrigin: 'https://frame.invalid', identity: canonicalIdentity,
                    allowedMessageKinds: new Set(['ready', 'accountData', 'hostApi']) });
                if (!checked.ok) throw new PluginError({ code: checked.code });
                const response = await handler(checked.envelope);
                if (response.kind === 'error') throw new PluginError({ code: String(Reflect.get(response.payload as object, 'code')) });
                return response;
            }
            const ready = send({ ...createEnvelope('ready', { ready: true }), sequence: ++sequence });
            const negotiated = ready.then(() => send({ ...createEnvelope('hostApi', {
                wireVersion: 1, identity: canonicalIdentity, kind: 'negotiate', apiRange: '^1.0.0',
            }), sequence: ++sequence }));
            const binary = (origin?: string) => createHostedWebArtifactBinaryClient(async () => ({
                async request(operation) {
                    const result = await send({ ...createEnvelope('accountData', { kind: 'request', operation }), sequence: ++sequence }, origin);
                    return JSON.parse(JSON.stringify(result.payload));
                },
            }));
            async function execute(action: 'artifact.get', input: ArtifactActionInputV1<'artifact.get'>): Promise<unknown>;
            async function execute(action: 'artifact.update', input: ArtifactActionInputV1<'artifact.update'>): Promise<unknown>;
            async function execute(action: string, input: unknown) {
                await negotiated;
                const message = await send({ ...createEnvelope('hostApi', {
                    wireVersion: 1, kind: 'request', identity: canonicalIdentity, requestId: `action-${sequence}`,
                    method: 'executeAction', payload: { action, input: projectNativeJsonValueForTransport(input) },
                }), sequence: ++sequence });
                const outcome = PluginUiHostApiWireEnvelopeV1Schema.parse(message.payload);
                if (outcome.kind === 'error') {
                    if (outcome.error.code === 'internal_error' && unexpectedEffectFailure) throw unexpectedEffectFailure;
                    throw new PluginError(outcome.error);
                }
                if (outcome.kind !== 'result') throw new Error('Expected Artifact Action result');
                return outcome.result;
            }
            return { ready, binary, execute, dispose: () => handler.dispose() };
        }
        let guest = mountedGuest();
        await expect(guest.ready).resolves.toMatchObject({ kind: 'ack', payload: { capabilities: { artifactBinary: true } } });
        async function openPackage() {
            request.mockClear();
            const output = await guest.execute('artifact.get', { artifactId });
            const opened = ArtifactDocumentV1Schema.parse(Reflect.get(output as object, 'artifact'));
            const input = { artifactId, revision: opened.revision };
            const bytes = await guest.binary().read(input);
            expect(request.mock.calls.filter(([path]) => path === '/v1/artifacts/read' || path === `/v1/artifacts/${artifactId}`)).toHaveLength(1);
            expect(request.mock.calls.filter(([path]) => path.includes('/blobs/'))).toHaveLength(1);
            return { input, bytes };
        }
        const opened = await openPackage();
        expect(opened.bytes).toEqual(initialPackage);
        const destination = { artifactId, expectedRevision: opened.input.revision };
        await expect(guest.binary('https://other.invalid').read(opened.input)).rejects.toMatchObject({ code: 'origin_mismatch' });
        const snapshotEnd = opened.bytes.indexOf(10) + 1;
        const openedManifest = new TextDecoder().decode(opened.bytes.subarray(0, snapshotEnd));
        const modifiedManifest = new TextEncoder().encode(openedManifest.replace('initial', 'modified'));
        const staged = { ...destination, bytes: Uint8Array.from([...modifiedManifest, ...opened.bytes.subarray(snapshotEnd)]), mime: packageMime };
        expect(modifiedManifest).not.toEqual(manifest);
        await guest.binary().withStagedUpload(staged, uploadHandle => guest.execute('artifact.update', { ...destination, header, uploadHandle }));
        guest.dispose();
        guest = mountedGuest();
        await guest.ready;
        const reloaded = await openPackage();
        expect(reloaded.bytes).toEqual(Uint8Array.from([...modifiedManifest, ...image, ...font]));
        expect(blobs.size).toBe(2);
        access = 'view';
        const viewing = await openPackage();
        const forbiddenSave = vi.fn(async () => { throw new Error('View-only Action must be refused before writing'); });
        await expect(guest.binary().withStagedUpload({ ...staged, expectedRevision: viewing.input.revision }, forbiddenSave))
            .rejects.toMatchObject({ code: 'forbidden' });
        expect(forbiddenSave).not.toHaveBeenCalled();
        access = 'revoked';
        await expect(guest.binary().read(viewing.input)).rejects.toMatchObject({ code: expect.any(String) });
        access = 'owner';
        const again = await openPackage();
        await expect(guest.binary().withStagedUpload({ ...staged, expectedRevision: again.input.revision }, async uploadHandle => {
            guest.dispose();
            guest = mountedGuest();
            await guest.ready;
            await openPackage();
            return guest.execute('artifact.update', { artifactId, header, expectedRevision: again.input.revision, uploadHandle });
        })).rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
        expect(blobs.size).toBe(2);
        logout.abort();
        await expect(guest.binary().read(again.input)).rejects.toMatchObject({ code: 'artifact_blob_stage_unavailable' });
        guest.dispose();
    });
    it('keeps per-client semantic advertisement separate from shared mounted dispatch authority', async () => {
        const delivered: string[] = [];
        // Terminal platform ports; the mount dispatcher, wire parser, method
        // policy and subscription owner below execute their real logic.
        const mounted = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: {
            openManagedMachineConfiguration: () => { delivered.push('open'); return null; },
            actionControl: () => { delivered.push('observe'); return null; },
        } });
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface, requestIdPrefix: 'mixed-sdk-authority', identity: canonicalIdentity,
            canonicalHostApi: { identity: canonicalIdentity, surface: canonicalSurface, methods: mounted.installedMethods },
            handleRequest: mounted.handleRequest, postToFrame: () => {},
        });
        const request = (requestId: string) => createEnvelope('hostApi', {
            wireVersion: 1, identity: canonicalIdentity, kind: 'request', requestId,
            method: 'openManagedMachineConfiguration', payload: {},
        });
        await expect(handler(request('before-ready'))).resolves.toMatchObject({ kind: 'error' });
        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(request('before-negotiate'))).resolves.toMatchObject({ payload: { kind: 'result', result: null } });
        for (const apiRange of ['^1.1.0', '^1.0.0']) {
            const result = await handler(createEnvelope('hostApi', { wireVersion: 1, identity: canonicalIdentity, kind: 'negotiate', apiRange }));
            const reply = PluginUiHostApiWireEnvelopeV1Schema.parse(result.payload);
            if (reply.kind !== 'negotiated') throw new Error('Expected negotiation');
            expect(reply.methods.includes('openManagedMachineConfiguration')).toBe(apiRange === '^1.1.0');
        }
        // An older sibling opening cannot revoke a current client's methods:
        // ordinary requests share identity and carry no client range.
        await expect(handler(request('current-sibling'))).resolves.toMatchObject({ payload: { kind: 'result', result: null } });
        await expect(handler(createEnvelope('hostApi', { wireVersion: 1, identity: canonicalIdentity, kind: 'subscribe',
            requestId: 'observe-current', subscriptionId: 'current-control', method: 'actionControl', payload: { kind: 'bind' },
        }))).resolves.toMatchObject({ payload: { kind: 'result', method: 'actionControl' } });
        expect(delivered).toEqual(['open', 'open', 'observe']);
        const restricted = createPluginHostedWebHostApiBridgeHandler({
            surface, requestIdPrefix: 'restricted-sdk-authority', identity: canonicalIdentity,
            canonicalHostApi: { identity: canonicalIdentity, surface: canonicalSurface, methods: ['context'] },
            handleRequest: mounted.handleRequest, postToFrame: () => {},
        });
        await restricted(createEnvelope('ready', { ready: true }));
        await restricted(createEnvelope('hostApi', { wireVersion: 1, identity: canonicalIdentity, kind: 'negotiate', apiRange: '^1.1.0' }));
        await expect(restricted(request('not-granted'))).resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
        await expect(restricted(createEnvelope('hostApi', { wireVersion: 1, identity: canonicalIdentity, kind: 'subscribe',
            requestId: 'not-granted-watch', subscriptionId: 'not-granted-control', method: 'actionControl', payload: { kind: 'bind' },
        }))).resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'unsupported_method' } } });
        await expect(handler(createEnvelope('hostApi', { wireVersion: 1, identity: canonicalIdentity, kind: 'request', requestId: 'unknown-method', method: '__unknown__' })))
            .resolves.toMatchObject({ kind: 'error', payload: { code: 'invalid_payload' } });
        await expect(handler(createEnvelope('hostApi', { wireVersion: 1, identity: canonicalIdentity, kind: 'request', requestId: 'unknown-input', method: 'context', unexpected: true })))
            .resolves.toMatchObject({ kind: 'error', payload: { code: 'invalid_payload' } });
        expect(delivered).toEqual(['open', 'open', 'observe']);
        handler.dispose();
        restricted.dispose();
    });

    it('preserves the installed 1.0 reader and advertises the picker from 1.3', async () => {
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface, requestIdPrefix: 'sdk-version-skew', identity: canonicalIdentity,
            canonicalHostApi: { identity: canonicalIdentity, surface: canonicalSurface,
                methods: PLUGIN_UI_HOST_METHODS_V1 },
            handleRequest: async () => null,
            postToFrame: () => {},
        });
        await handler(createEnvelope('ready', { ready: true }));
        const negotiate = (apiRange: string) => handler(createEnvelope('hostApi', {
            wireVersion: 1, identity: canonicalIdentity, kind: 'negotiate', apiRange,
        }));
        await expect(negotiate('^1.0.0')).resolves.toMatchObject({ kind: 'result', payload: {
            kind: 'negotiated', apiVersion: installedPluginUiSdk1.apiVersion,
            methods: installedPluginUiSdk1.methods.filter(method => method !== 'widgetArea'),
        } });
        for (const generation of ['1.1.0', '1.2.0', '1.3.0']) {
            const reply = await negotiate(`^${generation}`);
            const negotiated = PluginUiHostApiWireEnvelopeV1Schema.parse(reply.payload);
            if (negotiated.kind !== 'negotiated') throw new Error('Expected negotiation');
            expect(negotiated.apiVersion).toBe(generation);
            expect(negotiated.methods).toContain('openManagedMachineConfiguration');
            expect(negotiated.methods.includes('pickWorkspaceFile')).toBe(generation === '1.3.0');
            expect(negotiated.methods).not.toContain('widgetArea');
        }
        await expect(negotiate('>=1.0.0 <2.0.0')).resolves.toMatchObject({ payload: {
            kind: 'negotiated', apiVersion: installedPluginUiSdk1.apiVersion,
            methods: installedPluginUiSdk1.methods.filter(method => method !== 'widgetArea'),
        } });
    });

    it('refuses host widget-area embedding before reading or mutating the shared area', async () => {
        const scope = { serverId: 'home', accountId: 'viewer' };
        let reads = 0;
        const area = createWidgetAreaActionPortV1(ref => createWidgetSurfaceArtifactPortV1({ read: async () => { reads += 1; return null; },
            create: async () => { throw new Error('Unexpected write'); }, update: async () => { throw new Error('Unexpected write'); } },
            { surface: ref, isCurrent: () => true }));
        const executor = createActionExecutor(createActionExecutorBoundaryFixture({ widgetAccountScope: () => scope, widgetSurfaceActions: { pluginArea: area } }));
        const port = createPluginWidgetAreaHostPortV1({ scope, pluginId: surface.pluginId, pageId: surface.contributionId,
            declarations: [{ name: 'pinned', contextSchema: { type: 'object', additionalProperties: false } }], isCurrent: () => true,
            execute: (id, input, context) => executor.execute(id, input, { ...context, surface: 'ui' }) });
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface,
            handlers: { widgetArea: async request => PluginUiJsonValueV1Schema.parse(await port.execute(request.payload)) } });
        const handler = createPluginHostedWebHostApiBridgeHandler({ surface, requestIdPrefix: 'hosted-area', identity: canonicalIdentity,
            canonicalHostApi: { identity: canonicalIdentity, surface: canonicalSurface, methods: owner.installedMethods }, handleRequest: owner.handleRequest });
        await handler(createEnvelope('ready', { ready: true }));
        const negotiated = await handler(createEnvelope('hostApi', { wireVersion: 1, kind: 'negotiate', identity: canonicalIdentity, apiRange: '^1.0.0' }));
        expect(negotiated).toMatchObject({ kind: 'result', payload: { kind: 'negotiated', methods: ['context'] } });
        const payload = { area: 'pinned', operation: { actionId: 'widgets.item.list' } };
        const request = (body: PluginUiJsonValueV1, requestId: string) => handler(createEnvelope('hostApi', {
            wireVersion: 1, kind: 'request', identity: canonicalIdentity, requestId, method: 'widgetArea', payload: body }));
        await expect(request(payload, 'area-list')).resolves.toMatchObject({
            kind: 'result', payload: { kind: 'error', error: { code: 'unsupported_method' } } });
        await expect(request({ ...payload, accountId: 'other' }, 'area-forged')).resolves.toMatchObject({
            kind: 'result', payload: { kind: 'error', error: { code: 'unsupported_method' } } });
        await expect(request({ area: 'pinned', operation: { actionId: 'widgets.item.remove', instanceId: 'copy' } }, 'area-remove'))
            .resolves.toMatchObject({ kind: 'result', payload: { kind: 'error', error: { code: 'unsupported_method' } } });
        expect(reads).toBe(0);
    });
    it('delivers Artifact presence through the mounted hosted-web bridge and releases the wire-owned watch', async () => {
        const postToFrame = vi.fn();
        const release = vi.fn();
        const location = { kind: 'artifact' as const, artifactId: 'design-a' };
        const snapshot = { v: 1 as const, artifactId: location.artifactId, state: 'withdrawn' as const, observedAt: 1, viewers: [] };
        let update: (() => void) | undefined;
        const owner = createPluginSurfaceHostApi({ surfaceContext: surface, handlers: {
            watchPresence: (request, options) => {
                const subscription = options?.presenceSubscription;
                if (!subscription) throw new Error('Expected the mounted subscription');
                const { subscriptionId } = PluginUiWatchPresenceRequestV1Schema.parse(request.payload);
                subscription.retain(release);
                update = () => subscription.publish(snapshot);
                return { subscriptionId };
            },
        } });
        const bridge = createPluginHostedWebHostApiBridgeHandler({
            surface, identity: canonicalIdentity, requestIdPrefix: 'presence-watch', postToFrame,
            canonicalHostApi: { identity: canonicalIdentity, surface: canonicalSurface, methods: owner.installedMethods },
            handleRequest: owner.handleRequest,
        });
        let sequence = 0;
        const send = (...args: Parameters<typeof createEnvelope>) => bridge({ ...createEnvelope(...args), sequence: ++sequence });
        try {
            await send('ready', { ready: true });
            await send('hostApi', { wireVersion: 1, kind: 'negotiate', identity: canonicalIdentity, apiRange: '^1.0.0' });
            await expect(send('hostApi', {
                wireVersion: 1, kind: 'subscribe', identity: canonicalIdentity, requestId: 'watch',
                method: 'watchPresence', subscriptionId: 'wire-owned', payload: { location, subscriptionId: 'guest' },
            })).resolves.toMatchObject({ kind: 'result', payload: { kind: 'result', result: { subscriptionId: 'wire-owned' } } });
            update?.();
            expect(postToFrame).toHaveBeenCalledWith(expect.objectContaining({
                payload: expect.objectContaining({ kind: 'subscription', subscriptionId: 'wire-owned', event: snapshot }),
            }));
            await send('hostApi', { wireVersion: 1, kind: 'disposeHostResource', identity: canonicalIdentity,
                requestId: 'dispose', subscriptionId: 'wire-owned' });
            expect(release).toHaveBeenCalledTimes(1);
            postToFrame.mockClear();
            update?.();
            expect(postToFrame).not.toHaveBeenCalled();
        } finally {
            bridge.dispose();
        }
    });

    it('negotiates, delivers, and retires an exact Composer observation through the existing host subscription bridge', async () => {
        const postToFrame = vi.fn();
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-composer-watch',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchComposer'],
            },
            handleRequest: async (request) => {
                requests.push(request);
                return null;
            },
            postToFrame,
        });
        const snapshot: ComposerSnapshotV1 = {
            revision: 4,
            ref: { kind: 'session', sessionId: 'session-1' },
            text: 'changed',
            references: [],
            attachments: [],
            layout: 'wrap',
            capabilities: { text: true, references: true, attachments: true, submit: true },
            state: { focused: true, editable: true, submittable: true, submitting: false, running: false },
        };

        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'negotiated', methods: ['watchComposer'] },
        });

        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'subscribe',
                identity: canonicalIdentity,
                requestId: 'watch-composer-request',
                subscriptionId: 'watch-composer-subscription',
                method: 'watchComposer',
                payload: { ref: snapshot.ref },
            }),
            sequence: 8,
        })).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchComposer' },
        });
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
            method: 'watchComposer',
            payload: { subscriptionId: 'watch-composer-subscription', ref: snapshot.ref },
        });

        expect(handler.publishComposerSubscriptionEvent({
            subscriptionId: 'watch-composer-subscription',
            snapshot,
        })).toBe(true);
        expect(postToFrame).toHaveBeenCalledWith(expect.objectContaining({
            direction: 'hostToFrame',
            kind: 'hostApi',
            payload: expect.objectContaining({
                kind: 'subscription',
                identity: canonicalIdentity,
                subscriptionId: 'watch-composer-subscription',
                event: snapshot,
            }),
        }));

        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'disposeHostResource',
                identity: canonicalIdentity,
                requestId: 'dispose-composer-request',
                subscriptionId: 'watch-composer-subscription',
            }),
            sequence: 9,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 9 });
        expect(requests[1]).toMatchObject({
            method: 'disposeHostResource',
            payload: { subscriptionId: 'watch-composer-subscription' },
        });
        expect(handler.publishComposerSubscriptionEvent({
            subscriptionId: 'watch-composer-subscription',
            snapshot,
        })).toBe(false);
    });

    it('negotiates and retires a Composer input lock through the same generic subscription bridge', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-composer-lock',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['acquireComposerInputLock'],
            },
            handleRequest: async (request) => {
                requests.push(request);
                return null;
            },
            postToFrame: vi.fn(),
        });

        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'negotiated', methods: ['acquireComposerInputLock'] },
        });

        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'subscribe',
                identity: canonicalIdentity,
                requestId: 'lock-composer-request',
                subscriptionId: 'lock-composer-subscription',
                method: 'acquireComposerInputLock',
                payload: {
                    ref: { kind: 'session', sessionId: 'session-1' },
                    request: { reason: 'Saving attachment', mode: 'submit' },
                },
            }),
            sequence: 8,
        })).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'acquireComposerInputLock' },
        });
        expect(requests[0]).toMatchObject({
            method: 'acquireComposerInputLock',
            payload: {
                subscriptionId: 'lock-composer-subscription',
                ref: { kind: 'session', sessionId: 'session-1' },
                request: { reason: 'Saving attachment', mode: 'submit' },
            },
        });

        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'disposeHostResource',
                identity: canonicalIdentity,
                requestId: 'dispose-composer-lock-request',
                subscriptionId: 'lock-composer-subscription',
            }),
            sequence: 9,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 9 });
        expect(requests[1]).toMatchObject({
            method: 'disposeHostResource',
            payload: { subscriptionId: 'lock-composer-subscription' },
        });
    });

    it('rejects a duplicate hosted subscription id without orphaning the admitted Composer observation', async () => {
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-composer-duplicate',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchComposer'],
            },
            handleRequest: async (request) => {
                requests.push(request);
                if (
                    request.method === 'watchComposer'
                    && requests.filter((item) => item.method === 'watchComposer').length > 1
                ) {
                    return {
                        code: 'invalid_payload',
                        diagnostics: ['duplicate_subscription_id'],
                    };
                }
                return null;
            },
            postToFrame: vi.fn(),
        });

        await handler(createEnvelope('ready', { ready: true }));
        await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));
        const subscribe = (requestId: string, sequence: number) => handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'subscribe',
                identity: canonicalIdentity,
                requestId,
                subscriptionId: 'shared-composer-subscription',
                method: 'watchComposer',
                payload: { ref: { kind: 'session', sessionId: 'session-1' } },
            }),
            sequence,
        });

        await expect(subscribe('watch-composer-first', 8)).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchComposer' },
        });
        await expect(subscribe('watch-composer-duplicate', 9)).resolves.toMatchObject({
            kind: 'result',
            payload: {
                kind: 'error',
                method: 'watchComposer',
                error: { code: 'invalid_payload' },
            },
        });
        expect(requests.filter((request) => request.method === 'watchComposer')).toHaveLength(1);

        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'disposeHostResource',
                identity: canonicalIdentity,
                requestId: 'dispose-composer-original',
                subscriptionId: 'shared-composer-subscription',
            }),
            sequence: 10,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 10 });
        expect(requests.filter((request) => request.method === 'disposeHostResource')).toHaveLength(1);
    });

    it('keeps a disposed pending id retired until late admission closes, then admits an isolated successor', async () => {
        let resolveFirstWatch: ((value: PluginUiJsonValueV1) => void) | undefined;
        const firstWatch = new Promise<PluginUiJsonValueV1>((resolve) => {
            resolveFirstWatch = resolve;
        });
        let resolveFirstDisposal: ((value: PluginUiJsonValueV1) => void) | undefined;
        const firstDisposal = new Promise<PluginUiJsonValueV1>((resolve) => {
            resolveFirstDisposal = resolve;
        });
        const requests: PluginUiHostApiRequestEnvelopeV1[] = [];
        let watchCount = 0;
        let disposalCount = 0;
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-composer-pending-reuse',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchComposer'],
            },
            handleRequest: async (request) => {
                requests.push(request);
                if (request.method === 'disposeHostResource') {
                    disposalCount += 1;
                    return disposalCount === 1 ? firstDisposal : null;
                }
                if (request.method !== 'watchComposer') return null;
                watchCount += 1;
                return watchCount === 1 ? firstWatch : null;
            },
            postToFrame: vi.fn(),
        });

        await handler(createEnvelope('ready', { ready: true }));
        await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));
        const subscribe = (requestId: string, sequence: number) => handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'subscribe',
                identity: canonicalIdentity,
                requestId,
                subscriptionId: 'reusable-composer-subscription',
                method: 'watchComposer',
                payload: { ref: { kind: 'session', sessionId: 'session-1' } },
            }),
            sequence,
        });
        const dispose = (requestId: string, sequence: number) => handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'disposeHostResource',
                identity: canonicalIdentity,
                requestId,
                subscriptionId: 'reusable-composer-subscription',
            }),
            sequence,
        });

        const establishing = subscribe('watch-composer-pending', 8);
        await vi.waitFor(() => expect(
            requests.filter((request) => request.method === 'watchComposer'),
        ).toHaveLength(1));

        await expect(subscribe('watch-composer-pending-duplicate', 9)).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        await expect(dispose('dispose-composer-pending', 10)).resolves.toMatchObject({
            kind: 'ack',
            requestSequence: 10,
        });
        await expect(subscribe('watch-composer-retired-reuse', 11)).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(requests.filter((request) => request.method === 'watchComposer')).toHaveLength(1);

        resolveFirstWatch?.(null);
        await vi.waitFor(() => expect(
            requests.filter((request) => request.method === 'disposeHostResource'),
        ).toHaveLength(1));
        await expect(subscribe('watch-composer-during-late-cleanup', 12)).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(requests.filter((request) => request.method === 'watchComposer')).toHaveLength(1);

        resolveFirstDisposal?.(null);
        await expect(establishing).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'disconnected', reason: 'stale_surface' },
        });

        await expect(subscribe('watch-composer-successor', 13)).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchComposer' },
        });
        expect(requests.filter((request) => request.method === 'watchComposer')).toHaveLength(2);
        await expect(dispose('dispose-composer-successor', 14)).resolves.toMatchObject({
            kind: 'ack',
            requestSequence: 14,
        });
        expect(requests.filter((request) => request.method === 'disposeHostResource')).toHaveLength(2);
    });

    it('retires a late-admitted Resource subscription after the frame bridge disposes', async () => {
        let resolveWatch: ((value: PluginUiJsonValueV1) => void) | undefined;
        const pendingWatch = new Promise<PluginUiJsonValueV1>((resolve) => {
            resolveWatch = resolve;
        });
        const handleRequest = vi.fn((request: PluginUiHostApiRequestEnvelopeV1) => (
            request.method === 'watchResource' ? pendingWatch : null
        ));
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchResource'],
            },
            postToFrame: vi.fn(),
        });

        await handler(createEnvelope('ready', { ready: true }));
        const establishing = handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-resource-request',
            subscriptionId: 'watch-resource-subscription',
            method: 'watchResource',
            payload: { resource: 'live-status' },
        }));
        await vi.waitFor(() => expect(handleRequest).toHaveBeenCalledWith(expect.objectContaining({
            method: 'watchResource',
            payload: expect.objectContaining({ subscriptionId: 'watch-resource-subscription' }),
        }), expect.objectContaining({ signal: expect.any(AbortSignal) })));

        handler.dispose();
        resolveWatch?.(null);
        await expect(establishing).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'disconnected', reason: 'host_api_handler_disposed' },
        });
        await vi.waitFor(() => expect(handleRequest).toHaveBeenCalledWith(expect.objectContaining({
            method: 'disposeHostResource',
            payload: { subscriptionId: 'watch-resource-subscription' },
        })));
    });

    it('sends launch facts and the exact private Composer mount ref only in the strict post-ready bootstrap envelope', async () => {
        const postToFrame = vi.fn();
        const composerRef = Object.freeze({ kind: 'session' as const, sessionId: 'session-1' });
        const bootstrap = Object.freeze({
            frameOrigin: 'https://preview.happier.test',
            subPath: 'work/ideas.md',
            launchInput: { noteId: 'note-7' },
            launch: { kind: 'explicit' as const, input: { noteId: 'note-7' } },
            composerRef,
        });
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame,
            bootstrap,
        });

        expect(postToFrame).not.toHaveBeenCalled();
        await handler(createEnvelope('ready', { ready: true }));

        expect(postToFrame).toHaveBeenCalledTimes(1);
        expect(postToFrame).toHaveBeenCalledWith(expect.objectContaining({
            direction: 'hostToFrame',
            kind: 'bootstrap',
            origin: 'https://preview.happier.test',
            identity: canonicalIdentity,
            payload: {
                apiVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1,
                wireVersion: 1,
                identity: canonicalIdentity,
                subPath: 'work/ideas.md',
                launchInput: { noteId: 'note-7' },
                launch: { kind: 'explicit', input: { noteId: 'note-7' } },
                composerRef,
            },
        }));

        await handler({ ...createEnvelope('ready', { ready: true }), sequence: 8 });
        expect(postToFrame).toHaveBeenCalledTimes(1);
    });

    it('requires the exact opaque mount identity from ready through subsequent host API traffic', async () => {
        const postToFrame = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame,
            bootstrap: { frameOrigin: 'https://artifacts.happier.test' },
        });
        const ready = createEnvelope('ready', { ready: true });

        await expect(handler({
            ...ready,
            identity: { ...canonicalIdentity, mountNonce: 'nonce-old' },
        })).resolves.toMatchObject({ kind: 'error', payload: { code: 'stale_surface' } });
        expect(postToFrame).not.toHaveBeenCalled();

        await expect(handler(ready)).resolves.toMatchObject({
            kind: 'ack',
            payload: { accepted: true, readyState: 'recorded' },
        });
        expect(postToFrame).toHaveBeenCalledWith(expect.objectContaining({
            kind: 'bootstrap',
            payload: expect.objectContaining({ identity: canonicalIdentity }),
        }));

        await expect(handler({
            ...ready,
            identity: { ...canonicalIdentity, instanceId: 'instance-other' },
            sequence: 8,
        })).resolves.toMatchObject({
            kind: 'error',
            payload: { code: 'stale_surface' },
        });

        await expect(handler({
            ...ready,
            identity: { ...canonicalIdentity, mountNonce: 'nonce-old' },
            kind: 'hostApi',
            sequence: 9,
            payload: {
                wireVersion: 1,
                kind: 'negotiate',
                identity: canonicalIdentity,
                apiRange: '^1.0.0',
            },
        })).resolves.toMatchObject({
            kind: 'error',
            payload: { code: 'stale_surface' },
        });
    });

    it('rejects canonical host API traffic until the guest-ready bootstrap transition completes', async () => {
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
        });

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1',
        }))).resolves.toMatchObject({
            kind: 'error',
            payload: {
                code: 'unavailable',
                diagnostics: ['hosted_web_bootstrap_required'],
            },
        });

        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'negotiated' },
        });
    });

    it('negotiates and routes the canonical SDK wire through the existing hosted-web bridge', async () => {
        const seenRequests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context', 'watchContext', 'executeAction'],
            },
            handleRequest: async (request) => {
                seenRequests.push(request);
                return { actionId: 'opened' };
            },
        });

        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: {
                wireVersion: 1,
                kind: 'negotiated',
                identity: canonicalIdentity,
                methods: ['context', 'executeAction'],
            },
        });

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'request-1',
            method: 'executeAction',
            payload: { action: 'open', input: null },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: {
                kind: 'result',
                requestId: 'request-1',
                method: 'executeAction',
                result: { actionId: 'opened' },
            },
        });
        expect(seenRequests).toEqual([expect.objectContaining({
            method: 'executeAction',
            payload: { action: 'open', input: null },
        })]);
    });

    it('preserves an Action result whose domain payload happens to carry a host error code', async () => {
        const mountedHostApi = createPluginSurfaceHostApi({
            surfaceContext: surface,
            handlers: {
                executeAction: async () => ({
                    code: 'timeout',
                    outcome: 'domain-success',
                }),
            },
        });
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-domain-result',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: mountedHostApi.installedMethods,
            },
            handleRequest: mountedHostApi.handleRequest,
        });

        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'domain-result',
            method: 'executeAction',
            payload: { action: 'report', input: null },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: {
                kind: 'result',
                requestId: 'domain-result',
                method: 'executeAction',
                result: {
                    code: 'timeout',
                    outcome: 'domain-success',
                },
            },
        });
    });

    it('advertises selection in the sole 1.0 contract and rejects retired negotiation ranges', async () => {
        const seenRequests: PluginUiHostApiRequestEnvelopeV1[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-selection',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context', 'selectActionInput'],
            },
            handleRequest: async (request) => {
                seenRequests.push(request);
                return { kind: 'cancelled' };
            },
        });
        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1',
        }))).resolves.toMatchObject({
            payload: {
                kind: 'negotiated',
                apiVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1,
                methods: ['context', 'selectActionInput'],
            },
        });

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '>=1.0.0 <2.0.0',
        }))).resolves.toMatchObject({
            payload: {
                kind: 'negotiated',
                apiVersion: PLUGIN_UI_HOST_API_BASE_VERSION_V1,
                methods: ['context', 'selectActionInput'],
            },
        });

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^2.0.0',
        }))).resolves.toMatchObject({
            payload: { kind: 'disconnected', reason: 'incompatible_api_version' },
        });
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'selection-current',
            method: 'selectActionInput',
            payload: {
                operation: {
                    point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
                    contributor: {
                        pluginId: 'acme.provider',
                        contributionId: 'github-connection',
                        occurrenceId: 'provider-occurrence-a',
                        sourceCustody: providerSourceCustody,
                    },
                    role: 'setup',
                    action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
                },
            },
        }))).resolves.toMatchObject({
            payload: { kind: 'result', method: 'selectActionInput', result: { kind: 'cancelled' } },
        });
        expect(seenRequests).toEqual([expect.objectContaining({
            method: 'selectActionInput',
        })]);
    });

    it('returns the literal Session draft without creating a targeted execute association', async () => {
        const targetedOperation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: providerSourceCustody,
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const serverStartDraft: PluginUiJsonValueV1 = {
            executionTarget: { serverId: 'server-1', machineId: 'machine-1' },
            directory: '/workspace',
            agentTarget: {
                kind: 'agent' as const,
                identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
        };
        const inventedSelectedActionInput: PluginUiJsonValueV1 = {
            kind: 'submitted',
            action: targetedOperation.action,
            input: { repository: 'happier-dev/happier' },
            selection: {
                target: {
                    pluginId: surface.pluginId,
                    sourceCustody: targetSourceCustody,
                },
                point: targetedOperation.point,
                contributor: {
                    pluginId: targetedOperation.contributor.pluginId,
                    contributionId: targetedOperation.contributor.contributionId,
                    sourceCustody: providerSourceCustody,
                },
            },
            connectedAccount: { kind: 'none' },
            presentation: { connectedAccountLabel: null, machineDisplayName: null },
        };
        const handleRequest = vi.fn(async (request: PluginUiHostApiRequestEnvelopeV1): Promise<PluginUiJsonValueV1> => {
            if (request.method === 'selectActionInput') {
                return { kind: 'serverStartDraft' as const, draft: serverStartDraft };
            }
            return { applied: true };
        });
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-server-start-draft',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context', 'selectActionInput', 'executeAction'],
            },
            handleRequest,
        });
        await handler(createEnvelope('ready', { ready: true }));
        await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'select-server-start-draft',
            method: 'selectActionInput',
            payload: {
                hostAction: { action: 'session.spawn_new', projection: 'serverStartDraft' },
                draft: { directory: '/workspace' },
            },
        }))).resolves.toMatchObject({
            payload: {
                kind: 'result',
                method: 'selectActionInput',
                result: { kind: 'serverStartDraft', draft: serverStartDraft },
            },
        });

        // A guest cannot turn the draft result into an immediate Action. Even
        // an invented targeted carrier is rejected because only the targeted
        // request arm can populate the bridge's private lookup.
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'execute-after-server-start-draft',
            method: 'executeAction',
            payload: { action: targetedOperation.action, input: { repository: 'happier-dev/happier' } },
            targetedOperation,
            selectedActionInput: inventedSelectedActionInput,
        }))).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(handleRequest).toHaveBeenCalledTimes(1);
    });

    it('accepts targeted execution only after selection and forwards the host-owned selected operation', async () => {
        const targetedOperation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: providerSourceCustody,
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        const retainedTargetedOperation = {
            point: {
                pointId: targetedOperation.point.pointId,
                protocol: { ...targetedOperation.point.protocol },
            },
            contributor: { ...targetedOperation.contributor },
            role: targetedOperation.role,
            action: { ...targetedOperation.action },
        } as const;
        const forgedTargetedOperation = {
            ...retainedTargetedOperation,
            contributor: {
                ...retainedTargetedOperation.contributor,
                occurrenceId: 'forged-occurrence',
            },
        } as const;
        const selectedInput = { repository: 'happier-dev/happier' } as const;
        const selectedResult: PluginUiJsonValueV1 = {
            kind: 'submitted',
            action: targetedOperation.action,
            input: selectedInput,
            selection: {
                target: {
                    pluginId: surface.pluginId,
                    sourceCustody: targetSourceCustody,
                },
                point: retainedTargetedOperation.point,
                contributor: {
                    pluginId: retainedTargetedOperation.contributor.pluginId,
                    contributionId: retainedTargetedOperation.contributor.contributionId,
                    sourceCustody: providerSourceCustody,
                },
            },
            connectedAccount: { kind: 'none' },
            presentation: { connectedAccountLabel: null, machineDisplayName: null },
        };
        const contributed = vi.fn(async () => ({
            supported: true as const,
            result: { ok: true as const, result: { applied: true } },
        }));
        const mountedHostApi = createPluginSurfaceActionHostApi({
            surfaceContext: surface,
            callerSourceCustody: targetSourceCustody,
            targetSourceCustody,
            callerBinding: {
                pluginId: surface.pluginId,
                contributionLocalId: surface.contributionId,
                occurrenceId: `${surface.pluginId}:current`,
                materializationRef: {
                    machineId: 'machine-1',
                    materializationId: 'materialization-current',
                    pluginId: surface.pluginId,
                },
            },
            contributedAction: {
                machineId: 'machine-1',
                execute: contributed,
            },
            resolveContributedAction: (identity) => {
                const knownAction = (
                    identity.pluginId === targetedOperation.action.pluginId
                    && (
                        identity.localId === targetedOperation.action.localId
                        || identity.localId === 'other-action'
                    )
                ) || (
                    identity.pluginId === surface.pluginId
                    && identity.localId === 'connection/create'
                );
                return knownAction
                    ? {
                        id: identity.localId,
                        pluginId: identity.pluginId,
                        occurrenceId: 'targeted-action-occurrence-a',
                        title: 'Targeted connection action',
                        scopes: ['session'],
                        surfaces: ['ui'],
                        execution: { target: 'daemon' },
                        dangerLevel: 'safe',
                        // The canonical projection executability rule
                        // (`isPluginProjectedActionExecutable`) is `available === true`.
                        // The dispatcher applies it at its single admission moment, so an
                        // admitted Action stub has to state the same fact the daemon does.
                        available: true,
                    }
                    : null;
            },
            selectActionInput: async (): Promise<PluginUiJsonValueV1> => selectedResult,
        });
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-targeted-carrier',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context', 'selectActionInput', 'executeAction'],
            },
            handleRequest: mountedHostApi.handleRequest,
        });
        await handler(createEnvelope('ready', { ready: true }));
        await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'execute-targeted',
            method: 'executeAction',
            payload: { action: targetedOperation.action, input: selectedInput },
            targetedOperation,
            selectedActionInput: selectedResult,
        }))).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(contributed).not.toHaveBeenCalled();

        const selectionResponse = await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'select-targeted',
            method: 'selectActionInput',
            payload: { operation: targetedOperation },
        }));
        expect(selectionResponse).toMatchObject({
            payload: {
                kind: 'result',
                method: 'selectActionInput',
                result: { kind: 'submitted', action: targetedOperation.action, input: selectedInput },
            },
        });

        // `Readonly` is a TypeScript affordance, not a runtime ownership
        // boundary. A hosted guest can mutate the response object it receives,
        // but that must not mutate the host-private selection retained for its
        // immediate executeAction request.
        const selectionWire = PluginUiHostApiWireEnvelopeV1Schema.parse(selectionResponse.payload);
        if (selectionWire.kind !== 'result' || selectionWire.method !== 'selectActionInput') {
            throw new Error('expected a selectActionInput result');
        }
        const selected = PluginUiSelectActionInputResultV1Schema.parse(selectionWire.result);
        if (selected.kind !== 'submitted') throw new Error('expected submitted selection');
        if (!selected.input || typeof selected.input !== 'object' || Array.isArray(selected.input)) {
            throw new Error('expected submitted selection input record');
        }
        const guestSelectedInput = structuredClone(selected);
        // Keep an unmodified guest copy for the later raw relay. The other
        // guest-owned clone below demonstrates that mutating received JSON
        // cannot rewrite the bridge's host-retained selection.
        const relaySelectedInput = structuredClone(guestSelectedInput);
        if (!relaySelectedInput.input
            || typeof relaySelectedInput.input !== 'object'
            || Array.isArray(relaySelectedInput.input)) {
            throw new Error('expected relay selection input record');
        }
        const preservedInput = { ...relaySelectedInput.input };
        const mutableSelectedInput = guestSelectedInput.input as { repository: string };
        mutableSelectedInput.repository = 'mutated-after-selection';
        Reflect.set(
            guestSelectedInput.selection.contributor.sourceCustody,
            'immutableGenerationId',
            'mutated-after-selection',
        );

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'execute-selected-targeted',
            method: 'executeAction',
            payload: { action: targetedOperation.action, input: preservedInput },
            // The SDK carries this semantic lookup value, but the bridge must
            // forward its retained parsed selection object, not this guest copy.
            targetedOperation: retainedTargetedOperation,
            selectedActionInput: relaySelectedInput,
        }))).resolves.toMatchObject({
            payload: { kind: 'result', result: { applied: true } },
        });
        expect(contributed).toHaveBeenCalledWith('machine-1', expect.objectContaining({
            qualifiedActionId: 'acme.provider/connection/prepare-v1',
            input: { repository: 'happier-dev/happier' },
        }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'execute-forged-targeted',
            method: 'executeAction',
            payload: { action: targetedOperation.action, input: selectedInput },
            targetedOperation: forgedTargetedOperation,
            selectedActionInput: relaySelectedInput,
        }))).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(contributed).toHaveBeenCalledTimes(1);

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'execute-mismatched-targeted',
            method: 'executeAction',
            payload: { action: { pluginId: 'acme.provider', localId: 'other-action' }, input: {} },
            targetedOperation: retainedTargetedOperation,
            selectedActionInput: relaySelectedInput,
        }))).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(contributed).toHaveBeenCalledTimes(1);

        // The transport does not classify outer Action ownership. Its retained
        // selection reaches the one mounted dispatcher, which rejects the
        // foreign Action above yet permits the target-owned management relay.
        const contributedBeforeTerminalRelay = contributed.mock.calls.length;
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'execute-target-owned-relay',
            method: 'executeAction',
            payload: {
                action: { pluginId: surface.pluginId, localId: 'connection/create' },
                input: { providerSetupInput: preservedInput },
            },
            targetedOperation: retainedTargetedOperation,
            selectedActionInput: relaySelectedInput,
            // This is a mounted host-private terminal-execution fact, not
            // public Action data. The bridge must remove the exact retained
            // selection before the target-owned relay reaches its dispatcher.
            consumeSelectedActionInput: true,
        }))).resolves.toMatchObject({
            payload: { kind: 'result', result: { applied: true } },
        });
        expect(contributed).toHaveBeenLastCalledWith('machine-1', expect.objectContaining({
            qualifiedActionId: `${surface.pluginId}/connection/create`,
            input: { providerSetupInput: preservedInput },
            selectedActionInputCarrier: {
                operation: retainedTargetedOperation,
                result: expect.objectContaining({ input: preservedInput }),
            },
        }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'replay-target-owned-relay',
            method: 'executeAction',
            payload: {
                action: { pluginId: surface.pluginId, localId: 'connection/create' },
                input: { providerSetupInput: preservedInput },
            },
            targetedOperation: retainedTargetedOperation,
            selectedActionInput: relaySelectedInput,
        }))).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(contributed).toHaveBeenCalledTimes(contributedBeforeTerminalRelay + 1);
    });

    it('retains exact selections for Resource watches until terminal New Session consumption', async () => {
        const operation = {
            point: { pointId: 'review-sources', protocol: { id: 'review-sources', version: 1 } },
            contributor: {
                pluginId: 'acme.scm',
                contributionId: 'github',
                occurrenceId: 'scm-occurrence-a',
                sourceCustody: scmSourceCustody,
            },
            role: 'prepareReviewWorkspace',
            action: { pluginId: 'acme.scm', localId: 'prepare-review-workspace' },
        } as const;
        const selectedResult: PluginUiJsonValueV1 = {
            kind: 'submitted',
            action: operation.action,
            input: { repository: 'happier-dev/happier', pullRequestNumber: 42 },
            selection: {
                target: { pluginId: canonicalSurface.targetedContributions.target.pluginId, sourceCustody: targetSourceCustody },
                point: operation.point,
                contributor: {
                    pluginId: operation.contributor.pluginId,
                    contributionId: operation.contributor.contributionId,
                    sourceCustody: scmSourceCustody,
                },
            },
            connectedAccount: { kind: 'none' },
            presentation: { connectedAccountLabel: null, machineDisplayName: null },
        };
        let openDispatches = 0;
        let openOptions: unknown;
        const sourceWatches: unknown[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-open-prepared',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['selectActionInput', 'openNewSession', 'watchResource'],
            },
            handleRequest: async (request, options) => {
                if (request.method === 'selectActionInput') return selectedResult;
                if (request.method === 'watchResource') {
                    sourceWatches.push(options);
                    return request.payload ?? null;
                }
                if (request.method !== 'openNewSession') throw new Error('unexpected_request');
                openDispatches += 1;
                openOptions = options;
                return null;
            },
        });
        await handler(createEnvelope('ready', { ready: true }));
        await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));
        const selectionResponse = await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'select-prepared-workspace',
            method: 'selectActionInput',
            payload: { operation },
        }));
        const selectionWire = PluginUiHostApiWireEnvelopeV1Schema.parse(selectionResponse.payload);
        if (selectionWire.kind !== 'result' || selectionWire.method !== 'selectActionInput') {
            throw new Error('expected prepared selection result');
        }
        const selected = PluginUiSelectActionInputResultV1Schema.parse(selectionWire.result);
        if (selected.kind !== 'submitted') throw new Error('expected submitted preparation');
        const watch = (requestId: string, settlement = selected) => handler(createEnvelope('hostApi', {
            wireVersion: 1, kind: 'subscribe', identity: canonicalIdentity, requestId,
            subscriptionId: requestId, method: 'watchResource',
            payload: { resource: { pluginId: 'acme.scm', localId: 'changes' }, input: selected.input },
            targetedOperation: operation, selectedActionInput: settlement,
        }));
        await expect(watch('watch-selected')).resolves.toMatchObject({ payload: { kind: 'result' } });
        expect(sourceWatches).toMatchObject([{ targetedOperation: operation, selectedActionInput: selected }]);
        await expect(watch('watch-forged', { ...selected, input: { repository: 'tampered' } }))
            .resolves.toMatchObject({ payload: { kind: 'error', error: { code: 'invalid_payload' } } });
        expect(sourceWatches).toHaveLength(1);
        const open = (requestId: string) => handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId,
            method: 'openNewSession',
            payload: { checkoutIntent: 'preparedReviewWorkspace' },
            targetedOperation: operation,
            selectedActionInput: selected,
            consumeSelectedActionInput: true,
        }));

        await expect(open('open-prepared-workspace')).resolves.toMatchObject({
            payload: { kind: 'result', method: 'openNewSession' },
        });
        expect(openOptions).toMatchObject({
            targetedOperation: operation,
            selectedActionInput: selected,
        });
        await expect(open('replay-prepared-workspace')).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(openDispatches).toBe(1);
        await expect(watch('watch-consumed')).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(sourceWatches).toHaveLength(1);
    });

    it('retires exact selections on their own cancellation and before terminal failure or cancellation', async () => {
        const targetedOperation = {
            point: { pointId: 'connection', protocol: { id: 'connection', version: 1 } },
            contributor: {
                pluginId: 'acme.provider',
                contributionId: 'github-connection',
                occurrenceId: 'provider-occurrence-a',
                sourceCustody: providerSourceCustody,
            },
            role: 'setup',
            action: { pluginId: 'acme.provider', localId: 'connection/prepare-v1' },
        } as const;
        let selectionOrdinal = 0;
        let terminalOutcome: 'success' | 'failure' | 'cancelled' = 'success';
        let cancelledTerminalSignal: AbortSignal | undefined;
        let executeDispatches = 0;
        const handleRequest = vi.fn(async (
            request: PluginUiHostApiRequestEnvelopeV1,
            options?: Readonly<{ signal?: AbortSignal }>,
        ): Promise<PluginUiJsonValueV1> => {
            if (request.method === 'selectActionInput') {
                selectionOrdinal += 1;
                return {
                    kind: 'submitted',
                    action: targetedOperation.action,
                    input: { repository: `happier-${selectionOrdinal}` },
                    selection: {
                        target: { pluginId: canonicalSurface.targetedContributions.target.pluginId, sourceCustody: targetSourceCustody },
                        point: targetedOperation.point,
                        contributor: {
                            pluginId: targetedOperation.contributor.pluginId,
                            contributionId: targetedOperation.contributor.contributionId,
                            sourceCustody: providerSourceCustody,
                        },
                    },
                    connectedAccount: { kind: 'none' },
                    presentation: { connectedAccountLabel: null, machineDisplayName: null },
                };
            }
            if (request.method !== 'executeAction') throw new Error('unexpected_request');
            executeDispatches += 1;
            if (terminalOutcome === 'failure') throw new Error('terminal_dispatch_failed');
            if (terminalOutcome === 'cancelled') {
                return await new Promise((resolve) => {
                    options?.signal?.addEventListener('abort', () => {
                        cancelledTerminalSignal = options.signal;
                        resolve({ cancelled: true });
                    }, { once: true });
                });
            }
            return { applied: true };
        });
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-terminal-selected-settlement',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['selectActionInput', 'executeAction'],
            },
            handleRequest,
        });
        await handler(createEnvelope('ready', { ready: true }));
        await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));

        const select = async (requestId: string) => {
            const response = await handler(createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'request',
                identity: canonicalIdentity,
                requestId,
                method: 'selectActionInput',
                payload: { operation: targetedOperation },
            }));
            const wire = PluginUiHostApiWireEnvelopeV1Schema.parse(response.payload);
            if (wire.kind !== 'result' || wire.method !== 'selectActionInput') {
                throw new Error('expected selected Action input result');
            }
            const selected = PluginUiSelectActionInputResultV1Schema.parse(wire.result);
            if (selected.kind !== 'submitted') throw new Error('expected submitted selection');
            return selected;
        };
        const execute = (
            requestId: string,
            selected: Awaited<ReturnType<typeof select>>,
            consume = false,
        ) => {
            const request = {
                wireVersion: 1,
                kind: 'request' as const,
                identity: canonicalIdentity,
                requestId,
                method: 'executeAction' as const,
                payload: {
                    action: { pluginId: surface.pluginId, localId: 'connection/create' },
                    input: { providerSetupInput: selected.input },
                },
                targetedOperation,
                selectedActionInput: selected,
                ...(consume ? { consumeSelectedActionInput: true as const } : {}),
            };
            // The private terminal bit is intentionally newer than the public
            // wire type under RED. This raw guest envelope tests its strict
            // mounted-host boundary, not an author-facing builder.
            return handler(createEnvelope(
                'hostApi',
                request as unknown as PluginHostedWebBridgeEnvelopeV1['payload'],
            ));
        };
        const cancel = (requestId: string) => handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'cancel',
            identity: canonicalIdentity,
            requestId,
        }));

        const superseded = await select('select-superseded');
        const current = await select('select-current');
        await expect(cancel('select-superseded')).resolves.toMatchObject({ kind: 'ack' });
        await expect(execute('execute-current-nonterminal', current)).resolves.toMatchObject({
            payload: { kind: 'result', result: { applied: true } },
        });
        await expect(execute('execute-superseded', superseded)).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        // A raw guest cannot reuse the completed selection's correlation id as
        // an execution id, then use a cancel to ambiguously retire it.
        await expect(execute('select-current', current)).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(executeDispatches).toBe(1);

        const abandoned = await select('select-abandoned');
        await expect(cancel('select-abandoned')).resolves.toMatchObject({ kind: 'ack' });
        await expect(execute('execute-abandoned', abandoned)).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(executeDispatches).toBe(1);

        const failed = await select('select-failed-terminal');
        terminalOutcome = 'failure';
        await expect(execute('execute-failed-terminal', failed, true)).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'internal_error' } },
        });
        await expect(execute('replay-failed-terminal', failed)).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(executeDispatches).toBe(2);

        const cancelled = await select('select-cancelled-terminal');
        terminalOutcome = 'cancelled';
        const pending = execute('execute-cancelled-terminal', cancelled, true);
        await vi.waitFor(() => expect(executeDispatches).toBe(3));
        await expect(cancel('execute-cancelled-terminal')).resolves.toMatchObject({ kind: 'ack' });
        await expect(pending).resolves.toMatchObject({ kind: 'ack' });
        expect(cancelledTerminalSignal?.aborted).toBe(true);
        await expect(execute('replay-cancelled-terminal', cancelled)).resolves.toMatchObject({
            payload: { kind: 'error', error: { code: 'invalid_payload' } },
        });
        expect(executeDispatches).toBe(3);
    });

    it('negotiates only version and methods while current context retains target scope and retired ranges are rejected', async () => {
        const targetedSurface = {
            ...canonicalSurface,
            targetedContributions: {
                target: {
                    pluginId: 'acme.target',
                    occurrenceId: 'target-occurrence-a',
                    sourceCustody: targetSourceCustody,
                },
                points: [],
            },
        } as const;
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-context-version',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: targetedSurface,
                methods: ['context'],
            },
        });
        await handler(createEnvelope('ready', { ready: true }));

        const negotiated = await handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }));
        expect(negotiated).toMatchObject({
            payload: { kind: 'negotiated', apiVersion: '1.0.0', methods: ['context'] },
        });
        expect(negotiated.payload).not.toHaveProperty('surface');
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'context-1.0',
            method: 'context',
        }))).resolves.toMatchObject({
            payload: {
                kind: 'result',
                result: { surface: targetedSurface, activity: { active: false } },
            },
        });

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^2.0.0',
        }))).resolves.toMatchObject({
            payload: { kind: 'disconnected', reason: 'incompatible_api_version' },
        });
    });

    it('disconnects stale canonical identities and suppresses a cancelled request result', async () => {
        let settleRequest: ((value: PluginUiJsonValueV1) => void) | undefined;
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['executeAction'],
            },
            handleRequest: () => new Promise<PluginUiJsonValueV1>((resolve) => {
                settleRequest = resolve;
            }),
        });

        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: { ...canonicalIdentity, mountNonce: 'nonce-old' },
            apiRange: '^1.0.0',
        }))).resolves.toMatchObject({
            payload: { kind: 'disconnected', reason: 'stale_surface' },
        });

        const request = handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'request-cancelled',
            method: 'executeAction',
            payload: { action: 'slow', input: null },
        }));
        await vi.waitFor(() => expect(settleRequest).toBeTypeOf('function'));
        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'cancel',
                identity: canonicalIdentity,
                requestId: 'request-cancelled',
            }),
            sequence: 8,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 8 });
        settleRequest?.({ accepted: true });
        await expect(request).resolves.toMatchObject({ kind: 'ack' });

        handler.dispose();
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }))).resolves.toMatchObject({
            payload: { kind: 'disconnected', reason: 'host_api_handler_disposed' },
        });
    });

    it('retires a live Resource subscription through the canonical disposal frame', async () => {
        const handleRequest = vi.fn(async (): Promise<PluginUiJsonValueV1> => null);
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-resource-disposal',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchResource'],
            },
            handleRequest,
            postToFrame: vi.fn(),
        });
        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-resource-request',
            subscriptionId: 'watch-resource-subscription',
            method: 'watchResource',
            payload: { resource: 'live-status' },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchResource' },
        });

        await expect(handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'disposeHostResource',
                identity: canonicalIdentity,
                requestId: 'dispose-resource-request',
                subscriptionId: 'watch-resource-subscription',
            }),
            sequence: 8,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 8 });
        expect(handleRequest).toHaveBeenLastCalledWith(expect.objectContaining({
            method: 'disposeHostResource',
            payload: { subscriptionId: 'watch-resource-subscription' },
        }));
        expect(handler.publishResourceSubscriptionEvent({
            version: 1,
            subscriptionId: 'watch-resource-subscription',
            kind: 'invalidated',
            digest: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        })).toBe(false);
    });

    it('preserves the canonical Resource-watch admission baseline on the established wire result', async () => {
        const admission = {
            subscriptionId: 'watch-resource-subscription',
            digest: `sha256:${'a'.repeat(64)}`,
        } as const;
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-resource-admission',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchResource'],
            },
            handleRequest: async (request): Promise<PluginUiJsonValueV1> => (
                request.method === 'watchResource' ? admission : null
            ),
            postToFrame: vi.fn(),
        });
        await handler(createEnvelope('ready', { ready: true }));

        // The browser bridge must remain transport-only: it neither invents a
        // baseline nor drops the canonical one needed by the SDK Resource
        // client to suppress its redundant first convergence read.
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-resource-request',
            subscriptionId: admission.subscriptionId,
            method: 'watchResource',
            payload: { resource: 'live-status' },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: {
                kind: 'result',
                method: 'watchResource',
                result: admission,
            },
        });
    });

    it('delivers a Resource event published while establishment is still in flight', async () => {
        // The mount's Resource pump starts the moment `owner.open` admits the
        // subscription, so its first invalidation can reach this bridge before
        // the establishment response has been written. Suppressing it here lost
        // the event outright: the SDK client already buffers everything that
        // arrives before its own acknowledgement, so the bridge must forward.
        const admission = {
            subscriptionId: 'watch-resource-subscription',
            digest: `sha256:${'a'.repeat(64)}`,
        } as const;
        const invalidatedDigest = `sha256:${'b'.repeat(64)}` as const;
        const postToFrame = vi.fn();
        let publishedDuringEstablishment: boolean | undefined;
        let handler!: ReturnType<typeof createPluginHostedWebHostApiBridgeHandler>;
        handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-resource-establishment',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchResource'],
            },
            handleRequest: async (request): Promise<PluginUiJsonValueV1> => {
                if (request.method !== 'watchResource') return null;
                publishedDuringEstablishment = handler.publishResourceSubscriptionEvent({
                    version: 1,
                    subscriptionId: admission.subscriptionId,
                    kind: 'invalidated',
                    digest: invalidatedDigest,
                });
                return admission;
            },
            postToFrame,
        });
        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-resource-request',
            subscriptionId: admission.subscriptionId,
            method: 'watchResource',
            payload: { resource: 'live-status' },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchResource', result: admission },
        });

        expect(publishedDuringEstablishment).toBe(true);
        expect(postToFrame.mock.calls.map(([message]) => message.payload)).toContainEqual(
            expect.objectContaining({
                kind: 'subscription',
                subscriptionId: admission.subscriptionId,
                event: expect.objectContaining({ kind: 'invalidated', digest: invalidatedDigest }),
            }),
        );
        // A later event on the promoted subscription still flows.
        expect(handler.publishResourceSubscriptionEvent({
            version: 1,
            subscriptionId: admission.subscriptionId,
            kind: 'invalidated',
            digest: `sha256:${'c'.repeat(64)}`,
        })).toBe(true);
    });

    it('keeps a terminal Resource event published during establishment from failing that establishment', async () => {
        // A watch that terminates before its acknowledgement is still a
        // successful establishment for the guest: the client needs the ack in
        // order to flush the buffered terminal arm to its listener.
        const admission = {
            subscriptionId: 'watch-resource-subscription',
            digest: `sha256:${'a'.repeat(64)}`,
        } as const;
        const postToFrame = vi.fn();
        let handler!: ReturnType<typeof createPluginHostedWebHostApiBridgeHandler>;
        handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-resource-terminal',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['watchResource'],
            },
            handleRequest: async (request): Promise<PluginUiJsonValueV1> => {
                if (request.method !== 'watchResource') return null;
                handler.publishResourceSubscriptionEvent({
                    version: 1,
                    subscriptionId: admission.subscriptionId,
                    kind: 'error',
                    code: 'expired_resource',
                    diagnostics: ['stale_generation'],
                });
                return admission;
            },
            postToFrame,
        });
        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-resource-request',
            subscriptionId: admission.subscriptionId,
            method: 'watchResource',
            payload: { resource: 'live-status' },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchResource', result: admission },
        });
        expect(postToFrame.mock.calls.map(([message]) => message.payload)).toContainEqual(
            expect.objectContaining({
                kind: 'subscription',
                subscriptionId: admission.subscriptionId,
                event: expect.objectContaining({ kind: 'error', code: 'expired_resource' }),
            }),
        );
    });

    it('does not republish a semantically unchanged Context snapshot', async () => {
        const postToFrame = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-context-identity',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context', 'watchContext'],
            },
            postToFrame,
        });
        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-context-request',
            subscriptionId: 'watch-context-subscription',
            method: 'watchContext',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', method: 'watchContext' },
        });
        postToFrame.mockClear();

        handler.pushSurfaceContext(structuredClone(canonicalSurface));

        expect(postToFrame).not.toHaveBeenCalled();
    });

    it('updates Context subscribers when a retained mount becomes inactive', async () => {
        const postToFrame = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web-context-activity',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context', 'watchContext'],
                activity: { active: true },
            },
            postToFrame,
        });
        await handler(createEnvelope('ready', { ready: true }));
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'subscribe',
            identity: canonicalIdentity,
            requestId: 'watch-context-activity-request',
            subscriptionId: 'watch-context-activity-subscription',
            method: 'watchContext',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: {
                kind: 'result',
                method: 'watchContext',
            },
        });
        postToFrame.mockClear();

        handler.pushSurfaceContext(canonicalSurface, { active: false });

        expect(postToFrame).toHaveBeenCalledWith(expect.objectContaining({
            payload: expect.objectContaining({
                kind: 'subscription',
                subscriptionId: 'watch-context-activity-subscription',
                event: {
                    surface: canonicalSurface,
                    activity: { active: false },
                },
            }),
        }));
    });

    it('cancels the in-flight request at the mount, not only its answer', async () => {
        // Suppressing the response left whatever the mount had put in front of
        // the user — a `confirm` dialog — on screen. The caller's withdrawal has
        // to reach the handler for the whole in-flight window.
        let observed: AbortSignal | undefined;
        let settleRequest: ((value: PluginUiJsonValueV1) => void) | undefined;
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['confirm'],
            },
            handleRequest: (_request, options) => {
                observed = options?.signal;
                return new Promise<PluginUiJsonValueV1>((resolve) => {
                    settleRequest = resolve;
                });
            },
        });

        await handler(createEnvelope('ready', { ready: true }));

        const request = handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'request-confirm',
            method: 'confirm',
            payload: { message: 'Delete the preview?' },
        }));
        await vi.waitFor(() => expect(settleRequest).toBeTypeOf('function'));
        expect(observed?.aborted).toBe(false);

        await handler({
            ...createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'cancel',
                identity: canonicalIdentity,
                requestId: 'request-confirm',
            }),
            sequence: 8,
        });

        expect(observed?.aborted).toBe(true);
        settleRequest?.({ confirmed: true });
        await expect(request).resolves.toMatchObject({ kind: 'ack' });
    });

    it('routes Collection UI-query traffic through the ready, current, cancellation-bound hosted bridge', async () => {
        let observedSignal: AbortSignal | undefined;
        let settleOperation: ((value: PluginHostedWebAccountDataBridgeResponseV1) => void) | undefined;
        let publishChange: ((change: PluginHostedWebAccountDataBridgeChangeV1) => void) | undefined;
        const handle = vi.fn((
            _operation: PluginHostedWebAccountDataBridgeOperationV1,
            options?: Readonly<{ signal?: AbortSignal }>,
        ) => {
            observedSignal = options?.signal;
            return new Promise<PluginHostedWebAccountDataBridgeResponseV1>((resolve) => {
                settleOperation = resolve;
            });
        });
        const dispose = vi.fn();
        const postToFrame = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame,
            createAccountDataBridge: ({ publish }) => {
                publishChange = publish;
                return { handle, dispose };
            },
        });
        const operation = {
            kind: 'open' as const,
            collectionId: 'tasks',
            uiQueryId: 'open',
            parameters: { status: 'open' },
        };
        const response: PluginHostedWebAccountDataBridgeResponseV1 = {
            kind: 'snapshot',
            queryId: 'query_1',
            snapshot: { status: 'ready', rows: [], hasMore: false },
        };

        // The query bridge is not a bootstrap bypass. It remains unavailable
        // until the same ready transition that establishes the canonical host
        // client has completed.
        await expect(handler(createEnvelope('accountData', {
            kind: 'request',
            operation,
        }))).resolves.toMatchObject({
            kind: 'error',
            payload: {
                code: 'unavailable',
                diagnostics: ['hosted_web_bootstrap_required'],
            },
        });
        expect(handle).not.toHaveBeenCalled();

        await handler({ ...createEnvelope('ready', { ready: true }), sequence: 8 });

        const cancelled = handler({
            ...createEnvelope('accountData', {
                kind: 'request',
                operation,
            }),
            sequence: 9,
        });
        await vi.waitFor(() => expect(settleOperation).toBeTypeOf('function'));
        expect(observedSignal?.aborted).toBe(false);

        await expect(handler({
            ...createEnvelope('accountData', {
                kind: 'cancel',
                requestSequence: 9,
            }),
            sequence: 10,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 10 });
        expect(observedSignal?.aborted).toBe(true);

        settleOperation?.(response);
        await expect(cancelled).resolves.toMatchObject({ kind: 'ack', requestSequence: 9 });

        const completed = handler({
            ...createEnvelope('accountData', {
                kind: 'request',
                operation,
            }),
            sequence: 11,
        });
        await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(2));
        settleOperation?.(response);
        await expect(completed).resolves.toMatchObject({
            kind: 'result',
            requestSequence: 11,
            payload: response,
        });

        publishChange?.({ kind: 'change', queryId: 'query_1' });
        expect(postToFrame).toHaveBeenLastCalledWith(expect.objectContaining({
            direction: 'hostToFrame',
            kind: 'accountData',
            identity: canonicalIdentity,
            payload: { kind: 'change', queryId: 'query_1' },
        }));

        const disposed = handler({
            ...createEnvelope('accountData', {
                kind: 'request',
                operation,
            }),
            sequence: 12,
        });
        await vi.waitFor(() => expect(handle).toHaveBeenCalledTimes(3));
        handler.dispose();
        expect(observedSignal?.aborted).toBe(true);
        expect(dispose).toHaveBeenCalledTimes(1);
        settleOperation?.(response);
        await expect(disposed).resolves.toMatchObject({ kind: 'ack', requestSequence: 12 });
    });

    it('uses the existing ready acknowledgement to advertise whether this mounted bridge can serve Collection UI-query', async () => {
        const withoutData = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame: vi.fn(),
        });
        const withData = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame: vi.fn(),
            createAccountDataBridge: () => ({
                handle: async () => ({
                    kind: 'closed',
                    queryId: 'query_1',
                }),
                dispose: () => {},
            }),
        });

        await expect(withoutData({ ...createEnvelope('ready', { ready: true }), sequence: 8 }))
            .resolves.toMatchObject({
                kind: 'ack',
                payload: {
                    accepted: true,
                    capabilities: { accountData: false },
                },
            });
        await expect(withData({ ...createEnvelope('ready', { ready: true }), sequence: 8 }))
            .resolves.toMatchObject({
                kind: 'ack',
                payload: {
                    accepted: true,
                    capabilities: { accountData: true },
                },
            });
    });

    it('delivers terminal disconnect after currentness closes while suppressing a late Collection result', async () => {
        let current = true;
        let observedSignal: AbortSignal | undefined;
        let settleOperation: ((value: PluginHostedWebAccountDataBridgeResponseV1) => void) | undefined;
        let publishChange: ((change: PluginHostedWebAccountDataBridgeChangeV1) => void) | undefined;
        const postToFrame = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame,
            isCurrent: () => current,
            createAccountDataBridge: ({ publish }) => {
                publishChange = publish;
                return {
                    handle: (_operation, options) => new Promise<PluginHostedWebAccountDataBridgeResponseV1>((resolve) => {
                        observedSignal = options?.signal;
                        settleOperation = resolve;
                    }),
                    dispose: () => {},
                };
            },
        });
        const operation: PluginHostedWebAccountDataBridgeOperationV1 = {
            kind: 'open',
            collectionId: 'tasks',
            uiQueryId: 'open',
            parameters: { status: 'open' },
        };
        const response: PluginHostedWebAccountDataBridgeResponseV1 = {
            kind: 'snapshot',
            queryId: 'query_1',
            snapshot: { status: 'ready', rows: [], hasMore: false },
        };

        await handler({ ...createEnvelope('ready', { ready: true }), sequence: 8 });
        postToFrame.mockClear();
        const pending = handler({
            ...createEnvelope('accountData', {
                kind: 'request',
                operation,
            }),
            sequence: 9,
        });
        await vi.waitFor(() => expect(settleOperation).toBeTypeOf('function'));

        current = false;
        publishChange?.({ kind: 'change', queryId: 'query_1' });
        expect(postToFrame).not.toHaveBeenCalled();
        handler.dispose();

        expect(observedSignal?.aborted).toBe(true);
        expect(postToFrame).toHaveBeenCalledWith(expect.objectContaining({
            direction: 'hostToFrame',
            kind: 'hostApi',
            payload: expect.objectContaining({
                kind: 'disconnected',
                reason: 'host_api_handler_disposed',
            }),
        }));

        settleOperation?.(response);
        await expect(pending).resolves.toMatchObject({ kind: 'ack', requestSequence: 9 });
        expect(postToFrame).toHaveBeenCalledTimes(1);
    });

    it('rejects a duplicate Collection outer sequence without replacing the first cancellation owner', async () => {
        let firstSignal: AbortSignal | undefined;
        let settleFirst: ((value: PluginHostedWebAccountDataBridgeResponseV1) => void) | undefined;
        let callCount = 0;
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['context'],
            },
            postToFrame: vi.fn(),
            createAccountDataBridge: () => ({
                handle: (_operation, options) => {
                    callCount += 1;
                    if (callCount === 1) {
                        firstSignal = options?.signal;
                        return new Promise<PluginHostedWebAccountDataBridgeResponseV1>((resolve) => {
                            settleFirst = resolve;
                        });
                    }
                    return Promise.resolve({
                        kind: 'snapshot',
                        queryId: 'query_2',
                        snapshot: { status: 'ready', rows: [], hasMore: false },
                    });
                },
                dispose: () => {},
            }),
        });
        const operation: PluginHostedWebAccountDataBridgeOperationV1 = {
            kind: 'open',
            collectionId: 'tasks',
            uiQueryId: 'open',
            parameters: { status: 'open' },
        };

        await handler({ ...createEnvelope('ready', { ready: true }), sequence: 8 });
        const first = handler({
            ...createEnvelope('accountData', { kind: 'request', operation }),
            sequence: 9,
        });
        await vi.waitFor(() => expect(settleFirst).toBeTypeOf('function'));

        await expect(handler({
            ...createEnvelope('accountData', { kind: 'request', operation }),
            sequence: 9,
        })).resolves.toMatchObject({
            kind: 'error',
            payload: {
                code: 'invalid_payload',
                diagnostics: ['hosted_web_duplicate_request_sequence'],
            },
        });
        expect(callCount).toBe(1);
        expect(firstSignal?.aborted).toBe(false);

        await expect(handler({
            ...createEnvelope('accountData', {
                kind: 'cancel',
                requestSequence: 9,
            }),
            sequence: 10,
        })).resolves.toMatchObject({ kind: 'ack', requestSequence: 10 });
        expect(firstSignal?.aborted).toBe(true);

        settleFirst?.({
            kind: 'snapshot',
            queryId: 'query_1',
            snapshot: { status: 'ready', rows: [], hasMore: false },
        });
        await expect(first).resolves.toMatchObject({ kind: 'ack', requestSequence: 9 });
    });

    it('acks ready bridge messages without exposing the authoritative surface context', async () => {
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest: vi.fn(),
        });

        const response = await handler(createEnvelope('ready', { ready: true }));
        expect(response).toMatchObject({
            kind: 'ack',
            requestSequence: 7,
            identity: canonicalIdentity,
            payload: {
                accepted: true,
            },
        });
        expect(response.payload).not.toHaveProperty('surface');
    });

    it('types duplicate ready bridge messages without recording a new ready transition', async () => {
        const readyStates: string[] = [];
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest: async () => null,
            onReadyStateChange: (state) => readyStates.push(state.state),
        });

        await expect(handler(createEnvelope('ready', { ready: true }))).resolves.toMatchObject({
            kind: 'ack',
            payload: {
                readyState: 'recorded',
            },
        });
        await expect(handler(createEnvelope('ready', { ready: true }))).resolves.toMatchObject({
            kind: 'ack',
            payload: {
                readyState: 'duplicate',
            },
        });
        expect(readyStates).toEqual(['ready']);
    });

    it('returns a typed stale-surface error for ready messages bound to another mount', async () => {
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest: vi.fn(),
        });

        await expect(handler({
            ...createEnvelope('ready', { ready: true }),
            identity: { ...canonicalIdentity, instanceId: 'instance-other' },
        })).resolves.toMatchObject({
            kind: 'error',
            requestSequence: 7,
            payload: {
                code: 'stale_surface',
            },
        });
    });

    it('publishes only valid intrinsic-height reports without dispatching host API requests', async () => {
        const handleRequest = vi.fn();
        const onHeightChanged = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest,
            onHeightChanged,
        });

        await expect(handler(createEnvelope('heightChanged', { height: 320 }))).resolves.toMatchObject({
            kind: 'ack',
            requestSequence: 7,
            payload: { accepted: true },
        });
        expect(onHeightChanged).toHaveBeenCalledOnce();
        expect(onHeightChanged).toHaveBeenCalledWith(320);
        expect(handleRequest).not.toHaveBeenCalled();

        await expect(handler(createEnvelope('heightChanged', { height: Number.NaN }))).resolves.toMatchObject({
            kind: 'error',
            requestSequence: 7,
            payload: { code: 'invalid_payload' },
        });
        await expect(handler(createEnvelope('heightChanged', { height: -1 }))).resolves.toMatchObject({
            kind: 'error',
            requestSequence: 7,
            payload: { code: 'invalid_payload' },
        });
        expect(onHeightChanged).toHaveBeenCalledOnce();
    });

    it('rejects a predecessor direct host-method bridge envelope without bypassing negotiation', async () => {
        const handleRequest = vi.fn(async () => ({ state: 'available' }));
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest,
        });

        await expect(handler(createEnvelope(
            'readResource' as PluginHostedWebBridgeEnvelopeV1['kind'],
            { resource: { kind: 'session' } },
        ))).resolves.toMatchObject({
            kind: 'error',
            requestSequence: 7,
            payload: { code: 'unsupported_method' },
        });
        expect(handleRequest).not.toHaveBeenCalled();
    });

    it('EU-5a: carries openSurface launch input to the real mounted host and returns its typed rejection', async () => {
        const {
            PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1,
        } = await import('@happier-dev/protocol/plugins/ui');
        const opened: unknown[] = [];
        // The REAL mounted host API, so the bridge is composed with the same
        // parser the React Native transport reaches — nothing here hand-builds
        // the neighbour's contract.
        const hostApi = createPluginSurfaceActionHostApi({
            surfaceContext: surface,
            openSurface: (request) => {
                opened.push(request);
                return { ok: true };
            },
        });
        expect(hostApi.installedMethods).toContain('openSurface');
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest: hostApi.handleRequest,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: hostApi.installedMethods,
            },
        });

        await handler(createEnvelope('ready', { ready: true }));

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'negotiate',
            identity: canonicalIdentity,
            apiRange: '^1.0.0',
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'negotiated', methods: expect.arrayContaining(['openSurface']) },
        });

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'req-open-1',
            method: 'openSurface',
            payload: {
                destination: { pluginId: 'acme.preview', localId: 'detail' },
                input: { itemId: 'item-7' },
                subPath: '/review//item-7/',
            },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'result', requestId: 'req-open-1', method: 'openSurface' },
        });
        expect(opened).toEqual([
            {
                destination: { pluginId: 'acme.preview', localId: 'detail' },
                input: { itemId: 'item-7' },
                subPath: 'review/item-7',
            },
        ]);

        // An oversize launch input is refused at the single bounded owner and the
        // refusal reaches the hosted surface as a typed wire error — it is never
        // truncated into a shorter, valid-looking argument.
        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'req-open-2',
            method: 'openSurface',
            payload: {
                destination: { pluginId: 'acme.preview', localId: 'detail' },
                input: { blob: 'x'.repeat(PLUGIN_UI_LAUNCH_INPUT_MAX_UTF8_BYTES_V1) },
            },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: { kind: 'error', requestId: 'req-open-2', error: { code: 'invalid_payload' } },
        });
        expect(opened).toHaveLength(1);
    });

    it('rejects the retired predecessor bridge spellings', async () => {
        const handleRequest = vi.fn();
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest,
        });

        for (const retired of ['requestSessionResource', 'requestHostAction', 'copy', 'logDiagnostic']) {
            await expect(handler(createEnvelope(
                retired as PluginHostedWebBridgeEnvelopeV1['kind'],
                { probe: retired },
            ))).resolves.toMatchObject({
                kind: 'error',
                payload: { code: 'unsupported_method' },
            });
        }
        expect(handleRequest).not.toHaveBeenCalled();
    });

    it('makes a retired bridge handler unavailable before a stale frame listener can dispatch', async () => {
        const handleRequest = vi.fn(async () => ({ accepted: true }));
        const handler = createPluginHostedWebHostApiBridgeHandler({
            surface,
            requestIdPrefix: 'hosted-web',
            identity: canonicalIdentity,
            handleRequest,
            canonicalHostApi: {
                identity: canonicalIdentity,
                surface: canonicalSurface,
                methods: ['readResource'],
            },
        });

        await handler(createEnvelope('ready', { ready: true }));
        handler.dispose();

        await expect(handler(createEnvelope('hostApi', {
            wireVersion: 1,
            kind: 'request',
            identity: canonicalIdentity,
            requestId: 'retired-request',
            method: 'readResource',
            payload: { resource: { kind: 'session' } },
        }))).resolves.toMatchObject({
            kind: 'result',
            payload: {
                kind: 'disconnected',
                reason: 'host_api_handler_disposed',
            },
        });
        expect(handleRequest).not.toHaveBeenCalled();
    });

    it('trusts host-constructed outgoing envelopes without redundant Zod re-parsing while validating untrusted guest ingress', async () => {
        const protocolUi = await import('@happier-dev/protocol/plugins/ui');
        const hostMsgSpy = vi.spyOn(protocolUi.PluginHostedWebBridgeHostMessageEnvelopeV1Schema, 'safeParse');
        const responseSpy = vi.spyOn(protocolUi.PluginHostedWebBridgeResponseEnvelopeV1Schema, 'parse');
        const wireParseSpy = vi.spyOn(protocolUi.PluginUiHostApiWireEnvelopeV1Schema, 'parse');
        const postToFrame = vi.fn();
        try {
            const handler = createPluginHostedWebHostApiBridgeHandler({
                surface,
                requestIdPrefix: 'hosted-web',
                identity: canonicalIdentity,
                handleRequest: async () => ({ accepted: true }),
                canonicalHostApi: {
                    identity: canonicalIdentity,
                    surface: canonicalSurface,
                    methods: ['context', 'watchContext', 'watchComposer'],
                },
                postToFrame,
                bootstrap: { frameOrigin: 'https://preview.happier.test' },
            });

            await handler(createEnvelope('ready', { ready: true }));
            await handler(createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'subscribe',
                identity: canonicalIdentity,
                requestId: 'sub-ctx-req',
                subscriptionId: 'sub-ctx',
                method: 'watchContext',
            }));
            await handler(createEnvelope('hostApi', {
                wireVersion: 1,
                kind: 'subscribe',
                identity: canonicalIdentity,
                requestId: 'sub-comp-req',
                subscriptionId: 'sub-comp',
                method: 'watchComposer',
            }));
            handler.pushSurfaceContext({ ...canonicalSurface, updated: true }, { active: true });
            for (let i = 0; i < 5; i += 1) {
                handler.publishComposerSubscriptionEvent({
                    subscriptionId: 'sub-comp',
                    snapshot: {
                        version: 1,
                        composerRef: { kind: 'session', sessionId: 'session-1' },
                        text: `draft-${i}`,
                        selection: { start: 0, end: 0 },
                        attachments: [],
                        capabilities: { canSend: true, canAttach: false },
                        updatedAtMs: 1000 + i,
                    } as never,
                });
            }

            expect(hostMsgSpy).toHaveBeenCalledTimes(0);
            expect(responseSpy).toHaveBeenCalledTimes(0);
            expect(wireParseSpy).toHaveBeenCalledTimes(0);

            // Untrusted guest ingress must still be strictly validated and rejected on invalid wire payloads.
            await expect(handler(createEnvelope('hostApi', {
                wireVersion: 999,
                kind: 'invalid_kind',
            }))).resolves.toMatchObject({
                kind: 'error',
                payload: { code: 'invalid_payload' },
            });
        } finally {
            hostMsgSpy.mockRestore();
            responseSpy.mockRestore();
            wireParseSpy.mockRestore();
        }
    });

});
