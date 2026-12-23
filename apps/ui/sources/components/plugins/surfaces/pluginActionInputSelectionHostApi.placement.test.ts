import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PluginUiHostApiRequestEnvelopeV1 } from '@happier-dev/protocol/plugins/ui';
import type { SelectionListProps } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { getStorage } from '@/sync/domains/state/storageStore';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { createPluginActionInputSelectionHostApiHandler } from './pluginActionInputSelectionHostApi';

// Native modal lifecycle is the platform boundary, using the incumbent presentation test seam.
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(), hide: vi.fn() } }));

const scope = { serverId: 'server-a', accountId: 'account-a' };
const workspaceRefs = [
    WorkspaceRefV1Schema.parse({ id: 'project-a', serverId: scope.serverId, machineId: 'machine-a', rootPath: '/first', createdAtMs: 1 }),
    WorkspaceRefV1Schema.parse({ id: 'project-b', serverId: scope.serverId, machineId: 'machine-a', rootPath: '/chosen', createdAtMs: 1 }),
];
const request: PluginUiHostApiRequestEnvelopeV1 = { version: 1, requestId: 'placement', surface: {
    pluginId: 'acme.pr', contributionId: 'pr', surfaceId: 'project-pr', placement: 'appSurface',
    platform: 'web', channel: 'internal', resourceScope: [], diagnostics: [],
}, method: 'selectActionInput', payload: {
    hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, projectQuery: { kind: 'saved' },
} };
function mount(refs = workspaceRefs) {
    const storage = getStorage();
    storage.setState({ profileScope: scope, projectAccountRows: null });
    // The Account-row owner produces the admitted saved-project snapshot;
    // the real picker pages and projects it into selectable placement inputs.
    storage.getState().activateProjectAccountRowsScope(scope);
    storage.getState().applyProjectAccountRowsForScope(scope, createProjectAccountRowsFixture(scope, { workspaceRefs: refs }));
    const controller = new AbortController();
    const lifetime = { scope: { serverId: 'server-a', accountId: 'account-a' }, isCurrent: () => !controller.signal.aborted,
        onRetire: () => ({ dispose() {} }) };
    return { controller, handler: createPluginActionInputSelectionHostApiHandler({ host: {
        serverId: 'server-a', machineId: 'machine-a', targetPluginId: 'acme.pr', accountLifetime: lifetime, signal: controller.signal,
    }, isCurrent: lifetime.isCurrent }) };
}
let previousState: ReturnType<ReturnType<typeof getStorage>['getState']>;
beforeEach(() => {
    previousState = getStorage().getState();
});
afterEach(() => { getStorage().setState(previousState, true); vi.restoreAllMocks(); });

it('asks for a saved project through the incumbent New Session picker without an Agent recipe', async () => {
    const shown = createDeferred<SelectionListProps>();
    // Modal presentation is the person/platform boundary; request, result and picker logic stay real.
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(config.props as SelectionListProps); return 'placement-picker'; });
    vi.spyOn(Modal, 'hide').mockImplementation(() => {});
    const pending = Promise.resolve(mount().handler(request));
    const props = await Promise.race([shown.promise, pending.then(result => { throw new Error(`Picker did not open: ${JSON.stringify(result)}`); })]);
    const section = props.rootStep.sections[0];
    if (section?.kind !== 'dynamic') throw new Error('expected paged saved project choices');
    const page = await section.resolve('', new AbortController().signal);
    expect(page.options).toHaveLength(2);
    page.options[1]?.onSelect?.();
    expect(await pending).toMatchObject({ kind: 'sessionPlacement', candidate: {
        serverId: scope.serverId, machineId: 'machine-a', rootPath: '/chosen',
    } });
});

it('does not invent a placement when no saved project is available', async () => {
    const shown = createDeferred<SelectionListProps>();
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.resolve(config.props as SelectionListProps); return 'placement-picker'; });
    const pending = Promise.resolve(mount([]).handler(request));
    const props = await Promise.race([shown.promise, pending.then(result => { throw new Error(`Picker did not open: ${JSON.stringify(result)}`); })]);
    const section = props.rootStep.sections[0];
    if (section?.kind !== 'dynamic') throw new Error('expected paged saved project choices');
    expect((await section.resolve('', new AbortController().signal)).options).toEqual([]);
    expect(await pending).toMatchObject({ code: 'unavailable', diagnostics: ['saved_projects_empty'] });
});

it('retires a pending placement picker when its Account retires', async () => {
    const shown = createDeferred<void>();
    vi.spyOn(Modal, 'show').mockImplementation(() => { shown.resolve(); return 'placement-picker'; });
    const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
    const mounted = mount();
    const pending = Promise.resolve(mounted.handler(request));
    await Promise.race([shown.promise, pending.then(result => { throw new Error(`Picker did not open: ${JSON.stringify(result)}`); })]);
    mounted.controller.abort();
    expect(await pending).toMatchObject({ code: 'stale_surface' });
    expect(hide).toHaveBeenCalledWith('placement-picker');
});

it('offers to clone a repository that no saved project holds, and continues with the new checkout', async () => {
    const shown: Array<Record<string, unknown>> = [];
    vi.spyOn(Modal, 'show').mockImplementation(config => { shown.push(config.props as Record<string, unknown>); return `modal-${shown.length}`; });
    const repository = { kind: 'github', deployment: 'https://github.com', repository: 'acme/app' };
    const pending = Promise.resolve(mount().handler({ ...request, payload: {
        hostAction: { action: 'session.spawn_new', projection: 'sessionPlacement' }, projectQuery: { kind: 'repository', repository },
    } }));
    await vi.waitFor(() => expect(shown).toHaveLength(1));
    const section = (shown[0] as unknown as SelectionListProps).rootStep.sections[0];
    if (section?.kind !== 'dynamic') throw new Error('expected paged project choices');
    const page = await section.resolve('', new AbortController().signal);
    expect(page.options).toMatchObject([{ subtitle: 'acme/app' }]);
    page.options[0]?.onSelect?.();
    await vi.waitFor(() => expect(shown).toHaveLength(2));
    // The Open dialog is the person's boundary: it starts on this repository and reports the checkout it opened.
    const dialog = shown[1] as { routeParams: Record<string, string>; onSelected: (result: unknown) => void };
    expect(dialog.routeParams.repositoryAddress).toBe('https://github.com/acme/app');
    dialog.onSelected({ kind: 'opened', directory: '/src/app', setup: 'notRequired',
        workspace: { serverId: scope.serverId, workspaceId: 'project-new', machineId: 'machine-a', rootPath: '/src/app' } });
    expect(await pending).toMatchObject({ kind: 'sessionPlacement', candidate: {
        projectKey: { id: 'project-new' }, serverId: scope.serverId, machineId: 'machine-a', rootPath: '/src/app', reachable: true,
    } });
});
