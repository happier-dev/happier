// @vitest-environment jsdom
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { SelectionListProps } from '@/components/ui/selectionList';
import { act } from 'react';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import type { ActionExecutionOptions, ActionsService } from '@happier-dev/plugin-sdk/actions';
import type { StorageService } from '@happier-dev/plugin-sdk/storage';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginUiSelectActionInputResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { mountDesignPageFixture } from '../../../../../../packages/plugins/design/src/testkit/mountDesignPageFixture';
import { createPricingWork } from '../../../../../../packages/plugins/design/src/testkit/pricingWork';
import { copyDesignWorkToRepo, openDesignRepoWork } from '../../../../../../packages/plugins/design/src/actions/designRepoWork';
import * as design from '../../../../../../packages/plugins/design/src/manifest';
import { importDesignHtml } from '../../../../../../packages/plugins/design/src/artifacts/designMarkup';
import { openLocalWorktreeCheckout } from '../../../../../cli/src/rpc/handlers/fileSystem/worktreeCheckout';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '../../../../../cli/src/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { DESIGN_ACTION_IDS } from '../../../../../../packages/plugins/design/src/actions/designActionIds';
import { designStudioRepoWorkPath } from '../../../../../../packages/plugins/design/src/ui/designStudioRoutes';
import { Modal } from '@/modal';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { getStorage } from '@/sync/domains/state/storageStore';
import { createPluginActionInputSelectionHostApiHandler } from './pluginActionInputSelectionHostApi';

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock().module;
});

const scope = { serverId: 'server-a', accountId: 'account-a' };
const request: PluginUiHostApiRequestEnvelopeV1 = { version: 1, requestId: 'checkout-choice', surface: {
    pluginId: 'happier.design', contributionId: 'design-studio', surfaceId: 'studio', placement: 'appSurface',
    platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
}, method: 'selectActionInput', payload: {
    hostAction: { action: 'externalActionTarget', projection: 'projectCheckout' }, projectQuery: { kind: 'saved' },
} };

afterEach(() => {
    vi.restoreAllMocks();
    const store = getStorage();
    store.setState(store.getInitialState(), true);
});

it.each(['sessionPlacement', 'projectCheckout'] as const)('returns the explicitly selected accepted checkout through the real %s Project-list projection', async projection => {
    const store = getStorage();
    store.getState().activateProfileScope(scope);
    applyProjectAccountRowsFixture(store, { workspaceRefs: [
        { id: 'accepted-a', serverId: scope.serverId, machineId: 'machine-a', rootPath: '/primary/root',
            projectKey: 'shared-project-anchor', label: 'Checkout A', createdAtMs: 1 },
        { id: 'accepted-b', serverId: scope.serverId, machineId: 'machine-b', rootPath: '/other/root',
            projectKey: 'shared-project-anchor', label: 'Checkout B', createdAtMs: 2 },
    ] });
    await publishMachineInventoryForTest(scope, [
        createMachineFixture({ id: 'machine-a' }), createMachineFixture({ id: 'machine-b' }),
    ]);
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const lifetime = { scope, isCurrent: () => !controller.signal.aborted, onRetire: () => ({ dispose() {} }) };
    const handler = createPluginActionInputSelectionHostApiHandler({ host: {
        serverId: scope.serverId, machineId: 'machine-a', targetPluginId: 'happier.design', accountLifetime: lifetime, signal: controller.signal,
    }, isCurrent: lifetime.isCurrent });
    const shown = createDeferred<SelectionListProps>();
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(config.props as SelectionListProps); return 'checkout-picker'; });
    const pending = Promise.resolve(handler({ ...request, payload: projection === 'projectCheckout' ? request.payload : {
        hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, projectQuery: { kind: 'saved' },
    } }));
    const outcome = await Promise.race([
        shown.promise.then(props => ({ kind: 'shown' as const, props })),
        pending.then(result => ({ kind: 'settled' as const, result })),
    ]);
    expect(outcome.kind, 'CF4_PROJECT_PICKER_PRESENTED:' + (outcome.kind === 'settled' ? JSON.stringify(outcome.result) : 'shown')).toBe('shown');
    if (outcome.kind !== 'shown') return;
    const props = outcome.props;
    const section = props.rootStep.sections[0];
    if (section?.kind !== 'dynamic') throw new Error('Expected the saved-Project reader');
    // The real Account rows flow through listProjectPlacementPage/projectProjectListV1;
    // neither the shared Project anchor nor either checkout root is the accepted checkout id.
    const page = await section.resolve('', new AbortController().signal);
    const choice = page.options.find(option => option.label === 'Checkout B');
    expect(choice).toBeDefined();
    choice?.onSelect?.();
    await expect(pending).resolves.toMatchObject(projection === 'projectCheckout'
        ? { kind: 'projectCheckout', checkout: { serverId: scope.serverId, workspaceId: 'accepted-b', machineId: 'machine-b', rootPath: '/other/root' } }
        : { kind: 'sessionPlacement', candidate: { projectKey: { id: 'accepted-b' }, serverId: scope.serverId, machineId: 'machine-b', rootPath: '/other/root', worktrees: [] } });
});


