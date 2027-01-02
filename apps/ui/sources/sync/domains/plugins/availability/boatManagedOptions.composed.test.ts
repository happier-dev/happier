import { createServer, request } from 'node:http';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { loadVitestPackageForNodeRequire } from '@/dev/vitestRnShim';
import { PluginAvailabilityActionHttpPathsV1 as paths, PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { QualifiedConnectedAccountProfileV4Schema, QualifiedConnectedAccountCredentialSnapshotV4Schema } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { PLUGIN_ID, PROVISIONER_ID } from '../../../../../../../packages/plugins/machine-boat/src/manifest';
import { ACCOUNT_ID, ACCOUNT_PURPOSE } from '../../../../../../../packages/plugins/machine-boat/src/account';

const packaged = vi.hoisted(() => ({ bytes: new Uint8Array(), external: [] as string[] }));
vi.mock('./generatedBundledPluginUiArtifacts', async () => {
    const { compileUniversalPluginUiCommonJs } = await import('../../../../../../../packages/plugin-sdk/src/ui/build/universalCommonJsCompiler');
    const { packageNameOfSpecifier, readWorkspacePackages, resolveWorkspaceSource } = await import('../../../../../../../packages/cli-common/sourceRuntimeEntries.mjs');
    const { computePluginUiArtifactFileSetSha256DigestV1, computePluginUiArtifactSha256DigestV1,
        PluginUiArtifactsManifestEntryV2Schema } = await import('@happier-dev/protocol/plugins/ui');
    const { projectBundledPluginUiDeclaration, projectBundledPluginUiFirstPaintDeclaration } = await import('../../../../../../cli/scripts/build-owned/bundledPlugins/uiDeclarations.mjs');
    const { PLUGIN_MANIFEST } = await import('../../../../../../../packages/plugins/machine-boat/src/manifest');
    const manifest = PluginPortableReleaseManifestV1Schema.parse(PLUGIN_MANIFEST);
    const action = manifest.contributes.actions.find(action => action.id === 'options');
    if (action?.execution.target !== 'account') throw new Error('Boat options must ship in the App');
    const { artifactId, exportName } = action.execution.account;
    const root = resolve(process.cwd(), '../..');
    const packages = await readWorkspacePackages(root);
    const projectRoot = join(root, 'packages/plugins/machine-boat');
    const { bytes, esbuildVersion, externalSpecifiers } = await compileUniversalPluginUiCommonJs({
        projectRoot, artifactId, entryPath: join(projectRoot, 'src/manifest.ts'),
        requestedExports: [exportName], exportConditions: ['happier-source'],
        resolveSourceImport: specifier => packages.has(packageNameOfSpecifier(specifier))
            ? resolveWorkspaceSource(packages, specifier, { conditions: ['react-native', 'browser'] }) : undefined,
    });
    packaged.bytes = new Uint8Array(bytes);
    packaged.external = [...externalSpecifiers];
    const relativePath = `react-native/${artifactId}/entry.cjs.bundle`;
    const digest = computePluginUiArtifactFileSetSha256DigestV1([{ relativePath, bytes }]);
    const artifactGraph = PluginUiArtifactsManifestEntryV2Schema.parse({ artifactId, tier: 'reactNative',
        entry: relativePath, digest, files: [{ relativePath, digest: computePluginUiArtifactSha256DigestV1(bytes), byteSize: bytes.byteLength }],
        builtWith: { bundler: 'esbuild', version: esbuildVersion }, executable: { exports: [exportName] }, hostUiApiRange: '^1.0.0' });
    const declaration = await projectBundledPluginUiDeclaration({ manifest: PLUGIN_MANIFEST,
        packageName: '@happier-dev/plugins-machine-boat', packageVersion: manifest.version, artifactGraphs: [artifactGraph] });
    return { BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [{ pluginId: manifest.id, releaseVersion: manifest.version,
        artifactId, tier: 'reactNative', digest, artifactGraph, files: [{ relativePath, asset: 1 }] }],
        BUNDLED_PLUGIN_BRAND_MARKS: [], BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
        BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [{ ...await projectBundledPluginUiFirstPaintDeclaration(declaration),
            loadDeclaration: async () => declaration }],
    };
});
vi.mock('expo-asset', () => ({ Asset: { fromModule: () => ({ localUri: 'file:///test-app/boat.bundle', downloadAsync: async () => undefined }) } }));
vi.mock('expo-file-system', () => ({ File: class {
    exists = true;
    bytes = async () => packaged.bytes;
} }));
vi.mock('expo/fetch', async () => (await import('@/dev/testkit/mocks/expoFetch'))
    .createExpoFetchModuleMock((input, init) => providerFetch(input, init)));

const fixture = createProviderSettingsAccountHarness();
const homeId = 'srv_boat_options';
const ref = { service: { pluginId: PLUGIN_ID, localId: ACCOUNT_ID }, accountId: 'my-boat' };
const contribution = { pluginId: PLUGIN_ID, localId: PROVISIONER_ID };
const apiKey = 'boat_synthetic_fixture_key';
const platformResponse = Response;
let loopback: URL;
const requests: { method: string | undefined; path: string | undefined; authorization: string | undefined }[] = [];
let mode: 'connected' | 'offline' | 'refused' | 'redirect' | 'unsupported' = 'connected';
const successfulResponses: Record<string, unknown> = {
    '/api/v1/limits': { ok: true, type: 'limits', sandboxPlanKey: 'basic', sandboxPlanDollars: 20 },
    '/api/v1/saved-snapshots': { ok: true, type: 'snapshots',
        snapshots: [{ name: 'snapshot-one', status: 'ready', sourceSandboxId: 'bx_23456789', createdAt: '2027-01-02T00:00:00Z' }] },
    '/api/v1/sandboxes': { ok: true, type: 'sandboxes',
        sandboxes: [{ id: 'bx_23456789', name: 'Existing sandbox', state: 'idle', labels: { nested: { active: true } } }] },
};
async function providerFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.origin !== 'https://boat.dev') return fixture.home.request(input, init);
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual', credentials: 'omit' });
    expect(init?.body).toBeUndefined();
    if (url.pathname === '/api/v1/limits' && mode === 'unsupported') throw new Error('fetch failed: unsupported HTTP transport');
    return await new Promise((resolveResponse, reject) => {
        const http = request(new URL(url.pathname + url.search, loopback), {
            method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)), signal: init?.signal ?? undefined,
        }, response => {
            const chunks: Buffer[] = [];
            response.on('data', chunk => chunks.push(chunk));
            response.on('error', reject);
            response.on('end', () => resolveResponse(new platformResponse(Buffer.concat(chunks),
                { status: response.statusCode, headers: response.headers as Record<string, string> })));
        });
        http.on('error', error => reject(new Error('fetch failed: java.net.SocketException: connection reset', { cause: error })));
        http.end();
    });
}

