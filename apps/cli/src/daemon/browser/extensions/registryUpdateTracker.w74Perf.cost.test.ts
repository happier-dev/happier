import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { BrowserProfileStore } from '../profiles/store';
import { readBrowserExtensionManifest } from './manifest';
import { createBrowserExtensionRegistryUpdateTracker } from './registryUpdateTracker';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
const tempDirs: string[] = [];

afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })));
});

describe('createBrowserExtensionRegistryUpdateTracker concurrency cost contract (W74)', () => {
    it('prefetches profiles in parallel during check() and writes upstream records concurrently in record()', async () => {
        const root = await mkdtemp(join(tmpdir(), 'w74-ext-tracker-'));
        tempDirs.push(root);
        const profileIds = ['p1', 'p2', 'p3', 'p4', 'p5'];
        const extIdByProfile = new Map<string, string>();

        for (const profileId of profileIds) {
            const src = join(root, `src-${profileId}`);
            await mkdir(src, { recursive: true });
            await writeFile(join(src, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: profileId, version: '2.0', permissions: [] }));
            await mkdir(join(root, 'profiles', profileId, 'extensions', 'packages'), { recursive: true });
            const meta = await readBrowserExtensionManifest(src);
            extIdByProfile.set(profileId, meta.id);
        }

        let inFlightList = 0, maxInFlightList = 0;
        let inFlightRecord = 0, maxInFlightRecord = 0;

        const store = {
            resolveProfileDirectory(profileId: string) {
                return join(root, 'profiles', profileId);
            },
            async listExtensions(profileId: string) {
                inFlightList += 1;
                maxInFlightList = Math.max(maxInFlightList, inFlightList);
                await delay(15);
                inFlightList -= 1;
                return {
                    ok: true as const,
                    extensions: [{
                        id: extIdByProfile.get(profileId)!,
                        name: profileId,
                        version: '1.0',
                        directory: join(root, `src-${profileId}`),
                        source: { kind: 'unpacked' as const, directory: join(root, `src-${profileId}`) },
                        permissions: { permissions: [], hostPermissions: [] },
                        installedAt: 1,
                    }],
                };
            },
            async recordExtensionUpstream() {
                inFlightRecord += 1;
                maxInFlightRecord = Math.max(maxInFlightRecord, inFlightRecord);
                await delay(15);
                inFlightRecord -= 1;
                return { ok: true as const };
            },
        } as unknown as BrowserProfileStore;

        const tracker = createBrowserExtensionRegistryUpdateTracker({ profileStore: store });
        const items = profileIds.map(profileId => ({
            kind: 'browserExtension' as const,
            key: JSON.stringify([profileId, extIdByProfile.get(profileId)!]),
            installedVersion: '1.0',
        }));

        if (!tracker.check || !tracker.record) throw new Error('Expected check and record methods');
        const observations = await tracker.check(items);
        expect(observations.size).toBe(5);
        for (const item of items) {
            expect(observations.get(item.key)).toEqual({
                state: 'update_available',
                latest: { kind: 'version', version: '2.0' },
            });
        }
        expect(maxInFlightList).toBeGreaterThanOrEqual(4);

        await tracker.record(items.map(item => ({
            kind: 'browserExtension' as const,
            key: item.key,
            installedVersion: '1.0',
            upstream: { state: 'update_available' as const, checkedAt: 100, latest: { kind: 'version' as const, version: '2.0' } },
        })));
        expect(maxInFlightRecord).toBeGreaterThanOrEqual(4);
    });
});
