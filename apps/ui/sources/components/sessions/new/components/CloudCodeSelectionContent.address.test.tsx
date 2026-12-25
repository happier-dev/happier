import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';

installNewSessionComponentsCommonModuleMocks({ text: () => vi.importActual('@/text') });
const { CloudCodeSelectionContent } = await import('./CloudCodeSelectionContent');
const { SelectionList } = await import('@/components/ui/selectionList');
const { TextInput } = await import('@/components/ui/text/Text');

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
