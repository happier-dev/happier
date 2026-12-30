import { DEPLOYMENT_VERSION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';

const ports = vi.hoisted(() => ({ execute: vi.fn(), captureAccount: vi.fn(), readArtifacts: vi.fn() }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: () => ports.execute,
}));
vi.mock('@/sync/ops/actions/actionAccountContext', async importOriginal => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/actionAccountContext')>(),
    captureLazyActionAccountContext: ports.captureAccount,
}));

it('opens the selected exact page draft through the Account Artifact reader and keeps its authors', async () => {
    const { pageChangeSource, usePageChange } = await import('./usePageChange');
    const lifetime = {
        scope: { serverId: 'home', accountId: 'editor' },
        isCurrent: () => true,
        onRetire: () => ({ dispose() {} }),
    };
    ports.captureAccount.mockResolvedValue({
        accountId: lifetime.scope.accountId, accountLifetime: lifetime, dispose() {}, readArtifactContents: ports.readArtifacts,
    });
    const text = { kind: 'text', text: '' } as const;
    const page = { kind: 'page', address: 'https://home.test/files/page.json' } as const;
    const address = 'https://site.test/shop';
    const where = { pattern: '/shop*' } as const;
    const by = { kind: 'agent', sessionId: 'session', agentId: 'codex', turnId: 'turn' } as const;
    const versions = [{ id: 'b', name: 'Author’s version', entries: [{
        id: 'edit', by, hidden: false, device: 'both', partKind: null, partName: null,
        payload: { kind: 'css', text: 'main { color: red }' },
    }] }];
    const content = { artifactId: 'draft', headerVersion: 4, bodyVersion: 9 };
    const serving = {
        originalVersionId: 'today', versions: [{ id: 'today', value: text }, { id: 'b', value: page }],
        rules: [], allowedOrigins: ['https://site.test'], test: null,
    };
    ports.execute.mockResolvedValueOnce({ ok: false, error: 'unavailable', errorCode: 'unavailable' }).mockResolvedValue({
        ok: true, result: { items: [{
            environmentId: 'prod', environmentName: 'Production', production: true, key: 'change',
            revision: 3, serving, content, mayChange: true, changedAtMs: 1, lastAskedOnDay: null,
        }] },
    });
    ports.readArtifacts.mockResolvedValue([{ status: 'fulfilled', value: {
        artifactId: content.artifactId, revision: { headerVersion: 4, bodyVersion: 9 },
        header: { kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, title: 'Private draft' },
        body: JSON.stringify({ title: null, sentence: null, choices: [], pageEditor: { pageAddress: address, where, versions } }),
    } }]);
    const choices = serving.versions.map(choice => ({ ...choice, original: choice.id === 'today', name: null, sentence: null, picture: null }));
    const row = { environmentId: 'prod', key: 'change', revision: 3, serving, choices };
    const ordinary = { ...row, choices: choices.map(choice => ({ ...choice, value: text })) };
    const hook = await renderHook(({ selected }) => usePageChange(lifetime, selected ? pageChangeSource('site', row)
        : pageChangeSource('site', ordinary)), { initialProps: { selected: false } });
    try {
        expect(hook.getCurrent()).toBeNull();
        expect(ports.execute).not.toHaveBeenCalled();
        await hook.rerender({ selected: true });
        await flushHookEffects();
        expect(hook.getCurrent()).toMatchObject({
            status: 'unavailable', failure: { kind: 'refused', failure: { errorCode: 'unavailable' } },
        });
        await act(async () => { hook.getCurrent()?.retry(); });
        await flushHookEffects();
        expect(hook.getCurrent()).toMatchObject({ status: 'ready', pageAddress: address, where, versions });
        expect(ports.readArtifacts).toHaveBeenCalledWith(['draft'], expect.objectContaining({ fresh: true }));
        await hook.rerender({ selected: false });
        expect(hook.getCurrent()).toBeNull();
    } finally { await hook.unmount(); }
});
