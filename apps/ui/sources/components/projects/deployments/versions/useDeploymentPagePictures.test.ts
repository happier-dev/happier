import { afterEach, expect, it, vi } from 'vitest';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE, RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';

import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { captureBrowserPagePictureViaMachineRpc } from '@/sync/domains/browser/control/machineRpc';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { deploymentPagePicture, useDeploymentPagePictures, useDeploymentPictureMachineId } from './useDeploymentPagePictures';
import { pageChangePictureId, usePageChangePictures } from './usePageChangePictures';
import type { PageChangeVersion } from './usePageChange';

function useTestVersionPictures(machineId: string | null, change: Readonly<{
    environmentId: string; key: string; revision: number; pageAddress: string; versions: readonly PageChangeVersion[];
}>, onScreen: readonly string[]) {
    const { versions, ...page } = change;
    const today = { ...page, id: 'today', entries: null };
    const targets = [today, ...versions.map(({ id, entries }) => ({ ...page, id, entries }))];
    const pictures = usePageChangePictures(lifetime, machineId, targets.filter(({ id }) => onScreen.includes(id)));
    const get = (id: string) => {
        const target = targets.find(candidate => candidate.id === id);
        return target ? deploymentPagePicture(pictures?.get(pageChangePictureId(target)))?.uri ?? null : null;
    };
    return { today: get('today'), get };
}

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: rpc }));
afterEach(async () => { await standardCleanup(); rpc.mockReset(); });

const lifetime: ServerAccountScopeLifetime = {
    scope: { serverId: 'home', accountId: 'account' },
    isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
};
const first = 'https://example.test/first';
const second = 'https://example.test/second';
const third = 'https://example.test/third';
const fourth = 'https://example.test/fourth';
const hidden = 'https://example.test/hidden';

it('uses an online checkout for pictures when the newer checkout is offline', async () => {
    const before = storage.getState();
    const { serverId } = lifetime.scope;
    const source = { sourceId: 'site', revision: 1 };
    const recent = { id: 'recent', serverId, machineId: 'recent-machine', rootPath: '/site', source, createdAtMs: 1, lastOpenedAtMs: 2 };
    const older = { ...recent, id: 'older', machineId: 'older-machine', lastOpenedAtMs: 1 };
    storage.setState({ profileScope: lifetime.scope, machineListByServerId: { [serverId]: [
        createAnsweredMachineFixture({ id: recent.machineId, active: false, activeAt: 1 }),
        createAnsweredMachineFixture({ id: older.machineId, active: true, activeAt: Date.now() }),
    ] } });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [recent, older] });
    const hook = await renderHook(() => useDeploymentPictureMachineId(serverId, source.sourceId));
    try {
        expect(hook.getCurrent()).toBe(older.machineId);
    } finally {
        await hook.unmount();
        storage.setState(before, true);
    }
});

it('requests visible pictures serially, keeps successful pictures in memory and aborts on leaving', async () => {
    const outstanding: Array<{ address: string; signal: AbortSignal; finish(result: unknown): void }> = [];
    rpc.mockImplementation(({ payload, signal }) => new Promise(resolve => {
        outstanding.push({ address: payload.url, signal, finish: resolve });
    }));
    const hook = await renderHook(
        ({ machineId, addresses }) => useDeploymentPagePictures(lifetime, machineId, addresses),
        { initialProps: { machineId: null as string | null, addresses: [hidden] } },
    );
    try {
        await flushHookEffects();
        expect(outstanding).toEqual([]);
        expect(hook.getCurrent().size).toBe(0);
        const addresses = [first, second, first, third, fourth];
        await hook.rerender({ machineId: 'machine', addresses });
        await flushHookEffects();
        expect(outstanding.map(call => call.address)).toEqual([first]);
        outstanding[0]!.finish({ ok: true, pngBase64: 'iVBORw0KGgo=', title: 'First' });
        await flushHookEffects();
        expect(hook.getCurrent().get(first)).toEqual({ uri: 'data:image/png;base64,iVBORw0KGgo=', title: 'First' });
        expect(outstanding.map(call => call.address)).toEqual([first, second]);
        outstanding[1]!.finish({ ok: false, errorCode: 'cdp_request_timeout' });
        await flushHookEffects();
        expect(hook.getCurrent().get(second)).toBeNull();
        expect(outstanding.map(call => call.address)).toEqual([first, second, third]);
        await hook.rerender({ machineId: 'machine', addresses: [third, fourth] });
        await flushHookEffects();
        expect(hook.getCurrent().has(first)).toBe(false);
        expect(outstanding[2]?.signal.aborted).toBe(false);
        await hook.rerender({ machineId: 'machine', addresses: [first, third, fourth] });
        await flushHookEffects();
        expect(hook.getCurrent().get(first)).toEqual({ uri: 'data:image/png;base64,iVBORw0KGgo=', title: 'First' });
    } finally { await hook.unmount(); }
    expect(outstanding[2]?.signal.aborted).toBe(true);
    outstanding[2]?.finish({ ok: false, errorCode: 'cancelled' });
    await flushHookEffects();
    expect(outstanding.map(call => call.address)).toEqual([first, second, third]);
});

