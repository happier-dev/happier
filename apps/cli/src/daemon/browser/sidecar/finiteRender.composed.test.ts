import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import { importDesignHtml } from '../../../../../../packages/plugins/design/src/artifacts/designMarkup';
import { compileDesignRenderDocument } from '../../../../../../packages/plugins/design/src/render/compileDesignRenderDocument';
import { compileDesignRasterExpression } from '../../../../../../packages/plugins/design/src/render/mountedDesignRender';
import { withFiniteRenderDocument } from './finiteRender';
import { createMountedRenderReverseDispatcher } from '../automation/reverseDispatch';
import { registerMountedRenderReceiver } from '../../../../../ui/sources/components/plugins/surfaces/mountedRenderReceiver';
import type { MountedRenderRequestV1 } from '@happier-dev/protocol/plugins/ui/mountedRenderV1';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { readProcessCensus, type ProcessCensusRow } from '@/processes/census/processCensus';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';

const managedRuntimeHome = process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME;
const fixtureWithoutSandbox = process.env.HAPPIER_TEST_FINITE_RENDER_NO_SANDBOX === '1';
vi.mock('@/configuration', async importOriginal => {
    const config = await importOriginal<typeof import('@/configuration')>();
    return { ...config, configuration: {
        ...config.configuration,
        happyHomeDir: process.env.HAPPIER_TEST_BROWSER_RUNTIME_HOME ?? config.configuration.happyHomeDir,
    } };
});

