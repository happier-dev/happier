import { getActionSpec } from '@happier-dev/protocol/actions';
import { ManagedWorkspaceRefV2WriteSchema, WorkspaceRefV1WriteSchema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { BrowserStreamedTargetV1Schema } from '@happier-dev/protocol/browser/target/v1';
import { SESSION_MESSAGE_SEND_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { DeploymentDomainHeaderV1Schema } from '@happier-dev/protocol/deployments/deploymentDomainHeaderV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { deleteServerFeaturesSnapshot, primeServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import type { PageEditorSessionSubmission } from '@/sync/domains/browser/pageEdits/sessionBinding';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { buildBrowserAdapterCapabilities } from '@/sync/domains/browser/adapters/capabilities';
import { storage } from '@/sync/domains/state/storage';
import type { SessionMessageComposerSubmission } from '@/sync/ops/actions/sessionMessageDelivery';
import { prepareDeploymentAnotherRound } from '@/components/projects/deployments/versions/useDeploymentAnotherRound';
import { usePageEditorScreenOf } from './pageEditorScreen';
import { submitPageEditorFirstMessage } from './usePageEditorSay';
import { BrowserDiagnosticsEvalRequestV1Schema, BrowserDiagnosticsEvalResultV1Schema, type BrowserDiagnosticsEvalRequestV1 } from '@happier-dev/protocol/browser/diagnostics/v1';
import { DEPLOYMENT_VERSION_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { DeploymentVersionDraftV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { preparePageEditorPage, preparePageEditorPages, preparePageEditorServing } from '@/sync/domains/browser/pageEdits/publication';
import { createPageEditorRecordTransport, type AdmittedPageEditorVersionActions } from '@/sync/domains/browser/pageEdits/recordTransport';
import { prepareDeploymentPageFiles } from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import type { DeploymentReadTransportV1 } from '@happier-dev/deployments';
import { useLayoutEffect, type PropsWithChildren } from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';

import { renderHook } from '@/dev/testkit';
import { AppPaneProvider, useAppPaneContext } from '@/components/appShell/panes/AppPaneProvider';
import { registerBrowserRuntimeWorkspaceOpeningAdapter } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { createPageEditorRecord, type PageEditorRecordDraft, type PageEditorRecordSnapshot } from '@/sync/domains/browser/pageEdits/record';
import type { PageEditorEventRule, PageEditorPart } from '@/sync/domains/browser/pageEdits/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { openPageEditor, type OpenPageEditorRequest } from './openPageEditor';
import { readCountedPagePart, usePageEditorHost, type PageEditorHostInput } from './usePageEditorHost';

const transport = vi.hoisted(() => ({
    listEnvironments: vi.fn<DeploymentReadTransportV1['listEnvironments']>(),
    readEnvironment: vi.fn<DeploymentReadTransportV1['readEnvironment']>(),
    readReceipt: vi.fn<DeploymentReadTransportV1['readReceipt']>(),
    listDomains: vi.fn<NonNullable<DeploymentReadTransportV1['listDomains']>>(),
    execute: vi.fn(),
}));

vi.mock('@/components/projects/deployments/deploymentReadTransport', () => ({ createDeploymentReadTransport: () => transport }));
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>(),
    createFrontDoorActionExecute: (_executor: unknown, options?: { sessionMessageComposerSubmission?: SessionMessageComposerSubmission }) =>
        options?.sessionMessageComposerSubmission
            ? (...args: unknown[]) => transport.execute(...args, options.sessionMessageComposerSubmission) : transport.execute,
}));

const request = {
    projectSourceId: 'site', environmentId: 'production', address: 'https://site.test/shop',
    event: { key: 'purchased', name: 'Purchase' },
} as const;
transport.readEnvironment.mockResolvedValue({ ok: false, failure: { code: 'not_found', retryable: false } });

const view = {
    browserSessionId: 'managed-browser', viewId: 'shop-view', navigationGeneration: 1,
    adapterKind: 'chromiumSidecar', engineKind: 'streamedSurface', platform: 'web',
    target: { kind: 'externalUrl', targetId: 'preview-target', url: request.address }, currentUrl: request.address, pendingUrl: null,
} as const;
const newLifetime = (): ServerAccountScopeLifetime => ({
    scope: { serverId: 'home', accountId: 'requester' }, isCurrent: () => true,
    onRetire: () => ({ dispose() {} }),
});
const lifetime = newLifetime();
const target = { kind: 'id', id: 'buy', matchCount: 1 } as const;
const part: PageEditorPart = {
    kind: 'button', tag: 'button', partName: 'Buy', target,
    words: 'Buy', styles: {}, rect: { x: 2, y: 3, width: 10, height: 12 }, fallback: null,
    matchCount: 1, parents: [], previous: null, next: null, pageColors: [], linkAddress: null, imageAddress: null, sameParts: 0,
};

const startPage = { projectSourceId: request.projectSourceId, environmentId: request.environmentId, address: 'https://site.test/' };
const signupAddress = 'https://site.test/signup';
const signupView = { ...view, currentUrl: signupAddress, navigationGeneration: 2 };
const signupText = { kind: 'put', entry: {
    id: 'signup-text', hidden: false, device: 'both', partKind: 'button', partName: 'Buy',
    payload: { kind: 'text', target, text: 'Sign up' },
} } as const;

async function show(request: OpenPageEditorRequest, owner = lifetime) {
    return openPageEditor(request, { lifetime: owner, open: async (_target, { onOpened }) => {
        onOpened(view);
        return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar',
            events: [], outcome: 'workspaceTab' } };
    } });
}

it('opens the requested event draft in its exact view and leaves the editor on external navigation', async () => {
    const draft: PageEditorRecordDraft = { name: 'Purchase', where: 'thisPage', pageAddress: request.address,
        versions: [{ id: 'b', entries: [{ id: 'purchase-rule', hidden: false, by: { kind: 'person' },
            device: 'both', partKind: 'button', partName: 'Buy', payload: { kind: 'event', rule: {
                kind: 'press', name: 'purchase', targets: [target],
            } } }] }] };
    const published: { key: string; share: number | null; audience: string }[] = [];
    const binding: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async ({ key }) => ({ ok: true, result: key === 'purchased'
                ? { draft, revision: 3, publication: { audience: 'everybody', revision: 3 } } : null }),
            publish: async ({ key, share, audience }) => {
                published.push({ key, share, audience });
                return { ok: true, result: { revision: 4 } };
            },
        }),
    });
    let browser: PageEditorHostInput['view'] = { ...view, viewId: 'another-tab' };
    const diagnostics = { picker: { pick: async () => ({ kind: 'picked' as const, part }) } };
    await show(request);
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view: browser, record: binding, diagnostics }));
    try {
        expect(hook.getCurrent().active).toBeNull();
        browser = view;
        await hook.rerender();
        const active = hook.getCurrent().active;
        expect(active).toMatchObject({ mode: 'count', request, editor: { activeVersionId: 'today', versions: [] } });
        expect(active?.editor.draft.entries).toMatchObject([{ id: 'purchase-rule' }]);
        await act(async () => { await hook.getCurrent().onPagePress?.({ x: 3, y: 4 }); });
        expect(hook.getCurrent().active?.editor.selectedPart).toBe(part);
        await act(async () => { expect(await hook.getCurrent().active?.publishEvent('Purchase')).toEqual({ kind: 'ok' }); });
        expect(published).toEqual([{ key: 'purchased', share: null, audience: 'everybody' }]);

        browser = { ...view, currentUrl: 'https://site.test/cart', navigationGeneration: 2 };
        await hook.rerender();
        expect(hook.getCurrent().active?.request.address).toBe(request.address);
        expect(hook.getCurrent().active?.editor.selectedPart).toBeNull();
        expect(hook.getCurrent().active?.editor.draft.entries).toMatchObject([{ id: 'purchase-rule' }]);

        browser = { ...view, currentUrl: 'https://unrelated.test/', navigationGeneration: 3 };
        await hook.rerender();
        expect(hook.getCurrent().active).toBeNull();
        expect(hook.getCurrent().onPagePress).toBeUndefined();
        browser = view;
        await hook.rerender();
        expect(hook.getCurrent().active).toBeNull();
    } finally { await hook.unmount(); }
});

