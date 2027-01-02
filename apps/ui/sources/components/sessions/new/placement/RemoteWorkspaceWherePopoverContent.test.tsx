import * as React from 'react';
import { StyleSheet as RNStyleSheet } from 'react-native';
import { UnistylesRuntime } from 'react-native-unistyles';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { AgentCloudReadiness } from '@/agents/registry/AgentCloudReadiness';
import { readAgentCloudHeader, translateAgentCloudLabel } from '@/agents/registry/agentCloudDeclarationPresentation';
import { resolveAgentUiBehavior } from '@/agents/registry/registryUiBehavior';
import { AgentCloudEnvironmentFields } from './AgentCloudEnvironmentFields';
import { PROJECT_FILES_OPTIONS, type ProjectFilesOptionId } from '@/sync/domains/machines/projectFiles/projectFilesOptions';
import { t } from '@/text';
import { RemoteWorkspaceWherePopoverContent } from './RemoteWorkspaceWherePopoverContent';
import {
    describeRemoteWorkspaceOutcome,
    formatRemoteWorkspaceChipLabel,
} from './remoteWorkspacePlacementPresentation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native-reanimated', async () =>
    (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock(),
);

describe('RemoteWorkspaceWherePopoverContent', () => {
    const baseProps = {
        workspaceName: 'qa-rws-workspace',
        projectName: 'qa-rws-repo',
        controllerName: 'NODE3-5-36-33',
        rootPath: '/home/coder/qa-rws-repo',
        providerTitle: 'Coder',
        providerPluginId: 'happier.machine.coder',
        isSsh: false,
        providerGlyph: 'terminal' as const,
        gitRepository: 'acme/api',
        gitBranch: 'main',
        selected: 'in_place' as const,
        copyOptionId: null as ProjectFilesOptionId | null,
        onSelectInPlace: vi.fn(),
        onSelectCopyOption: vi.fn(),
        onRequestClose: vi.fn(),
    };

    it('renders In <workspaceName> (Default) plus On <controller>, in a copy with all four canonical Project files modes and no machine search', async () => {
        const screen = await renderScreen(<RemoteWorkspaceWherePopoverContent {...baseProps} />);
        try {
            const text = screen.getTextContent();
            expect(text).toContain('Where it runs · qa-rws-repo lives in qa-rws-workspace');
            expect(text).toContain('In qa-rws-workspace');
            expect(text).toContain('The agent works in the workspace’s own files');
            expect(text).toContain('Default');
            expect(text).toContain('On NODE3-5-36-33, in a copy');
            for (const option of PROJECT_FILES_OPTIONS) {
                expect(text).toContain(t(option.titleKey as never));
            }
            expect(text).toContain('Copies /home/coder/qa-rws-repo, uncommitted changes too; ignored files stay behind');
            expect(text).toContain('acme/api · main, without local changes');
            expect(text).toContain('Your edits in qa-rws-workspace keep reaching the copy');
            expect(text).toContain('qa-rws-workspace and the copy change together as the agent works');
            expect(text).toContain('Advanced');
            // Caution stays hidden until Two-way sync is selected.
            expect(screen.findAllByTestId('new-session-remote-where-two-way-caution')).toHaveLength(0);
            // Generic machine search must not exist in this focused remote popover.
            expect(text).not.toContain('Search machines');
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('selects each of the four Project files modes and shows the Two-way sync caution when Two-way sync is active', async () => {
        const onSelectCopyOption = vi.fn();
        const onSelectInPlace = vi.fn();
        const onRequestClose = vi.fn();
        const screen = await renderScreen(
            <RemoteWorkspaceWherePopoverContent
                {...baseProps}
                selected="copy"
                copyOptionId="keep_both_in_sync"
                onSelectInPlace={onSelectInPlace}
                onSelectCopyOption={onSelectCopyOption}
                onRequestClose={onRequestClose}
            />,
        );
        try {
            expect(screen.findAllByTestId('new-session-remote-where-two-way-caution')).toHaveLength(1);
            expect(screen.getTextContent()).toContain(
                'The agent’s edits and deletions reach qa-rws-workspace as it works. A file you both change waits for your review. A sync keeps running between qa-rws-workspace and NODE3-5-36-33 while the session lasts.',
            );

            await screen.pressByTestIdAsync('new-session-machine-managed-project-copy');
            expect(onSelectCopyOption).toHaveBeenLastCalledWith('copy_once');

            await screen.pressByTestIdAsync('new-session-machine-managed-project-git_clone');
            expect(onSelectCopyOption).toHaveBeenLastCalledWith('git_clone');

            await screen.pressByTestIdAsync('new-session-machine-managed-project-keep_synced');
            expect(onSelectCopyOption).toHaveBeenLastCalledWith('keep_synced');

            await screen.pressByTestIdAsync('new-session-machine-managed-project-keep_both_in_sync');
            expect(onSelectCopyOption).toHaveBeenLastCalledWith('keep_both_in_sync');

            await screen.pressByTestIdAsync('new-session-machine-managed-project-in-place');
            expect(onSelectInPlace).toHaveBeenCalledTimes(1);
            expect(onRequestClose).toHaveBeenCalledTimes(5);
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it.each([
        ['another computer', false, 'copy', true], ['the folder’s own computer', true, 'copy', false],
        ['the folder itself', true, 'in_place', false],
    ] as const)('marks and names the other computer only when the copy goes there: %s', async (_place, copyOnSourceMachine, selected, chosen) => {
        const screen = await renderScreen(<RemoteWorkspaceWherePopoverContent {...baseProps} selected={selected}
            copyOptionId={selected === 'copy' ? 'copy_once' : null} copyOnSourceMachine={copyOnSourceMachine}
            copyMachineName={copyOnSourceMachine ? null : 'Studio'} copyMachinePicker={<></>} />);
        try {
            expect(screen.findByTestId('new-session-remote-where-copy-other-machine')?.props.accessibilityState)
                .toMatchObject({ checked: chosen });
            expect(screen.getTextContent().includes('Studio')).toBe(chosen);
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('presents Cloud beside remote in-place and file copy and keeps the selected controller', async () => {
        const onSelectCopyOption = vi.fn();
        const inspect = vi.fn();
        function Picker({ open }: { open: boolean }) {
            const [selected, setSelected] = React.useState(false);
            return open ? (
                <RemoteWorkspaceWherePopoverContent
                    {...baseProps}
                    presentation="sheet"
                    onSelectCopyOption={onSelectCopyOption}
                    cloudWhere={{
                        selected,
                        label: 'In the vendor workspace',
                        title: 'In the vendor workspace',
                        listSubtitle: baseProps.controllerName,
                        readiness: null, environment: null, payerLabel: null,
                        controllerName: baseProps.controllerName,
                        onSelect: () => setSelected(true),
                        content: <CloudController inspect={inspect} />,
                    }}
                />
            ) : null;
        }
        function CloudController(props: { inspect: () => void }) {
            React.useEffect(() => props.inspect(), [props.inspect]);
            return null;
        }
        const screen = await renderScreen(<Picker open={false} />);
        try {
            expect(inspect).not.toHaveBeenCalled();
            await screen.update(<Picker open />);
            expect(inspect).not.toHaveBeenCalled();
            expect(screen.findByTestId('new-session-machine-managed-project-in-place')?.props.accessibilityState.checked).toBe(true);
            expect(screen.getTextContent()).toContain('In the vendor workspace');
            await screen.pressByTestIdAsync('new-session-where-agent-cloud');
            expect(screen.findByTestId('new-session-where-agent-cloud')?.props.accessibilityState.checked).toBe(true);
            expect(screen.getTextContent()).toContain(baseProps.controllerName);
            expect(onSelectCopyOption).not.toHaveBeenCalled();
            expect(inspect).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('keeps the paired controller while choosing a saved Cursor environment and links a retained Agent', async () => {
        const behavior = resolveAgentUiBehavior('cursor');
        const cloud = behavior.cloud;
        if (!cloud) throw new Error('Cursor Cloud contribution is missing');
        const translate = translateAgentCloudLabel(behavior);
        const controllerProps = { machineId: 'paired-machine', scope: null, targetKey: 'cursor',
            controller: 'ready' as const, awaitingWake: false, awaitingPreparation: false, openAgentSetup() {} };
        function Picker() {
            const [selected, setSelected] = React.useState(false);
            const label = translate(cloud!.destination.labelKey);
            const environment = <AgentCloudEnvironmentFields environment={cloud!.environment} savedId="" onSelection={() => {}} translate={translate} />;
            const readiness = <AgentCloudReadiness controllerProps={controllerProps} declaration={cloud} translate={translate} />;
            return <RemoteWorkspaceWherePopoverContent {...baseProps} cloudWhere={{
                selected, label, title: label, listSubtitle: baseProps.controllerName, controllerName: baseProps.controllerName,
                readiness, environment, payerLabel: null,
                onSelect: () => setSelected(true),
                content: <>{environment}{readiness}</>,
            }} />;
        }
        const screen = await renderScreen(<Picker />);
        try {
            const field = 'new-session-cursor-cloud-environment-id';
            expect(screen.findByTestId(field)).toBeNull();
            await screen.pressByTestIdAsync('new-session-where-agent-cloud');
            await React.act(async () => screen.changeTextByTestId(field, 'saved-cursor-environment'));
            expect(screen.findByTestId(field)?.props.value).toBe('saved-cursor-environment');
            expect(screen.getTextContent()).toContain(baseProps.controllerName);
            expect(screen.getTextContent()).toContain(t('newSession.cursorCloud.unknown'));
            const providerSessionId = 'bc-00000000-0000-0000-0000-000000000001';
            expect(readAgentCloudHeader(cloud.vendorLink, { v: 1, agentId: 'cursor', agent: { source: 'cloud' } }, providerSessionId, translate)).toMatchObject({
                navigation: { url: 'https://cursor.com/agents/' + providerSessionId },
                copy: [{ id: 'id', value: providerSessionId }],
            });
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('renders the tight sheet header with close control on phone presentation', async () => {
        const onRequestClose = vi.fn();
        const screen = await renderScreen(
            <RemoteWorkspaceWherePopoverContent
                {...baseProps}
                presentation="sheet"
                onRequestClose={onRequestClose}
            />,
        );
        try {
            const text = screen.getTextContent();
            expect(text).toContain('Where it runs');
            expect(text).toContain('qa-rws-repo lives in qa-rws-workspace');
            const header = screen.findByTestId('new-session-remote-where-header');
            expect(header).not.toBeNull();
            const titleNode = header!.findAll(
                (node) => typeof node.type === 'string' && node.props.accessibilityRole === 'header',
            )[0];
            expect(titleNode).toBeDefined();
            const titleStyle = RNStyleSheet.flatten(titleNode!.props.style);
            expect(titleStyle?.color).toBe(UnistylesRuntime.getTheme().colors.text.primary);
            await screen.pressByTestIdAsync('new-session-remote-where-close');
            expect(onRequestClose).toHaveBeenCalledTimes(1);
        } finally {
            await screen.unmount();
            await standardCleanup();
        }
    });

    it('formats the closed Where chip label and outcome sentences for Coder, SSH, and all four copy modes', () => {
        expect(formatRemoteWorkspaceChipLabel({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            placement: 'in_place',
            copyOptionId: null,
        })).toBe('qa-rws-workspace');

        expect(formatRemoteWorkspaceChipLabel({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            placement: 'copy',
            copyOptionId: 'copy_once',
        })).toBe('NODE3-5-36-33 · copy once');

        expect(formatRemoteWorkspaceChipLabel({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            placement: 'copy',
            copyOptionId: 'git_clone',
        })).toBe('NODE3-5-36-33 · git clone');

        expect(formatRemoteWorkspaceChipLabel({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            placement: 'copy',
            copyOptionId: 'keep_synced',
        })).toBe('NODE3-5-36-33 · one-way sync');

        expect(formatRemoteWorkspaceChipLabel({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            placement: 'copy',
            copyOptionId: 'keep_both_in_sync',
        })).toBe('NODE3-5-36-33 · two-way sync');

        expect(describeRemoteWorkspaceOutcome({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal',
            placement: 'in_place',
            agent: 'workspace',
            copyOptionId: null,
        })).toEqual({
            text: 'Signs in and works in qa-rws-workspace',
            glyph: 'terminal',
        });

        expect(describeRemoteWorkspaceOutcome({
            workspaceName: 'gpu-box',
            controllerName: 'NODE3-5-36-33',
            rootPath: '/home/qa-remote/qa-rws-repo',
            providerTitle: null,
            providerPluginId: 'happier.machine.ssh',
            isSsh: true,
            providerGlyph: 'hard-drives',
            placement: 'in_place',
            agent: 'controller',
            copyOptionId: null,
        })).toEqual({
            text: 'Signs in on NODE3-5-36-33, works in gpu-box',
            glyph: 'hard-drives',
        });

        expect(describeRemoteWorkspaceOutcome({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal',
            placement: 'copy',
            agent: 'workspace',
            copyOptionId: 'copy_once',
        })).toEqual({
            text: 'Copies /home/coder/qa-rws-repo from qa-rws-workspace to a copy on NODE3-5-36-33; changes stay in the copy',
            glyph: 'hard-drives',
        });

        expect(describeRemoteWorkspaceOutcome({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal',
            placement: 'copy',
            agent: 'workspace',
            copyOptionId: 'git_clone',
            gitRepository: 'acme/api',
            gitBranch: 'main',
        })).toEqual({
            text: 'Clones acme/api at main into a copy on NODE3-5-36-33',
            glyph: 'hard-drives',
        });

        expect(describeRemoteWorkspaceOutcome({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal',
            placement: 'copy',
            agent: 'workspace',
            copyOptionId: 'keep_synced',
        })).toEqual({
            text: 'Syncs /home/coder/qa-rws-repo one way into a copy on NODE3-5-36-33',
            glyph: 'hard-drives',
        });

        expect(describeRemoteWorkspaceOutcome({
            workspaceName: 'qa-rws-workspace',
            controllerName: 'NODE3-5-36-33',
            rootPath: '/home/coder/qa-rws-repo',
            providerTitle: 'Coder',
            providerPluginId: 'happier.machine.coder',
            isSsh: false,
            providerGlyph: 'terminal',
            placement: 'copy',
            agent: 'workspace',
            copyOptionId: 'keep_both_in_sync',
        })).toEqual({
            text: 'Syncs /home/coder/qa-rws-repo both ways with a copy on NODE3-5-36-33',
            glyph: 'hard-drives',
        });
    });
});