describe.skipIf(!managedRuntimeHome)('installed managed Chrome for Testing', () => {
    it('renders two viewports through one PID-tracked instance and purges the private profile', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-finite-render-'));
        const profiles = createBrowserProfileStore({ storageRootDirectory: directory,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: directory }) });
        const launches: { directory: string; pid?: number }[] = [];
        const runtime = await createProductBrowserSidecarControlAdapterFactory({
            profileStore: profiles,
            createLaunchOwnerFactory: options => async input => {
                const launch = await createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...options,
                    // Same native spawn boundary as the existing Browser stop fixture.
                    ...(fixtureWithoutSandbox ? { spawnProcess: (file, args) =>
                        spawn(file, [...args, '--no-sandbox'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }) } : {}),
                })(input);
                launches.push({ directory: options.profileDirectory,
                    pid: launch.ok ? launch.readProcessRoots?.()[0]?.pid ?? launch.readResourceTargets?.()[0]?.root.pid : undefined });
                return launch;
            },
        })({ machineId: 'render-machine' });
        try {
            if (!runtime.ok || !runtime.renderFiniteBatch) throw new Error('Managed Chrome for Testing is unavailable');
            const html = '<!doctype html><style>body{margin:0}div{width:48px;height:24px;color:rgb(10,20,30)}</style><div data-sc-layer="title">Title</div>';
            const viewport = { width: 390, height: 420 };
            const lintTree = importDesignHtml('<div class="art"></div><p class="clear">Needs contrast</p><p class="overlay">Over the art</p>');
            const layerId = (name: string) => Object.entries(lintTree.nodes).find(([, node]) =>
                node.kind === 'element' && node.attributes.class === name)?.[0];
            const lintDocument = compileDesignRenderDocument({
                viewport, tokens: {},
                frame: { frameId: 'title', frameRevision: 1, styles: { 'background-color': '#fff' }, layerTree: lintTree,
                    stylesheet: 'p { position:absolute; margin:0; color:#aaa; font-size:16px }'
                        + ' .art { position:absolute; left:200px; top:0; width:150px; height:150px; background:linear-gradient(red,blue) }'
                        + ' .clear { left:0; top:0 } .overlay { left:210px; top:10px }',
                },
            });
            const rasterExpression = compileDesignRasterExpression({
                viewport, tokens: {},
                frame: { frameId: 'title', frameRevision: 1, stylesheet: '', styles: {},
                    layerTree: importDesignHtml('<div style="width:48px;height:24px;background:red">Title</div>') },
            });
            const result = await runtime.renderFiniteBatch([
                { html, viewport: { width: 1440, height: 900 }, operation: { kind: 'styles', nodeIds: ['title', 'absent'], properties: ['color', 'not-a-css-property'] } },
                { rasterExpression, viewport, operation: { kind: 'screenshot' } },
                { html: lintDocument, viewport, operation: { kind: 'lint/geometry' } },
            ]);
            if (!result.ok) throw new Error(result.errorCode);
            expect(result.cleanupFailed).toBeUndefined();
            expect(result).toMatchObject({ ok: true, observations: [
                { kind: 'styles', observation: {
                    nodes: [{ nodeId: 'title', bounds: { x: 0, y: 0, width: 48, height: 24 }, properties: { color: 'rgb(10, 20, 30)' } }],
                    missingNodeIds: ['absent'], unsupportedProperties: ['not-a-css-property'],
                } },
                { kind: 'screenshot' },
                { kind: 'lint/geometry', nodes: expect.arrayContaining([
                    expect.objectContaining({ nodeId: layerId('clear'), text: expect.objectContaining({
                        backgrounds: expect.arrayContaining(['rgb(255, 255, 255)']),
                    }) }),
                    expect.objectContaining({ nodeId: layerId('overlay'), text: expect.objectContaining({ backgrounds: [] }) }),
                ]) },
            ] });
            if (!result.ok || result.observations[1]?.kind !== 'screenshot') throw new Error('Missing screenshot');
            const png = Buffer.from(result.observations[1].pngBase64, 'base64');
            expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 420]);
            expect(png[25]).toBe(6); // Encoded with the same RGBA canvas path as a mounted Work.
            expect(launches).toEqual([{ directory: expect.any(String), pid: expect.any(Number) }]);
            await expect(access(launches[0]!.directory)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(runtime.readProcessRoots?.()).toEqual([]);
        } finally {
            try { if (runtime.ok) await runtime.dispose?.(); }
            finally { await rm(directory, { recursive: true, force: true }); }
        }
    }, 60_000);

    it.skipIf(process.platform !== 'linux')('leaves no live managed Chromium children when the daemon parent is killed', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'happier-finite-render-death-'));
        const cwd = fileURLToPath(new URL('../../../../../../', import.meta.url));
        const parent = spawn(process.execPath, ['--conditions=happier-source',
            '--import', './packages/cli-common/registerSourceRuntime.mjs',
            '--input-type=module', '-e', parentDeathProbe], {
            cwd, env: { ...process.env, TSX_TSCONFIG_PATH: 'apps/cli/tsconfig.json',
                HAPPIER_HOME_DIR: managedRuntimeHome, HAPPIER_TEST_FINITE_PROFILE_DIR: directory },
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        const exited = once(parent, 'exit');
        let output = '';
        let errors = '';
        parent.stdout.setEncoding('utf8').on('data', chunk => { output += chunk; });
        parent.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
        let observed: readonly ProcessCensusRow[] = [];
        try {
            await expect.poll(() => {
                if (parent.exitCode !== null) throw new Error(errors || 'Daemon fixture exited before Chromium was ready');
                return output.includes('"renderProcessIds"');
            }, { timeout: 35_000 }).toBe(true);
            const line = output.split('\n').find(row => row.startsWith('{"renderProcessIds"'));
            const identities = (JSON.parse(line!) as { renderProcessIds: number[] }).renderProcessIds;
            expect(identities.length).toBeGreaterThan(1);
            const snapshot = await readProcessCensus({ freshness: 'fresh', pids: identities, fields: [], includeDescendants: true });
            if (snapshot.status !== 'ok') throw new Error(snapshot.reason);
            observed = snapshot.rows.filter(row => row.pid !== process.pid);
            expect(observed.map(row => row.pid)).toEqual(expect.arrayContaining(identities));
            parent.kill('SIGKILL');
            await exited;
            await expect.poll(async () => {
                const result = await readProcessCensus({ freshness: 'fresh', pids: observed.map(row => row.pid), fields: [] });
                if (result.status !== 'ok') throw new Error(result.reason);
                return result.rows.filter(row => row.state !== 'zombie' && observed.some(prior =>
                    row.pid === prior.pid && JSON.stringify(row.start) === JSON.stringify(prior.start))).map(row => row.pid);
            }, { timeout: 10_000 }).toEqual([]);
        } finally {
            if (parent.exitCode === null && parent.signalCode === null) { parent.kill('SIGKILL'); await exited; }
            if (observed.length) {
                const alive = await readProcessCensus({ freshness: 'fresh', pids: observed.map(row => row.pid), fields: [] });
                if (alive.status === 'ok') for (const row of alive.rows) {
                    if (row.state === 'zombie' || !observed.some(prior => prior.pid === row.pid
                        && JSON.stringify(prior.start) === JSON.stringify(row.start))) continue;
                    try { process.kill(row.pid, 'SIGKILL'); } catch { /* Already exited. */ }
                }
            }
            await rm(directory, { recursive: true, force: true });
        }
    }, 60_000);
});