it('publishes the counted press on the page reached from the site start page', async () => {
    const homeUrl = 'https://home.test';
    const event = { name: 'Signup' };
    const save = vi.fn<AdmittedPageEditorVersionActions['save']>(async ({ environmentId, key }) => ({
        ok: true, result: { environmentId, key, revision: 1 },
    }));
    const record: PageEditorHostInput['record'] = (_reader, entry) => ({
        key: entry.key, pageAddress: entry.address,
        owner: createPageEditorRecordTransport({ environmentId: entry.environmentId, key: entry.key }, {
            read: async () => ({ ok: true, result: null }),
            prepareDraft: async (_environmentId, draft) => ({ ok: true, result: { draft } }),
            openDraft: async () => { throw new Error('No previous draft'); },
            save,
            turnOff: async () => { throw new Error('No previous publication'); },
        }, async (input, current) => {
            const pages = preparePageEditorPages({ ...input, homeUrl });
            if (!pages) throw new Error('Expected the publication pages');
            return { ok: true, result: preparePageEditorServing({ ...input, pages, current, domainId: 'site-domain' }) };
        }),
    });
    const diagnostics = { picker: { pick: async () => ({ kind: 'picked' as const, part }) } };
    let browser: PageEditorHostInput['view'] = { ...view, currentUrl: startPage.address };
    await show({ ...startPage, event });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view: browser, record, diagnostics }));
    try {
        expect(hook.getCurrent().active).toMatchObject({ mode: 'count', request: { address: startPage.address, event } });
        browser = signupView;
        await hook.rerender();
        await act(async () => {
            const host = hook.getCurrent();
            const picked = await host.onPagePress?.({ x: 3, y: 4 });
            if (picked?.kind !== 'picked') throw new Error('Expected to pick the signup button');
            const active = host.active!;
            active.editor.change({ kind: 'put', entry: { ...signupText.entry, payload: {
                kind: 'event', rule: { kind: 'press', name: 'signup', targets: [picked.part.target] },
            } } });
            expect(await active.publishEvent(event.name)).toEqual({ kind: 'ok' });
        });
        expect(hook.getCurrent().active).toMatchObject({ mode: 'count', request: { event } });
        const publication = save.mock.calls[0]?.[0];
        expect(publication?.draft?.pageEditor?.pageAddress).toBe(signupAddress);
        expect(publication?.draft?.pageEvents).toMatchObject([{ name: 'signup', address: signupAddress }]);
        const page = publication?.pageFiles?.[0];
        if (!page) throw new Error('Expected a page file');
        const { address, files } = prepareDeploymentPageFiles({ homeUrl, environmentId: startPage.environmentId, draft: page.draft });
        expect(publication?.serving?.versions).toContainEqual({ id: page.versionId, value: { kind: 'page', address } });
        const file = files.find(file => file.address === address)!;
        expect(JSON.parse(new TextDecoder().decode(decodeBase64(file.bytesBase64)))).toMatchObject({
            paths: ['/signup'], events: [{ kind: 'press', name: 'signup', targets: [target] }],
        });
    } finally { await hook.unmount(); }
});

it('saves the first change against the settled page and keeps the editor delivery', async () => {
    const save = vi.fn<NonNullable<Parameters<typeof createPageEditorRecord>[1]['save']>>()
        .mockResolvedValue({ ok: true, result: { revision: 1 } });
    const record: PageEditorHostInput['record'] = (_reader, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, { save }),
    });
    const setLiveRequestRules = vi.fn(async () => ({ ok: true as const, changed: true }));
    const reload = vi.fn(async () => null);
    const open = vi.fn<Parameters<typeof openPageEditor>[1]['open']>(async (_target, { onOpened }) => {
        onOpened({ ...view, setLiveRequestRules, reload });
        return { ok: true as const, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar',
            events: [], outcome: 'workspaceTab' } };
    });
    let browser: PageEditorHostInput['view'] = { ...view, currentUrl: startPage.address };
    const committedAddresses: (string | undefined)[] = [];
    await openPageEditor({ ...startPage, goalEvent: 'signup' }, { lifetime, open });
    const hook = await renderHook(() => {
        const host = usePageEditorHost({ lifetime, view: browser, record });
        useLayoutEffect(() => {
            if (browser?.currentUrl === signupAddress) committedAddresses.push(host.active?.request.address);
        });
        return host;
    });
    try {
        const first = hook.getCurrent();
        browser = { ...view, currentUrl: 'https://site.test/redirect', pendingUrl: signupAddress, navigationGeneration: 2 };
        await hook.rerender();
        expect(hook.getCurrent().active?.request.address).toBe(startPage.address);
        browser = signupView;
        await hook.rerender();
        await act(async () => {
            const { active } = hook.getCurrent();
            active!.editor.change(signupText);
            expect(await active!.editor.save()).toEqual({ kind: 'ok', value: { revision: 1 } });
        });
        expect(save.mock.calls[0]?.[0].draft).toMatchObject({ pageAddress: signupAddress, versions: [
            { id: first.active?.editor.activeVersionId, entries: [signupText.entry] },
        ] });
        expect([...new Set(committedAddresses)]).toEqual([signupAddress]);
        expect(hook.getCurrent().active).toMatchObject({ mode: 'change', request: { key: first.active?.request.key, goalEvent: 'signup' } });
        expect(open).toHaveBeenCalledTimes(1);
        expect(setLiveRequestRules).not.toHaveBeenCalled();
        expect(reload).not.toHaveBeenCalled();
    } finally { await hook.unmount(); }
    expect(setLiveRequestRules).toHaveBeenCalledTimes(1);
});

it('keeps a changed draft on its page and finds the followed draft again from its opening address', async () => {
    const page = { ...startPage, projectSourceId: 'waiting-signup' };
    let browser: PageEditorHostInput['view'] = { ...view, currentUrl: page.address };
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view: browser }));
    try {
        await act(async () => { await show(page); });
        await act(async () => { hook.getCurrent().active!.editor.change(signupText); });
        browser = signupView;
        await hook.rerender();
        expect(hook.getCurrent().active?.request.address).toBe(page.address);
        await act(async () => {
            hook.getCurrent().active!.editor.change({ kind: 'undoLast' });
            hook.getCurrent().active!.close();
        });

        browser = { ...view, currentUrl: page.address };
        await hook.rerender();
        await act(async () => { await show(page); });
        const key = hook.getCurrent().active!.request.key;
        browser = signupView;
        await hook.rerender();
        await act(async () => {
            hook.getCurrent().active!.editor.change(signupText);
            hook.getCurrent().active!.close();
        });

        browser = { ...view, currentUrl: page.address };
        await hook.rerender();
        await act(async () => { await show(page); });
        expect(hook.getCurrent().active).toMatchObject({
            request: { key, address: signupAddress }, editor: { draft: { entries: [signupText.entry] } },
        });
        await act(async () => {
            hook.getCurrent().active!.editor.change({ kind: 'undoLast' });
            hook.getCurrent().active!.close();
        });
    } finally { await hook.unmount(); }
});

it.each([
    { kind: 'saved', options: {} },
    { kind: 'reopened', options: { key: 'reopened-draft' } },
    { kind: 'from', options: { from: { key: 'template', versionId: 'a' } } },
    { kind: 'look', options: { look: { versionId: 'a', us: true, names: [], share: 0 } } },
] satisfies ReadonlyArray<{ kind: string; options: Partial<OpenPageEditorRequest> }>)('keeps an empty $kind draft on the original page', async ({ kind, options }) => {
    const record: PageEditorHostInput['record'] = (_reader, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async () => ({ ok: true, result: kind === 'from' ? { revision: 1, publication: null, draft: {
                name: null, where: 'thisPage', pageAddress: startPage.address, versions: [{ id: 'a', entries: [] }],
            } } : null }),
            save: async () => ({ ok: true, result: { revision: 1 } }),
        }),
    });
    let browser: PageEditorHostInput['view'] = { ...view, currentUrl: startPage.address };
    await show({ ...startPage, ...options });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view: browser, record }));
    try {
        const active = hook.getCurrent().active!;
        expect(active.editor.draft.entries).toEqual([]);
        if (kind === 'saved') await act(async () => { expect((await active.editor.save()).kind).toBe('ok'); });
        browser = signupView;
        await hook.rerender();
        expect(hook.getCurrent().active?.request.address).toBe(startPage.address);
    } finally { await hook.unmount(); }
});

