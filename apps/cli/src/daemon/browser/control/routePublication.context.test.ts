import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import type { BrowserRequestRulesV1 } from '@happier-dev/protocol';
import type { RuntimeActionExecuteArgs } from '@happier-dev/protocol/actions';
import { BROWSER_REQUEST_RULES_ACTION_IDS_V1, BROWSER_VIEW_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { createDaemonRuntimeActionExecutor } from '../../runtimeActionExecutor';
import { createBrowserAutomationRuntimeProvisioner } from '../sidecar/provisioning';
import type { SidecarBrowserBinaryCandidate } from '../sidecar/binary';
import type { PreparedBrowserRequests } from '../sidecar/preparedRequests';
import { createBrowserRoutePublication } from './routePublication';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createProductBrowserSidecarControlAdapterFactory } from '../sidecar/productSource';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from '../sidecar/launchOwner';
import { createSnapshotMaskingFixture } from '../context/cdp/snapshotMasking.testkit';
import { createDaemonSessionMutationCustody } from '../../connectedServices/usageLimitRecovery/createDaemonUsageLimitRecoveryMutationCustody';
import type { BrowserDaemonControlRoutes } from './routes';
import type { BrowserContextRoutes } from '../context/routes';

const environment = vi.hoisted(() => ({ home: '' }));
vi.mock('@/configuration', async importOriginal => {
    const actual = await importOriginal<typeof import('@/configuration')>();
    return { ...actual, configuration: new Proxy(actual.configuration, { get(target, key, receiver) {
        if (key === 'happyHomeDir') return environment.home;
        if (key === 'logsDir') return join(environment.home, 'logs');
        return Reflect.get(target, key, receiver);
    } }) };
});