const parentDeathProbe = `
const browser = './apps/cli/src/daemon/browser';
const { createBrowserProfileStore } = await import(browser + '/profiles/store.ts');
const { createBrowserStoragePartitionOwner } = await import(browser + '/storage/partitions.ts');
const { createProductBrowserSidecarControlAdapterFactory } = await import(browser + '/sidecar/productSource.ts');
const { createBrowserSidecarLaunchOwnerControlAdapterFactory } = await import(browser + '/sidecar/launchOwner.ts');
const { spawn } = await import('node:child_process');
const storageRootDirectory = process.env.HAPPIER_TEST_FINITE_PROFILE_DIR;
const profileStore = createBrowserProfileStore({
    storageRootDirectory,
    partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory }),
});
const runtime = await createProductBrowserSidecarControlAdapterFactory({
    profileStore,
    createLaunchOwnerFactory: options => async input => {
        const launch = await createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...options,
            ...(process.env.HAPPIER_TEST_FINITE_RENDER_NO_SANDBOX === '1' ? { spawnProcess: (file, args) =>
                spawn(file, [...args, '--no-sandbox'], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] }) } : {}),
        })(input);
        if (!launch.ok) return launch;
        const contextCapture = launch.contextCapture;
        const transport = contextCapture.transport;
        return { ...launch, contextCapture: { ...contextCapture, transport: { ...transport,
            async openPage(params) {
                const page = await transport.openPage(params);
                const { processInfo } = await transport.dispatchBrowserCommand({ method: 'SystemInfo.getProcessInfo' });
                const root = launch.readResourceTargets()[0].root.pid;
                console.log(JSON.stringify({ renderProcessIds: [...new Set([root, ...processInfo.map(({ id }) => id)])] }));
                process.stdin.resume();
                await new Promise(() => {});
                return page;
            },
        } } };
    },
})({ machineId: 'render-parent-death' });
if (!runtime.ok) throw new Error(runtime.errorCode);
const result = await runtime.renderFiniteBatch([{ html: '<div>Fixture</div>', viewport: { width: 390, height: 420 }, operation: { kind: 'pdf' } }]);
throw new Error(JSON.stringify(result));
`;

