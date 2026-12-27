import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { createStorageCategoryCatalog } from '../categoryCatalog';
import { retainProviderNativeHome } from '@/providers/spawn/nativeHomeLifetime';
import { createSkillStore } from '@/prompts/skills/store/skillStore';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
it('projects each skill cache entry from session manifest roots and fails closed when roots are unreadable', async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-impl-p3b-store-caches-')); roots.push(happyHomeDir);
    const liveDigest = 'a'.repeat(64); const unusedDigest = 'b'.repeat(64);
    const livePath = join(happyHomeDir, 'skills', 'cache', liveDigest);
    const unusedPath = join(happyHomeDir, 'skills', 'cache', unusedDigest);
    const sessionRoot = join(happyHomeDir, 'skills', 'scopes', 'default', 'sessions', 'session-one');
    await Promise.all([livePath, unusedPath, sessionRoot].map(path => mkdir(path, { recursive: true })));
    const manifestPath = join(sessionRoot, 'session.json');
    await writeFile(manifestPath, JSON.stringify({ items: [{ skillId: 'guide', name: 'guide', digest: `sha256:${liveDigest}` }] }));
    const store = createSkillStore({ happyHomeDir });
    const catalog = createStorageCategoryCatalog({ happyHomeDir, activeServerDir: join(happyHomeDir, 'servers', 'active'),
        readInUsePaths: () => ({ reliable: true, paths: [] }), readLiveSkillCachePaths: store.readLiveSkillCachePaths });
    const first = await catalog.discover();
    expect(first.find(item => item.path === livePath)).toMatchObject({
        verdict: 'keep', reason: { code: 'in_use' }, collectable: true, loses: [{ code: 'in_use' }],
    });
    expect(first.find(item => item.path === unusedPath)).toMatchObject({
        verdict: 'safe', reason: { code: 'rebuilds' }, collectable: true,
    });
    await writeFile(manifestPath, '{invalid');
    const uncertain = await catalog.discover();
    expect(uncertain.find(item => item.path === unusedPath)).toMatchObject({ verdict: 'check', collectable: false });
});

it("keeps the folder that holds a closed Session's conversation out of the safe items", async () => {
    const happyHomeDir = await mkdtemp(join(tmpdir(), 'happier-storage-provider-home-')); roots.push(happyHomeDir);
    const materializationBaseDir = join(happyHomeDir, 'providers', 'materialized');
    const [launch, settings] = ['launch-one', 'launch-two'].map(name => join(materializationBaseDir, name));
    await Promise.all([launch!, settings!].map(path => mkdir(path, { recursive: true })));
    const home = retainProviderNativeHome({ generationRoot: launch!, materializationBaseDir, sessionId: 'session-one', agentId: 'agent', configPaths: [] });
    const catalog = createStorageCategoryCatalog({ happyHomeDir, activeServerDir: join(happyHomeDir, 'servers', 'active'),
        readInUsePaths: () => ({ reliable: true, paths: [] }) });
    const items = await catalog.discover();
    expect(items.find(item => item.path === home)).toMatchObject({ verdict: 'keep', reason: { code: 'agent_home' }, collectable: true, loses: [{ code: 'agent_home' }] });
    expect(items.find(item => item.path === settings)).toMatchObject({ verdict: 'safe' });
});
