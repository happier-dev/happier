import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { AUTHORITY_CEILING_HEADER_V1 } from '@happier-dev/protocol/actions/invocationAuthority';
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { mountedRenderMethodV1, MountedRenderRequestV1Schema, type MountedRenderResponseV1 } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { readMachineResourcesPolicyV1SnapshotFromMetadata } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { ActionRequestAttributionV1Schema } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID, runDesignRenderAction } from '@happier-dev/plugins-design';
import { ARTIFACT_UPLOAD_PATH_V1, decodeArtifactUploadMetadataV1 } from '@happier-dev/transfers';
import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../../../../../../packages/plugins/design/src/artifacts/designPackageV1';
import { createDaemonRuntimeActionExecutor } from '../../runtimeActionExecutor';
import { createMountedRenderReverseDispatcher } from '../automation/reverseDispatch';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { bindDaemonDesignRenderAction, createDaemonDesignRenderRoute } from './designRenderRoute';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';
import * as persistence from '@/persistence';
import { createTargetActionInvocationRegistry } from '@/plugins/runtime/invocation/targetActionRegistry';
import { createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import type { PluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createSessionImageMediaWriter } from '@/session/media/createSessionImageMediaWriter';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';

const managedRuntimeHome = process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME;
vi.mock('@/configuration', async importOriginal => {
    const config = await importOriginal<typeof import('@/configuration')>();
    return { ...config, configuration: {
        ...config.configuration,
        happyHomeDir: process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME ?? config.configuration.happyHomeDir,
    } };
});

const input = {
    ref: { serverId: 'home', artifactId: 'pricing' }, revision: { headerVersion: 2, bodyVersion: 2 },
    frameId: 'frame', frameRevision: 2, viewportId: 'phone', modeId: 'light',
    nodeIds: ['title'], properties: ['color'],
};
const work = {
    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
    nodes: { frame: { kind: 'frame', title: 'Pricing', children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 2, stylesheet: '.title { color: red }', styles: {},
        layerTree: { roots: ['title'], nodes: { title: { kind: 'element', tag: 'h1', namespace: 'html',
            styles: {}, attributes: { class: 'title' }, children: [] } } } } },
    viewports: [{ id: 'phone', name: 'Phone', width: 390, height: 844 }, { id: 'square', name: 'Square', width: 256, height: 256 }], themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: {} }], assets: [],
};
const observation = { nodes: [], missingNodeIds: [], unsupportedProperties: [], unavailableFonts: [] };
const stale = { v: 1, status: 'unavailable', reason: 'stale_renderer' } as const;
const fixture = () => ({
    requesterAccountId: 'requester', signal: new AbortController().signal,
    reverse: vi.fn(async (): Promise<MountedRenderResponseV1> => stale),
    open: vi.fn(async () => ({ artifact: { artifactId: 'pricing', header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1 },
        revision: input.revision, body: JSON.stringify(work) } })),
    openRepo: vi.fn(async () => { throw new Error('Artifact styles use the Artifact store'); }),
    render: vi.fn(async () => ({ ok: true as const, observations: [{ kind: 'styles' as const, observation }] })),
    persist: vi.fn(async () => { throw new Error('Styles must not write an image'); }),
});

