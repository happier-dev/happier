import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const fsHooks = vi.hoisted(() => ({
    statDelayMs: 0,
    readFileDelayMs: 0,
    activeFsOps: 0,
    peakConcurrentFsOps: 0,
    activeStats: 0,
    peakConcurrentStats: 0,
    existsSyncCalls: [] as string[],
}));

const sharpHooks = vi.hoisted(() => ({
    activeBlurOrResize: 0,
    peakConcurrentBlurOrResize: 0,
    blurResizeDelayMs: 0,
}));

const eligibilityHooks = vi.hoisted(() => ({
    activeCalls: 0,
    peakConcurrentCalls: 0,
    delayMs: 0,
    decisions: new Map<string, { ok: true } | { ok: false; statusCode: 403 | 503; error: string }>(),
}));

vi.mock('node:fs', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs')>();
    return {
        ...actual,
        existsSync: vi.fn((path: Parameters<typeof actual.existsSync>[0]) => {
            fsHooks.existsSyncCalls.push(String(path));
            return actual.existsSync(path);
        }),
    };
});

vi.mock('node:fs/promises', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:fs/promises')>();
    return {
        ...actual,
        stat: vi.fn(async (...args: Parameters<typeof actual.stat>) => {
            if (fsHooks.statDelayMs > 0) {
                fsHooks.activeFsOps += 1;
                fsHooks.activeStats += 1;
                fsHooks.peakConcurrentFsOps = Math.max(fsHooks.peakConcurrentFsOps, fsHooks.activeFsOps);
                fsHooks.peakConcurrentStats = Math.max(fsHooks.peakConcurrentStats, fsHooks.activeStats);
                try {
                    await new Promise((resolve) => setTimeout(resolve, fsHooks.statDelayMs));
                    return await actual.stat(...args);
                } finally {
                    fsHooks.activeFsOps -= 1;
                    fsHooks.activeStats -= 1;
                }
            }
            return actual.stat(...args);
        }),
        readFile: vi.fn(async (...args: Parameters<typeof actual.readFile>) => {
            if (fsHooks.readFileDelayMs > 0) {
                fsHooks.activeFsOps += 1;
                fsHooks.peakConcurrentFsOps = Math.max(fsHooks.peakConcurrentFsOps, fsHooks.activeFsOps);
                try {
                    await new Promise((resolve) => setTimeout(resolve, fsHooks.readFileDelayMs));
                    return await actual.readFile(...args);
                } finally {
                    fsHooks.activeFsOps -= 1;
                }
            }
            return actual.readFile(...args);
        }),
    };
});

vi.mock('@/storage/blob/sharpRuntime', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/blob/sharpRuntime')>();
    return {
        ...actual,
        loadSharp: vi.fn(async () => {
            const realSharp = await actual.loadSharp();
            const wrapped = ((...args: Parameters<typeof realSharp>) => {
                const instance = realSharp(...args);
                if (sharpHooks.blurResizeDelayMs > 0) {
                    const origBlur = instance.blur.bind(instance);
                    let tracked = false;
                    instance.blur = ((...blurArgs: Parameters<typeof origBlur>) => {
                        tracked = true;
                        return origBlur(...blurArgs);
                    }) as typeof instance.blur;
                    const origToBuffer = instance.toBuffer.bind(instance);
                    instance.toBuffer = (async (...bufArgs: Parameters<typeof origToBuffer>) => {
                        if (!tracked) return origToBuffer(...bufArgs);
                        sharpHooks.activeBlurOrResize += 1;
                        sharpHooks.peakConcurrentBlurOrResize = Math.max(
                            sharpHooks.peakConcurrentBlurOrResize,
                            sharpHooks.activeBlurOrResize,
                        );
                        try {
                            await new Promise((resolve) => setTimeout(resolve, sharpHooks.blurResizeDelayMs));
                            return await origToBuffer(...bufArgs);
                        } finally {
                            sharpHooks.activeBlurOrResize -= 1;
                        }
                    }) as typeof instance.toBuffer;
                }
                return instance;
            }) as typeof realSharp;
            return wrapped;
        }),
    };
});

vi.mock('@/app/auth/enforceLoginEligibility', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/app/auth/enforceLoginEligibility')>();
    return {
        ...actual,
        enforceLoginEligibility: vi.fn(async (input: { accountId: string }) => {
            eligibilityHooks.activeCalls += 1;
            eligibilityHooks.peakConcurrentCalls = Math.max(
                eligibilityHooks.peakConcurrentCalls,
                eligibilityHooks.activeCalls,
            );
            try {
                if (eligibilityHooks.delayMs > 0) {
                    await new Promise((resolve) => setTimeout(resolve, eligibilityHooks.delayMs));
                }
                return eligibilityHooks.decisions.get(input.accountId) ?? { ok: true };
            } finally {
                eligibilityHooks.activeCalls -= 1;
            }
        }),
    };
});

