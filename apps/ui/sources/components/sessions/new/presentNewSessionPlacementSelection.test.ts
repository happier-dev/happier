import { afterEach, expect, it, vi } from 'vitest';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { getStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';
import type { SelectionListProps } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { presentNewSessionPlacementSelection } from './presentNewSessionPlacementSelection';

// Native modal lifecycle is the platform boundary, using the incumbent presentation test seam.
vi.mock('@/modal', () => ({ Modal: { show: vi.fn(), hide: vi.fn() } }));

afterEach(() => {
    vi.restoreAllMocks();
    const storage = getStorage();
    storage.setState(storage.getInitialState(), true);
});

it('settles as dismissed when the picker list itself asks to close (Close command / Escape)', async () => {
    let props: SelectionListProps | undefined;
    vi.spyOn(Modal, 'show').mockImplementation(config => { props = config.props as SelectionListProps; return 'placement-picker'; });
    const hide = vi.spyOn(Modal, 'hide').mockImplementation(() => {});
    const presentation = presentNewSessionPlacementSelection([
        { projectKey: { id: 'project-a' }, serverId: 'server-a', machineId: 'machine-a', rootPath: '/a', reachable: true, worktrees: [] },
    ]);
    // SelectionList routes its own Close command and Escape through `onRequestClose`.
    if (!props?.onRequestClose) throw new Error('Missing placement picker close handler');
    props.onRequestClose();
    expect(await presentation.result).toBeNull();
    expect(hide).toHaveBeenCalledWith('placement-picker');
});

it('offers Clone on a sparse repository page and still finds the saved checkout through More', async () => {
    const scope = { serverId: 'server-a', accountId: 'account-a' };
    const storage = getStorage();
    storage.getState().activateProfileScope(scope);
    const repository = { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/repo' };
    const root = { serverId: scope.serverId, machineId: 'machine-a', createdAtMs: 1 };
    applyProjectAccountRowsFixture(storage, { workspaceRefs: [
        ...Array.from({ length: 51 }, (_, index) => {
            const id = `checkout-${String(index).padStart(2, '0')}`;
            return { ...root, id, label: id, rootPath: `/repos/${id}` };
        }),
        { ...root, id: 'matching', label: 'Selected repository', rootPath: '/repos/selected', repositoryIdentity: repository },
    ] });
    vi.spyOn(Modal, 'show').mockReturnValue('picker');
    const onEmpty = vi.fn();
    const picker = presentNewSessionPlacementSelection({
        query: { kind: 'repository', repository },
        lifetime: { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) },
        onEmpty,
    });
    try {
        const props = vi.mocked(Modal.show).mock.calls[0]?.[0].props as SelectionListProps;
        const section = props.rootStep.sections[0];
        if (section?.kind !== 'dynamic') throw new Error('Expected the saved checkout list');
        const { signal } = new AbortController();
        const first = await section.resolve('', signal);
        const more = first.options.find(option => option.label === t('common.more'))?.openStep;
        if (typeof more !== 'object') throw new Error('Expected another checkout page');
        const laterSection = more.sections[0];
        if (laterSection?.kind !== 'dynamic') throw new Error('Expected the next saved checkout list');
        const later = await laterSection.resolve('', signal);
        const matching = later.options.find(option => option.label === 'Selected repository');
        expect(matching).toBeDefined();
        const clone = first.options.find(option => option.label === t('projects.identity.addClone'));
        expect(clone?.onSelect).toBeTypeOf('function');
        expect(later.options.some(option => option.label === t('projects.identity.addClone'))).toBe(true);
        clone?.onSelect?.();
        await vi.waitFor(() => {
            expect(vi.mocked(Modal.show).mock.calls[1]?.[0].props).toMatchObject({
                routeParams: { repositoryAddress: 'https://github.com/example/repo' },
            });
        });
        expect(onEmpty).not.toHaveBeenCalled();
        matching?.onSelect?.();
        await expect(picker.result).resolves.toMatchObject({ rootPath: '/repos/selected', serverId: scope.serverId });
    } finally {
        picker.close();
    }
});