it.each(['actionPopup', 'optionsPage'] as const)('captures an admitted persistent-profile extension $0 through published context routes', async kind => {
    const root = await mkdtemp(join(tmpdir(), 'browser-popup-context-'));
    environment.home = root;
    const profiles = createBrowserProfileStore({ storageRootDirectory: root,
        partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    const profile = await profiles.registerPersistentProfile({ profileId: 'personal', storageMode: 'user',
        owner: { kind: 'user', id: 'owner' }, cleanupOnSessionClose: false });
    const extension = { id: 'a'.repeat(32), name: 'Fixture', version: '1', enabled: true,
        source: { kind: 'unpacked' as const, directory: '/fixture' }, directory: join(root, 'extension'),
        permissions: [], hostPermissions: [], actionPopup: 'popup.html', optionsPage: 'options.html' };
    await profiles.setExtension(profile.profileId, extension);
    let managedPackageAvailable = false;
    const engine = new EventEmitter();
    const factory = createProductBrowserSidecarControlAdapterFactory({ profileStore: profiles,
        resolveManagedCandidate: async () => managedPackageAvailable ? ({ source: 'managedBrowserPackage', executablePath: '/managed/chrome',
            discoveryKind: 'managedRuntime', available: true, provenance: { origin: 'managed_package',
                pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }) : null,
        createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
            // Only OS process and Chromium/CDP boundaries are substituted.
            spawnProcess: () => {
                const child = engine; const stderr = new PassThrough();
                return Object.assign(child, { pid: 84, stderr, stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
                    kill: () => { child.emit('exit', 0, 'SIGTERM'); return true; } });
            },
            connectTransport: async () => ({ transport: {
                openPage: async () => ({ targetId: 'popup-target', sessionId: 'popup-cdp' }),
                // A retained profile's Chromium flushes and exits when asked to close.
                dispatchBrowserCommand: async command => { if (command.method === 'Browser.close') engine.emit('exit', 0, null); return {}; },
                dispatchPageCommand: async command => {
                    if (command.method === 'DOMSnapshot.captureSnapshot') return createSnapshotMaskingFixture();
                    if (command.method === 'Runtime.evaluate') return { result: { type: 'string', value: 'Extension control' } };
                    return {};
                },
            } }),
        }),
    });
    let control: BrowserDaemonControlRoutes | undefined;
    let context: BrowserContextRoutes | undefined;
    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({ features: { browser: { enabled: true,
        viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true }, context: { enabled: true } } } });
    const publication = createBrowserRoutePublication({ params: {
        machineId: 'machine', credentials, serverBaseUrl: 'http://127.0.0.1:3030', processEnv: {},
        getApiMachineForSessions: () => null, browserSidecarControlAdapterFactory: factory,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        onBrowserControlRoutesReady: value => { control = value; },
        onBrowserContextRoutesReady: value => { context = value; },
    }, readSessionAccountId: () => 'owner', runtimeActionRouteProviderTarget: {},
        setGuardBrowserResourceOwner: () => {}, shutdownSignal: new AbortController().signal,
        resolveServerFeaturesSnapshot: () => ({ status: 'ready', features }) });
    try {
        await publication.refreshBrowserRouteOwners();
        expect(await control?.extensions?.execute('browser.extensions.list', { machineId: 'machine' }))
            .toMatchObject({ status: 'ready', entries: [{ profileId: profile.profileId, extension }] });
        expect(await control?.extensions?.execute('browser.extensions.openActionPopup',
            { machineId: 'machine', browserSessionId: 'session', viewId: 'before-install',
                profileId: profile.profileId, extensionId: extension.id, commandId: 'before-install' }))
            .toMatchObject({ status: 'unavailable', code: 'managed_browser_required' });
        managedPackageAvailable = true;
        await publication.refreshBrowserRouteOwners();
        const view = { browserSessionId: 'session', viewId: 'extension-view' };
        expect(await control?.extensions?.execute(kind === 'actionPopup' ? 'browser.extensions.openActionPopup' : 'browser.extensions.openOptions',
            { machineId: 'machine', ...view, profileId: profile.profileId, extensionId: extension.id, commandId: 'open' }))
            .toMatchObject({ status: 'dispatched' });
        expect(await context?.captureSnapshot?.({ ...view, navigationGeneration: 0, contextId: 'snapshot' }))
            .toMatchObject({ visibleText: 'Extension control', sourceViewId: view.viewId });
        expect(control?.getCommandAccessFailure?.({ ...view, commandId: 'guest-access' }, {
            machineAdmission: { role: 'use', actorAccountId: 'guest', custodianAccountId: 'owner',
                machineId: 'machine', installationId: 'installation', encryptionMode: 'plain' },
        }))
            .toMatchObject({ status: 'failed', error: { code: 'profile_policy_denied' } });
        const openInNextSession = () => control?.extensions?.execute(kind === 'actionPopup' ? 'browser.extensions.openActionPopup' : 'browser.extensions.openOptions',
            { machineId: 'machine', browserSessionId: 'next-session', viewId: 'next-view', profileId: profile.profileId,
                extensionId: extension.id, commandId: 'next-open' });
        expect(await openInNextSession()).toMatchObject({ status: 'failed', error: { code: 'profile_policy_denied' } });
        await publication.purgeBrowserStorageForSessionDeleted('unrelated-session');
        expect(await openInNextSession()).toMatchObject({ status: 'failed', error: { code: 'profile_policy_denied' } });
        await publication.purgeBrowserStorageForSessionDeleted(view.browserSessionId);
        expect(control?.listViews?.(view.browserSessionId)).toEqual([]);
        expect(await profiles.loadPersistentProfile(profile.profileId)).toMatchObject({ lifecycleState: 'active' });
        expect((await profiles.listExtensions(profile.profileId)).ok).toBe(true);
        expect(await openInNextSession()).toMatchObject({ status: 'dispatched' });
    } finally {
        await publication.dispose();
        await rm(root, { recursive: true, force: true });
    }
});