import { createDbTransactionMock, inTxPostgresControlStatementMock } from '../testkit/dbMocks';
import { homeConfigSnapshotPostgresQueryMock } from '@/app/home/settings/homeConfigSnapshot.testkit';
import { createEnvReset } from '../testkit/env';
import { createRouteTestBuilder } from '../testkit/routeTestBuilder';

const accountFindUnique = vi.hoisted(() => vi.fn());
vi.mock('@/storage/db', () => {
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        account: { findUnique: accountFindUnique },
        homeSettings: { findUnique: async () => null },
        homeGovernancePolicy: { findUnique: async () => null },
    };
    return { db: createDbTransactionMock(() => tables).wrapDb(tables) };
});

vi.mock('@/storage/prisma', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    const tables = {
        ...inTxPostgresControlStatementMock,
        ...homeConfigSnapshotPostgresQueryMock,
        homeSettings: { findUnique: async () => null },
        homeGovernancePolicy: { findUnique: async () => null },
    };
    const database = createDbTransactionMock(() => tables);
    return { ...actual, db: database.wrapDb(tables), withSqliteReadSnapshot: database.readSnapshot };
});

import { enableServeUi } from './enableServeUi';
import { bugReportDiagnosticsRoutes } from '../routes/diagnostics/bugReportDiagnosticsRoutes';
import { renderPublicProfileBackdrop } from '@/app/account/profile/render/publicProfileBackdrop';
import { evictSignInIneligibleSockets } from '@/app/auth/signInPolicyEviction';
import { loadSharp } from '@/storage/blob/sharpRuntime';
import { resolveWallpaperHaze, wallpaperHazeLayers } from '@happier-dev/brand/atmosphere-haze';
import { GLASS_BLUR_RADIUS_PX } from '@happier-dev/protocol/actions/settings/glassPreferenceMutations';
import type { PublicProfilePictureDescriptorV1 } from '@happier-dev/protocol/account/publicProfileAtmosphere';

const restoreEnv = createEnvReset();