it('retries the exact checkout, then opens and saves the same Project’s Work in the chosen checkout', async () => {
    const store = getStorage();
    store.getState().activateProfileScope(scope);
    const path = '.happier/designs/pricing/work.json';
    const frameId = 'pricing-page';
    const directory = await mkdtemp(join(tmpdir(), 'happier-design-checkout-picker-'));
    onTestFinished(() => rm(directory, { recursive: true, force: true }));
    async function seedCheckout(workspaceId: string, projectKey: string, title: string) {
        const rootPath = join(directory, workspaceId);
        execFileSync('git', ['init', '-q', rootPath]);
        const disk = await openLocalWorktreeCheckout({ rootPath, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!disk) throw new Error('Temporary Git checkout could not be opened.');
        const checkout = { ...disk, async readFiles(paths: readonly string[]) {
            return (await disk.readFiles(paths)).map(bytes => bytes && Uint8Array.from(bytes));
        } };
        const machineId = workspaceId + '-machine';
        const ref = { kind: 'repo' as const, workspaceId, machineId, path };
        const work = createPricingWork();
        work.frames[frameId] = { ...work.frames[frameId]!,
            layerTree: importDesignHtml(`<div data-node-id="headline">${title}</div>`, {
                repo: { issue: () => {}, frameStyles: () => {} },
            }),
        };
        await copyDesignWorkToRepo(checkout, { ref, title, work });
        return { ref, checkout, row: { id: workspaceId, serverId: scope.serverId, machineId, rootPath,
            projectKey, label: workspaceId, createdAtMs: 1 } };
    }
    const primary = await seedCheckout('accepted-a', 'same-project', 'Original Work');
    const alternate = await seedCheckout('accepted-b', 'same-project', 'Alternate Work');
    const unrelated = await seedCheckout('unrelated', 'different-project', 'Unrelated Work');
    const checkouts = [primary, alternate, unrelated];
    applyProjectAccountRowsFixture(store, { workspaceRefs: checkouts.map(item => item.row) });
    await publishMachineInventoryForTest(scope, checkouts.map(({ ref }) => createMachineFixture({ id: ref.machineId })));
    const ref = primary.ref;
    const daemon = await createPluginTestkit({ manifest: design.manifest, module: design, services: {
        worktreeEnvironment: {
            readDotenv: async () => undefined,
            listDotenv: async () => undefined,
            admitCheckout: async ({ machineId, workspaceId }) =>
                checkouts.find(item => item.ref.machineId === machineId && item.ref.workspaceId === workspaceId)?.checkout,
        },
    } });
    const actions = { async execute(target: string | { localId: string }, input: JsonValue, options?: ActionExecutionOptions) {
        if (typeof target === 'string') throw new Error(`Unexpected Home Action ${target}`);
        if (options?.machineId === ref.machineId) throw new PluginError({ code: 'machine_offline' });
        return daemon.invokeAction(target.localId, input, { surface: 'plugin', requesterAccount: { accountId: scope.accountId } });
    } } as ActionsService;
    function unexpectedStorage(): never {
        throw new Error('The checkout picker only reads Account preferences.');
    }
    const storage: StorageService = {
        get ephemeral() { return unexpectedStorage(); },
        get daemonSession() { return unexpectedStorage(); },
        get daemon() { return unexpectedStorage(); },
        account: {
            kv: {
                async get() { return null; },
                set: unexpectedStorage,
                delete: unexpectedStorage,
                list: unexpectedStorage,
                transaction: unexpectedStorage,
            },
            collection: unexpectedStorage,
        },
    };
    const account = await createPluginTestkit({ manifest: design.manifest, module: design, services: { actions, storage } });
    onTestFinished(async () => { await account.dispose(); await daemon.dispose(); });
    const controller = new AbortController();
    const lifetime = { scope, isCurrent: () => !controller.signal.aborted, onRetire: () => ({ dispose() {} }) };
    const handler = createPluginActionInputSelectionHostApiHandler({ host: { serverId: scope.serverId,
        machineId: ref.machineId, targetPluginId: request.surface.pluginId, accountLifetime: lifetime,
        signal: controller.signal }, isCurrent: lifetime.isCurrent });
    const shown = createDeferred<SelectionListProps>();
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(config.props as SelectionListProps); return 'checkout-picker'; });
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    onTestFinished(async () => { await act(async () => controller.abort()); root.remove(); });
    const reads: unknown[] = [];
    let location = designStudioRepoWorkPath(ref);
    let save: Promise<unknown> | undefined;
    const selectActionInput: PluginUiHostApi['selectActionInput'] = async (payload, options) =>
        PluginUiSelectActionInputResultV1Schema.parse(await handler({ ...request, payload }, options));
    await act(async () => mountDesignPageFixture({ subPath: location, signal: controller.signal,
        surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: scope, colorScheme: 'light' },
        hostApi: { selectActionInput,
            async replacePageLocation(subPath: string) {
                location = subPath;
                return { subPath };
            },
            async executeAction(id: string, input: unknown) {
                const result = account.invokeAction(id, input as JsonValue, { surface: 'ui', accountScope: scope });
                if (id === DESIGN_ACTION_IDS.read) reads.push(input);
                if (id === DESIGN_ACTION_IDS.edit) save = result;
                return result;
            },
        },
    }));
    const button = (label: string) => {
        const selected = [...root.querySelectorAll('button')].find(item => item.textContent === label);
        expect(selected, label).toBeDefined();
        return selected!;
    };
    await act(async () => button('Retry').click());
    expect(reads).toEqual([{ ref, includeAssets: 'scene' }, { ref, includeAssets: 'scene' }]);
    expect(location).toBe(designStudioRepoWorkPath(ref));

    button('Choose checkout').click();
    const props = await shown.promise;
    const section = props.rootStep.sections[0];
    if (section?.kind !== 'dynamic') throw new Error('Expected the saved checkout owner');
    const page = await section.resolve('', controller.signal);
    expect.soft(page.options.map(option => option.label)).not.toContain(unrelated.ref.workspaceId);
    expect.soft((await section.resolve(unrelated.ref.workspaceId, controller.signal)).options).toEqual([]);
    const choice = page.options.find(option => option.label === alternate.ref.workspaceId);
    expect(choice).toBeDefined();
    await act(async () => { choice?.onSelect?.(); });
    await vi.waitFor(() => {
        expect(root.querySelector('#work')?.getAttribute('data-design-open'),
            root.querySelector('#status')?.textContent ?? 'Repository editor did not mount').toBe('');
    });
    expect(root.querySelector('#work')?.textContent).toContain('Alternate Work');
    expect(location).toBe(designStudioRepoWorkPath(alternate.ref));
    expect(reads.at(-1)).toEqual({ ref: alternate.ref, includeAssets: 'scene' });

    const layer = root.querySelector(`[data-dce-placement="${frameId}:mobile"]`)?.shadowRoot?.querySelector<HTMLElement>('[data-sc-layer]');
    expect(layer?.textContent).toBe('Alternate Work');
    await act(async () => {
        layer!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        expect(layer!.getAttribute('contenteditable')).toBe('plaintext-only');
        layer!.textContent = 'Saved in the alternate checkout';
        layer!.dispatchEvent(new FocusEvent('blur'));
    });
    await vi.waitFor(() => expect(save).toBeDefined());
    await act(async () => { await expect(save).resolves.toMatchObject({ repoSaveBasis: expect.anything() }); });
    for (const [item, text] of [[primary, 'Original Work'], [alternate, 'Saved in the alternate checkout'], [unrelated, 'Unrelated Work']] as const) {
        const reopened = await openDesignRepoWork(item.checkout, item.ref);
        expect(Object.values(reopened.work.frames[frameId]!.layerTree.nodes)).toContainEqual(expect.objectContaining({ kind: 'text', text }));
    }
});