it('keeps the opened change while its new view has no address yet, and leaves it on a page of another kind', async () => {
    const target = BrowserStreamedTargetV1Schema.parse({ kind: 'streamedBrowser', targetId: 'shop-target', streamId: 'shop-stream' });
    let browser: PageEditorHostInput['view'] = { ...view, target, currentUrl: null };
    await show({ address: request.address, projectSourceId: request.projectSourceId, environmentId: request.environmentId });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view: browser }));
    try {
        browser = { ...view, target, navigationGeneration: 2 };
        await hook.rerender();
        expect(hook.getCurrent().active).toMatchObject({ mode: 'change', request: { address: request.address } });
        browser = { ...view, target, currentUrl: 'about:blank', navigationGeneration: 3 };
        await hook.rerender();
        expect(hook.getCurrent().active).toBeNull();
    } finally { await hook.unmount(); }
});

it('gives the unpublished changes back when the person returns to the page, and starts anew after publishing', async () => {
    const page = { address: request.address, projectSourceId: request.projectSourceId, environmentId: request.environmentId, key: 'returning' };
    const put = { kind: 'put', entry: { id: 'headline', hidden: false, device: 'both', partKind: 'button', partName: 'Buy',
        payload: { kind: 'text', target, text: 'Buy now' } } } as const;
    const revisions: (number | null)[] = [];
    let reopened = 0;
    const binding: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async () => { reopened++; return { ok: true, result: { revision: 3, publication: { audience: 'onlyUs', revision: 3 }, draft: {
                name: 'Teapot', where: 'thisPage', pageAddress: request.address, versions: [{ id: 'a', entries: [] }] } } }; },
            publish: async ({ expectedRevision }) => { revisions.push(expectedRevision);
                return { ok: true, result: { revision: 4, publication: { audience: 'onlyUs', revision: 4 } } }; },
        }),
    });
    let browserOpens = 0;
    let shownView: PageEditorHostInput['view'] = view;
    const openedAddresses: string[] = [];
    const rules: Array<{ opened: number; rules: unknown }> = [];
    // Each visit of the page has its own reader of the Account.
    const visit = () => { const reader = { ...lifetime, accountLifetime: lifetime };
        return renderHook(() => usePageEditorHost({ lifetime: reader, view: shownView, record: binding })); };
    const open = (address: OpenPageEditorRequest) => act(async () => { await openPageEditor(address, { lifetime, open: async (target, { onOpened }) => {
        const opened = ++browserOpens;
        if (target.kind === 'externalUrl') openedAddresses.push(target.url);
        onOpened({ ...view, setLiveRequestRules: async next => { rules.push({ opened, rules: next }); return { ok: true, changed: true }; }, reload: async () => null });
        return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar', events: [], outcome: 'workspaceTab' } };
    } }); });
    let hook = await visit();
    const findLast = Object.getOwnPropertyDescriptor(Array.prototype, 'findLast');
    try {
        Reflect.deleteProperty(Array.prototype, 'findLast');
        await open(page);
        await act(async () => { hook.getCurrent().active?.editor.change(put); });
        // Pressed again while the page is still open: it comes forward, and what it shows is not taken away.
        await open(page);
        expect(hook.getCurrent().active?.editor.draft.entries).toMatchObject([{ id: 'headline' }]);
        expect(rules).toEqual([]);

        // Try again after the daemon lost its view. Even when the logical view is
        // the same, subsequent delivery must use the binding from the new launch.
        // It comes back at the address the person had walked to, not at the one it was first opened with.
        const walkedTo = new URL('/signup', request.address).href;
        shownView = { ...view, currentUrl: walkedTo };
        await hook.rerender();
        await act(async () => { expect(await hook.getCurrent().reopenPage()).toEqual({ kind: 'ok' }); });
        expect(browserOpens).toBe(3);
        expect(openedAddresses.at(-1)).toBe(walkedTo);
        shownView = view;
        await hook.rerender();
        expect(hook.getCurrent().active?.editor.draft.entries).toMatchObject([{ id: 'headline' }]);
        expect(reopened).toBe(1);

        await hook.unmount();
        expect(rules.at(-1)).toMatchObject({ opened: 3 });
        hook = await visit();
        await open(page);
        expect(hook.getCurrent().active?.editor).toMatchObject({ draft: { entries: [{ id: 'headline' }] }, publishState: { changedSince: true }, canUndo: true });
        expect(reopened).toBe(1);
        await act(async () => { await hook.getCurrent().active?.editor.publish({ audience: 'onlyUs', compareWithToday: false, name: 'Teapot', share: null }); });
        expect(revisions).toEqual([3]);

        await open(page);
        expect(reopened).toBe(2);
        await act(async () => { hook.getCurrent().active?.editor.change(put); });
        await act(async () => { hook.getCurrent().active?.close(); });
        expect(hook.getCurrent().active).toBeNull();
        await open(page);
        expect(hook.getCurrent().active?.editor.draft.entries).toMatchObject([{ id: 'headline' }]);
        await act(async () => { hook.getCurrent().active?.editor.change({ kind: 'undoLast' }); });
        expect(hook.getCurrent().active?.editor.publishState).toMatchObject({ changedSince: false });
        await act(async () => { hook.getCurrent().active?.close(); });
        await open(page);
        expect(reopened).toBe(3);
        expect(hook.getCurrent().active?.editor.draft.entries).toEqual([]);
        await act(async () => { hook.getCurrent().active?.close(); });

        const { key: _key, ...newChange } = page;
        await open(newChange);
        const firstKey = hook.getCurrent().active?.request.key;
        expect(firstKey).toBeTruthy();
        await act(async () => { hook.getCurrent().active?.editor.change(put); });
        await act(async () => { hook.getCurrent().active?.close(); });
        await open(newChange);
        expect(hook.getCurrent().active).toMatchObject({ request: { key: firstKey }, editor: { draft: { entries: [{ id: 'headline' }] } } });
        await act(async () => { hook.getCurrent().active?.editor.change({ kind: 'undoLast' }); });
        await act(async () => { hook.getCurrent().active?.close(); });
        await open(newChange);
        expect(hook.getCurrent().active?.request.key).not.toBe(firstKey);
        expect(hook.getCurrent().active?.editor.draft.entries).toEqual([]);
        await act(async () => { hook.getCurrent().active?.close(); });
    } finally {
        if (findLast) Object.defineProperty(Array.prototype, 'findLast', findLast);
        await hook.unmount();
    }
});