it('lists Boat choices from the bundled Android Account action and lets a person retry a rejected read', async () => {
    const { Platform } = await import('react-native');
    const platform = Platform.OS;
    Platform.OS = 'android';
    onTestFinished(() => { Platform.OS = platform; });
    const server = createServer((incoming, response) => {
        requests.push({ method: incoming.method, path: incoming.url, authorization: incoming.headers.authorization });
        const caseMode = incoming.url === '/api/v1/limits' ? mode : 'connected';
        if (caseMode === 'offline') return incoming.socket.destroy();
        if (caseMode === 'redirect') { response.writeHead(302, { location: '/must-not-follow' }); return response.end(); }
        response.setHeader('content-type', 'application/json');
        if (caseMode === 'refused') { response.statusCode = 401; return response.end(JSON.stringify({ ok: false, code: 'unauthorized' })); }
        response.end(JSON.stringify(successfulResponses[incoming.url ?? '']));
    });
    await new Promise<void>((listening, reject) => server.once('error', reject).listen(0, '127.0.0.1', listening));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Boat loopback port unavailable');
    loopback = new URL(`http://127.0.0.1:${address.port}`);
    onTestFinished(async () => { await new Promise<void>((closed, reject) => server.close(error => error ? reject(error) : closed())); });
    onTestFinished(fixture.reset);
    const secret = new Uint8Array(32).fill(13);
    const { serverId, accountId } = await fixture.restore({ serverIdentityId: homeId, machines: [], e2eeSecret: secret,
        features: createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } },
            features: { plugins: { enabled: true, ui: { enabled: true, hostedWeb: { enabled: false }, reactNativeBundles: { enabled: true } } } } }) });
    const connected = QualifiedConnectedAccountProfileV4Schema.parse({ ref, status: 'connected', kind: 'token',
        authenticationModeId: 'token', revisionSemantics: 'revisioned',
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa', configurationReady: true, configurationRevision: null, scopes: [] });
    const { storage } = await import('@/sync/domains/state/storage');
    storage.getState().applyProfile({ ...storage.getState().profile, id: accountId, connectedAccountsV4: [connected] });
    fixture.home.answer(serverId, 'GET /v4/connect/qualified/accounts', { body: { service: ref.service, accounts: [connected] } });
    fixture.home.answer(serverId, 'GET /v4/connect/qualified/credential', { body: QualifiedConnectedAccountCredentialSnapshotV4Schema.parse({
        ref, authenticationModeId: connected.authenticationModeId, revisionSemantics: connected.revisionSemantics,
        credentialRevision: connected.credentialRevision, configurationRevision: null, metadata: { scopes: [] },
        content: sealQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode: 'e2ee',
            writePolicy: PREDECESSOR_ACCOUNT_WRITE_POLICY_FIXTURE, material: { type: 'legacy', secret },
            payload: { v: 1, values: { token: apiKey } }, randomBytes: length => new Uint8Array(length).fill(11) }),
    }) });
    const intent = { pluginId: PLUGIN_ID, response: { availabilityCursor: 1, hostingCapability: { enabled: false },
        intent: null, release: null, uiArtifacts: [], packageAssets: [] } };
    fixture.home.answer(serverId, `POST ${paths['account.plugins.availability.intent.read']}`, { body: intent.response });
    fixture.home.answer(serverId, `POST ${paths['account.plugins.availability.materializations.read']}`, {
        body: { availabilityCursor: 1, snapshots: [], inventoryComplete: true, releases: [] },
    });
    fixture.home.answer(serverId, `POST ${paths['account.plugins.availability.intents.list']}`, {
        body: { availabilityCursor: 1, pluginIds: [PLUGIN_ID], failedPluginIds: [], intentReads: [intent] },
    });
    const { ensureBundledPluginUiDeclarationsLoaded, readPluginAccountAvailability } = await import('./projection');
    await ensureBundledPluginUiDeclarationsLoaded();
    for (const specifier of packaged.external.filter(value => /^@happier-dev\/(?:plugin-sdk|plugin-ui|protocol)(?:\/|$)/u.test(value))) {
        onTestFinished(await loadVitestPackageForNodeRequire(specifier));
    }
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const scope = captureActiveServerAccountScopeLifetime()!.scope;
    expect((await readPluginAccountAvailability(scope).ensureCurrentAccountExecution(PLUGIN_ID)).kind).toBe('available');
    const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
    const screen = await renderMountedCurrentUiContext(null, { withAppShellActions: true, withCurrentUiActionPort: false });
    onTestFinished(() => screen.unmount());
    const { readCurrentAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
    await waitForHomeGovernance(() => expect(Object.values(readCurrentAppShellPluginUiProjection()?.actionsById ?? {}))
        .toContainEqual(expect.objectContaining({ pluginId: PLUGIN_ID })));
    const { createManagedProvisionerClient } = await import('@/components/settings/machines/managed/managedProvisionerClient');
    const client = createManagedProvisionerClient(scope, homeId);
    const { readRuntimeFetchHost, resetRuntimeFetch } = await import('@/utils/system/runtimeFetch');
    resetRuntimeFetch();
    expect(await readRuntimeFetchHost('https://boat.dev')).toBe('native');
    const read = () => client.read('machines.provisioners.options', { homeId, contribution, selectors: {},
        credentials: [{ purpose: { consumer: contribution, purpose: ACCOUNT_PURPOSE }, account: ref }] });
    const rn = createRequire(createRequire(import.meta.url).resolve('react-native/package.json'));
    const { Request: nativeRequest, Headers: nativeHeaders } = rn('whatwg-fetch') as { Request: typeof Request; Headers: typeof Headers };
    const shapes = [
        [globalThis, 'DOMException'], [globalThis, 'structuredClone'], [Array.prototype, 'toSorted'],
        [Intl, 'PluralRules'], [AbortSignal, 'any'], [AbortSignal, 'timeout'], [globalThis, 'Request'], [globalThis, 'Headers'],
    ] as const;
    const original = shapes.map(([target, key]) => Object.getOwnPropertyDescriptor(target, key));
    try {
        for (const [target, key] of shapes) Reflect.deleteProperty(target, key);
        Object.defineProperty(globalThis, 'Request', { value: nativeRequest, configurable: true, writable: true });
        Object.defineProperty(globalThis, 'Headers', { value: nativeHeaders, configurable: true, writable: true });
        const listed = await read();
        expect(listed.kind, JSON.stringify({ listed, requests: requests.map(row => row.path) })).toBe('succeeded');
        expect(listed).toMatchObject({ value: { dimensions: {
            image: [{ id: 'blank' }, { id: 'snapshot/snapshot-one' }, { id: 'fork/bx_23456789', title: 'Fork Existing sandbox (bx_23456789)' }],
            size: expect.arrayContaining([expect.objectContaining({ id: 'small' })]),
        } } });
        expect(requests.map(row => row.path).sort()).toEqual(Object.keys(successfulResponses).sort());
        const { t } = await import('@/text');
        const { presentManagedReadFailure } = await import('@/components/settings/machines/managed/managedNativeFailurePresentation');
        for (const [failureMode, code, reason] of [
            ['offline', 'unreachable', t('errors.networkError')],
            ['refused', 'credential_unavailable', t('session.startFailure.cause.credential_unavailable')],
            ['redirect', 'plugin_fetch_redirect_refused', undefined],
            ['unsupported', 'plugin_fetch_adapter_unavailable', t('cloudComputers.providerRequestUnavailableHere')],
        ] as const) {
            mode = failureMode;
            const failure = await read();
            expect(failure).toMatchObject({ kind: 'failed', code });
            if (reason !== undefined && failure.kind === 'failed') {
                expect(presentManagedReadFailure(failure, PLUGIN_ID, (_id, status) => typeof status === 'string' ? status : status.fallback).reason).toBe(reason);
            }
        }
        mode = 'connected';
        expect(await read()).toMatchObject({ kind: 'succeeded' });
        expect(requests.every(row => row.method === 'GET' && row.authorization === `Bearer ${apiKey}`
            && Object.hasOwn(successfulResponses, row.path ?? ''))).toBe(true);
    } finally {
        shapes.forEach(([target, key], index) => {
            const descriptor = original[index];
            if (descriptor) Object.defineProperty(target, key, descriptor);
            else Reflect.deleteProperty(target, key);
        });
    }
});
