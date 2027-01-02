import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FeaturesResponseSchema, type BrowserAutomationActionRequestV1 } from '@happier-dev/protocol';
import { isRuntimeActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { SessionsService, SessionImageReadReferenceV1 } from '@happier-dev/plugin-sdk/sessions';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate, manifest as designManifest, DESIGN_ACTION_IDS } from '@happier-dev/plugins-design';

// Environment and Home response are the substituted boundaries. Chromium, CDP,
// feature decisions, routing, and purge stay real.
const environment = vi.hoisted(() => ({ directory: '' }));
vi.mock('@/configuration', () => ({ configuration: {
    get happyHomeDir() { return environment.directory; },
    get logsDir() { return join(environment.directory, 'logs'); },
    organizationPolicy: { status: 'absent' },
} }));

import { createProductBrowserSidecarControlAdapterFactory } from './productSource';
import { createBrowserAutomationRuntimeProvisioner } from './provisioning';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserDaemonControlBroker } from '../control/broker';
import { createBrowserDaemonControlRoutes } from '../control/routes';
import { createBrowserDaemonRuntimeActionExecutor } from '../actions/runtimeActionExecutor';
import { createBrowserAutomationRoutes } from '../automation/routes';
import { createBrowserAutomationDaemonService } from '../automation/service';
import { createBrowserAutomationCdpAdapter } from '../automation/adapters/cdp';
import { createControlAdapterAutomationTransport } from '../automation/adapters/controlBridge';
import { getBrowserChromiumArchiveDownloadInstallableAdapter } from '@/packagedRuntime/installables/sourceAdapters/browserChromium';
import { createBrowserDaemonFeatureGate } from '../featureGate';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { resolveManagedBrowserSidecarCandidate } from './source';
import { createBrowserContextRoutes } from '../context/routes';
import { createSidecarCdpBrowserContextSource } from '../context/cdp/productSource';
import { createTransferPathAllowanceRegistry } from '@/transfers/targets/createTransferPathAllowanceRegistry';
import { createMachineResourcesPolicyRuntime } from '@/daemon/resources/machineResourcesPolicy';
import { decodeSessionMediaImagePixels } from '@/session/media/imageInspection';
import { createSurfaceInputControl } from '../../surfaces/inputControl';

