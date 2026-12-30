import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const osBoundary = vi.hoisted(() => ({ restriction: '1\n', usernsFailed: true }));
vi.mock('node:fs/promises', async importOriginal => ({
    ...await importOriginal<typeof import('node:fs/promises')>(),
    readFile: vi.fn(async () => osBoundary.restriction),
}));
vi.mock('node:child_process', async importOriginal => ({
    ...await importOriginal<typeof import('node:child_process')>(),
    execFile: vi.fn((_command, _args, callback) => callback(osBoundary.usernsFailed ? new Error('EPERM') : null, '', '')),
}));

import { createBrowserSidecarLaunchOwnerControlAdapterFactory } from './launchOwner';
import { BROWSER_SANDBOX_NEXT_ACTION, managedChromiumAppArmorProfile } from './sandbox';
import { createProductBrowserSidecarControlAdapterFactory } from './productSource';
import { createBrowserProfileStore } from '../profiles/store';
import { createBrowserStoragePartitionOwner } from '../storage/partitions';

const originalPlatform = process.platform;
beforeEach(() => { Object.defineProperty(process, 'platform', { value: 'linux' }); });
afterEach(() => { Object.defineProperty(process, 'platform', { value: originalPlatform }); });

function exitedBrowser(message: string) {
    const child = new EventEmitter();
    const stderr = new EventEmitter();
    queueMicrotask(() => { stderr.emit('data', message); child.emit('exit', null, 'SIGABRT'); });
    return Object.assign(child, { pid: 42, stderr, stdio: [null, null, null, new PassThrough(), new PassThrough()], kill: () => true });
}

describe('managed Chromium sandbox diagnosis', () => {
    it('passes the diagnosed sandbox recovery to finite render callers', async () => {
        osBoundary.restriction = '1\n';
        osBoundary.usernsFailed = true;
        const directory = await mkdtemp(join(tmpdir(), 'happier-browser-sandbox-render-'));
        const profileStore = createBrowserProfileStore({
            storageRootDirectory: directory,
            partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: directory }),
        });
        const factory = createProductBrowserSidecarControlAdapterFactory({
            profileStore,
            resolveManagedCandidate: async () => ({
                source: 'managedBrowserPackage',
                executablePath: '/managed/chrome',
                discoveryKind: 'managedRuntime',
                available: true,
                provenance: {
                    origin: 'managed_package',
                    pinnedVersion: '127.0.6533.88',
                    channel: 'stable',
                    integrityDigest: `sha256:${'a'.repeat(64)}`,
                    license: 'BSD-3-Clause',
                },
            }),
            createLaunchOwnerFactory: options => createBrowserSidecarLaunchOwnerControlAdapterFactory({
                ...options,
                spawnProcess: () => exitedBrowser('No usable sandbox!'),
            }),
        });
        try {
            const runtime = await factory({ machineId: 'machine' });
            if (!runtime.ok || !runtime.renderFiniteBatch) throw new Error('Finite rendering is unavailable.');
            try {
                await expect(runtime.renderFiniteBatch([{
                    html: '<div>Frame</div>',
                    viewport: { width: 390, height: 420 },
                    operation: { kind: 'pdf' },
                }])).resolves.toMatchObject({
                    ok: false,
                    errorCode: 'sandbox_unavailable',
                    message: expect.stringContaining(BROWSER_SANDBOX_NEXT_ACTION),
                });
            } finally {
                await runtime.dispose?.();
            }
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
    });

    it('attaches the exception to exactly the managed executable, not a directory or global policy', () => {
        const path = '/home/browser user/tools/browser-chromium/current/chrome-linux-arm64/chrome';
        const profile = managedChromiumAppArmorProfile(path);
        expect(profile.content).toContain(`"${path}" flags=(unconfined)`);
        expect(profile.content).toContain('userns,');
        expect(profile.content).not.toContain('*');
        expect(managedChromiumAppArmorProfile('/different/chrome').name).not.toBe(profile.name);
        expect(() => managedChromiumAppArmorProfile('/managed/*/chrome')).toThrow();
        expect(() => managedChromiumAppArmorProfile('/managed/{a,b}/chrome')).toThrow();
    });
    it.each([
        ['1\n', true, 'No usable sandbox!', 'sandbox_unavailable'],
        ['0\n', true, 'No usable sandbox!', 'cdp_unavailable'],
        ['1\n', false, 'No usable sandbox!', 'cdp_unavailable'],
        ['1\n', true, 'Unrelated startup error', 'cdp_unavailable'],
    ] as const)('classifies failed launch with AppArmor=%s, failed userns=%s and stderr=%s', async (restriction, usernsFailed, browserStderr, errorCode) => {
        osBoundary.restriction = restriction;
        osBoundary.usernsFailed = usernsFailed;
        const factory = createBrowserSidecarLaunchOwnerControlAdapterFactory({
            browserSessionId: 'session', sidecarId: 'sidecar',
            profile: { profileId: 'profile', owner: { kind: 'session', id: 'session' }, storageMode: 'ephemeral', cleanupOnSessionClose: true },
            profileDirectory: '/tmp/profile',
            binaryResolution: { ok: true, source: 'managedBrowserPackage', executablePath: '/managed/chrome', discoveryKind: 'managedRuntime', diagnostics: [] },
            spawnProcess: () => exitedBrowser(browserStderr),
            cleanupProfileDirectory: () => {},
        });
        const result = await factory({ machineId: 'machine' });
        expect(result).toMatchObject({ ok: false, errorCode });
        if (!result.ok && errorCode === 'sandbox_unavailable') {
            expect(result.disabledReason).toContain('happier browser sandbox install');
        }
    });
});