describe('Design render Actions', () => {
    it('keeps the plugin handler for a separately registered source with the Design ID', () => {
        const handler = bindDaemonDesignRenderAction(async () => null, {
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.stylesRead,
            sourceCustody: { kind: 'development', registeredRootId: join(tmpdir(), 'authored', 'packages', 'plugins', 'design') },
        });
        expect(handler).toBeUndefined();
    });

    it('uses the exact ready renderer before opening content or starting Chromium', async () => {
        const effects = fixture();
        const { nodeIds: _nodeIds, properties: _properties, ...target } = input;
        effects.reverse.mockResolvedValue({ v: 1, status: 'rendered', target, requesterAccountId: 'requester',
            viewport: { width: 390, height: 844 }, engine: 'webkit', observation: { kind: 'styles', observation } });
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.stylesRead, input, effects)).resolves.toMatchObject({
            placement: 'mounted', engine: 'webkit', viewport: { width: 390, height: 844 }, observation,
        });
        expect(effects.open).not.toHaveBeenCalled();
        expect(effects.render).not.toHaveBeenCalled();
    });

    it('checks one observed image at the requested export scale', async () => {
        const effects = fixture();
        const { nodeIds: _nodeIds, properties: _properties, ...target } = input;
        effects.reverse.mockResolvedValue({ v: 1, status: 'rendered', target, requesterAccountId: 'requester',
            viewport: { width: 390, height: 844 }, engine: 'webkit', observation: { kind: 'lint/geometry', nodes: [{
                nodeId: 'image', bounds: { x: 0, y: 0, width: 100, height: 100 },
                image: { width: 100, height: 100, hasAlt: true },
            }] } });
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.lint, target, effects)).resolves.toMatchObject({ issues: [] });
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.lint, { ...target, scale: 3 }, effects)).resolves.toMatchObject({
            issues: [{ code: 'low_resolution_image', frameId: 'frame', nodeId: 'image', severity: 'warning' }],
        });
    });

    it('prints the exact ordered viewports in one managed Chromium operation', async () => {
        const { nodeIds: _nodeIds, properties: _properties, ...target } = input;
        const second = { frameId: target.frameId, frameRevision: target.frameRevision, viewportId: 'square', modeId: target.modeId };
        const render: Parameters<typeof runDesignRenderAction>[2]['render'] = async frames => {
            expect(frames).toHaveLength(1);
            const frame = frames[0];
            expect(frame?.operation).toEqual({ kind: 'pdf', allPages: true });
            const html = frame && 'html' in frame ? frame.html : '';
            const phone = html.indexOf('size:390px 844px');
            const square = html.indexOf('size:256px 256px');
            expect(phone).toBeGreaterThan(-1);
            expect(square).toBeGreaterThan(phone);
            return { ok: true, observations: [{ kind: 'pdf', pdfBase64: 'JVBERg==' }] };
        };
        const effects = { ...fixture(), render: vi.fn(render) };
        const capture = { ...target, format: 'pdf', pages: [second] };
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.screenshot, capture, effects)).resolves.toMatchObject({ pdfBase64: 'JVBERg==' });
        expect(effects.open).toHaveBeenCalledTimes(1);
        effects.render.mockClear();
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.screenshot,
            { ...capture, pages: [{ ...second, frameRevision: 1 }] }, effects)).rejects.toMatchObject({ code: 'stale_renderer' });
        expect(effects.render).not.toHaveBeenCalled();
    });

    it('compiles the exact requested layer identity only when an implicit mount is stale', async () => {
        const effects = fixture();
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.stylesRead, input, effects)).resolves.toMatchObject({
            placement: 'daemon', engine: 'chromium', revision: input.revision, observation,
        });
        expect(effects.render).toHaveBeenCalledWith([expect.objectContaining({ html: expect.stringContaining('data-sc-layer="title"'),
            viewport: { width: 390, height: 844 }, operation: { kind: 'styles', nodeIds: ['title'], properties: ['color'] } })]);
    });

    it('preserves selected renderer failures and missing cross-Account custody before launching', async () => {
        const selected = fixture();
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.stylesRead, { ...input, clientId: 'selected-client' }, selected))
            .rejects.toMatchObject({ code: 'stale_renderer' });
        expect(selected.open).not.toHaveBeenCalled();
        const crossAccount = { ...fixture(), open: vi.fn(async () => null) };
        await expect(runDesignRenderAction(DESIGN_ACTION_IDS.stylesRead, input, crossAccount))
            .rejects.toMatchObject({ code: 'design_content_unavailable' });
        expect(crossAccount.render).not.toHaveBeenCalled();
    });
});