async function setupFirstPageEditor(platformUnavailable = false) {
    const root = await mkdtemp(join(tmpdir(), 'first-page-editor-'));
    environment.home = root;
    const browserSessionId = 'editor-session';
    const url = 'https://page.test/';
    const rules: BrowserRequestRulesV1 = { v: 1, services: [{
        id: 'preview', name: 'Preview', mode: 'answers', origins: ['https://page.test'],
        unanswered: 'pass', answers: [{ method: 'GET', path: '/', status: 200, headers: {},
            body: { encoding: 'utf8', data: 'Prepared preview' } }],
    }] };
    const installed: SidecarBrowserBinaryCandidate = { source: 'managedBrowserPackage', discoveryKind: 'managedRuntime',
        available: true, executablePath: '/managed/chrome', provenance: { origin: 'managed_package',
            pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } };
    let acquired = false;
    let failInstall = false;
    const resolveCandidate = async (): Promise<SidecarBrowserBinaryCandidate | null> =>
        platformUnavailable ? null : acquired ? installed : { source: 'managedBrowserPackage', discoveryKind: 'managedRuntime', available: false };
    const install = vi.fn(async () => {
        if (failInstall) return { ok: false as const, errorMessage: 'fixture archive unavailable' };
        acquired = true;
        return { ok: true as const, executablePath: '/managed/chrome', pinnedVersion: '127.0.6533.88', integrityDigest: `sha256:${'a'.repeat(64)}` };
    });
    let installedPolicy: PreparedBrowserRequests | undefined;
    const firstNavigations: Array<{ url: string; decision?: ReturnType<PreparedBrowserRequests['answerRequest']> }> = [];
    const engine = new EventEmitter();
    const factory = createProductBrowserSidecarControlAdapterFactory({ platform: 'linux', resolveManagedCandidate: resolveCandidate,
        readSessionAccountId: () => 'owner',
        createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
            spawnProcess: () => {
                const stderr = new PassThrough();
                return Object.assign(engine, { pid: 84, stderr, stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
                    kill: () => { engine.emit('exit', 0, 'SIGTERM'); return true; } });
            },
            connectTransport: async () => ({ transport: {
                installPreparedRequests: async policy => { installedPolicy = policy; },
                openPage: async request => {
                    firstNavigations.push({ url: request.url, decision: installedPolicy?.answerRequest({
                        address: request.url, method: 'GET',
                    }) });
                    return { targetId: 'target', sessionId: 'cdp' };
                },
                dispatchBrowserCommand: async command => {
                    if (command.method === 'Browser.close') engine.emit('exit', 0, null);
                    return {};
                },
                dispatchPageCommand: async command => {
                    if (command.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main', loaderId: 'first', url } } };
                    if (command.method === 'Runtime.evaluate') return { result: { value: 'complete' } };
                    return {};
                },
            } }),
        }),
    });
    let control: BrowserDaemonControlRoutes | undefined;
    const credentials = { token: 'fixture', encryption: null } as const;
    const features = FeaturesResponseSchema.parse({ features: { browser: { enabled: true,
        viewTargets: { enabled: true }, internal: { enabled: true }, sidecar: { enabled: true } } } });
    const snapshot = () => ({ status: 'ready' as const, features });
    const publication = createBrowserRoutePublication({ params: {
        machineId: 'machine', credentials, serverBaseUrl: 'http://127.0.0.1:3030', processEnv: {},
        getApiMachineForSessions: () => null, browserSidecarControlAdapterFactory: factory,
        daemonSessionMutationCustody: createDaemonSessionMutationCustody({ credentials }),
        onBrowserControlRoutesReady: value => { control = value; },
    }, readSessionAccountId: () => 'owner', runtimeActionRouteProviderTarget: {},
        setGuardBrowserResourceOwner: () => {}, shutdownSignal: new AbortController().signal,
        resolveServerFeaturesSnapshot: snapshot });
    const provisioner = createBrowserAutomationRuntimeProvisioner({
        resolveManagedCandidate: resolveCandidate, installManagedBrowserChromium: install,
        refreshRouteOwners: publication.refreshBrowserRouteOwners,
    });
    const execute = createDaemonRuntimeActionExecutor({ env: { NODE_ENV: 'test' }, resolveServerFeaturesSnapshot: snapshot,
        resolveRouteOwners: () => ({ browserControl: control, provisionBrowserAutomationRuntime: provisioner.provision }) });
    await publication.refreshBrowserRouteOwners();
    return {
        install, firstNavigations,
        failInstall: (fail: boolean) => { failInstall = fail; },
        set: (context: RuntimeActionExecuteArgs['context'] = {}) => execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.set,
            input: { browserSessionId, liveAnswers: true, rules }, context }),
        read: () => execute({ actionId: BROWSER_REQUEST_RULES_ACTION_IDS_V1.read, input: { browserSessionId }, context: {} }),
        open: (commandId: string) => execute({ actionId: BROWSER_VIEW_OPEN_ACTION_ID_V1, input: {
            kind: 'openView', commandId, browserSessionId, viewId: 'page', platform: 'web',
            target: { kind: 'externalUrl', targetId: 'page', url },
        }, context: {} }),
        purge: () => publication.purgeBrowserStorageForSessionDeleted(browserSessionId),
        async dispose() {
            try { await publication.dispose(); }
            finally { await rm(root, { recursive: true, force: true }); }
        },
    };
}