it('authors and looks for a counted part on the online checkout ahead of newer offline and managed checkouts', async () => {
    const before = storage.getState();
    const page = { ...request, projectSourceId: 'mixed-checkouts', event: {} };
    const source = { sourceId: page.projectSourceId, revision: 1 };
    const serverId = lifetime.scope.serverId;
    const machine = WorkspaceRefV1WriteSchema.parse({
        id: 'machine-ref', serverId, source, machineId: 'checkout-computer', rootPath: '/store', createdAtMs: 1, lastOpenedAtMs: 1,
    });
    const managed = ManagedWorkspaceRefV2WriteSchema.parse({
        v: 2, kind: 'managed', id: 'guest-ref', serverId, source, managedId: 'guest', rootPath: '/guest-store',
        controller: { machineId: 'guest-controller', installationId: 'guest-installation' }, createdAtMs: 2, lastOpenedAtMs: 2,
    });
    const offline = WorkspaceRefV1WriteSchema.parse({
        ...machine, id: 'offline-ref', machineId: 'offline-computer', lastOpenedAtMs: 3,
    });
    storage.setState({ profileScope: lifetime.scope, machineListByServerId: { [serverId]: [
        createAnsweredMachineFixture({ id: machine.machineId, active: true, activeAt: Date.now() }),
        createAnsweredMachineFixture({ id: offline.machineId, active: false, activeAt: 1 }),
    ] } });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [machine, managed, offline] });
    transport.execute.mockResolvedValue({ ok: false, errorCode: 'not_available' });
    const diagnostics: PageEditorHostInput['diagnostics'] = { preview: { loaderSource: '/* preview */',
        execute: async (_id, raw) => {
            if (typeof raw !== 'object' || raw === null || !('browserSessionId' in raw)) {
                return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
            }
            const { browserSessionId: _browserSessionId, ...body } = raw;
            const input = BrowserDiagnosticsEvalRequestV1Schema.safeParse(body);
            if (!input.success) return { ok: false, errorCode: 'invalid_input', error: 'invalid_input' };
            const { evalRequestId, viewId, navigationGeneration, expression } = input.data;
            const reply = expression.includes('"kind":"list"')
                ? { kind: 'parts', parts: [{ kind: 'button', name: 'Buy', under: null }] }
                : { kind: 'applied' };
            return { ok: true, result: BrowserDiagnosticsEvalResultV1Schema.parse({
                v: 1, evalRequestId, viewId, navigationGeneration, status: 'completed', tier: 'cdp', audited: true,
                result: { type: 'string', value: JSON.stringify(reply) },
            }) };
        },
    } };
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view, diagnostics }));
    try {
        await act(async () => { await show(page); });
        const findPart = hook.getCurrent().active?.findPart;
        if (!findPart) throw new Error('Expected the page-part lookup');
        await act(async () => { await findPart('When somebody presses Buy', new AbortController().signal); });
        expect(hook.getCurrent().active?.sessionAuthoring?.workspaceRef.id).toBe(machine.id);
        expect(transport.execute).toHaveBeenCalledWith(getActionSpec('agents.models.list').id, {
            purpose: 'llm_task_runner', task: 'page_part', machineId: machine.machineId,
        }, expect.objectContaining({ expectedAccountId: lifetime.scope.accountId }));
    } finally {
        await hook.unmount();
        storage.setState(before, true);
        transport.execute.mockReset();
    }
});

it.each([false, true])('writes on the second press and keeps the author private (legacy Promise: %s)', async (legacyPromise) => {
    await show({ ...request, event: undefined });
    let resolve!: (result: { kind: 'written'; text: string }) => void;
    const promise = new Promise<{ kind: 'written'; text: string }>(complete => { resolve = complete; });
    const diagnostics = { picker: {
        pick: async () => ({ kind: 'picked' as const, part }),
        write: (_point: unknown, onStarted: () => void) => { onStarted(); return promise; },
    } };
    let saved: PageEditorRecordDraft | undefined;
    const binding: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            save: async ({ draft }) => { saved = draft; return { ok: true, result: { revision: 1 } }; },
        }),
    });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view, diagnostics, record: binding }));
    const withResolvers = Object.getOwnPropertyDescriptor(Promise, 'withResolvers');
    try {
        if (legacyPromise) Reflect.deleteProperty(Promise, 'withResolvers');
        const point = { x: 3, y: 4 };
        await act(async () => { await hook.getCurrent().onPagePress?.(point); });
        expect(hook.getCurrent().active?.editor.selectedPart).toEqual(part);
        expect(hook.getCurrent().active?.editor.writing).toBe(false);
        const press = hook.getCurrent().onPagePress!;
        expect(press.writing).toBe(false);
        let writing: Promise<unknown> | undefined;
        await act(async () => { writing = hook.getCurrent().onPagePress?.(point); });
        expect(hook.getCurrent().active?.editor.writing).toBe(true);
        expect(press.writing).toBe(true);
        await act(async () => { resolve({ kind: 'written', text: 'Buy now' }); await writing; });
        const editor = hook.getCurrent().active!.editor;
        expect(editor.writing).toBe(false);
        expect(press.writing).toBe(false);
        expect(editor.draft.entries).toMatchObject([{ by: { kind: 'person', accountId: 'requester' },
            payload: { kind: 'text', target, text: 'Buy now' } }]);
        await act(async () => { await editor.save(); });
        expect(saved).toBeDefined();
        const privateDraft = saved!;
        const stored = DeploymentVersionDraftV1Schema.parse({ title: null, sentence: null, choices: [], pageEditor: { pageAddress: privateDraft.pageAddress, where: privateDraft.where, versions: privateDraft.versions } });
        expect(stored.pageEditor?.versions[0]?.entries[0]?.by).toEqual({ kind: 'person', accountId: 'requester' });
        const visitor = preparePageEditorPage({ homeUrl: 'https://home.test', environmentId: 'production',
            draft: privateDraft, versionId: privateDraft.versions[0]!.id });
        expect(visitor?.pageFiles[0]?.draft.revision.edits).toEqual([
            { id: editor.draft.entries[0]!.id, kind: 'text', target, text: 'Buy now' },
        ]);
    } finally {
        if (legacyPromise && withResolvers) Object.defineProperty(Promise, 'withResolvers', withResolvers);
        await hook.unmount();
    }
});

it('matches only shipped rules to the part and reports the measured week', () => {
    const rules = [{ kind: 'press', name: 'purchase', targets: [target] }] satisfies PageEditorEventRule[];
    const counts = [{ name: 'purchase', days: [1, 0, 3, 0, 1, 1, 1] }, { name: 'draft-only', days: [10] }];
    expect(readCountedPagePart(part, rules, counts)).toEqual({ name: 'purchase', perWeek: 7 });
    expect(readCountedPagePart({ ...part, target: { ...target, id: 'draft-only' } }, rules, counts)).toBeNull();
    expect(readCountedPagePart(part, rules, [])).toEqual({ name: 'purchase', perWeek: 0 });
});

it('keeps the active row revision when an earlier draft reopen settles late', async () => {
    const snapshot: PageEditorRecordSnapshot = {
        draft: { name: 'Purchase', where: 'thisPage', pageAddress: request.address, versions: [{ id: 'b', entries: [] }] },
        revision: 3, publication: { audience: 'everybody', revision: 3 },
    };
    let finishOldRead!: (value: PageEditorRecordSnapshot) => void;
    const oldRead = new Promise<PageEditorRecordSnapshot>(resolve => { finishOldRead = resolve; });
    const revisions: (number | null)[] = [];
    const binding: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async ({ key }) => ({ ok: true, result: key === 'old-row' ? await oldRead : snapshot }),
            publish: async ({ expectedRevision }) => {
                revisions.push(expectedRevision);
                return { ok: true, result: { revision: 4 } };
            },
        }),
    });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view, record: binding }));
    try {
        await act(async () => { await show({ ...request, event: { key: 'old-row' } }); });
        await act(async () => { await show(request); });
        expect(hook.getCurrent().active?.request.event?.key).toBe('purchased');
        await act(async () => { finishOldRead({ ...snapshot, revision: 10 }); });
        await act(async () => { await hook.getCurrent().active?.publishEvent('Purchase'); });
        expect(revisions).toEqual([3]);
    } finally { await hook.unmount(); }
});

it('shows a saved change as a visitor outside gets it first, and never takes a press', async () => {
    const binding: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async () => ({ ok: true, result: { revision: 3, publication: { audience: 'onlyUs', revision: 3 }, draft: {
                name: 'Teapot', where: 'thisPage', pageAddress: request.address, versions: [{ id: 'a', entries: [] }, { id: 'b', entries: [] }],
            } } }),
        }),
    });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view, record: binding, diagnostics: { picker: { pick: async () => ({ kind: 'noElement' }) } } }));
    try {
        await act(async () => { await show({ address: request.address, projectSourceId: request.projectSourceId, environmentId: request.environmentId,
            key: 'teapot', look: { versionId: 'b', us: true, names: [], share: 0 } }); });
        expect(hook.getCurrent().active).toMatchObject({ mode: 'look', opened: { kind: 'ok' }, sessionAuthoring: null });
        expect(hook.getCurrent().active?.editor.activeVersionId).toBe('today');
        expect(hook.getCurrent().onPagePress).toBeUndefined();
        await act(async () => { hook.getCurrent().active?.editor.selectVersion('b'); });
        expect(hook.getCurrent().active?.editor.activeVersionId).toBe('b');
    } finally { await hook.unmount(); }
});