it.each([
    { turn: 'the owner’s own', accountId: 'design-owner', mounted: true },
    { turn: 'a contributor’s', accountId: 'contributor', mounted: false },
])('mounts a Design render in the owner’s App only on the Session owner’s own turn ($turn turn)', async ({ accountId, mounted }) => {
    const owner = 'design-owner';
    const sessionId = 'design-session';
    const reverse = vi.fn(async (): Promise<MountedRenderResponseV1> => stale);
    const route = createDaemonDesignRenderRoute({
        credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.signature`, encryption: null },
        serverId: 'home', serverHttpBaseUrl: 'http://127.0.0.1:9', reverse,
        sessionImages: createSessionImageMediaWriter({ workingDirectory: tmpdir(), storage: 'daemon',
            pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
        readSessionAccountId: () => owner,
        render: async () => ({ ok: true as const, observations: [{ kind: 'styles' as const, observation }] }),
    });
    const invocation = { signal: new AbortController().signal } as Parameters<typeof route>[2];
    await route(DESIGN_ACTION_IDS.stylesRead, input, invocation, {
        surface: 'agent', authority: 'account_automation', runtimeAccountId: owner,
        actionCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 },
        actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({
            requestRef: 'admitted-turn', requester: { serverId: 'home', accountId },
            persona: { serverId: 'home', sessionId }, origin: null,
        }),
    }).catch(() => undefined);
    expect(reverse).toHaveBeenCalledTimes(mounted ? 1 : 0);
});

it('draws an earlier version of a design that was saved again since', async () => {
    const owner = 'design-owner';
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.signature`;
    // Each save moves both versions on. The earlier body stays, and it names no title version of its own.
    const row = { id: input.ref.artifactId, ownerAccountId: owner, access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        body: encodePlainArtifactStoredContent({ body: 'a later version' }), headerVersion: 3, bodyVersion: 3,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    const home = createServer((request, response) => {
        const document = request.url === '/v1/artifacts/pricing' ? row
            : request.url === '/v1/artifacts/pricing/revisions/2' ? { bodyVersion: 2, createdAt: 1, sizeBytes: 1,
                body: encodePlainArtifactStoredContent({ body: JSON.stringify(work) }) }
            : request.url === '/v1/account/encryption' ? { mode: 'plain', updatedAt: 1 } : undefined;
        response.writeHead(document ? 200 : 404, { 'Content-Type': 'application/json' }).end(document && JSON.stringify(document));
    }).listen(0, '127.0.0.1');
    try {
        await once(home, 'listening');
        const address = home.address();
        if (!address || typeof address === 'string') throw new Error('Expected a local Home');
        const render = vi.fn(async () => ({ ok: true as const, observations: [{ kind: 'styles' as const, observation }] }));
        const route = createDaemonDesignRenderRoute({ credentials: { token, encryption: null },
            serverId: 'home', serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, reverse: async () => stale,
            sessionImages: createSessionImageMediaWriter({ workingDirectory: tmpdir(), storage: 'daemon',
                pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
            readSessionAccountId: () => owner, render });
        const draw = (headerVersion: number) => route(DESIGN_ACTION_IDS.stylesRead,
            { ...input, revision: { headerVersion, bodyVersion: 2 } },
            { signal: new AbortController().signal } as Parameters<typeof route>[2], {
                surface: 'agent', authority: 'account_automation', runtimeAccountId: owner,
                actionCaller: { kind: 'session', sessionId: 'design-session', starterDepth: 0, turnDepth: 0 },
            });
        await expect(draw(2)).resolves.toMatchObject({ placement: 'daemon', revision: { bodyVersion: 2 } });
        expect(render).toHaveBeenCalledTimes(1);
        // A version this Home doesn't have yet is still refused.
        await expect(draw(4)).rejects.toMatchObject({ code: 'stale_renderer' });
        expect(render).toHaveBeenCalledTimes(1);
    } finally { home.close(); }
});

it('executes a source-admitted Design render against the canonical mount when CLI input uses its local profile', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-design-render-source-'));
    const owner = 'design-owner';
    const { nodeIds: _nodeIds, properties: _properties, ...localTarget } = input;
    const profileId = localTarget.ref.serverId;
    const canonicalHome = 'srv_design_render';
    const serverUrl = 'https://design-render.example.test';
    const readSettings = persistence.readSettingsWithServerProfileObservations;
    const settings = vi.spyOn(persistence, 'readSettingsWithServerProfileObservations').mockImplementation(async () => {
        const base = await readSettings();
        return { ...base, servers: { ...base.servers, [profileId]: { id: profileId, name: 'Design render', serverUrl,
            webappUrl: serverUrl, createdAt: 1, updatedAt: 1, homeConnectionDescriptorAuthority: 'exact',
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: canonicalHome, canonicalServerUrl: serverUrl,
                revision: 1, endpoints: [{ kind: 'https', url: serverUrl }] },
        } } };
    });
    const target = { ...localTarget, ref: { ...localTarget.ref, serverId: canonicalHome } };
    const viewport = { width: 390, height: 844 };
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2QAAAAASUVORK5CYII=', 'base64');
    let upload: { bytes: Buffer; id: string } | undefined;
    const home = createServer(async (request, response) => {
        response.setHeader('content-type', 'application/json');
        if (request.url === '/v1/account/encryption') {
            response.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        } else if (request.method === 'POST' && request.url === ARTIFACT_UPLOAD_PATH_V1) {
            const chunks: Buffer[] = [];
            for await (const chunk of request) chunks.push(Buffer.from(chunk));
            const frame = Buffer.concat(chunks);
            const newline = frame.indexOf(10);
            const metadata = decodeArtifactUploadMetadataV1(frame.subarray(0, newline));
            upload = { bytes: frame.subarray(newline + 1), id: metadata.artifactId };
            response.end(JSON.stringify({ id: upload.id, headerVersion: 1, bodyVersion: 1 }));
        } else {
            response.writeHead(404).end();
        }
    }).listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Artifact fixture did not listen.');
    const reverse = createMountedRenderReverseDispatcher({ getMachineClient: () => ({
        async callConnectedClientRpc(method, request, options) {
            if (method !== mountedRenderMethodV1({ requesterAccountId: owner, target })) {
                return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            }
            const renderRequest = MountedRenderRequestV1Schema.parse(request);
            expect(renderRequest.target).toEqual(target);
            expect(options.principalAccountId).toBe(owner);
            const rendered = renderRequest.operation.kind === 'lint/geometry'
                ? { kind: 'lint/geometry', nodes: [] } as const
                : renderRequest.operation.kind === 'screenshot' ? { kind: 'screenshot', pngBase64: png.toString('base64') } as const
                : { kind: 'styles', observation } as const;
            return { ok: true, result: { v: 1, status: 'rendered', target, requesterAccountId: owner,
                viewport, engine: 'webkit', observation: rendered } };
        },
    }) });
    const route = createDaemonDesignRenderRoute({
        credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: owner })).toString('base64url')}.signature`, encryption: null },
        serverId: profileId, serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, reverse,
        sessionImages: createSessionImageMediaWriter({ workingDirectory: directory, storage: 'daemon',
            pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
        readSessionAccountId: () => owner,
        render: async () => { throw new Error('The mounted renderer already answered'); },
    });
    const execute = createDaemonRuntimeActionExecutor({ env: {}, resolveServerFeaturesSnapshot: () => undefined,
        resolveRouteOwners: () => ({ designRender: route }),
    });
    let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    try {
        runtime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: directory, runtimeOptions: {
            pluginIds: [DESIGN_PLUGIN_ID], runtimeActionExecute: execute,
        } });
        expect(runtime.registry.readPluginSourceCustody?.(DESIGN_PLUGIN_ID)).toMatchObject({ kind: 'development' });
        const invoke = (serverId: string) => runtime!.registry.targetActionInvocations.invoke({
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.stylesRead,
            input: { ...input, ref: { ...input.ref, serverId }, clientId: 'selected-client' }, surface: 'cli',
            approvalContext: { surface: 'cli', authority: 'account_automation', runtimeAccountId: owner },
        });
        const expected = { status: 'executed', value: { ref: target.ref, placement: 'mounted', engine: 'webkit', viewport, observation } };
        const portable = await invoke(canonicalHome);
        expect(portable, JSON.stringify(portable)).toMatchObject(expected);
        const result = await invoke(profileId);
        expect(result, JSON.stringify(result)).toMatchObject({ ...expected, value: { ...expected.value, ref: localTarget.ref } });
        expect(await invoke('srv_other_home')).toMatchObject({ status: 'failed', code: 'design_home_mismatch' });
        const lint = await runtime.registry.targetActionInvocations.invoke({
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.lint,
            input: { ...localTarget, clientId: 'selected-client' }, surface: 'cli',
            approvalContext: { surface: 'cli', authority: 'account_automation', runtimeAccountId: owner },
        });
        expect(lint, JSON.stringify(lint)).toMatchObject({ status: 'executed', value: {
            ref: localTarget.ref, placement: 'mounted', summary: { errors: 0, warnings: 0 }, issues: [],
        } });
        const screenshot = (surface: 'agent' | 'ui', destination?: 'artifact') => runtime!.registry.targetActionInvocations.invoke({
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.screenshot, surface, sessionId: 'design-session',
            invocationAuthority: surface === 'ui' ? 'present_user' : 'account_automation',
            input: { ...localTarget, clientId: 'selected-client', ...(destination ? { destination } : {}) },
            approvalContext: { surface, authority: surface === 'ui' ? 'present_user' : 'account_automation',
                runtimeAccountId: owner, defaultSessionId: 'design-session',
                ...(surface === 'agent' ? { actionCaller: { kind: 'session', sessionId: 'design-session', starterDepth: 0, turnDepth: 0 } } : {}) },
        });
        const unattended = await screenshot('agent', 'artifact');
        expect(unattended, JSON.stringify(unattended)).toMatchObject({ status: 'unavailable',
            code: 'plugin_action_current_intent_unavailable', actionHandlerInvocation: 'notStarted',
        });
        expect(upload).toBeUndefined();
        const preview = await runtime.registry.targetActionInvocations.invoke({
            pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.screenshot, surface: 'ui',
            invocationAuthority: 'present_user', input: { ...localTarget, clientId: 'selected-client' },
            approvalContext: { surface: 'ui', authority: 'present_user', runtimeAccountId: owner },
        });
        expect(preview, JSON.stringify(preview)).toMatchObject({ status: 'executed', value: {
            placement: 'mounted', pngBase64: png.toString('base64'), width: 390, height: 844,
        } });
        expect(preview).not.toHaveProperty('value.imageRef');
        expect(upload).toBeUndefined();
        const sessionCapture = await screenshot('ui');
        expect(sessionCapture, JSON.stringify(sessionCapture)).toMatchObject({ status: 'executed', value: {
            imageRef: { file: { sessionId: 'design-session', mimeType: 'image/png' } },
            designCheck: { action: DESIGN_ACTION_IDS.lint, input: localTarget },
        } });
        const saved = await screenshot('ui', 'artifact');
        expect(saved, JSON.stringify(saved)).toMatchObject({ status: 'executed', value: {
            artifactRef: { artifactId: upload?.id, revision: { headerVersion: 1, bodyVersion: 1 } },
            mime: 'image/png', digest: createHash('sha256').update(png).digest('hex'), byteSize: png.byteLength,
        } });
        expect(upload?.bytes).toEqual(png);
    } finally {
        settings.mockRestore();
        try { await runtime?.dispose(); }
        finally {
            await new Promise<void>(resolve => home.close(() => resolve()));
            await rm(directory, { recursive: true, force: true });
        }
    }
});

it.skipIf(!managedRuntimeHome)('routes the admitted Session requester through mounted styles, retained content and managed Chromium', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-design-render-'));
    const profiles = createBrowserProfileStore({ storageRootDirectory: directory,
        partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: directory }) });
    const runtime = await createProductBrowserSidecarControlAdapterFactory({
        profileStore: profiles,
        readMachineResourcesPolicy: () => readMachineResourcesPolicyV1SnapshotFromMetadata({
            metadata: { resourcesPolicyV1: { v: 1, processes: { browserMaxConcurrent: 1 } } },
            metadataVersion: 1, hasContentKey: true,
        }),
        ...(process.env.HAPPIER_TEST_FINITE_RENDER_NO_SANDBOX === '1' ? { createLaunchOwnerFactory: options =>
            createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...options, spawnProcess: (file, args) =>
                spawn(file, [...args, '--no-sandbox'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }) }) } : {}),
    })({ machineId: 'render-machine' });
    const owner = 'design-owner';
    const token = 'fixture.' + Buffer.from(JSON.stringify({ sub: owner })).toString('base64url') + '.signature';
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR2QAAAAASUVORK5CYII=', 'base64');
    const snapshot = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [
        { assetId: 'logo', mime: 'image/png', bytes: png },
    ] });
    const blob = { blobId: '11111111-1111-4111-8111-111111111111', mime: DESIGN_PACKAGE_MIME_V1,
        sizeBytes: snapshot.byteLength, sha256: createHash('sha256').update(snapshot).digest('hex') };
    const row = { id: input.ref.artifactId, ownerAccountId: owner, access: 'owner', encryptionMode: 'plain',
        header: encodePlainArtifactStoredContent({ kind: DESIGN_WORK_ARTIFACT_KIND_V1 }),
        body: encodePlainArtifactStoredContent({ body: 'superseding body' }), headerVersion: 2, bodyVersion: 3,
        dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, seq: 1, createdAt: 1, updatedAt: 2 };
    const requested: { path: string; authorization: string | undefined; authority: string | string[] | undefined }[] = [];
    const home = createServer((request, response) => {
        const path = request.url ?? '';
        if (path === '/browser-fixture') {
            response.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><title>Browser fixture</title>');
            return;
        }
        requested.push({ path, authorization: request.headers.authorization, authority: request.headers[AUTHORITY_CEILING_HEADER_V1] });
        if (request.headers.authorization !== `Bearer ${token}`) {
            response.writeHead(401).end();
            return;
        }
        const document = path === '/v1/artifacts/pricing' ? row
            : path === '/v1/artifacts/pricing/revisions/2' ? { bodyVersion: 2,
                body: encodePlainArtifactStoredContent({ body: blob }), sizeBytes: blob.sizeBytes, createdAt: 1 }
            : path === `/v1/artifacts/pricing/blobs/${blob.blobId}` ? { blobId: blob.blobId, content: {
                t: 'plain', v: Buffer.from(snapshot).toString('base64'),
            } }
            : path === '/v1/account/encryption' ? { mode: 'plain', updatedAt: 1 } : undefined;
        if (!document) { response.writeHead(404).end(); return; }
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(document));
    }).listen(0, '127.0.0.1');
    const sourceCustody = { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-design' } } as const;
    let registry: ReturnType<typeof createTargetActionInvocationRegistry> | undefined;
    try {
        await once(home, 'listening');
        const address = home.address();
        if (!runtime.ok || !runtime.renderFiniteBatch || !address || typeof address === 'string') throw new Error('Expected local render boundaries');
        let mounted: 'ready' | 'ambiguous' | 'absent' = 'ready';
        let launches = 0;
        let mountedScreenshotCalls = 0;
        const { nodeIds: _nodeIds, properties: _properties, ...target } = input;
        const reverse = createMountedRenderReverseDispatcher({ getMachineClient: () => ({
            async callConnectedClientRpc(_method, request, options) {
                if (mounted === 'absent' || options.principalAccountId !== owner) return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
                if (mounted === 'ambiguous') return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_AMBIGUOUS,
                    answeringClients: [{ id: 'tab-a', deviceLabel: 'Browser tab A' }, { id: 'tab-b', deviceLabel: 'Browser tab B' }] };
                if (MountedRenderRequestV1Schema.parse(request).operation.kind === 'screenshot') {
                    mountedScreenshotCalls++;
                    return { ok: true, result: { v: 1, status: 'rendered', target, requesterAccountId: owner,
                        viewport: { width: 390, height: 844 }, engine: 'webkit',
                        observation: { kind: 'screenshot', pngBase64: png.toString('base64') } } };
                }
                return { ok: true, result: { v: 1, status: 'rendered', target, requesterAccountId: owner,
                    viewport: { width: 390, height: 844 }, engine: 'webkit', observation: { kind: 'styles', observation } } };
            },
        }) });
        const route = createDaemonDesignRenderRoute({ credentials: { token, encryption: null },
            serverId: target.ref.serverId, serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, reverse,
            sessionImages: createSessionImageMediaWriter({ workingDirectory: directory, storage: 'daemon',
                pathAllowanceRegistry: createTransferPathAllowanceRegistry() }),
            readSessionAccountId: () => owner, render: (frames, signal) => {
                launches++;
                return runtime.renderFiniteBatch!(frames, { signal });
            },
        });
        const execute = createDaemonRuntimeActionExecutor({ env: {}, resolveServerFeaturesSnapshot: () => undefined,
            resolveRouteOwners: () => ({ designRender: route }),
        });
        const occurrenceId = 'installed-design' as PluginRuntimeOccurrenceId;
        registry = createTargetActionInvocationRegistry({
            actions: [DESIGN_ACTION_IDS.stylesRead, DESIGN_ACTION_IDS.screenshot].map(localId => {
                const handler = bindDaemonDesignRenderAction(execute.designRender!, { pluginId: DESIGN_PLUGIN_ID, localId, sourceCustody });
                if (!handler) throw new Error('Expected the bundled Design action handler');
                return { pluginId: DESIGN_PLUGIN_ID, pluginVersion: '0.0.0', occurrenceId, sourceCustody, localId,
                    definition: { id: localId, dangerLevel: 'safe', scopes: ['global', 'session'], surfaces: ['agent'] }, handler };
            }),
            readCurrentPluginOccurrenceId: () => occurrenceId,
            resolveAuthorizationFacts: () => ({ generation: { targetGeneration: occurrenceId, desiredGeneration: occurrenceId,
                appliedGeneration: occurrenceId }, resourceSelections: [], scopedGrants: [], operatingSystemAuthorization: [] }),
            createServices: createUnavailablePluginServicesFactory(),
            resolveHostBinding: createTargetActionHostBindingResolver(),
            readMachineLocalDatabaseAgentLevel: async () => undefined,
        });
        const invoke = (accountId: string, value: typeof target & { format?: 'pdf'; pages?: { frameId: string; frameRevision: number; viewportId: string; modeId: string }[] } = input, localId: string = DESIGN_ACTION_IDS.stylesRead) => registry!.invoke({
            pluginId: DESIGN_PLUGIN_ID, localId, surface: 'agent', input: value, sessionId: 'design-session',
            approvalContext: { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId, defaultSessionId: 'design-session',
                actionCaller: { kind: 'session', sessionId: 'design-session', starterDepth: 0, turnDepth: 0 } },
        });
        const mountedResult = await invoke(owner);
        expect(mountedResult, JSON.stringify(mountedResult)).toMatchObject({
            status: 'executed', value: { placement: 'mounted', engine: 'webkit' },
        });
        expect(requested).toEqual([]);
        expect(launches).toBe(0);
        mounted = 'ambiguous';
        await expect(invoke(owner)).resolves.toMatchObject({ status: 'failed', code: 'client_ambiguous',
            data: { details: { clients: [{ id: 'tab-a' }, { id: 'tab-b' }],
                recovery: { kind: 'choose_client', inputField: 'clientId' } } } });
        expect(requested).toEqual([]);
        expect(launches).toBe(0);
        mounted = 'absent';
        const unattended = await invoke(owner);
        expect(unattended, JSON.stringify(unattended)).toMatchObject({ status: 'executed', value: { placement: 'daemon', engine: 'chromium',
            observation: { nodes: [{ nodeId: 'title', properties: { color: 'rgb(255, 0, 0)' } }] } } });
        expect(requested.map(request => request.path)).toEqual(expect.arrayContaining([
            '/v1/artifacts/pricing/revisions/2', `/v1/artifacts/pricing/blobs/${blob.blobId}`,
        ]));
        expect(requested.every(request => request.authorization === `Bearer ${token}`)).toBe(true);
        expect(requested.filter(request => request.path.startsWith('/v1/artifacts/'))
            .every(request => request.authority === 'account_automation')).toBe(true);
        expect(launches).toBe(1);
        requested.length = 0;
        await expect(invoke(owner, { ...input, revision: { ...input.revision, headerVersion: 3 } }))
            .resolves.toMatchObject({ status: 'failed', code: 'stale_renderer' });
        expect(requested.map(request => request.path)).toEqual(['/v1/artifacts/pricing']);
        expect(launches).toBe(1);
        requested.length = 0;
        await expect(invoke('different-account')).resolves.toMatchObject({ status: 'failed', code: 'design_content_unavailable' });
        expect(requested).toEqual([]);
        expect(launches).toBe(1);
        mounted = 'ready';
        const selected = { ...target, clientId: 'tab-a' };
        await expect(invoke(owner, selected, DESIGN_ACTION_IDS.screenshot))
            .resolves.toMatchObject({ status: 'executed', value: { placement: 'mounted', width: 390, height: 844,
                imageRef: { file: { sessionId: 'design-session', storage: 'daemon', mimeType: 'image/png' } } } });
        expect(mountedScreenshotCalls).toBe(1);
        expect(requested).toEqual([]);
        expect(launches).toBe(1);
        mounted = 'absent';
        const screenshot = await invoke(owner, target, DESIGN_ACTION_IDS.screenshot);
        expect(screenshot, JSON.stringify(screenshot)).toMatchObject({ status: 'executed', value: { placement: 'daemon',
            width: 390, height: 844, imageRef: { width: 390, height: 844,
                file: { sessionId: 'design-session', storage: 'daemon', mimeType: 'image/png' } } } });
        expect(launches).toBe(2);
        const pdf = await invoke(owner, { ...target, format: 'pdf' }, DESIGN_ACTION_IDS.screenshot);
        expect(pdf, JSON.stringify(pdf)).toMatchObject({ status: 'executed', value: {
            placement: 'daemon', mime: 'application/pdf', pdfBase64: expect.stringMatching(/^JVBERi0/u),
        } });
        expect(launches).toBe(3);
        const square = { frameId: target.frameId, frameRevision: target.frameRevision, viewportId: 'square', modeId: target.modeId };
        const multiPage = await invoke(owner, { ...target, format: 'pdf', pages: [square] }, DESIGN_ACTION_IDS.screenshot);
        expect(multiPage, JSON.stringify(multiPage)).toMatchObject({ status: 'executed', value: {
            placement: 'daemon', mime: 'application/pdf', pdfBase64: expect.stringMatching(/^JVBERi0/u),
        } });
        if (multiPage.status !== 'executed') throw new Error('Expected the PDF');
        const pdfText = Buffer.from((multiPage.value as { pdfBase64: string }).pdfBase64, 'base64').toString('latin1');
        expect(pdfText.match(/\/Type\s*\/Page\b/gu)).toHaveLength(2);
        expect(pdfText).toMatch(/\/MediaBox\s*\[0 0 192 192\]/u);
        expect(launches).toBe(4);
        await expect(invoke(owner, { ...target, format: 'pdf', pages: [{ ...square, frameRevision: 20 }] }, DESIGN_ACTION_IDS.screenshot))
            .resolves.toMatchObject({ status: 'failed', code: 'stale_renderer' });
        expect(launches).toBe(4);

        const view = { browserSessionId: 'limit_session', viewId: 'active' };
        await expect(runtime.adapter.dispatchCommand({
            ...view, kind: 'openView', commandId: 'open_limit_session', platform: 'web', focus: false,
            target: { kind: 'externalUrl', targetId: 'fixture', url: `http://127.0.0.1:${address.port}/browser-fixture` },
        })).resolves.toMatchObject({ status: 'dispatched' });
        await expect(invoke(owner)).resolves.toMatchObject({ status: 'failed', code: 'browser_limit_reached',
            message: expect.stringMatching(/1 of 1 browser engines are in use.*retry/i) });
        await expect(runtime.adapter.dispatchCommand({ ...view, kind: 'closeView', commandId: 'close_limit_session' }))
            .resolves.toMatchObject({ status: 'dispatched' });
        await expect(invoke(owner)).resolves.toMatchObject({ status: 'executed', value: {
            placement: 'daemon', engine: 'chromium',
            observation: { nodes: [{ nodeId: 'title', properties: { color: 'rgb(255, 0, 0)' } }] },
        } });
    } finally {
        registry?.dispose();
        try { if (runtime.ok) await runtime.dispose?.(); }
        finally {
            await new Promise<void>(resolve => home.close(() => resolve()));
            await rm(directory, { recursive: true, force: true });
        }
    }
}, 60_000);
