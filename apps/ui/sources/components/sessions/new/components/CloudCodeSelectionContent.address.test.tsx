import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { ManagedCreationSelectionV1Schema } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { renderScreen } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { githubRepositorySelector } from '@/components/projects/sources/githubRepositoryDirectory';
import { setWorkflowProjectFiles, workflowCloudProject, type WorkflowAuthoringTarget } from '@/sync/domains/workflows/workflowProjectTarget';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

installNewSessionComponentsCommonModuleMocks({ text: () => vi.importActual('@/text') });
const { CloudCodeSelectionContent } = await import('./CloudCodeSelectionContent');
const { SelectionList } = await import('@/components/ui/selectionList');
const { TextInput } = await import('@/components/ui/text/Text');
const { useNewSessionProjectFilesPlacement } = await import('../hooks/screenModel/useNewSessionProjectFilesPlacement');

it('replaces a cleared branch on the same Workflow repository, then switches repositories', async () => {
    const source = githubRepositorySelector('acme/first', 'main')!;
    const second = githubRepositorySelector('acme/second', 'stable')!;
    const saved = vi.fn();
    function WorkflowCodePicker() {
        const [target, setTarget] = React.useState<WorkflowAuthoringTarget>(() => workflowCloudProject({
            kind: 'preset', homeId: 'home', presetId: 'preset', projectFiles: { kind: 'git_clone', source, branch: 'main' },
        }));
        const files = 'sessionPlacement' in target && target.sessionPlacement?.kind === 'preset'
            ? target.sessionPlacement.projectFiles : undefined;
        const selected = files?.kind === 'git_clone' && files.source && files.branch
            ? { source: files.source, branch: files.branch } : null;
        const changeFiles = (repository: typeof source, branch: string) => {
            const next = setWorkflowProjectFiles(target, { kind: 'git_clone', source: repository, branch });
            setTarget(next);
            saved(next);
        };
        return <CloudCodeSelectionContent scope={null} selected={selected} maxHeight={480} onRequestClose={() => {}}
            projects={[{ id: 'second', label: 'Second', source: second, branch: 'stable' }]}
            onChangeBranch={branch => { if (selected) changeFiles(selected.source, branch); }}
            onSelectRepository={choice => { if (choice.branch) changeFiles(choice.source, choice.branch); }} />;
    }
    const screen = await renderScreen(<WorkflowCodePicker />);
    const field = () => screen.findAllByType(TextInput).find(node => node.props.placeholder === t('projects.sources.defaultRef'));
    await act(async () => { field()!.props.onChangeText(''); });
    expect(saved.mock.lastCall?.[0].sessionPlacement.projectFiles?.branch).not.toBe('main');
    expect(field()?.props.value).toBe('');
    await act(async () => { field()!.props.onChangeText('release'); });
    await act(async () => { field()!.props.onSubmitEditing(); });
    expect(saved.mock.lastCall?.[0]).toMatchObject({ sessionPlacement: { projectFiles: { source, branch: 'release' } } });
    await act(async () => { field()!.props.onChangeText(''); });
    await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:project:second');
    expect(saved.mock.lastCall?.[0]).toMatchObject({ sessionPlacement: { projectFiles: { source: second, branch: 'stable' } } });
    expect(field()?.props.value).toBe('stable');
    await screen.unmount();
});

it('replaces a cleared branch in New Session and starts fresh on another repository', async () => {
    const source = githubRepositorySelector('acme/first', 'main')!;
    const second = githubRepositorySelector('acme/second', 'stable')!;
    const selection = ManagedCreationSelectionV1Schema.parse({ kind: 'preset', homeId: 'home', id: 'preset', revision: 1 });
    const readPlacement = vi.fn();
    function NewSessionCodePicker() {
        const placement = useNewSessionProjectFilesPlacement({
            draftKey: 'cloud-branch', executionTarget: null, managedMachineSelection: { selection },
        });
        React.useEffect(() => { readPlacement(placement.sessionPlacement); }, [placement.sessionPlacement]);
        const files = placement.projectFilesOverride;
        const selected = files?.kind === 'git_clone' && files.source && files.branch
            ? { source: files.source, branch: files.branch } : null;
        return <CloudCodeSelectionContent scope={null} selected={selected} maxHeight={480} onRequestClose={() => {}}
            projects={[{ id: 'first', label: 'First', source, branch: 'main' }, { id: 'second', label: 'Second', source: second, branch: 'stable' }]}
            onChangeBranch={placement.selectCloudBranch}
            onSelectRepository={choice => {
                if (choice.branch) placement.selectCloudRepository({ source: choice.source, branch: choice.branch });
            }} />;
    }
    const screen = await renderScreen(<NewSessionCodePicker />);
    try {
        const field = () => screen.findAllByType(TextInput).find(node => node.props.placeholder === t('projects.sources.defaultRef'));
        await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:project:first');
        await act(async () => { field()!.props.onChangeText(''); });
        expect(readPlacement.mock.lastCall?.[0]?.projectFiles?.branch).not.toBe('main');
        expect(field()?.props.value).toBe('');
        await act(async () => { field()!.props.onChangeText('release'); });
        await act(async () => { field()!.props.onSubmitEditing(); });
        expect(readPlacement.mock.lastCall?.[0]).toMatchObject({ projectFiles: { source, branch: 'release' } });
        await act(async () => { field()!.props.onChangeText(''); });
        await screen.pressByTestIdAsync('cloud-code-picker:cloud-code:option:project:second');
        expect(readPlacement.mock.lastCall?.[0]).toMatchObject({ projectFiles: { source: second, branch: 'stable' } });
        expect(field()?.props.value).toBe('stable');
    } finally { await screen.unmount(); }
});

it('names the computer that could not check a repository address', async () => {
    const scope = { serverId: 'server', accountId: 'owner' };
    storage.getState().applyMachines([createHydratedPlainMachineFixture({ id: 'reader', accountId: 'owner',
        machine: { active: true, activeAt: Date.now() } })], true, { sourceServerId: 'server' });
    storage.getState().markMachineListSettled('server');
    const screen = await renderScreen(<CloudCodeSelectionContent scope={scope} projects={[]} selected={null}
        onSelectRepository={() => {}} onChangeBranch={() => {}} maxHeight={480} onRequestClose={() => {}} />);
    const picker = screen.findAllByType(SelectionList).find(node => node.props.testID === 'cloud-code-picker')!;
    const options = picker.props.rootStep.sections.flatMap((section: { options?: readonly { id: string; onSelect?: () => void }[] }) => section.options ?? []);
    await act(async () => { options.find((option: { id: string }) => /address/i.test(option.id))!.onSelect!(); });
    const field = () => screen.findAllByType(TextInput).find(node => node.props.placeholder === t('projects.sources.address'))!;
    await act(async () => { field().props.onChangeText('https://git.example.test/acme/app'); });
    await act(async () => { field().props.onSubmitEditing(); });
    const { getMachineDisplayName } = await import('@/utils/sessions/machineDisplayNames');
    const machine = getMachineDisplayName(storage.getState().machineListByServerId.server![0]!);
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('projects.sources.addressCheckFailed', { machine })));
});