it('copies the specified version into a new row when opening from a saved change', async () => {
    const calls: string[] = [];
    const saved: { key: string; expectedRevision: number | null }[] = [];
    const binding: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async ({ key }) => {
                calls.push(key);
                return { ok: true, result: { revision: 3, publication: null, draft: {
                    name: 'Source change', where: 'thisPage', pageAddress: request.address,
                    versions: [{ id: 'a', entries: [] }, { id: 'b', entries: [{
                        id: 'copied-rule', hidden: false, by: { kind: 'person' },
                        device: 'both', partKind: 'button', partName: 'Buy',
                        payload: { kind: 'event', rule: { kind: 'press', name: 'purchase', targets: [target] } },
                    }] }],
                } } };
            },
            save: async ({ key, expectedRevision }) => {
                saved.push({ key, expectedRevision });
                return { ok: true, result: { revision: 1 } };
            },
        }),
    });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view, record: binding }));
    try {
        await act(async () => { await show({
            address: request.address, projectSourceId: request.projectSourceId, environmentId: request.environmentId,
            from: { key: 'source-row', versionId: 'b' },
        }); });
        const editor = hook.getCurrent().active?.editor;
        expect(calls).toEqual(['source-row']);
        expect(editor?.draft.entries).toMatchObject([{ id: 'copied-rule' }]);
        await act(async () => { await editor?.save(); });
        expect(saved[0]?.key).toBeTruthy();
        expect(saved[0]?.key).not.toBe('source-row');
        expect(saved[0]?.expectedRevision).toBeNull();
    } finally { await hook.unmount(); }
});

it('starts on the Environment whose public address matches the current Browser page', async () => {
    transport.listEnvironments.mockResolvedValue({ ok: true, value: {
        items: [
            { environment: createDeploymentEnvironmentHeaderV1({ id: 'preview', projectSourceId: 'other' }), title: 'Preview',
                liveAddress: 'https://preview.site.test' },
            { environment: createDeploymentEnvironmentHeaderV1({ id: 'production', projectSourceId: 'site' }), title: 'Production',
                liveAddress: 'https://site.test/' },
        ],
        nextCursor: null,
    } });
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view }));
    try {
        expect(hook.getCurrent().active).toBeNull();
        await act(async () => { hook.getCurrent().start('count'); });
        expect(hook.getCurrent().active).toMatchObject({
            mode: 'count', request: { address: 'https://site.test/shop', projectSourceId: 'site', environmentId: 'production' },
        });
        await act(async () => { hook.getCurrent().active?.close(); });
        expect(hook.getCurrent().active).toBeNull();
    } finally { await hook.unmount(); }
});

it('opens the current connected Chrome page in managed Browser after same-site navigation', async () => {
    transport.execute.mockResolvedValue({ ok: false, errorCode: 'not_available' });
    function ActivateWorkspace({ children }: PropsWithChildren) {
        const dispatch = useAppPaneContext(value => value.dispatch);
        useLayoutEffect(() => { dispatch({ type: 'activateScope', scopeId: 'site-workspace' }); }, [dispatch]);
        return children;
    }
    const unregister = registerBrowserRuntimeWorkspaceOpeningAdapter({ scopeId: 'site-workspace', accountLifetime: lifetime,
        open: async () => ({ ok: false, errorCode: 'not_available', error: 'not_available' }) });
    let browser: PageEditorHostInput['view'] = { ...view, adapterKind: 'userBrowserExtension' };
    const hook = await renderHook(() => usePageEditorHost({ lifetime, view: browser }), {
        wrapper: ({ children }) => <AppPaneProvider><ActivateWorkspace>{children}</ActivateWorkspace></AppPaneProvider>,
    });
    try {
        transport.listEnvironments.mockResolvedValue({ ok: true, value: {
            items: [{ environment: createDeploymentEnvironmentHeaderV1({ id: 'production', projectSourceId: 'site' }),
                title: 'Production', liveAddress: 'https://site.test/' }], nextCursor: null,
        } });
        await act(async () => { hook.getCurrent().start('count'); });
        expect(hook.getCurrent().pending).toMatchObject({ kind: 'connectedChrome', mode: 'count' });
        browser = { ...browser, currentUrl: 'https://site.test/cart', navigationGeneration: 2 };
        await hook.rerender();
        await act(async () => { await hook.getCurrent().pending?.openManaged(); });
        expect(transport.execute).toHaveBeenCalledWith('browser.workspace.open', expect.objectContaining({
            target: expect.objectContaining({ kind: 'externalUrl', url: 'https://site.test/cart' }), engineOverride: 'managed',
        }), expect.anything());
    } finally { await hook.unmount(); unregister(); }
});

it('answers while discovering the Environment and lets the person dismiss a missing Environment', async () => {
    type Result = Awaited<ReturnType<DeploymentReadTransportV1['listEnvironments']>>;
    let finish!: (result: Result) => void;
    transport.listEnvironments.mockReturnValue(new Promise<Result>(resolve => { finish = resolve; }));
    const emptyAccount = { ...lifetime, scope: { ...lifetime.scope, accountId: 'without-environments' } };
    const hook = await renderHook(() => usePageEditorHost({ lifetime: emptyAccount, view }));
    try {
        await act(async () => { hook.getCurrent().start('change'); });
        expect(hook.getCurrent().pending).toMatchObject({ mode: 'change', kind: 'opening' });
        await act(async () => { finish({ ok: true, value: { items: [], nextCursor: null } }); });
        expect(hook.getCurrent().pending).toMatchObject({ mode: 'change', kind: 'noEnvironment' });
        expect(hook.getCurrent().active).toBeNull();
        await act(async () => { hook.getCurrent().pending?.close(); });
        expect(hook.getCurrent().pending).toBeNull();
    } finally { await hook.unmount(); }
});

it('answers when the target or Account cannot open an editor', async () => {
    const hook = await renderHook(({ account, page }) => usePageEditorHost({ lifetime: account, view: page }), {
        initialProps: { account: lifetime as ServerAccountScopeLifetime | null, page: null as PageEditorHostInput['view'] },
    });
    try {
        await act(async () => { hook.getCurrent().start('count'); });
        expect(hook.getCurrent().pending?.kind).toBe('unsupportedTarget');
        await hook.rerender({ account: null, page: view });
        expect(hook.getCurrent().pending).toBeNull();
        await act(async () => { hook.getCurrent().start('change'); });
        expect(hook.getCurrent().pending?.kind).toBe('unavailable');
    } finally { await hook.unmount(); }
});