it('routes only the exact mounted frame revision for the admitted requester and retires it with the mount', async () => {
    const request: MountedRenderRequestV1 = {
        v: 1, requesterAccountId: 'designer',
        target: {
            ref: { serverId: 'home', artifactId: 'artifact' }, revision: { headerVersion: 1, bodyVersion: 2 },
            frameId: 'hero', frameRevision: 3, viewportId: 'desktop', modeId: 'light',
        },
        operation: { kind: 'styles', nodeIds: ['title'], properties: ['color'] },
    };
    const handlers = new Map<string, (raw: unknown, signal: AbortSignal) => Promise<unknown>>();
    const lifetime = new AbortController();
    const retire = registerMountedRenderReceiver({
        address: request,
        signal: lifetime.signal,
        register(method, handle) {
            handlers.set(method, handle);
            return () => { handlers.delete(method); };
        },
        async render({ operation }) {
            return {
                v: 1, status: 'rendered', target: request.target, requesterAccountId: request.requesterAccountId,
                engine: 'chromium', viewport: { width: 1440, height: 900 },
                observation: {
                    kind: 'styles',
                    observation: {
                        nodes: operation.kind === 'styles' ? operation.nodeIds.map(nodeId => ({
                            nodeId, bounds: { x: 8, y: 8, width: 64, height: 16 }, properties: { color: 'rgb(0, 0, 0)' },
                        })) : [],
                        missingNodeIds: [], unsupportedProperties: [], unavailableFonts: [],
                    },
                },
            };
        },
    });
    const dispatch = createMountedRenderReverseDispatcher({ getMachineClient: () => ({
        async callConnectedClientRpc(method, payload, options) {
            if (options.answeringClient?.clientId !== undefined && options.answeringClient.clientId !== 'mounted-tab') {
                return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
            }
            const handler = handlers.get(method);
            if (!handler) return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
            if (options.principalAccountId !== request.requesterAccountId) {
                return { ok: false, errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE };
            }
            return { ok: true, result: await handler(payload, options.signal ?? lifetime.signal) };
        },
    }) });

    await expect(dispatch({ request, principalAccountId: 'designer' })).resolves.toMatchObject({
        v: 1, status: 'rendered', viewport: { width: 1440, height: 900 },
        observation: { observation: { nodes: [{ nodeId: 'title', properties: { color: 'rgb(0, 0, 0)' } }] } },
    });
    await expect(dispatch({ request, principalAccountId: 'other' })).resolves.toMatchObject({
        status: 'refused', reason: 'requester_mismatch',
    });
    await expect(dispatch({ request, principalAccountId: 'designer', clientId: 'disconnected-tab' })).resolves.toMatchObject({
        status: 'transport_failure', errorCode: RPC_ERROR_CODES.CLIENT_NOT_AVAILABLE,
    });
    await expect(dispatch({ request: { ...request, target: { ...request.target, frameRevision: 4 } }, principalAccountId: 'designer' }))
        .resolves.toMatchObject({ status: 'unavailable', reason: 'mount_unavailable' });
    lifetime.abort();
    await expect(dispatch({ request, principalAccountId: 'designer' })).resolves.toMatchObject({
        status: 'unavailable', reason: 'mount_unavailable',
    });
    retire();
});

async function readDocument(url: URL, options?: { method?: string; host?: string }) {
    return await new Promise<{ status: number | undefined; body: string; csp: string | undefined }>((resolve, reject) => {
        const outgoing = request(url, {
            agent: false,
            method: options?.method,
            headers: options?.host ? { Host: options.host } : {},
        }, response => {
            let body = '';
            response.setEncoding('utf8');
            response.on('data', chunk => { body += chunk; });
            response.on('end', () => resolve({
                status: response.statusCode,
                body,
                csp: response.headers['content-security-policy']?.toString(),
            }));
            response.on('error', reject);
        });
        outgoing.on('error', reject);
        outgoing.end();
    });
}

it('serves only the current private render document to the exact loopback Host and method', async () => {
    let retiredUrl: URL | undefined;
    await withFiniteRenderDocument(async publish => {
        const first = publish('<div>first private scene</div>');
        expect(first.hostname).toBe('127.0.0.1');
        expect(await readDocument(first)).toMatchObject({
            status: 200,
            body: '<div>first private scene</div>',
            csp: expect.stringContaining("default-src 'none'"),
        });
        const second = publish('<div>second private scene</div>');
        const guessed = new URL('/guess', second);
        for (const [url, options] of [
            [first, undefined],
            [guessed, undefined],
            [second, { host: 'localhost:' + second.port }],
            [second, { method: 'POST' }],
        ] as const) {
            expect(await readDocument(url, options)).toMatchObject({ status: 404, body: '' });
        }
        expect(await readDocument(second)).toMatchObject({ status: 200, body: '<div>second private scene</div>' });
        retiredUrl = second;
    });
    expect(retiredUrl).toBeDefined();
    await expect(readDocument(retiredUrl!)).rejects.toMatchObject({ code: 'ECONNREFUSED' });
});
