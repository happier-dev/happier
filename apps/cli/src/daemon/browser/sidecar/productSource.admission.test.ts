import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdtemp, readFile, readdir, readlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readMachineResourcesPolicyV1SnapshotFromMetadata } from '@happier-dev/protocol/machines/resources/machineResourcesPolicyV1';
import { BrowserCommandDispatchResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import { installLocalServiceCensusFixture } from '../../local/services/inventory/platform/censusFixture.testkit';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';
import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';

// OS memory, process/filesystem and CDP network boundaries only; admission,
// profiles, process settlement and view bindings execute their real owners.
vi.mock('node:fs/promises', async original => {
    const actual = await original<typeof import('node:fs/promises')>();
    return { ...actual, readFile: vi.fn(actual.readFile), readdir: vi.fn(actual.readdir), readlink: vi.fn(actual.readlink) };
});
beforeEach(async () => {
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(readFile).mockImplementation(fs.readFile);
    vi.mocked(readdir).mockImplementation(fs.readdir);
    vi.mocked(readlink).mockImplementation(fs.readlink);
});
afterEach(() => vi.clearAllMocks());

async function host(initialOverride: number | null = null,
    openPage = async () => ({ targetId: 'target', sessionId: 'cdp' }),
    dispatchPageCommand = async () => ({}), storageRootDirectory = '/unused/admission') {
    let override = initialOverride;
    let failTransportDisposal = false;
    let rejectBrowserClose = false;
    let deferredExit: (() => void) | undefined;
    const children: EventEmitter[] = [];
    const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    const fsBoundaries = { readFile, readdir, readlink };
    const profiles = createBrowserProfileStore({ storageRootDirectory,
        partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory }),
        ...(storageRootDirectory === '/unused/admission' ? { removeDirectory: async () => {} } : {}),
    });
    const factory = createProductBrowserSidecarControlAdapterFactory({
        profileStore: profiles,
        readMachineResourcesPolicy: () => readMachineResourcesPolicyV1SnapshotFromMetadata({
            metadata: { resourcesPolicyV1: { v: 1, processes: { browserMaxConcurrent: override } } },
            metadataVersion: 1, hasContentKey: true,
        }),
        resolveManagedCandidate: async () => ({ source: 'managedBrowserPackage', executablePath: '/managed/chrome',
            discoveryKind: 'managedRuntime', available: true, provenance: { origin: 'managed_package',
                pinnedVersion: '127.0.6533.88', channel: 'stable', integrityDigest: `sha256:${'a'.repeat(64)}`, license: 'BSD-3-Clause' } }),
        createLaunchOwnerFactory: input => createBrowserSidecarLaunchOwnerControlAdapterFactory({ ...input,
            spawnProcess: () => {
                installLocalServiceCensusFixture([{ pid: 42, ppid: process.pid, command: ['chromium'] }]);
                // Keep the process census virtual without intercepting the profile store's files.
                for (const method of ['readFile', 'readdir', 'readlink'] as const) {
                    const mock = vi.mocked(fsBoundaries[method]);
                    const procfs = mock.getMockImplementation()!;
                    mock.mockImplementation((...args: Parameters<typeof procfs>) => {
                        const path = String(args[0]);
                        return Reflect.apply(path === '/proc' || path.startsWith('/proc/') ? procfs : fs[method], undefined, args);
                    });
                }
                const child = new EventEmitter();
                const stderr = new PassThrough();
                children.push(child);
                return Object.assign(child, { pid: 42, stderr, stdio: [null, null, stderr, new PassThrough(), new PassThrough()],
                    kill: () => {
                        if (deferredExit) deferredExit();
                        else child.emit('exit', 0, 'SIGTERM');
                        return true;
                    } });
            },
            connectTransport: async () => ({ dispose: () => {
                if (failTransportDisposal) { failTransportDisposal = false; throw new Error('CDP connection cleanup failed'); }
            }, transport: { openPage,
                dispatchPageCommand, dispatchBrowserCommand: async (command: Readonly<{ method: string }>) => {
                    // These engines only end by signal.
                    if (rejectBrowserClose || command.method === 'Browser.close') throw new Error('fixture_close_rejected');
                    return { success: true };
                } } }),
        }),
    });
    const runtime = await factory({ machineId: 'machine' });
    if (!runtime.ok) throw new Error(runtime.disabledReason);
    const open = (session: string, viewId = 'view', profileId?: string) => runtime.adapter.dispatchCommand({ kind: 'openView', commandId: `open_${session}_${viewId}`,
        browserSessionId: session, viewId, platform: 'web', focus: true,
        ...(profileId ? { profileId } : {}),
        target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' } });
    return { runtime, profiles, children, open, setOverride: (value: number | null) => { override = value; },
        deferProcessExit: () => new Promise<void>(resolve => { deferredExit = resolve; }),
        failNextTransportDisposal: () => { failTransportDisposal = true; },
        rejectBrowserClose: () => { rejectBrowserClose = true; } };
}

describe('browser engine admission', () => {
    it('keeps both pages open when another Session holds the selected profile', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-browser-profile-admission-'));
        let nextPage = 0;
        const h = await host(null, async () => {
            const id = String(++nextPage);
            return { targetId: id, sessionId: id };
        }, undefined, root);
        const select = (profileId: string) => h.runtime.adapter.replaceProfile!({
            kind: 'openView', commandId: 'select', browserSessionId: 'editing', viewId: 'draft',
            platform: 'web', focus: true, profileId,
            target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' },
        });
        const pages = () => h.runtime.adapter.listViews?.('editing')?.map(view => view.viewId);
        try {
            for (const profileId of ['busy', 'free']) {
                await h.profiles.registerPersistentProfile({ profileId, displayName: profileId, storageMode: 'user',
                    owner: { kind: 'user', id: 'owner' } });
            }
            expect(await h.open('other', 'page', 'busy')).toMatchObject({ status: 'dispatched' });
            expect(await h.open('editing', 'draft')).toMatchObject({ status: 'dispatched' });
            expect(await h.open('editing', 'notes')).toMatchObject({ status: 'dispatched' });
            expect(pages()).toEqual(['draft', 'notes']);
            const draft = h.runtime.contextCapture?.resolvePageHandle({ browserSessionId: 'editing', viewId: 'draft' });
            const notes = h.runtime.contextCapture?.resolvePageHandle({ browserSessionId: 'editing', viewId: 'notes' });
            expect(draft).toBeTruthy();
            expect(notes).toBeTruthy();

            expect(await select('busy')).toMatchObject({ status: 'failed', error: { code: 'profile_policy_denied' } });
            expect(pages()).toEqual(['draft', 'notes']);
            expect(h.runtime.contextCapture?.resolvePageHandle({ browserSessionId: 'editing', viewId: 'draft' })).toEqual(draft);
            expect(h.runtime.contextCapture?.resolvePageHandle({ browserSessionId: 'editing', viewId: 'notes' })).toEqual(notes);

            const selected = await select('free');
            expect(selected.status, selected.status === 'failed' ? selected.error.message : undefined).toBe('dispatched');
            expect(pages()).toEqual(['draft']);
        } finally {
            await h.runtime.dispose?.();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('keeps the active page when its previous saved profile is deleted', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-browser-profile-admission-'));
        let nextPage = 0;
        const h = await host(null, async () => {
            const id = String(++nextPage);
            return { targetId: id, sessionId: id };
        }, undefined, root);
        const view = { browserSessionId: 'session', viewId: 'draft' };
        try {
            for (const profileId of ['first', 'second']) {
                await h.profiles.registerPersistentProfile({ profileId, displayName: profileId, storageMode: 'user',
                    owner: { kind: 'user', id: 'owner' } });
            }
            expect(await h.open(view.browserSessionId, view.viewId, 'first')).toMatchObject({ status: 'dispatched' });
            expect(await h.runtime.adapter.replaceProfile!({
                ...view, kind: 'openView', commandId: 'select', profileId: 'second', platform: 'web', focus: true,
                target: { kind: 'externalUrl', targetId: 'target', url: 'https://example.test' },
            })).toMatchObject({ status: 'dispatched' });
            const capture = h.runtime.contextCapture!;
            const activePage = capture.resolvePageHandle(view);
            expect(activePage).toBeTruthy();

            expect(await h.profiles.purgeForExplicitRequest({ profileIds: ['first'] })).toMatchObject({ purgedProfileIds: ['first'] });
            expect(capture.resolvePageHandle(view)).toEqual(activePage);
            expect(await h.runtime.adapter.dispatchCommand({ ...view, kind: 'focusView', commandId: 'focus' }))
                .toMatchObject({ status: 'dispatched' });

            expect(await h.profiles.purgeForExplicitRequest({ profileIds: ['second'] })).toMatchObject({ purgedProfileIds: ['second'] });
            expect(capture.resolvePageHandle(view)).toBeNull();
        } finally {
            await h.runtime.dispose?.();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('admits a fifth concurrent engine with no configured limit', async () => {
        const h = await host();
        try {
            const results = await Promise.all(Array.from({ length: 5 }, (_, i) => h.open(`session_${i}`)));
            expect(results).toMatchObject(Array.from({ length: 5 }, () => ({ status: 'dispatched' })));
            expect(h.children).toHaveLength(5);
        } finally { await h.runtime.dispose?.(); }
    });

    it('reports the operator-set browser limit when a distinct engine cannot start', async () => {
        const h = await host(1);
        try {
            expect(await h.open('first')).toMatchObject({ status: 'dispatched' });
            const refused = BrowserCommandDispatchResultV1Schema.parse(await h.open('second'));
            expect(refused).toMatchObject({ status: 'failed', completion: 'known', error: {
                code: 'browser_limit_reached', retryable: true, message: expect.stringMatching(/1 of 1 .* in use/),
            } });
            expect(h.children).toHaveLength(1);
        } finally { await h.runtime.dispose?.(); }
    });

    it('settles retained Session stop through process teardown when Browser.close is rejected', async () => {
        const h = await host();
        h.profiles.register({ profileId: 'retained-stop', storageMode: 'user',
            owner: { kind: 'user', id: 'owner' }, cleanupOnSessionClose: false });
        try {
            expect(await h.open('retained', 'view', 'retained-stop')).toMatchObject({ status: 'dispatched' });
            h.rejectBrowserClose();
            await expect(h.runtime.stopSession?.('retained')).resolves.toBeUndefined();
            expect(h.runtime.readResourceTargets?.()).toEqual([]);
        } finally { await h.runtime.dispose?.(); }
    });

    it('releases an engine with no usable views after a failed first open so a waiting session can recover', async () => {
        let failOpen = true;
        const h = await host(1, async () => {
            if (failOpen) { failOpen = false; throw new Error('CDP page creation failed'); }
            return { targetId: 'target', sessionId: 'cdp' };
        });
        try {
            expect(await h.open('failed')).toMatchObject({ status: 'failed', completion: 'unknown' });
            expect(await h.open('waiting')).toMatchObject({ status: 'dispatched' });
            expect(h.profiles.listProfiles().map(profile => profile.owner.id)).toEqual(['failed', 'waiting']);
        } finally { await h.runtime.dispose?.(); }
    });

    it('does not retire an empty engine while another view is still opening in that session', async () => {
        let resolvePage!: (value: { targetId: string; sessionId: string }) => void;
        const pendingPage = new Promise<{ targetId: string; sessionId: string }>(resolve => { resolvePage = resolve; });
        let opens = 0;
        const h = await host(1, async () => {
            if (++opens === 1) throw new Error('First CDP page creation failed');
            return pendingPage;
        });
        try {
            const failed = h.open('same', 'failed');
            const pending = h.open('same', 'pending');
            expect(await failed).toMatchObject({ status: 'failed' });
            expect(await h.open('waiting')).toMatchObject({ error: { code: 'browser_limit_reached' } });
            resolvePage({ targetId: 'pending', sessionId: 'cdp' });
            expect(await pending).toMatchObject({ status: 'dispatched' });
            expect(h.runtime.adapter.listViews?.('same')).toHaveLength(1);
        } finally { resolvePage({ targetId: 'pending', sessionId: 'cdp' }); await h.runtime.dispose?.(); }
    });

    it('reserves one slot per new engine during concurrent starts and reuses an existing engine for another view', async () => {
        const h = await host(2);
        try {
            const opened = await Promise.all(['first', 'second', 'third'].map(session => h.open(session)));
            expect(opened).toMatchObject([
                { status: 'dispatched' },
                { status: 'dispatched' },
                { status: 'failed', completion: 'known', error: { code: 'browser_limit_reached' } },
            ]);
            expect(await h.open('first', 'second_view')).toMatchObject({ status: 'dispatched' });
            expect(h.children).toHaveLength(2);
            expect(h.profiles.listProfiles()).toHaveLength(2);
        } finally { await h.runtime.dispose?.(); }
    });

    it('retries waiting opens after the last view closes or a process exits, keeping other sessions intact', async () => {
        const h = await host(1);
        try {
            expect(await h.open('first')).toMatchObject({ status: 'dispatched' });
            expect(await h.open('waiting')).toMatchObject({ error: { code: 'browser_limit_reached' } });
            expect(await h.runtime.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'first', viewId: 'view' }))
                .toMatchObject({ status: 'dispatched' });
            expect(await h.open('waiting')).toMatchObject({ status: 'dispatched' });
            h.children[1]!.emit('exit', 1, null);
            expect(await h.open('after_crash')).toMatchObject({ status: 'dispatched' });
            expect(h.profiles.listProfiles().map(profile => profile.owner.id)).toEqual(['first', 'waiting', 'after_crash']);
        } finally { await h.runtime.dispose?.(); }
    });

    it('keeps a stopping engine admitted until its actual exit, then allows a waiting session to retry', async () => {
        const h = await host(1);
        try {
            expect(await h.open('first')).toMatchObject({ status: 'dispatched' });
            const stopping = h.deferProcessExit();
            const close = h.runtime.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'first', viewId: 'view' });
            await stopping;
            expect(await h.open('waiting')).toMatchObject({ error: { code: 'browser_limit_reached' } });
            h.children[0]!.emit('exit', 0, 'SIGTERM');
            expect(await close).toMatchObject({ status: 'dispatched' });
            expect(await h.open('waiting')).toMatchObject({ status: 'dispatched' });
        } finally {
            // The fixture deliberately delays OS exit; settle every owned child
            // before awaiting teardown, including on an assertion failure.
            const disposal = h.runtime.dispose?.();
            await Promise.resolve();
            for (const child of h.children) child.emit('exit', 0, 'SIGTERM');
            await disposal;
        }
    });

    it('retires the last-view engine after an already-issued navigation drains', async () => {
        let started!: () => void;
        const navigating = new Promise<void>(resolve => { started = resolve; });
        let acknowledge!: () => void;
        const acknowledgement = new Promise<void>(resolve => { acknowledge = resolve; });
        const h = await host(1, undefined, async () => { started(); await acknowledgement; return {}; });
        try {
            expect(await h.open('first')).toMatchObject({ status: 'dispatched' });
            const navigation = h.runtime.adapter.dispatchCommand({ kind: 'navigate', commandId: 'navigate',
                browserSessionId: 'first', viewId: 'view', url: 'https://example.test/next' });
            await navigating;
            expect(await h.runtime.adapter.dispatchCommand({ kind: 'closeView', commandId: 'close', browserSessionId: 'first', viewId: 'view' }))
                .toMatchObject({ status: 'dispatched' });
            expect(await h.open('waiting')).toMatchObject({ error: { code: 'browser_limit_reached' } });
            acknowledge();
            await navigation;
            expect(await h.open('waiting')).toMatchObject({ status: 'dispatched' });
        } finally { acknowledge(); await h.runtime.dispose?.(); }
    });

    it('applies custom overrides on the next open without stopping existing work and clears the limit', async () => {
        const h = await host(5);
        try {
            for (let i = 0; i < 5; i++) expect(await h.open(`session_${i}`)).toMatchObject({ status: 'dispatched' });
            expect(await h.open('waiting')).toMatchObject({ error: { code: 'browser_limit_reached' } });
            h.setOverride(6);
            expect(await h.open('waiting')).toMatchObject({ status: 'dispatched' });
            h.setOverride(null);
            expect(await h.open('another')).toMatchObject({ status: 'dispatched' });
            expect(await h.open('session_0', 'second')).toMatchObject({ status: 'dispatched' });
            expect(h.children).toHaveLength(7);
        } finally { await h.runtime.dispose?.(); }
    });

    it('releases an exited engine even when CDP cleanup fails, while keeping that profile unusable', async () => {
        const h = await host(1);
        try {
            expect(await h.open('first')).toMatchObject({ status: 'dispatched' });
            h.failNextTransportDisposal();
            expect(await h.profiles.purgeForSessionDeleted({ sessionId: 'first' })).toMatchObject({ failedProfileIds: [expect.any(String)] });
            expect(await h.open('other')).toMatchObject({ status: 'dispatched' });
            expect(await h.open('first')).toMatchObject({ status: 'failed' });
            expect(h.children).toHaveLength(2);
            expect(h.profiles.listProfiles().find(profile => profile.owner.id === 'first')?.lifecycleState).toBe('unusable');
        } finally { await h.runtime.dispose?.(); }
    });
});