it('preserves the typed timeout and Machine refusal without returning transport messages', async () => {
    rpc.mockRejectedValueOnce(Object.assign(new Error('Machine request timed out'), { code: MACHINE_RPC_TIMEOUT_ERROR_CODE }));
    rpc.mockResolvedValueOnce({ errorCode: RPC_ERROR_CODES.FORBIDDEN, error: 'Machine admission rejected' });
    const input = { ...lifetime.scope, machineId: 'machine', url: first, signal: new AbortController().signal };
    await expect(captureBrowserPagePictureViaMachineRpc(input)).resolves.toEqual({ ok: false, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
    await expect(captureBrowserPagePictureViaMachineRpc(input)).resolves.toEqual({ ok: false, errorCode: RPC_ERROR_CODES.FORBIDDEN });
});

it('stages each saved choice after Today, reuses the visible revision and cancels before moving on', async () => {
    const pending: Array<{ payload: unknown; signal: AbortSignal; finish(result: unknown): void }> = [];
    rpc.mockImplementation(({ payload, signal }) => new Promise(resolve => { pending.push({ payload, signal, finish: resolve }); }));
    const address = 'https://site.test/shop';
    const tags = [['https://home.test/v1/deployments/environments/prod/versions/answer', 'https://home.test/visitor.js']];
    const variants = [{
        id: 'b', name: 'Change', entries: [{ id: 'ink', hidden: false, device: 'both', partKind: null, partName: null,
            payload: { kind: 'css', text: 'main { color: red }' }, by: { kind: 'person' } }],
    }] as const;
    const hook = await renderHook(({ visible, revision }) => useTestVersionPictures('machine', {
        environmentId: 'prod', key: 'change', revision, pageAddress: address, versions: variants,
    }, visible ? ['today', 'b'] : []), { initialProps: { visible: false, revision: 1 } });
    try {
        expect(pending).toHaveLength(0);
        await hook.rerender({ visible: true, revision: 1 });
        expect(pending.map(call => call.payload)).toEqual([{ url: address, pageEditor: { kind: 'tags' } }]);
        pending[0]!.finish({ ok: true, pngBase64: 'iVBORw0KGgo=', title: null, installedTags: tags });
        await flushHookEffects();
        expect(pending[1]?.payload).toMatchObject({ url: address, pageEditor: { kind: 'version', rules: { services: [{
            mode: 'answers', answers: expect.arrayContaining([expect.objectContaining({ method: 'POST' })]),
        }] } } });
        expect(hook.getCurrent().today).toBe('data:image/png;base64,iVBORw0KGgo=');
        await hook.rerender({ visible: false, revision: 1 });
        expect(pending[1]?.signal.aborted).toBe(true);
        await hook.rerender({ visible: true, revision: 1 });
        expect(pending).toHaveLength(2);
        pending[1]!.finish({ ok: false, errorCode: 'cancelled' });
        await flushHookEffects();
        expect(pending[2]?.payload).toEqual(pending[1]?.payload);
        pending[2]!.finish({ ok: false, errorCode: 'page_preview_unavailable' });
        await flushHookEffects();
        expect(hook.getCurrent().get('b')).toBeNull();
        await hook.rerender({ visible: false, revision: 1 });
        await hook.rerender({ visible: true, revision: 1 });
        expect(pending).toHaveLength(3);
        await hook.rerender({ visible: true, revision: 2 });
        // Today is the page itself: a saved version is taken anew, and the page beside it only once.
        expect(hook.getCurrent().today).toBe('data:image/png;base64,iVBORw0KGgo=');
        expect(pending[3]?.payload).toEqual(pending[1]?.payload);
    } finally { await hook.unmount(); }
    expect(pending[3]?.signal.aborted).toBe(true);
    pending[3]?.finish({ ok: false, errorCode: 'cancelled' });
});

it('takes different pictures of the same page only for the visible version ids', async () => {
    const address = 'https://site.test/shop';
    const tags = [['https://home.test/v1/deployments/environments/prod/versions/answer', 'https://home.test/visitor.js']];
    const versions = (['b', 'c', 'd'] as const).map((id) => ({
        id, name: null, entries: [{ id: 'ink', hidden: false, device: 'both', partKind: null, partName: null,
            payload: { kind: 'css', text: `main { color: var(--${id}); }` }, by: { kind: 'person' } }],
    } as const));
    const change = { environmentId: 'prod', key: 'change', revision: 1, pageAddress: address, versions };
    rpc.mockResolvedValueOnce({ ok: true, pngBase64: 'dG9kYXk=', title: null, installedTags: tags })
        .mockResolvedValueOnce({ ok: true, pngBase64: 'Yg==', title: null })
        .mockResolvedValueOnce({ ok: true, pngBase64: 'Yw==', title: null });
    const hook = await renderHook(({ machineId, onScreen }) => useTestVersionPictures(machineId, change, onScreen),
        { initialProps: { machineId: null as string | null, onScreen: ['today', 'b', 'c', 'no-page'] } });
    try {
        expect(hook.getCurrent().get('b')).toBeNull();
        expect(rpc).not.toHaveBeenCalled();
        await hook.rerender({ machineId: 'machine', onScreen: ['today', 'b', 'c', 'no-page'] });
        await flushHookEffects();
        expect(hook.getCurrent().get('b')).toBe('data:image/png;base64,Yg==');
        expect(hook.getCurrent().get('c')).toBe('data:image/png;base64,Yw==');
        expect(hook.getCurrent().get('no-page')).toBeNull();
        expect(hook.getCurrent().get('d')).toBeNull();
        expect(rpc.mock.calls.map(([{ payload }]) => payload.url)).toEqual([address, address, address]);
        expect(rpc.mock.calls[0]?.[0].payload.pageEditor).toEqual({ kind: 'tags' });
        const previewedCss = (index: number) => rpc.mock.calls[index]?.[0].payload.pageEditor.rules.services
            .flatMap((service: { answers: Array<{ headers: Record<string, string>; body: { data: string } }> }) => service.answers)
            .find((answer: { headers: Record<string, string> }) => answer.headers['Content-Type'].startsWith('text/css'))?.body.data;
        expect(previewedCss(1)).toBe(Buffer.from('main { color: var(--b); }').toString('base64'));
        expect(previewedCss(2)).toBe(Buffer.from('main { color: var(--c); }').toString('base64'));
    } finally { await hook.unmount(); }
});

it('takes the page itself once for every change that lies over it', async () => {
    const address = 'https://site.test/shop';
    const tags = [['https://home.test/v1/deployments/environments/prod/versions/answer', 'https://home.test/visitor.js']];
    rpc.mockImplementation(async ({ payload }) => ({ ok: true, pngBase64: 'dG9kYXk=', title: null, ...(payload.pageEditor.kind === 'tags' ? { installedTags: tags } : {}) }));
    const targets = ['gift', 'stars', 'photos'].map((key) => ({ environmentId: 'prod', key, revision: 1, pageAddress: address, id: 'new', entries: [] }));
    const hook = await renderHook(() => usePageChangePictures(lifetime, 'machine', targets));
    try {
        await vi.waitFor(async () => { await flushHookEffects(); expect(targets.every((target) => hook.getCurrent()?.has(pageChangePictureId(target)))).toBe(true); });
        expect(rpc.mock.calls.map(([{ payload }]) => payload.pageEditor.kind)).toEqual(['tags', 'version', 'version', 'version']);
    } finally { await hook.unmount(); }
});
