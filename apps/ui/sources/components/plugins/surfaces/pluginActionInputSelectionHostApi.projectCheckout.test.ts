// @vitest-environment jsdom
import { afterEach, expect, it, onTestFailed, onTestFinished, vi } from 'vitest';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { SelectionListProps } from '@/components/ui/selectionList';
import { act } from 'react';
import { PluginError } from '@happier-dev/plugin-sdk';
import { PluginUiSelectActionInputResultV1Schema } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { mountDesignPageFixture } from '../../../../../../packages/plugins/design/src/testkit/mountDesignPageFixture';
import { createPricingWork } from '../../../../../../packages/plugins/design/src/testkit/pricingWork';
import { DesignRepoWorkReadResultSchema } from '../../../../../../packages/plugins/design/src/actions/designRepoContracts';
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
        : { kind: 'sessionPlacement', candidate: { projectKey: { id: 'accepted-b' }, serverId: scope.serverId, machineId: 'machine-b', rootPath: '/other/root' } });
});


it('keeps offline Retry exact and consumes a deliberate divergent checkout from the real host picker', async () => {
    let pendingPhase = 'seed divergent checkouts';
    const phase = (next: string) => { pendingPhase = next; console.info('CF4_HOST_PHASE=' + next); };
    onTestFailed(() => console.error('CF4_HOST_UNSETTLED=' + pendingPhase));
    const store = getStorage();
    store.getState().activateProfileScope(scope);
    const primary = { workspaceId: 'accepted-a', machineId: 'machine-a', rootPath: '/primary/root' };
    const alternate = { workspaceId: 'accepted-b', machineId: 'machine-b', rootPath: '/other/root' };
    applyProjectAccountRowsFixture(store, { workspaceRefs: [primary, alternate].map(checkout => ({
        id: checkout.workspaceId, serverId: scope.serverId, machineId: checkout.machineId, rootPath: checkout.rootPath,
        projectKey: 'same-project', label: checkout.workspaceId, createdAtMs: 1,
    })) });
    await publishMachineInventoryForTest(scope, [createMachineFixture({ id: primary.machineId }),
        createMachineFixture({ id: alternate.machineId })]);
    const controller = new AbortController();
    const lifetime = { scope, isCurrent: () => !controller.signal.aborted, onRetire: () => ({ dispose() {} }) };
    const handler = createPluginActionInputSelectionHostApiHandler({ host: { serverId: scope.serverId,
        machineId: primary.machineId, targetPluginId: request.surface.pluginId, accountLifetime: lifetime,
        signal: controller.signal }, isCurrent: lifetime.isCurrent });
    const shown = createDeferred<SelectionListProps>();
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(config.props as SelectionListProps); return 'checkout-picker'; });
    const root = document.createElement('main');
    root.innerHTML = '<p id="status"></p><button id="retry"></button><button id="more"></button><ul id="works"></ul><section id="work"></section>';
    document.body.append(root);
    onTestFinished(async () => { await act(async () => controller.abort()); root.remove(); });
    const path = '.happier/designs/pricing/work.json';
    const ref = { kind: 'repo' as const, workspaceId: primary.workspaceId, machineId: primary.machineId, path };
    const reads: unknown[] = [];
    let location = designStudioRepoWorkPath(ref);
    const work = createPricingWork();
    // The host transport fixture must satisfy the real repository read-result contract.
    const alternateRead = DesignRepoWorkReadResultSchema.parse({
        ref: { ...ref, workspaceId: alternate.workspaceId, machineId: alternate.machineId },
        title: 'Chosen divergent checkout', work,
        header: { title: 'Chosen divergent checkout', kind: work.kind },
        breakpoints: [1440, 390], diagnostics: [],
        repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} },
    });
    const selectActionInput: PluginUiHostApi['selectActionInput'] = async (payload, options) => {
        const result = await handler({ ...request, payload }, options);
        const selected = PluginUiSelectActionInputResultV1Schema.parse(result);
        console.info('CF4_HOST_SELECTION_RESULT=' + JSON.stringify(selected));
        return selected;
    };
    let publishedEditorContext = false;
    phase('mount unavailable exact Work');
    await act(async () => mountDesignPageFixture({ subPath: location, signal: controller.signal,
        surface: { mount: { kind: 'page' }, target: { kind: 'app' }, accountScope: scope, colorScheme: 'light' },
        launchInput: { project: { projectKey: 'same-project', name: 'Pricing', checkout: { serverId: scope.serverId, ...primary } } },
        hostApi: { selectActionInput,
            publishCurrentUiContext() {
                if (!publishedEditorContext) {
                    publishedEditorContext = true;
                    console.info('CF4_HOST_EDITOR_CONTEXT_PUBLISHED');
                }
            },
            async replacePageLocation(subPath: string) {
                console.info('CF4_HOST_REPLACE_LOCATION=' + subPath);
                location = subPath;
                return { subPath };
            },
            async executeAction(id: string, input: unknown) {
                expect(id).toBe(DESIGN_ACTION_IDS.read);
                reads.push(input);
                if (reads.length <= 2) throw new PluginError({ code: 'source_unavailable' });
                expect(input).toEqual({ ref: { ...ref, workspaceId: alternate.workspaceId, machineId: alternate.machineId }, includeAssets: 'scene' });
                console.info('CF4_HOST_ALTERNATE_READ_RETURNED=' + JSON.stringify(input));
                return alternateRead;
            },
        },
    }));
    const button = (label: string) => {
        const selected = [...root.querySelectorAll('button')].find(item => item.textContent === label);
        expect(selected, 'CF4_RECOVERY_CONTROL_PRESENT:' + label).toBeDefined();
        return selected!;
    };
    phase('retry original checkout');
    await act(async () => button('Retry').click());
    expect(reads).toEqual([{ ref, includeAssets: 'scene' }, { ref, includeAssets: 'scene' }]);
    expect(location).toBe(designStudioRepoWorkPath(ref));
    // Start the real guest request. The platform Modal boundary supplies only the person's gesture.
    phase('open actual host checkout picker');
    button('Choose checkout').click();
    const props = await Promise.race([shown.promise, Promise.resolve().then(() => {
        expect(root.querySelector('[aria-label="Repository checkout"]')).not.toBeNull();
        return shown.promise;
    })]);
    phase('read actual host checkout page');
    const section = props.rootStep.sections[0];
    if (section?.kind !== 'dynamic') throw new Error('Expected the saved checkout owner');
    const page = await section.resolve('', controller.signal);
    const choice = page.options.find(option => option.label === alternate.workspaceId);
    expect(choice).toBeDefined();
    phase('select alternate checkout and mount its Work');
    await act(async () => { choice?.onSelect?.(); });
    phase('React act settled; assert chosen editor mounted');
    expect(root.querySelector('#work')?.getAttribute('data-design-open'),
        root.querySelector('#status')?.textContent ?? 'Repository editor did not mount').toBe('');
    expect(root.querySelector('#work')?.textContent).toContain('Chosen divergent checkout');
    expect(location).toBe(designStudioRepoWorkPath({ ...ref, workspaceId: alternate.workspaceId, machineId: alternate.machineId }));
    expect(reads).toHaveLength(3);
});
