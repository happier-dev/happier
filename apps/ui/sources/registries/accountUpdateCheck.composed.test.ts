import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { PromptBundleArtifactHeaderV1Schema, PromptBundleBodyV1Schema } from '@happier-dev/protocol/prompts/library/promptBundleSchemas';
import { SkillLockV1Schema } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { createPromptRegistrySkillFixture } from '@/dev/testkit/harness/promptMachineTransferBoundary';
import { retireActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
const { disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
beforeAll(loadSyncSingletonForTests);
afterEach(async () => {
    await disconnectActiveServerConnection();
    retireActiveServerAccountScopeLifetime();
    resetRuntimeFetch();
});

it.each(['has no computer', "has a computer that can't check"])('finds and keeps a newer skill for an Account that %s', async computer => {
    const source = { id: 'team-skills', title: 'Team skills', format: 'git' as const, kinds: ['skill' as const],
        url: 'https://github.com/fixture/skills', enabled: true, addedAt: 0 };
    const catalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [source] } }] });
    const newest = 'b'.repeat(40), newestTree = 'c'.repeat(40);
    const home = await createPlainArtifactHomeFixture('https://account-update-check.test', {
        accountId: 'no-computer', handleRequest: async (path, init) => {
            if (path === '/v2/account/settings') return Response.json({ content: { t: 'plain', v: {} }, version: 1 });
            if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1 || path === ACP_CATALOG_ROWS_ROUTE_V1) return Response.json({ status: 'absent' });
            return catalog.handle(path, init);
        },
        handleExternalRequest: async url => url.includes('/commits/') ? Response.json({ sha: newest })
            : url.includes('/git/trees/') ? Response.json({ sha: 'd'.repeat(40), truncated: false, tree: [
                { path: 'review', type: 'tree', mode: '040000', sha: newestTree },
                { path: 'review/SKILL.md', type: 'blob', mode: '100644', sha: 'e'.repeat(40), size: 1 }] })
                : new Response('', { status: 404 }),
    });
    try {
        await home.hydrateAccountSettings();
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const { createUiPromptLibraryArtifactStore } = await import('@/sync/ops/promptLibrary/promptLibraryArtifactStore');
        // A computer is addressed through its Home's identity.
        const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
        await setServerProfileIdentityForUrl('https://account-update-check.test', 'srv_account_update_check');
        const account = await captureLazyActionAccountContext(home.home.id);
        const { item, files } = createPromptRegistrySkillFixture({ sourceId: source.id, itemId: 'review', title: 'Review',
            files: [{ path: 'SKILL.md', content: '---\nname: review\n---\nRead the diff' }] });
        const store = createUiPromptLibraryArtifactStore(account.workflowArtifacts, account);
        const created = await store.create!({ header: PromptBundleArtifactHeaderV1Schema.parse({ v: 1, kind: 'prompt_bundle.v2',
            title: 'Review', bundleSchemaId: 'skills.skill_md_v1', skillLock: SkillLockV1Schema.parse({ updatePolicy: 'manual',
                provenance: { kind: 'registry', registry: { sourceId: source.id, format: source.format, sourceUrl: source.url, importedAt: 0,
                    itemId: 'review', ref: item.payload.skill.ref } } }) }),
            body: JSON.stringify(PromptBundleBodyV1Schema.parse({ v: 1, createdAtMs: 0, updatedAtMs: 0,
                entries: files.map(file => ({ ...file, contentKind: 'utf8' })) })) });
        const skillId = typeof created === 'string' ? created : created.artifactId;
        if (computer !== 'has no computer') await publishMachineInventoryForTest(account.accountLifetime.scope,
            [createMachineFixture({ id: 'refusing', activeAt: Date.now(), access: { custodian: { accountId: account.accountId, displayName: 'Owner' },
                role: 'manage', resourceMode: 'plain', accessState: 'ready' } })]);
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const executor = createDefaultActionExecutor();
        const context = { surface: 'ui', authority: 'present_user', serverId: home.home.id } as const;
        const checked = await executor.execute('registries.updates.check', { kind: 'skill' }, context);
        expect(checked).toMatchObject({ ok: true });
        if (!checked.ok) return;
        expect(REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].parse(checked.result).results)
            .toMatchObject([{ kind: 'skill', key: skillId, upstream: { state: 'update_available', latest: { commit: newest } } }]);
        // The library shows what the check kept, not only what this page still holds.
        await expect(executor.execute('skills.list', {}, context)).resolves.toMatchObject({ ok: true,
            result: { items: expect.arrayContaining([expect.objectContaining({ skillId, upstream: expect.objectContaining({ state: 'update_available' }) })]) } });
        // Only a computer can answer for what is installed on it: its failure stays a failure.
        await expect(executor.execute('registries.updates.check', { kind: 'plugin' }, context)).resolves.toMatchObject({ ok: false,
            errorCode: computer === 'has no computer' ? 'needs_machine' : 'admission_unavailable' });
        account.dispose();
    } finally { await home.dispose(); }
});