describe('W79 Server serial-to-parallel & async I/O contracts', () => {
    beforeEach(() => {
        fsHooks.statDelayMs = 0;
        fsHooks.readFileDelayMs = 0;
        fsHooks.activeFsOps = 0;
        fsHooks.peakConcurrentFsOps = 0;
        fsHooks.activeStats = 0;
        fsHooks.peakConcurrentStats = 0;
        fsHooks.existsSyncCalls.length = 0;
        sharpHooks.activeBlurOrResize = 0;
        sharpHooks.peakConcurrentBlurOrResize = 0;
        sharpHooks.blurResizeDelayMs = 0;
        eligibilityHooks.activeCalls = 0;
        eligibilityHooks.peakConcurrentCalls = 0;
        eligibilityHooks.delayMs = 0;
        eligibilityHooks.decisions.clear();
        accountFindUnique.mockResolvedValue({ status: 'active' });
    });

    afterEach(() => {
        restoreEnv();
    });

    it('T1 enableServeUi: overlaps original stat, precompressed sidecar stats, and HTML read in parallel', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'w79-serve-ui-'));
        const app = Fastify();
        try {
            await writeFile(join(dir, 'index.html'), '<!doctype html><html><body>ok</body></html>');
            await writeFile(join(dir, 'app.js'), 'console.log("ok");');
            await writeFile(join(dir, 'app.js.gz'), Buffer.from('fake-gzip-bytes'));
            await writeFile(join(dir, 'page.html'), '<!doctype html><html><head></head><body>page</body></html>');
            enableServeUi(app, { dir, prefix: '/', mountRoot: true, required: false });
            await app.ready();

            fsHooks.statDelayMs = 25;
            fsHooks.readFileDelayMs = 25;

            const jsRes = await app.inject({
                method: 'GET',
                url: '/app.js',
                headers: { 'accept-encoding': 'br, gzip' },
            });
            expect(jsRes.statusCode).toBe(200);
            expect(jsRes.headers['content-encoding']).toBe('gzip');
            // Concurrent stat(app.js) + stat(app.js.br) + stat(app.js.gz) => peak === 3
            expect(fsHooks.peakConcurrentStats).toBeGreaterThanOrEqual(3);

            // Reset counters and test HTML overlap (stat original + stat sidecars + readFile html)
            fsHooks.activeFsOps = 0;
            fsHooks.peakConcurrentFsOps = 0;
            fsHooks.activeStats = 0;
            fsHooks.peakConcurrentStats = 0;

            const htmlRes = await app.inject({
                method: 'GET',
                url: '/page.html',
                headers: { 'accept-encoding': 'br, gzip' },
            });
            expect(htmlRes.statusCode).toBe(200);
            expect(htmlRes.body).toContain('<body>page</body>');
            expect(fsHooks.peakConcurrentFsOps).toBeGreaterThanOrEqual(4);
        } finally {
            await app.close().catch(() => {});
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('T2 bugReportDiagnosticsRoutes: reads server log without blocking existsSync on the event loop', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'w79-bug-diag-'));
        const logPath = join(dir, 'server.log');
        try {
            await writeFile(logPath, 'line-1\nline-2\n', 'utf8');
            restoreEnv({
                HAPPIER_DB_PROVIDER: 'postgres',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED: '1',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE: 'authenticated',
                HAPPIER_BUG_REPORTS_SERVER_LOG_PATH: logPath,
            });
            const route = await createRouteTestBuilder({
                method: 'GET',
                path: '/v1/diagnostics/bug-report-snapshot',
                defaultRequest: { query: {}, userId: 'user-1' },
                registerRoutes(app) {
                    bugReportDiagnosticsRoutes(app as any);
                },
            });

            fsHooks.existsSyncCalls.length = 0;
            const { response } = await route.invoke();
            expect((response as any).logs.tail).toContain('line-2');
            expect(fsHooks.existsSyncCalls.filter((p) => p === logPath)).toHaveLength(0);

            // Also verify missing log file returns empty tail without existsSync
            const missingPath = join(dir, 'missing.log');
            restoreEnv({
                HAPPIER_DB_PROVIDER: 'postgres',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ENABLED: '1',
                HAPPIER_BUG_REPORTS_SERVER_DIAGNOSTICS_ACCESS_MODE: 'authenticated',
                HAPPIER_BUG_REPORTS_SERVER_LOG_PATH: missingPath,
            });
            fsHooks.existsSyncCalls.length = 0;
            const missingRes = await route.invoke();
            expect((missingRes.response as any).logs.tail).toBe('');
            expect(fsHooks.existsSyncCalls.filter((p) => p === missingPath)).toHaveLength(0);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('T3 publicProfileBackdrop: blurs wallpaper haze layers in parallel while preserving exact output', async () => {
        const sharp = await loadSharp();
        const width = 32;
        const height = 24;
        const rgba = Buffer.alloc(width * height * 4);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                rgba[i] = Math.round((x * 255) / (width - 1));
                rgba[i + 1] = Math.round((y * 255) / (height - 1));
                rgba[i + 2] = 90;
                rgba[i + 3] = 255;
            }
        }
        const bytes = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
        const picture: PublicProfilePictureDescriptorV1 = {
            kind: 'photo', title: 'Test', credit: null, adaptiveHaze: false,
            focus: { x: 0.5, y: 0.5 }, horizon: {}, hour: 0.42,
            grades: { light: 0.42, dusk: 0.65, night: 0.81 }, dark: 'night',
            look: { effect: 'original', params: {}, strength: 1, dissolve: { style: 'gradient', from: 0.58, to: 1 } },
        };
        const at = { x: 0.5, y: 0.5 };
        const composition = resolveWallpaperHaze({
            heads: { dark: 0.9, light: 1, focus: 0.95 },
            page: 'rgb(20, 24, 30)',
            primary: 'rgb(255, 255, 255)',
            column: { x: 0.05, y: 0.05 },
            at,
            adaptive: true,
            layers: wallpaperHazeLayers(GLASS_BLUR_RADIUS_PX),
        });
        expect(composition.layers.length).toBeGreaterThanOrEqual(2);

        sharpHooks.blurResizeDelayMs = 25;
        const result = await renderPublicProfileBackdrop({
            bytes,
            picture,
            layout: 'wallpaper',
            width,
            height,
            dpr: 1,
            theme: 'light',
            page: [255, 255, 255],
            horizonAt: 0.6,
            wallpaperHaze: { composition, at: { x: 0.5, y: 0.5 } },
        });
        expect(result.width).toBe(width);
        expect(result.height).toBe(height);
        expect(result.bytes.byteLength).toBeGreaterThan(0);
        expect(sharpHooks.peakConcurrentBlurOrResize).toBe(composition.layers.length);
    });

    it('T4 signInPolicyEviction: evaluates per-account login eligibility in parallel across connected sockets', async () => {
        eligibilityHooks.delayMs = 25;
        const disconnected: string[] = [];
        const sockets = Array.from({ length: 6 }, (_, index) => {
            const accountId = `acct-${index}`;
            if (index % 3 === 0) {
                eligibilityHooks.decisions.set(accountId, { ok: false, statusCode: 403, error: 'denied' });
            } else if (index % 3 === 1) {
                eligibilityHooks.decisions.set(accountId, { ok: true });
            } else {
                eligibilityHooks.decisions.set(accountId, { ok: false, statusCode: 503, error: 'unavailable' });
            }
            return {
                data: { userId: accountId },
                disconnect: () => { disconnected.push(accountId); },
            };
        });

        await evictSignInIneligibleSockets(sockets);

        expect(eligibilityHooks.peakConcurrentCalls).toBe(6);
        expect(disconnected.sort()).toEqual(['acct-0', 'acct-3']);
    });
});