it('distinguishes an unchecked page address from a Home permission refusal', async () => {
    const home = await upsertServerProfile({ serverUrl: 'https://publish-preview.test' });
    const owner = { ...lifetime, scope: { ...lifetime.scope, serverId: home.id } };
    const domain = DeploymentDomainHeaderV1Schema.parse({ v: 1, id: 'public-domain', environmentId: request.environmentId,
        targetLinkId: 'target', revision: 1, state: 'pending', createdByAccountId: 'requester', createdAtMs: 1, updatedAtMs: 1,
        contentArtifactId: 'domain-content', contentHeaderVersion: 1, contentBodyVersion: 1 });
    const configured = { domain, title: 'Site', content: { hostname: 'site.test', target: { service: 'web', containerPort: 3000 } } };
    const denied = { ok: false as const, errorCode: 'deployment_access_denied', error: 'deployment_access_denied', requestId: 'home-denied' };
    transport.execute.mockResolvedValue(denied);
    const hook = await renderHook(() => usePageEditorHost({ lifetime: owner, view }));
    try {
        await act(async () => {
            await openPageEditor({ address: request.address, projectSourceId: request.projectSourceId, environmentId: request.environmentId },
                { lifetime: owner, open: async (_target, { onOpened }) => {
                    onOpened(view);
                    return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar',
                        events: [], outcome: 'workspaceTab' } };
                } });
        });
        expect(hook.getCurrent().active?.mode).toBe('change');
        const publish = () => hook.getCurrent().active?.editor.publish({
            audience: 'onlyUs', name: 'Site', compareWithToday: false, share: null,
        });
        await act(async () => {
            transport.listDomains.mockResolvedValueOnce({ ok: true, value: { items: [], nextCursor: null } });
            expect(await publish()).toEqual({ kind: 'refused', reason: 'addressNotChecked' });

            transport.listDomains.mockResolvedValueOnce({ ok: true, value: { items: [configured], nextCursor: null } });
            expect(await publish()).toEqual({ kind: 'refused', reason: 'addressNotChecked' });
            expect(transport.execute).not.toHaveBeenCalledWith(PROJECT_SOURCE_READ_ACTION_ID_V1, expect.anything(), expect.anything());

            const deployment = createDeploymentReceiptHeaderV1({ environmentId: request.environmentId });
            const consumer = { pluginId: 'happier.deploy.vercel', localId: 'deploy' };
            const detail = createDeploymentEnvironmentDetailV1({
                environment: createDeploymentEnvironmentHeaderV1({ id: request.environmentId, projectSourceId: request.projectSourceId }),
                targetLinks: [{ targetLink: createDeploymentTargetLinkHeaderV1({
                    environmentId: request.environmentId, source: { kind: 'plugin', contribution: consumer },
                    targetKind: 'vercel', machines: [], members: [], activeDeploymentId: deployment.id,
                }) }],
            });
            transport.listDomains.mockResolvedValueOnce({ ok: true, value: { items: [], nextCursor: null } });
            transport.readEnvironment.mockResolvedValueOnce({ ok: true, value: detail });
            transport.readReceipt.mockResolvedValueOnce({ ok: true, value: {
                deployment,
                content: {
                    sourceIntent: { kind: 'repository', projectSourceId: request.projectSourceId, sourceRevision: 1, sha: 'a'.repeat(40) },
                    sourceMethod: 'gitIntegration', machines: [], images: [], machineResults: [], steps: [], platform: {
                        targetLinkRevision: 1,
                        credentialPrincipal: { kind: 'account', accountId: 'requester', purpose: { consumer, purpose: 'action-account' },
                            target: { kind: 'account', account: { service: { ...consumer, localId: 'account' }, accountId: 'provider' } } },
                        providerIdentity: { providerAccountId: 'provider', providerResourceId: 'project', providerEnvironment: 'production' },
                        providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
                        observation: { v: 1, state: 'succeeded', observedAtMs: 2000, builtInUrls: ['https://site.test'] },
                    },
                },
            } });
            expect(await publish()).toEqual({ kind: 'refused', failure: denied });
            expect(transport.execute).toHaveBeenCalledWith(PROJECT_SOURCE_READ_ACTION_ID_V1, expect.anything(), expect.anything());
            transport.execute.mockClear();

            transport.listDomains.mockResolvedValueOnce({ ok: true, value: { items: [
                { ...configured, domain: { ...domain, state: 'active' } },
            ], nextCursor: null } });
            expect(await publish()).toEqual({ kind: 'refused', failure: denied });
            expect(transport.execute).toHaveBeenCalledWith(PROJECT_SOURCE_READ_ACTION_ID_V1, expect.anything(), expect.anything());
        });
    } finally {
        await act(async () => { hook.getCurrent().active?.close(); });
        await hook.unmount();
        transport.listDomains.mockReset();
        transport.execute.mockReset();
    }
});

it('offers only covering running variants and keeps both places on one published event', async () => {
    const home = await upsertServerProfile({ serverUrl: 'https://count-preview.test' });
    const owner = { ...lifetime, scope: { ...lifetime.scope, serverId: home.id } };
    const firstTarget = { kind: 'selector', selector: '#buy', matchCount: 1 } as const;
    const secondTarget = { ...firstTarget, selector: '#buy-on-b' };
    const files = new Map<string, unknown>();
    function published(id: 'a' | 'b' | 'c' | 'd', path: string, text: string) {
        const page = preparePageEditorPage({ homeUrl: home.serverUrl, environmentId: request.environmentId, versionId: id,
            draft: { name: id, where: 'thisPage', pageAddress: new URL(path, request.address).href,
                versions: [{ id, entries: [{ id: text, hidden: false, by: { kind: 'person' }, device: 'both',
                    partKind: 'button', partName: 'Buy', payload: { kind: 'text', target, text } }] }] } });
        const address = page!.prepared.address;
        files.set(address, page!.pageFiles[0]!.draft.revision);
        return { id, value: { kind: 'page', address } };
    }
    const versions = [published('a', '/shop', 'Original'), published('b', '/shop', 'Variant'),
        published('c', '/cart', 'Other page'), published('d', '/shop', 'Outside the test')];
    const serving = {
        versions, originalVersionId: 'a', allowedOrigins: ['https://site.test'],
        rules: [{ id: 'everyone', kind: 'everyone', versionId: 'd', off: false }],
        test: { id: 'running', ruleId: 'everyone', state: 'running', allocationRevision: 1, round: 1, startedAtMs: 1,
            endedAtMs: null, keptVersionId: null, newVisitorsUntilMs: null, resultOnMs: null,
            shares: [{ versionId: 'a', percent: 40 }, { versionId: 'b', percent: 40 }, { versionId: 'c', percent: 20 }] },
    };
    const running = { environmentId: request.environmentId, environmentName: 'Production', production: true,
        key: 'running', revision: 1, mayChange: true, changedAtMs: 1, lastAskedOnDay: null, content: null, serving };
    const stopped = { ...running, key: 'stopped', serving: { ...serving,
        test: { ...serving.test, state: 'stopped', shares: [{ versionId: 'a', percent: 50 }, { versionId: 'd', percent: 50 }] } } };
    transport.execute.mockImplementation(async (id: string) => id === DEPLOYMENT_VERSION_LIST_ACTION_ID_V1
        ? { ok: true, result: { items: [stopped, running] } }
        : { ok: false, errorCode: 'not_available' });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => files.has(url)
        ? new Response(JSON.stringify(files.get(url))) : new Response(null, { status: 404 })));
    let lastPick = false;
    const visual: unknown[] = [];
    const diagnostics: PageEditorHostInput['diagnostics'] = { preview: { loaderSource: '/* preview */',
        execute: async (_id, raw) => {
            const input = raw as BrowserDiagnosticsEvalRequestV1;
            const encoded = /document, (\{[^\n]*\})/u.exec(input.expression)?.[1];
            const command = JSON.parse(encoded ?? '{}');
            if (command.kind === 'apply') visual.push(command);
            const reply = command.kind === 'pick'
                ? { kind: 'picked', part: { ...part, sameParts: 1, target: lastPick ? secondTarget : firstTarget } }
                : command.kind === 'follow' ? { kind: 'selectionRect', rect: null } : { kind: 'applied' };
            return { ok: true, result: BrowserDiagnosticsEvalResultV1Schema.parse({
                v: 1, evalRequestId: input.evalRequestId, viewId: input.viewId, navigationGeneration: input.navigationGeneration,
                status: 'completed', tier: 'cdp', audited: true, result: { type: 'string', value: JSON.stringify(reply) },
            }) };
        } } };
    const publishedRules: PageEditorEventRule[] = [];
    const record: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            publish: async ({ draft, versionId }) => {
                const page = preparePageEditorPage({ homeUrl: home.serverUrl, environmentId: request.environmentId, draft, versionId });
                publishedRules.push(...page!.pageFiles[0]!.draft.revision.events);
                return { ok: true, result: { revision: 1 } };
            },
        }),
    });
    const hook = await renderHook(() => usePageEditorHost({ lifetime: owner, view, diagnostics, record }));
    const editor = () => hook.getCurrent().active!.editor;
    try {
        await act(async () => { await openPageEditor({ ...request, event: {} }, { lifetime: owner, open: async (_target, { onOpened }) => {
            onOpened(view);
            return { ok: true, result: { v: 1, commandId: 'open', status: 'dispatched', adapterKind: 'chromiumSidecar',
                events: [], outcome: 'workspaceTab' } };
        } }); });
        expect(editor().activeVersionId).toBe('today');
        await vi.waitFor(() => expect(editor().versions.map(version => version.id)).toEqual(['b']));
        const places: PageEditorPart['target'][] = [];
        async function point() {
            const result = await hook.getCurrent().onPagePress!({ x: 3, y: 4 });
            expect(result).toMatchObject({ kind: 'picked' });
            if (result.kind !== 'picked') return;
            places.push(result.part.target);
            editor().change({ kind: 'put', entry: { id: 'purchase-rule', hidden: false, device: 'both', partKind: 'button',
                partName: 'Buy', payload: { kind: 'event', rule: { kind: 'press', name: 'purchase', targets: [...places] } } } });
        }
        await act(point);
        await act(async () => { editor().selectVersion('b'); editor().addVersion(); });
        expect(editor().activeVersionId).toBe('b');
        expect(editor().versions.map(version => version.id)).toEqual(['b']);
        expect(visual.at(-1)).toMatchObject({ publishedPage: { revision: { edits: [{ kind: 'text', text: 'Variant' }] } } });
        lastPick = true;
        await act(point);
        expect(editor().draft.entries).toMatchObject([{ id: 'purchase-rule', payload: { rule: { targets: [firstTarget, secondTarget] } } }]);
        await act(async () => { expect(await hook.getCurrent().active!.publishEvent('Purchase')).toEqual({ kind: 'ok' }); });
        expect(publishedRules).toEqual([{ id: 'purchase-rule', kind: 'press', name: 'purchase', targets: [firstTarget, secondTarget] }]);
        await act(async () => { editor().selectVersion('today'); });
        expect(visual.at(-1)).toMatchObject({ edits: [] });
        expect(visual.at(-1)).not.toHaveProperty('publishedPage');
    } finally {
        await hook.unmount();
        vi.unstubAllGlobals();
        transport.execute.mockReset();
    }
});


