import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
beforeAll(loadSyncSingletonForTests);
afterEach(async () => {
    await disconnectActiveServerConnection();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
});

it.each([
    ['.claude-plugin/marketplace.json'],
    ['.agents/plugins/marketplace.json'],
])('opens a skill of an added public repository whose index is %s and whose plugin has no manifest, without a computer', async index => {
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources', value: { v: 2, disabledSourceIds: [],
        sources: [{ id: 'market', title: 'Market', format: 'claude-marketplace', kinds: ['skill'],
            url: 'https://github.com/fixture/market', enabled: true, addedAt: 0 }] } }] });
    const commit = 'b'.repeat(40), markdown = '---\nname: review\ndescription: Reads a diff\n---\nRead the diff';
    const home = await createPlainArtifactHomeFixture('https://github-marketplace-skill.test', {
        accountId: 'no-computer', handleRequest: async (path, init) => path === '/v2/account/settings'
            ? Response.json({ content: { t: 'plain', v: {} }, version: 1 }) : catalog.handle(path, init),
        handleExternalRequest: async url => url === `https://raw.githubusercontent.com/fixture/market/HEAD/${index}`
            ? Response.json({ plugins: [{ name: 'tools', source: './', skills: ['./skills/review'] }] })
            : url.includes('/commits/') ? Response.json({ sha: commit })
            : url.includes('/git/trees/') ? Response.json({ sha: 'd'.repeat(40), truncated: false, tree: [
                { path: 'skills', type: 'tree', mode: '040000', sha: 'c'.repeat(40) },
                { path: 'skills/review', type: 'tree', mode: '040000', sha: 'a'.repeat(40) },
                { path: 'skills/review/SKILL.md', type: 'blob', mode: '100644', sha: 'e'.repeat(40), size: markdown.length }] })
            : url.endsWith('/skills/review/SKILL.md') ? new Response(markdown)
            // GitHub answers a missing optional file and a hidden repository alike.
            : new Response('', { status: 404 }),
    });
    try {
        await home.hydrateAccountSettings();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        await expect(createDefaultActionExecutor().execute('registries.items.read',
            { kind: 'skill', sourceId: 'market', itemId: 'tools/skills/review' },
            { surface: 'ui', authority: 'present_user', serverId: home.home.id }))
            .resolves.toMatchObject({ ok: true, result: { item: { payload: { kind: 'skill', skill: { skillMarkdown: markdown } } } } });
    } finally { await home.dispose(); }
});