describe('managed browser live Session execution', () => {
    it('installs the real pinned browser archive and resolves its executable', async () => {
        environment.directory = await mkdtemp(join(tmpdir(), 'happier-browser-install-'));
        try {
            const installed = await getBrowserChromiumArchiveDownloadInstallableAdapter().installOrUpgrade();
            expect(installed.ok, JSON.stringify(installed)).toBe(true);
            expect(await resolveManagedBrowserSidecarCandidate()).toMatchObject({
                available: true, provenance: { origin: 'managed_package' },
            });
        } finally {
            await rm(environment.directory, { recursive: true, force: true });
        }
    });

    it.each([
        { name: 'drives a headless browser through Actions, isolates cookies, and purges after process settlement', extractDesign: false },
        { name: 'extracts Website Design tokens from a managed browser screenshot', extractDesign: true },
    ])('$name', async ({ extractDesign }) => {
        const profileRoot = await mkdtemp(join(tmpdir(), 'aaw-built-browser-live-'));
        const viewLifetime = new AbortController();
        // Exact-target QA may reuse a canonically installed managed source/profile attachment.
        // Profile/media fixtures are still isolated and purged through their real owners.
        environment.directory = process.env.HAPPIER_HOME_DIR ?? profileRoot;
        const server = createServer((request, response) => {
            response.setHeader('Content-Type', 'text/html');
            if (request.url === '/capture') {
                response.end(`<!doctype html><meta name="viewport" content="width=device-width">
                    <style>
                        body { margin: 0; background: white; }
                        header { position: fixed; inset: 0 0 auto; height: 48px; background: red; }
                        main { height: 1250px; }
                        #sentinel { position: absolute; top: 1100px; height: 1px; }
                        footer { height: 200px; background: lime; }
                    </style>
                    <header></header><main><input type="email"><input type="password"><div id="sentinel"></div></main>
                    <script>
                        const observer = new IntersectionObserver(entries => {
                            if (!entries[0].isIntersecting) return;
                            document.body.append(document.createElement('footer'));
                            observer.disconnect();
                        });
                        observer.observe(document.querySelector('#sentinel'));
                    </script>`);
                return;
            }
            response.end('<!doctype html><title>Live browser</title><style>body{font-family:serif;padding:24px}</style><input id="name"><button id="submit" onclick="document.querySelector(\'#result\').textContent=document.querySelector(\'#name\').value">Submit</button><p id="result"></p>');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Fixture server did not bind');
        const url = `http://127.0.0.1:${address.port}/`;
        const profiles = createBrowserProfileStore({ storageRootDirectory: profileRoot,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: profileRoot }) });
        let runtime: Awaited<ReturnType<ReturnType<typeof createProductBrowserSidecarControlAdapterFactory>>> | undefined;
        const browserStderr: string[] = [];
        let metadata: Record<string, unknown> = { resourcesPolicyV1: { v: 1, processes: { browserMaxConcurrent: 1 } } };
        let metadataVersion = 1;
        const resourcesPolicy = createMachineResourcesPolicyRuntime({ port: {
            read: async () => ({ status: 'ready', metadata, metadataVersion }),
            compareAndSwap: async input => {
                metadata = input.metadata;
                return { status: 'applied', metadata, metadataVersion: ++metadataVersion };
            },
        } });
        try {
            await resourcesPolicy.reload();
            const featureGate = createBrowserDaemonFeatureGate({ env: { NODE_ENV: 'test' },
                resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                    features: { browser: { enabled: true, viewTargets: { enabled: true }, internal: { enabled: true },
                        sidecar: { enabled: true }, diagnostics: { enabled: true }, context: { enabled: true },
                        automation: { enabled: true }, recording: { enabled: true, attachments: { enabled: true } } },
                        attachments: { uploads: { enabled: true } } },
                }) }),
            });
            await featureGate.refresh();
            // Explicit acquisition uses the same dispatch provisioner as the production Action.
            const provisioner = createBrowserAutomationRuntimeProvisioner({ refreshRouteOwners: async () => {} });
            const candidate = await resolveManagedBrowserSidecarCandidate();
            if (candidate?.available === false) expect(await provisioner.provision()).toBe('ready');
            runtime = await createProductBrowserSidecarControlAdapterFactory({ 
                profileStore: profiles,
                readMachineResourcesPolicy: resourcesPolicy.read,
                createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                    ...input,
                    spawnProcess: (executable, args) => {
                        const child = spawn(executable, [...args], { stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'] });
                        child.stderr?.on('data', chunk => browserStderr.push(String(chunk)));
                        child.once('error', error => browserStderr.push(`${error.name}: ${error.message}\n`));
                        child.once('exit', (code, signal) => browserStderr.push(`Browser exit: ${code ?? signal}\n`));
                        return child;
                    },
                }),
            })({ machineId: 'live_machine' });
            expect(runtime.ok, JSON.stringify(runtime)).toBe(true);
            if (!runtime.ok || !runtime.contextCapture) throw new Error('Managed browser runtime unavailable');
            const capture = runtime.contextCapture;
            const captureCancellation = new AbortController();
            const cancellableCapture = {
                ...capture,
                transport: {
                    ...capture.transport,
                    dispatchPageCommand(command: Parameters<typeof capture.transport.dispatchPageCommand>[0]) {
                        const response = capture.transport.dispatchPageCommand(command);
                        if (command.method === 'Page.captureScreenshot' && command.signal === captureCancellation.signal) {
                            captureCancellation.abort();
                        }
                        return response;
                    },
                },
            };
            const broker = createBrowserDaemonControlBroker();
            broker.registerAdapter(runtime.adapter);
            const inputControl = createSurfaceInputControl();
            const resolveInputControl = (target: { viewId: string }) =>
                target.viewId.startsWith('agent_capture_') ? inputControl : undefined;
            const contextRoutes = createBrowserContextRoutes({ ownerAccountId: 'live_machine',
                source: createSidecarCdpBrowserContextSource({ contextCapture: cancellableCapture, workingDirectory: profileRoot,
                    screenshotMediaStorage: 'daemon', pathAllowanceRegistry: createTransferPathAllowanceRegistry(),
                    resolveInputControl }),
                resolveInputControl,
                resolveGate: view => {
                    const profile = capture.resolveProfile?.(view);
                    return { featureEnabled: featureGate.isEnabled('browser.context'),
                        policyAllowed: profile?.owner.kind === 'session' && profile.owner.id === view.browserSessionId
                            && profile.lifecycleState === 'active',
                        runtimeAvailable: Boolean(capture.resolvePageHandle(view)) };
                },
            });
            const execute = createBrowserDaemonRuntimeActionExecutor({
                context: contextRoutes,
                control: createBrowserDaemonControlRoutes({ broker }),
                automation: createBrowserAutomationRoutes({ service: createBrowserAutomationDaemonService({
                    adapter: createBrowserAutomationCdpAdapter({ transport: createControlAdapterAutomationTransport({
                        adapter: runtime.adapter, contextCapture: capture, browserContext: contextRoutes,
                    }) }),
                }) }),
                featureGate,
            });
            if (extractDesign) {
                const browserSessionId = 'live_session_design';
                const actions = {
                    execute(id: string, value: unknown, options?: { signal: AbortSignal }) {
                        if (!isRuntimeActionIdV1(id)) throw new Error('Expected a Browser Action.');
                        return execute({ actionId: id, context: { defaultSessionId: browserSessionId, signal: options?.signal }, input: value });
                    },
                } as ActionsService;
                const sessions = { current: { media: { async readImagePixels(reference: SessionImageReadReferenceV1) {
                    if (!('file' in reference) || !reference.file) throw new Error('Expected a persisted screenshot.');
                    return decodeSessionMediaImagePixels(await readFile(join(profileRoot, reference.file.path)));
                } } } } as SessionsService;
                const design = await createPluginTestkit({ manifest: designManifest, module: { activate }, services: { actions, sessions } });
                try {
                    await expect(design.invokeAction(DESIGN_ACTION_IDS.extract, { kind: 'website', url, viewId: 'design' },
                        { sessionId: browserSessionId })).resolves.toMatchObject({ evidence: { aspects: {
                        typography: { modes: [{ tokens: { '--sc-font-family': 'serif' } }] },
                        spacing: { modes: [{ tokens: { '--sc-spacing-page': '24px' } }] },
                    } } });
                } finally {
                    await design.dispose();
                }
                return;
            }
            for (const browserSessionId of ['live_session_a', 'live_session_b']) {
                const openArgs = { actionId: 'browser.view.open', context: { signal: viewLifetime.signal }, input: {
                    kind: 'openView', commandId: `open_${browserSessionId}`, browserSessionId, viewId: 'view',
                    platform: 'web', retireOnAbort: true, target: { kind: 'externalUrl', targetId: 'fixture', url },
                } } satisfies Parameters<typeof execute>[0];
                if (browserSessionId === 'live_session_b') {
                    expect(await execute(openArgs)).toMatchObject({ status: 'failed', completion: 'known', error: { code: 'browser_limit_reached', retryable: true } });
                    expect(profiles.listProfiles()).toHaveLength(1);
                    expect(await resourcesPolicy.set({ expectedRevision: metadataVersion, patch: { processes: { browserMaxConcurrent: 2 } } }))
                        .toMatchObject({ status: 'applied' });
                }
                const opened = await execute(openArgs);
                expect(opened, `${JSON.stringify(opened)}\n${browserStderr.join('')}`).toMatchObject({ status: 'dispatched' });
            }
            const view = { browserSessionId: 'live_session_a', viewId: 'view' };
            let request = 0;
            async function action(actionKind: 'waitFor' | 'type' | 'click' | 'snapshot', payload: Record<string, unknown>) {
                return execute({ actionId: `browser.automation.${actionKind}`, context: {}, input: {
                    v: 1, ...view, automationRequestId: `live_${++request}`, actionKind,
                    navigationGeneration: capture.getNavigationState?.(view)?.navigationGeneration ?? 0,
                    requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture_agent' }, payload,
                    timeoutMs: 60_000,
                } satisfies BrowserAutomationActionRequestV1 });
            }
            const ready = await action('waitFor', { selector: '#name' });
            expect(ready, JSON.stringify(ready)).toMatchObject({ status: 'succeeded' });
            expect(await action('type', { selector: '#name', text: 'Source-driven browser' })).toMatchObject({ status: 'succeeded' });
            expect(await action('click', { selector: '#submit' })).toMatchObject({ status: 'succeeded' });
            expect(await action('snapshot', {})).toMatchObject({ status: 'succeeded', resultSummary: {
                visibleText: expect.stringContaining('Source-driven browser'),
            } });
            async function evaluate(browserSessionId: string, expression: string, viewId = 'view') {
                const handle = capture.resolvePageHandle({ browserSessionId, viewId });
                if (!handle) throw new Error('Live browser view not bound');
                return capture.transport.dispatchPageCommand({ ...handle, method: 'Runtime.evaluate',
                    params: { expression, returnByValue: true } });
            }
            await evaluate('live_session_a', 'document.cookie="isolation=session_a; path=/"');
            expect(await evaluate('live_session_a', 'document.cookie')).toMatchObject({ result: { value: 'isolation=session_a' } });
            expect(await evaluate('live_session_b', 'document.cookie')).toMatchObject({ result: { value: '' } });
            async function screenshot(invokingSessionId: string) {
                return execute({ actionId: 'browser.context.captureScreenshot', context: { defaultSessionId: invokingSessionId },
                    input: { ...view, navigationGeneration: capture.getNavigationState?.(view)?.navigationGeneration ?? 0,
                        contextId: `screenshot_${++request}` } });
            }
            expect(await screenshot('live_session_a')).toMatchObject({ kind: 'browserScreenshot', lifecycleState: 'available', media: { mediaKind: 'image' } });
            expect(await screenshot('live_session_b')).toMatchObject({ ok: false, errorCode: 'permission_denied' });
            async function nativePageIds() {
                const handle = capture.resolvePageHandle(view);
                if (!handle) throw new Error('The ordinary Browser page is missing.');
                const targets = await capture.transport.dispatchPageCommand({ ...handle, method: 'Target.getTargets' }) as {
                    targetInfos: { type: string; targetId: string }[];
                };
                return targets.targetInfos.filter(target => target.type === 'page').map(target => target.targetId);
            }
            function observeCaptureTabDestruction(targetId: string) {
                const destroyed = Promise.withResolvers<void>();
                const unsubscribe = capture.subscribeCdpEvents?.(event => {
                    if (event.method === 'Target.targetDestroyed' && event.params?.targetId === targetId) destroyed.resolve();
                });
                if (!unsubscribe) throw new Error('No Browser target destruction observer.');
                return { destroyed: destroyed.promise, unsubscribe };
            }
            const baseline = await nativePageIds();
            const geometry = '({ width: innerWidth, height: innerHeight, x: scrollX, y: scrollY })';
            await evaluate(view.browserSessionId, 'document.body.style.minHeight = "10000px"; scrollTo(0, 55)');
            const personGeometry = await evaluate(view.browserSessionId, geometry);
            expect(personGeometry).toMatchObject({ result: { value: { y: 55 } } });
            for (const width of [361, 713]) {
                const agentView = { ...view, viewId: `agent_capture_${width}` };
                const context = { defaultSessionId: view.browserSessionId };
                const generation = () => capture.getNavigationState?.(agentView)?.navigationGeneration ?? 0;
                const captureImage = (wholePage?: boolean, signal?: AbortSignal) => execute({
                    actionId: 'browser.context.captureScreenshot', context: { ...context, signal },
                    input: { ...agentView, navigationGeneration: generation(), contextId: `screenshot_${++request}`,
                        ...(wholePage ? { wholePage } : {}) },
                });
                expect(await execute({ actionId: 'browser.view.open', context: { ...context, signal: viewLifetime.signal }, input: {
                    ...agentView, kind: 'openView', commandId: `open_${width}`, platform: 'web', focus: false, retireOnAbort: true,
                    target: { kind: 'externalUrl', targetId: 'capture', url: `${url}capture` },
                } })).toMatchObject({ status: 'dispatched' });
                const added = (await nativePageIds()).filter(targetId => !baseline.includes(targetId));
                expect(added).toHaveLength(1);
                const closed = observeCaptureTabDestruction(added[0]);
                try {
                    const height = 300;
                    expect(await execute({ actionId: 'browser.view.setViewport', context, input: {
                        ...agentView, kind: 'setViewport', commandId: `size_${width}`,
                        emulation: { kind: 'custom', width, height },
                    } })).toMatchObject({ status: 'dispatched' });
                    expect(await execute({ actionId: 'browser.automation.waitFor', context, input: {
                        v: 1, ...agentView, navigationGeneration: generation(), automationRequestId: `ready_${width}`,
                        actionKind: 'waitFor', requestedBy: 'agent', requesterRef: { kind: 'agent', id: 'fixture_agent' },
                        payload: { selector: '#sentinel' }, timeoutMs: 60_000,
                    } })).toMatchObject({ status: 'succeeded' });
                    expect(await evaluate(view.browserSessionId, 'scrollTo(0, 120); document.visibilityState', agentView.viewId))
                        .toMatchObject({ result: { value: 'hidden' } });
                    await expect(captureImage()).resolves.toMatchObject({
                        kind: 'browserScreenshot', viewport: { width, height }, scroll: { x: 0, y: 120 },
                        seen: { x: 0, y: 120, width, height }, media: { width, height },
                    });
                    const whole = await captureImage(true);
                    expect(whole).toMatchObject({
                        kind: 'browserScreenshot', wholePage: true, viewport: { width, height },
                        seen: { x: 0, y: 0, width, height: 1450 }, media: { width, height: 1450 },
                    });
                    const { media } = whole as { media: { file: { path: string } } };
                    const sharp = (await import('sharp')).default;
                    const { data: pixels, info } = await sharp(await readFile(join(profileRoot, media.file.path)))
                        .toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
                    expect(info).toMatchObject({ width, height: 1450, channels: 4 });
                    const redColumn = Math.floor(info.width / 2);
                    const redRows: number[] = [];
                    for (let row = 0; row < info.height; row++) {
                        const offset = (row * info.width + redColumn) * info.channels;
                        if (pixels[offset] === 255 && pixels[offset + 1] === 0 && pixels[offset + 2] === 0) redRows.push(row);
                    }
                    expect(redRows).toEqual(Array.from({ length: 48 }, (_, row) => row));
                    const lastPixel = ((info.height - 1) * info.width + redColumn) * info.channels;
                    expect([...pixels.subarray(lastPixel, lastPixel + info.channels)]).toEqual([0, 255, 0, 255]);
                    expect(await evaluate(view.browserSessionId, geometry, agentView.viewId)).toMatchObject({
                        result: { value: { width, height, x: 0, y: 120 } },
                    });
                    if (width === 361) {
                        await expect(captureImage(true, captureCancellation.signal)).rejects.toMatchObject({
                            rpcErrorCode: 'user_canceled', failureCause: { errorCode: 'user_canceled' },
                        });
                        expect(await evaluate(view.browserSessionId, geometry, agentView.viewId)).toMatchObject({
                            result: { value: { width, height, x: 0, y: 120 } },
                        });
                    }
                    await evaluate(view.browserSessionId, `new IntersectionObserver((entries, observer) => {
                        if (!entries[0].isIntersecting) return;
                        document.querySelector('input[type=password]').value = 'fixture-password';
                        observer.disconnect();
                    }).observe(document.querySelector('#sentinel'))`, agentView.viewId);
                    await expect(captureImage(true)).rejects.toMatchObject({
                        rpcErrorCode: 'runtime_action_disabled',
                        failureCause: { errorCode: 'browser_context_sensitive_fields_present' },
                    });
                    expect(await evaluate(view.browserSessionId, geometry, agentView.viewId)).toMatchObject({
                        result: { value: { y: 120 } },
                    });
                    await evaluate(view.browserSessionId, "document.querySelector('input[type=password]').value = ''", agentView.viewId);
                    await inputControl.beginConfidentialityHold();
                    try {
                        await expect(captureImage(true)).resolves.toMatchObject({ ok: false, errorCode: 'runtime_action_disabled' });
                    } finally {
                        inputControl.clearConfidentialityHold();
                    }
                } finally {
                    try {
                        expect(await execute({ actionId: 'browser.view.close', context, input: {
                            ...agentView, kind: 'closeView', commandId: `close_${width}`,
                        } })).toMatchObject({ status: 'dispatched' });
                        // Chrome may acknowledge Close before removing the target.
                        await closed.destroyed;
                    } finally {
                        closed.unsubscribe();
                    }
                }
                expect((await nativePageIds()).sort()).toEqual([...baseline].sort());
                expect(await evaluate(view.browserSessionId, geometry)).toEqual(personGeometry);
            }
            for (const outcome of ['extracted', 'stopped'] as const) {
                const operation = new AbortController();
                const captureView = { ...view, viewId: `capture_${outcome}` };
                expect(await execute({ actionId: 'browser.view.open',
                    context: { defaultSessionId: view.browserSessionId, signal: operation.signal },
                    input: { ...captureView, kind: 'openView', commandId: captureView.viewId, platform: 'web',
                        focus: false, retireOnAbort: true, target: { kind: 'externalUrl', targetId: 'fixture', url } },
                })).toMatchObject({ status: 'dispatched' });
                const added = (await nativePageIds()).filter(targetId => !baseline.includes(targetId));
                expect(added).toHaveLength(1);
                const closed = observeCaptureTabDestruction(added[0]);
                const retired = Promise.withResolvers<void>();
                const unsubscribe = capture.subscribeViewLifecycle?.(event => {
                    if (event.type === 'unbound' && event.viewId === captureView.viewId) retired.resolve();
                });
                try {
                    if (!unsubscribe) throw new Error('No Browser lifecycle observer.');
                    if (outcome === 'extracted') {
                        expect(await execute({ actionId: 'browser.context.captureScreenshot',
                            context: { defaultSessionId: view.browserSessionId, signal: operation.signal },
                            input: { ...captureView, contextId: captureView.viewId, includeDesignStyles: true,
                                navigationGeneration: capture.getNavigationState?.(captureView)?.navigationGeneration ?? 0 },
                        })).toMatchObject({ kind: 'browserScreenshot', lifecycleState: 'available',
                            designStyles: { 'font-family': 'serif', 'spacing-page': '24px' } });
                    }
                    operation.abort();
                    await Promise.all([retired.promise, closed.destroyed]);
                    expect((await nativePageIds()).sort()).toEqual(baseline.sort());
                    expect(capture.resolvePageHandle(captureView)).toBeNull();
                } finally {
                    operation.abort();
                    unsubscribe?.();
                    closed.unsubscribe();
                }
            }
            await evaluate('live_session_a', 'document.body.insertAdjacentHTML("beforeend", \'<input type="password" value="private">\')');
            await expect(screenshot('live_session_a')).rejects.toMatchObject({
                rpcErrorCode: 'runtime_action_disabled',
                failureCause: { errorCode: 'browser_context_sensitive_fields_present' },
            });
            const profile = profiles.listProfiles().find(candidate => candidate.owner.id === 'live_session_a');
            if (!profile) throw new Error('Live Session profile not registered');
            const profileDirectory = profiles.resolveProfileDirectory(profile.profileId);
            expect((await readdir(profileDirectory)).length).toBeGreaterThan(0);
            expect(await profiles.purgeForSessionDeleted({ sessionId: 'live_session_a' })).toEqual({
                purgedProfileIds: [profile.profileId], failedProfileIds: [],
            });
            await expect(readdir(profileDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
            expect(capture.resolvePageHandle(view)).toBeNull();
            expect(await evaluate('live_session_b', 'document.title')).toMatchObject({ result: { value: 'Live browser' } });
            expect(await resourcesPolicy.set({ expectedRevision: metadataVersion, patch: { processes: { browserMaxConcurrent: 1 } } }))
                .toMatchObject({ status: 'applied' });
            const retryArgs = { actionId: 'browser.view.open', context: {}, input: {
                kind: 'openView', commandId: 'open_live_session_c', browserSessionId: 'live_session_c', viewId: 'view',
                platform: 'web', target: { kind: 'externalUrl', targetId: 'fixture', url },
            } } satisfies Parameters<typeof execute>[0];
            expect(await execute(retryArgs)).toMatchObject({ status: 'failed', completion: 'known',
                error: { code: 'browser_limit_reached', retryable: true } });
            expect(await execute({ actionId: 'browser.view.close', context: {}, input: {
                kind: 'closeView', commandId: 'close_live_session_b', browserSessionId: 'live_session_b', viewId: 'view',
            } })).toMatchObject({ status: 'dispatched' });
            expect(await execute(retryArgs)).toMatchObject({ status: 'dispatched' });
            await runtime.dispose?.();
            runtime = undefined;
            // Runtime disposal settles the engines. Session deletion owns profile purge.
            const retainedProfiles = profiles.listProfiles();
            expect(retainedProfiles.map(profile => profile.owner.id).sort()).toEqual(['live_session_b', 'live_session_c']);
            expect(capture.resolvePageHandle({ browserSessionId: 'live_session_c', viewId: 'view' })).toBeNull();
            for (const profile of retainedProfiles) {
                expect(await profiles.purgeForSessionDeleted({ sessionId: profile.owner.id })).toEqual({
                    purgedProfileIds: [profile.profileId], failedProfileIds: [],
                });
            }
            expect(profiles.listProfiles()).toEqual([]);
        } finally {
            resourcesPolicy.stop();
            try { if (runtime?.ok) await runtime.dispose?.(); }
            finally {
                viewLifetime.abort();
                await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
                await rm(profileRoot, { recursive: true, force: true });
            }
        }
    }, 120_000);
});