it('sets rules before Chromium installation and uses them on the first navigation', async () => {
    const fixture = await setupFirstPageEditor();
    try {
        expect(await fixture.set()).toEqual({ ok: true, changed: true });
        expect(await fixture.read()).toMatchObject({ services: [{ serviceId: 'preview' }] });
        expect(fixture.install).not.toHaveBeenCalled();
        expect(fixture.firstNavigations).toEqual([]);
        const opened = await fixture.open('cold-open');
        expect(opened, JSON.stringify(opened)).toMatchObject({ status: 'dispatched' });
        expect(fixture.install).toHaveBeenCalledOnce();
        expect(fixture.firstNavigations).toMatchObject([{ url: 'https://page.test/',
            decision: { kind: 'answer', answer: { status: 200, body: { data: 'Prepared preview' } } } }]);
    } finally { await fixture.dispose(); }
});

it('keeps prepared editor rules after an install failure for a later successful Open', async () => {
    const fixture = await setupFirstPageEditor();
    try {
        fixture.failInstall(true);
        expect(await fixture.set()).toEqual({ ok: true, changed: true });
        expect(fixture.install).not.toHaveBeenCalled();
        expect(await fixture.open('failed-open')).toMatchObject({ ok: false, errorCode: 'browser_runtime_provisioning_failed' });
        fixture.failInstall(false);
        const opened = await fixture.open('later-open');
        expect(opened, JSON.stringify(opened)).toMatchObject({ status: 'dispatched' });
        expect(fixture.install).toHaveBeenCalledTimes(2);
        expect(fixture.firstNavigations).toMatchObject([{ url: 'https://page.test/',
            decision: { kind: 'answer', answer: { status: 200, body: { data: 'Prepared preview' } } } }]);
    } finally { await fixture.dispose(); }
});

it('checks custody before Chromium is installed and removes rules for a deleted unopened Session', async () => {
    const fixture = await setupFirstPageEditor(true);
    try {
        expect(await fixture.set({ machineAdmission: { role: 'use', actorAccountId: 'guest', custodianAccountId: 'owner',
            machineId: 'machine', installationId: 'installation', encryptionMode: 'plain' } }))
            .toMatchObject({ ok: false, errorCode: 'profile_policy_denied' });
        expect(await fixture.set()).toEqual({ ok: true, changed: true });
        expect(await fixture.open('unavailable-open')).toMatchObject({ status: 'failed', error: { code: 'adapter_unavailable' } });
        expect(fixture.install).not.toHaveBeenCalled();
        await fixture.purge();
        expect(await fixture.read()).toEqual({ services: [], unanswered: [] });
    } finally { await fixture.dispose(); }
});