const roundAddress = { projectSourceId: 'round-shop', environmentId: request.environmentId };
const roundVersion = { key: 'checkout-test', environmentId: roundAddress.environmentId, pageAddress: request.address,
    mayChange: true, choices: [{ id: 'b', original: false, name: null, sentence: null, picture: null,
        value: { kind: 'page' as const, address: 'https://home.test/edits-b.json' } }] };
const roundFacts = { key: roundVersion.key, environment: { ...roundAddress, serverId: lifetime.scope.serverId },
    comparisonVersionId: 'b', reach: 'page', pageAddress: request.address };
const roundEntry = { id: 'new-heading', hidden: false, by: { kind: 'person' }, device: 'both',
    partKind: 'button', partName: 'Buy', payload: { kind: 'text', target, text: 'Checkout in B' } } as const;

/** An editor goes on with the Session it has, so each round gets an Account lifetime of its own. */
async function liveRound(style: boolean, lifetime: ServerAccountScopeLifetime = newLifetime(), fallback = false) {
    const before = storage.getState();
    primeServerFeaturesSnapshot({ serverId: lifetime.scope.serverId, snapshot: { status: 'ready',
        features: FeaturesResponseSchema.parse({ features: { attachments: { uploads: { enabled: true } } } }) } });
    storage.setState({ profileScope: lifetime.scope });
    const checkout = { id: 'checkout-ref', serverId: lifetime.scope.serverId, machineId: 'checkout-computer',
        rootPath: '/store', source: { sourceId: roundAddress.projectSourceId, revision: 1 }, createdAtMs: 1, lastOpenedAtMs: 2 };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: fallback
        ? [checkout, { ...checkout, id: 'fallback-ref', machineId: 'fallback-computer', lastOpenedAtMs: 1 }]
        : [checkout] });
    const firstInputs: unknown[] = [];
    const messages: Array<{ input: unknown; picture: Uint8Array | undefined }> = [];
    transport.execute.mockImplementation(async (id, input, _context, submission: SessionMessageComposerSubmission | undefined) => {
        if (id === SESSION_MESSAGE_SEND_ACTION_ID_V1) {
            const source = submission?.legacyAttachments?.drafts[0]?.source;
            messages.push({ input, picture: source?.kind === 'memory' ? source.bytes : undefined });
            return { ok: true, result: { status: 'accepted', localId: 'round-message' } };
        }
        return { ok: true, result: { versions: [] } };
    });
    let textOnPage = 'Original checkout';
    const captures: string[] = [];
    let recordsRead = 0;
    let revision = 3;
    let savedDraft: PageEditorRecordDraft = {
        name: 'Checkout', where: 'thisPage', pageAddress: request.address, versions: [{ id: 'a', entries: [] }, { id: 'b',
            entries: [style ? { ...roundEntry, payload: { kind: 'css', text: 'button { color: red }' } } : roundEntry] }],
    };
    const record: PageEditorHostInput['record'] = (_lifetime, entry) => ({
        key: entry.key, pageAddress: entry.address, owner: createPageEditorRecord(entry, {
            reopen: async ({ key }) => {
                recordsRead++;
                return { ok: true, result: key === roundVersion.key ? { revision, publication: null, draft: savedDraft } : null };
            },
            save: async ({ key, expectedRevision, draft }) => {
                if (key !== roundVersion.key || expectedRevision !== revision) {
                    return { ok: false, error: 'deployment_conflict', errorCode: 'deployment_conflict' };
                }
                savedDraft = draft;
                return { ok: true, result: { revision: ++revision } };
            },
        }),
    });
    const diagnostics: PageEditorHostInput['diagnostics'] = { preview: {
        loaderSource: '/* preview */',
        capture: async () => { captures.push(textOnPage); return 'data:image/png;base64,' + btoa(textOnPage); },
        execute: async (_id, raw) => {
            const input = raw as BrowserDiagnosticsEvalRequestV1;
            const command = JSON.parse(/document, (\{[^\n]*\})/u.exec(input.expression)?.[1] ?? '{}');
            if (command.kind === 'apply') textOnPage = command.edits[0]?.text ?? 'Original checkout';
            return { ok: true, result: BrowserDiagnosticsEvalResultV1Schema.parse({
                v: 1, evalRequestId: input.evalRequestId, viewId: input.viewId, navigationGeneration: input.navigationGeneration,
                status: 'completed', tier: 'cdp', audited: true, result: { type: 'string', value: JSON.stringify({ kind: 'applied' }) },
            }) };
        },
    }, readBrowserContext: () => ({
        privacyState: null, browserContextEnabled: true,
        view: { ...view, title: 'Checkout', faviconUrl: null,
            adapterCapabilities: buildBrowserAdapterCapabilities({ adapterKind: 'chromiumSidecar',
                supportedTargetKinds: ['externalUrl'], supportedRenderEngines: ['streamedSurface'] }) },
        contextCapabilities: { enabled: true, available: true, supportedAdapterKinds: ['chromiumSidecar'],
            supportedContextKinds: ['browserPageReference'], screenshot: { supported: false, requiresAttachmentUploads: true },
            text: { maxSelectionChars: 2_048, maxSummaryChars: 8_192 }, disabledReasons: [], policyDeniedReasons: [] },
    }) };
    const hook = await renderHook(() => {
        const { active } = usePageEditorHost({ lifetime, view, diagnostics, record });
        return { active, screen: usePageEditorScreenOf(active?.editor ?? null, active?.request ?? null, undefined, undefined, active?.preparedWish ?? '') };
    });
    const active = () => hook.getCurrent().active!;
    const open = async () => {
        const round = prepareDeploymentAnotherRound({ lifetime, address: roundAddress, version: roundVersion, versionId: 'b' },
            { execute: transport.execute, openPageEditor: (pending: OpenPageEditorRequest) => show(pending, lifetime) });
        if (round.kind !== 'livePage') throw new Error('Expected the live page editor');
        await act(async () => { await expect(round.open()).resolves.toEqual({ kind: 'ok' }); });
        await vi.waitFor(() => expect(active()).toBeTruthy());
        const authoring = active().sessionAuthoring!;
        expect(authoring).toBeTruthy();
        await act(async () => authoring.onChange({ lifetime, draftIdentity: authoring.draftIdentity, agent: null,
            submit: input => submitPageEditorFirstMessage(async options => {
                firstInputs.push(options);
                options.onAfterCreatedSettled?.({ status: 'accepted', sessionId: 'checkout-session' });
            }, input),
        }));
    };
    try {
        await open();
        expect(active().editor.activeVersionId).toBe('b');
        return { hook, active, firstInputs, messages, captures, open, recordsRead: () => recordsRead,
            send: async (words: string) => { await act(async () => { await active().editor.say(words); }); },
            async dispose() { await hook.unmount(); storage.setState(before, true); deleteServerFeaturesSnapshot({ serverId: lifetime.scope.serverId }); transport.execute.mockReset(); } };
    } catch (error) {
        await hook.unmount(); storage.setState(before, true); deleteServerFeaturesSnapshot({ serverId: lifetime.scope.serverId }); transport.execute.mockReset();
        throw error;
    }
}

it('prepares B and sends its staged picture with the comparison facts in the first edited message', async () => {
    const round = await liveRound(false);
    try {
        expect(round.active().preparedWish).toBeTruthy();
        expect(round.messages).toEqual([]);
        expect(round.firstInputs).toEqual([]);
        await round.send('Draw a quieter checkout');
        expect(round.captures).toEqual(['Checkout in B']);
        expect(round.firstInputs).toEqual([expect.objectContaining({ initialMessage: 'skip' })]);
        expect(round.messages).toMatchObject([{ input: { sessionId: 'checkout-session', message: 'Draw a quieter checkout',
            structuredInput: { composerAttachments: [{ value: { visitorTest: roundFacts } }] } } }]);
        expect(new TextDecoder().decode(round.messages[0]?.picture)).toBe('Checkout in B');
    } finally { await round.dispose(); }
});

it('keeps a waiting Send on its checkout and uses the next online checkout after an offline refusal', async () => {
    const owner = newLifetime();
    const round = await liveRound(false, owner, true);
    const setPresence = (online: boolean) => {
        storage.setState({ machineListByServerId: { [owner.scope.serverId]: [
            createAnsweredMachineFixture({ id: 'checkout-computer', active: online, activeAt: online ? Date.now() : 1 }),
            createAnsweredMachineFixture({ id: 'fallback-computer', active: true, activeAt: Date.now() }),
        ] } });
    };
    try {
        await act(async () => setPresence(true));
        const authoring = round.active().sessionAuthoring!;
        expect(authoring.workspaceRef.id).toBe('checkout-ref');
        const pending = createDeferred<PageEditorSessionSubmission>();
        const submit = vi.fn(() => pending.promise);
        await act(async () => authoring.onChange({ lifetime: owner, draftIdentity: authoring.draftIdentity, agent: null, submit }));
        let sent: Promise<unknown> | undefined;
        await act(async () => { sent = round.active().editor.say('Change the heading').catch((error: unknown) => error); });
        await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
        await act(async () => setPresence(false));
        expect(round.active().sessionAuthoring?.workspaceRef.id).toBe('checkout-ref');
        await act(async () => {
            const errorCode = 'session_authoring_unavailable';
            const failure = { ok: false, errorCode, error: 'The checkout computer went offline.' } as const;
            pending.resolve({ kind: 'blocked', errorCode, failure });
            await expect(sent).resolves.toMatchObject({ code: errorCode, failure });
        });
        expect(round.active().sessionAuthoring?.workspaceRef.id).toBe('fallback-ref');
        const next = round.active().sessionAuthoring!;
        const accepted = vi.fn(async () => ({ kind: 'sent' as const, sessionId: 'checkout-session' }));
        await act(async () => next.onChange({ lifetime: owner, draftIdentity: next.draftIdentity, agent: null, submit: accepted }));
        await round.send('Try again');
        expect(accepted).toHaveBeenCalledOnce();
        await act(async () => setPresence(true));
        expect(round.active().sessionAuthoring?.workspaceRef.id).toBe('fallback-ref');
    } finally { await round.dispose(); }
});

it.each(['b', 'a'] as const)('restores unsaved edits on version %s when opening another round again', async chosen => {
    const reader = newLifetime();
    const round = await liveRound(false, { ...reader, scope: { ...reader.scope, accountId: `waiting-on-${chosen}` } });
    try {
        await act(async () => {
            const { editor } = round.active();
            editor.selectVersion(chosen);
        });
        const headline = { ...roundEntry, payload: { ...roundEntry.payload, text: 'A new checkout' } };
        const size = { ...roundEntry, id: 'heading-size', payload: { kind: 'style' as const, target, property: 'font-size', value: '28px' } };
        await act(async () => {
            const { editor } = round.active();
            editor.change({ kind: 'put', entry: headline });
            editor.change({ kind: 'put', entry: size });
        });
        await act(async () => round.active().close());
        expect(round.hook.getCurrent().active).toBeNull();

        await round.open();
        expect.soft(round.recordsRead()).toBe(1);
        expect.soft(round.active().editor.activeVersionId).toBe(chosen);
        expect(round.active().editor.draft.entries).toMatchObject([headline, size]);
        await round.send('Keep my edits');
        if (chosen === 'b') {
            expect(round.messages).toMatchObject([{ input: { message: 'Keep my edits',
                structuredInput: { composerAttachments: [{ value: { visitorTest: roundFacts } }] } } }]);
            expect(new TextDecoder().decode(round.messages[0]?.picture)).toBe('A new checkout');
        } else {
            expect(round.firstInputs).toMatchObject([{ inputTextOverride: 'Keep my edits' }]);
            expect(round.firstInputs[0]).not.toMatchObject({ initialInputStructuredInput: {
                composerAttachments: expect.arrayContaining([expect.objectContaining({
                    value: expect.objectContaining({ visitorTest: expect.anything() }),
                })]),
            } });
        }
    } finally { await round.dispose(); }
});

it('sends the same comparison facts in the ordinary first message when a style cannot be pictured', async () => {
    const round = await liveRound(true);
    try {
        await round.send('Explore the new style');
        expect(round.captures).toEqual([]);
        expect(round.messages).toEqual([]);
        expect(round.firstInputs).toMatchObject([{ inputTextOverride: 'Explore the new style',
            initialInputStructuredInput: { composerAttachments: [{ value: { visitorTest: roundFacts } }] } }]);
    } finally { await round.dispose(); }
});

it('only attaches the comparison facts to the first accepted message', async () => {
    const round = await liveRound(true);
    try {
        await round.send('First message');
        await round.send('Second message');
        expect(round.firstInputs).toMatchObject([{ initialInputStructuredInput: { composerAttachments: [{ value: { visitorTest: roundFacts } }] } }]);
        expect(round.messages).toMatchObject([{ input: { message: 'Second message' } }]);
        expect(round.messages[0]?.input).not.toHaveProperty('structuredInput.composerAttachments');
    } finally { await round.dispose(); }
});

it('closes the prepared round without delivering anything', async () => {
    const round = await liveRound(false);
    try {
        const { close, editor } = round.active();
        expect(round.active().preparedWish).toBeTruthy();
        await act(async () => close());
        await expect(editor.say('Stale message')).rejects.toThrow();
        expect(round.hook.getCurrent().active).toBeNull();
        expect(round.firstInputs).toEqual([]);
        expect(round.messages).toEqual([]);
    } finally { await round.dispose(); }
});

it('drops the prepared comparison when a person switches versions before sending', async () => {
    const round = await liveRound(false);
    try {
        expect(round.hook.getCurrent().screen?.wish).toBeTruthy();
        await act(async () => round.active().editor.selectVersion('a'));
        // The prepared words were about B.
        expect(round.hook.getCurrent().screen?.wish).toBe('');
        await round.send('Work on this other checkout');
        expect(round.messages).toEqual([]);
        expect(round.firstInputs).toMatchObject([{ inputTextOverride: 'Work on this other checkout' }]);
        expect(round.firstInputs[0]).not.toHaveProperty('initialInputStructuredInput.composerAttachments');
    } finally { await round.dispose(); }
});

it('keeps the words the person wrote when the version changes', async () => {
    const round = await liveRound(false);
    try {
        await act(async () => round.hook.getCurrent().screen?.setWish('Only a quieter button'));
        await act(async () => round.active().editor.selectVersion('a'));
        expect(round.hook.getCurrent().screen?.wish).toBe('Only a quieter button');
    } finally { await round.dispose(); }
});
